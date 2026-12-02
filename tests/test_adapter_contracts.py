import unittest
from dataclasses import dataclass

from runtime.adapter_contracts import (
    ADAPTER_PROTOCOLS,
    AdapterContext,
    AdapterContractError,
    validate_adapter,
)


@dataclass(frozen=True)
class Context:
    tenant_id: str = "tenant-test"
    actor_id: str = "actor-test"
    scopes: frozenset = frozenset({"test:read"})
    request_id: str = "request-test"


class RemoteViewFake:
    def get_device_status(self, input_data, context):
        return {"connected": False}

    def dispatch_command(self, input_data, context):
        return {"accepted": False}


class BrowserActFake:
    def execute_browser_operation(self, operation_id, input_data, context):
        return {"status": "not_configured"}


class WebMCPFake:
    def discover_tools(self, input_data, context):
        return {"tools": []}

    def invoke_tool(self, input_data, context):
        return {"status": "not_configured"}


class NvidiaVisionFake:
    def detect(self, input_data, context):
        return {"detections": []}


class AdapterContractTests(unittest.TestCase):
    def test_all_capability_protocols_are_explicitly_registered(self):
        self.assertEqual(
            set(ADAPTER_PROTOCOLS),
            {"remoteview", "browseract", "webmcp", "nvidia_vision"},
        )

    def test_valid_adapters_satisfy_their_protocol(self):
        for capability, adapter in (
            ("remoteview", RemoteViewFake()),
            ("browseract", BrowserActFake()),
            ("webmcp", WebMCPFake()),
            ("nvidia_vision", NvidiaVisionFake()),
        ):
            with self.subTest(capability=capability):
                validate_adapter(capability, adapter)

    def test_rejects_unknown_capability(self):
        with self.assertRaises(AdapterContractError):
            validate_adapter("unknown", object())

    def test_rejects_incomplete_adapter(self):
        with self.assertRaises(AdapterContractError):
            validate_adapter("remoteview", object())

    def test_rejects_non_callable_protocol_member(self):
        class InvalidBrowserAct:
            execute_browser_operation = "not-callable"
        with self.assertRaises(AdapterContractError):
            validate_adapter("browseract", InvalidBrowserAct())

    def test_adapter_context_requires_trusted_identity(self):
        with self.assertRaises(ValueError):
            AdapterContext(tenant_id="", actor_id="actor", scopes=frozenset(), request_id="req")

    def test_adapter_context_is_immutable_and_contains_no_credentials(self):
        context = AdapterContext(
            tenant_id="tenant",
            actor_id="actor",
            scopes=frozenset({"browser.page.read"}),
            request_id="req-1",
        )
        with self.assertRaises((AttributeError, TypeError)):
            context.tenant_id = "attacker"
        self.assertFalse(hasattr(context, "cookies"))
        self.assertFalse(hasattr(context, "authorization"))
        self.assertFalse(hasattr(context, "device_secret"))


if __name__ == "__main__":
    unittest.main()
