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
