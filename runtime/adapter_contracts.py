"""Fail-closed structural interfaces for optional capability adapters.

This module defines interfaces only. It does not discover, install, instantiate,
or activate adapters and must not be treated as evidence of live connectivity.
"""
from __future__ import annotations

from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Mapping, Protocol


@dataclass(frozen=True)
class AdapterContext:
    """Trusted invocation context; secrets and transport credentials are excluded."""

    tenant_id: str
    actor_id: str
    scopes: frozenset[str]
    request_id: str

    def __post_init__(self) -> None:
        for field_name in ("tenant_id", "actor_id", "request_id"):
            value = getattr(self, field_name)
            if not isinstance(value, str) or not value.strip():
                raise ValueError(f"{field_name} must be a non-empty trusted identifier")
        if not isinstance(self.scopes, frozenset) or not all(
            isinstance(scope, str) and scope.strip() for scope in self.scopes
        ):
            raise ValueError("scopes must be a frozenset of non-empty strings")


class RemoteViewAdapter(Protocol):
    def get_device_status(self, input_data: Mapping[str, Any], context: AdapterContext) -> Mapping[str, Any]: ...
    def dispatch_command(self, input_data: Mapping[str, Any], context: AdapterContext) -> Mapping[str, Any]: ...


class BrowserActAdapter(Protocol):
    def execute_browser_operation(
        self, operation_id: str, input_data: Mapping[str, Any], context: AdapterContext
    ) -> Mapping[str, Any]: ...


class WebMCPAdapter(Protocol):
    def discover_tools(self, input_data: Mapping[str, Any], context: AdapterContext) -> Mapping[str, Any]: ...
    def invoke_tool(self, input_data: Mapping[str, Any], context: AdapterContext) -> Mapping[str, Any]: ...


class NvidiaVisionAdapter(Protocol):
    def detect(self, input_data: Mapping[str, Any], context: AdapterContext) -> Mapping[str, Any]: ...


class AdapterContractError(ValueError):
    """Raised when a supplied object does not implement a known adapter contract."""


_PROTOCOL_METHODS = {
    "remoteview": ("get_device_status", "dispatch_command"),
    "browseract": ("execute_browser_operation",),
    "webmcp": ("discover_tools", "invoke_tool"),
    "nvidia_vision": ("detect",),
}

ADAPTER_PROTOCOLS = MappingProxyType({
    "remoteview": RemoteViewAdapter,
    "browseract": BrowserActAdapter,
    "webmcp": WebMCPAdapter,
    "nvidia_vision": NvidiaVisionAdapter,
})


def validate_adapter(capability: str, adapter: object) -> object:
    """Validate structural completeness without activating or invoking the adapter."""
    required_methods = _PROTOCOL_METHODS.get(capability)
    if required_methods is None:
        raise AdapterContractError(f"unknown adapter capability: {capability!r}")
    missing = [
        name for name in required_methods
        if not callable(getattr(adapter, name, None))
    ]
    if missing:
        raise AdapterContractError(
            f"{capability} adapter is missing callable methods: {', '.join(missing)}"
        )
    return adapter


@dataclass(frozen=True)
class AdapterBinding:
    """Trusted host-side mapping from one verified Tool operation to one adapter method."""

    tool_id: str
    invocation_id: str
    capability: str
    method_name: str


def build_adapter_handlers(
    registry: Mapping[str, Any],
    adapters: Mapping[str, object],
    bindings: list[AdapterBinding] | tuple[AdapterBinding, ...],
) -> dict[tuple[str, str], Any]:
    """Build static ToolRuntime handlers for verified operations only.

    Bindings must come from trusted deployment configuration, never from caller
    input, page metadata, or a discovered plugin catalog.
    """
    tools = registry.get("tools", {}) if isinstance(registry, Mapping) else {}
    handlers: dict[tuple[str, str], Any] = {}
    for binding in bindings:
        if not isinstance(binding, AdapterBinding):
            raise AdapterContractError("each adapter binding must be a trusted AdapterBinding")
        operation_key = (binding.tool_id, binding.invocation_id)
        if operation_key in handlers:
            raise AdapterContractError("duplicate adapter binding for Tool operation")

        required_methods = _PROTOCOL_METHODS.get(binding.capability)
        if required_methods is None or binding.method_name not in required_methods:
            raise AdapterContractError("adapter method is not allowed for this capability")

        tool = tools.get(binding.tool_id) if isinstance(tools, Mapping) else None
        invocation = (
            tool.get("invocations", {}).get(binding.invocation_id)
            if isinstance(tool, Mapping) and isinstance(tool.get("invocations"), Mapping)
            else None
        )
        if (
            not isinstance(tool, Mapping)
            or tool.get("status") != "verified"
            or not isinstance(invocation, Mapping)
            or invocation.get("status") != "verified"
        ):
            raise AdapterContractError("Tool and invocation must both be verified before binding")

        required_scopes = invocation.get("required_scopes")
        if not isinstance(required_scopes, list) or not all(
            isinstance(scope, str) and scope.strip() for scope in required_scopes
        ):
            raise AdapterContractError("verified invocation has invalid required_scopes")

        adapter = adapters.get(binding.capability)
        if adapter is None:
            raise AdapterContractError(f"no adapter supplied for {binding.capability}")
        validate_adapter(binding.capability, adapter)
        method = getattr(adapter, binding.method_name)
        granted_scopes = frozenset(required_scopes)

        def handler(input_data: Mapping[str, Any], invocation_context: Any,
                    *, _method=method, _binding=binding, _scopes=granted_scopes):
            context = AdapterContext(
                tenant_id=invocation_context.tenant_id,
                actor_id=invocation_context.actor_id,
                scopes=_scopes,
                request_id=invocation_context.request_id,
            )
            if _binding.method_name == "execute_browser_operation":
                result = _method(_binding.invocation_id, input_data, context)
            else:
                result = _method(input_data, context)
            if not isinstance(result, Mapping):
                raise AdapterContractError("adapter result must be a mapping")
            return dict(result)

        handlers[operation_key] = handler
    return handlers
