import unittest
from dataclasses import dataclass

from runtime.adapter_contracts import (
    AdapterBinding,
    AdapterContractError,
    build_adapter_handlers,
)


class BrowserActFake:
    def __init__(self):
        self.calls = []

    def execute_browser_operation(self, operation_id, input_data, context):
        self.calls.append((operation_id, input_data, context))
        return {"ok": True}


@dataclass(frozen=True)
class InvocationContext:
    tenant_id: str = "tenant-a"
    actor_id: str = "actor-1"
    request_id: str = "request-1"


def registry(status="verified"):
    return {
        "tools": {
            "tool.browseract": {
                "status": status,
                "invocations": {
                    "browser.page.inspect": {
                        "status": status,
                        "side_effect": "read",
                        "required_scopes": ["browser.page.read"],
                        "input_schema": {"type": "object"},
                    }
                },
            }
        }
    }


class AdapterBindingTests(unittest.TestCase):
    def setUp(self):
        self.binding = AdapterBinding(
            tool_id="tool.browseract",
            invocation_id="browser.page.inspect",
            capability="browseract",
            method_name="execute_browser_operation",
        )

    def test_builds_explicit_handler_for_verified_adapter(self):
        adapter = BrowserActFake()
        handlers = build_adapter_handlers(registry(), {"browseract": adapter}, [self.binding])
        result = handlers[("tool.browseract", "browser.page.inspect")](
            {"session_id": "opaque"}, InvocationContext()
        )
        self.assertEqual(result, {"ok": True})
        operation_id, input_data, context = adapter.calls[0]
        self.assertEqual(operation_id, "browser.page.inspect")
        self.assertEqual(input_data, {"session_id": "opaque"})
        self.assertEqual(context.tenant_id, "tenant-a")
        self.assertEqual(context.scopes, frozenset({"browser.page.read"}))

    def test_refuses_contract_only_registry_entry(self):
        with self.assertRaises(AdapterContractError):
            build_adapter_handlers(registry("contract_only"), {"browseract": BrowserActFake()}, [self.binding])

    def test_refuses_missing_adapter(self):
        with self.assertRaises(AdapterContractError):
            build_adapter_handlers(registry(), {}, [self.binding])

    def test_refuses_method_outside_capability_contract(self):
        invalid = AdapterBinding(
            tool_id="tool.browseract",
            invocation_id="browser.page.inspect",
            capability="browseract",
            method_name="dispatch_command",
        )
        with self.assertRaises(AdapterContractError):
            build_adapter_handlers(registry(), {"browseract": BrowserActFake()}, [invalid])

    def test_refuses_duplicate_operation_bindings(self):
        with self.assertRaises(AdapterContractError):
            build_adapter_handlers(
                registry(),
                {"browseract": BrowserActFake()},
                [self.binding, self.binding],
            )

    def test_refuses_incomplete_registry_scopes(self):
        broken = registry()
        broken["tools"]["tool.browseract"]["invocations"]["browser.page.inspect"]["required_scopes"] = "browser.page.read"
        with self.assertRaises(AdapterContractError):
            build_adapter_handlers(broken, {"browseract": BrowserActFake()}, [self.binding])


if __name__ == "__main__":
    unittest.main()
