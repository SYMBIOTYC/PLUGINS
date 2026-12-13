import copy
import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker, ValidationError


ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATH = ROOT / "contracts" / "webmcp-invocation-v1.schema.json"


class WebMCPInvocationSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(cls.schema)
        cls.validator = Draft202012Validator(
            cls.schema,
            format_checker=FormatChecker(),
        )

    def valid_invocation(self):
        return {
            "schema_version": "1.0",
            "request_id": "8f8b3a0e-9d61-4ef0-9c8e-8f8b3a0e9d61",
            "binding_id": "webmcp_binding_01HZX3M4K5N6P7Q8R9S0",
            "tool_name": "catalog.search",
            "idempotency_key": "webmcp:catalog-search:000001",
            "input": {"query": "public documentation"},
        }

    def assert_rejected(self, mutate):
        invocation = copy.deepcopy(self.valid_invocation())
        mutate(invocation)
        with self.assertRaises(ValidationError):
            self.validator.validate(invocation)

    def test_accepts_a_page_scoped_tool_invocation(self):
        self.validator.validate(self.valid_invocation())

    def test_accepts_an_opaque_approval_reference(self):
        invocation = self.valid_invocation()
        invocation["approval_id"] = "approval_01HZX3M4K5N6P7Q8R9S0"
        self.validator.validate(invocation)

    def test_rejects_caller_supplied_origin_or_tab_binding(self):
        self.assert_rejected(lambda invocation: invocation.update({"origin": "https://attacker.invalid"}))
        self.assert_rejected(lambda invocation: invocation.update({"tab_id": "tab-attacker"}))

    def test_rejects_caller_supplied_identity_or_scopes(self):
        self.assert_rejected(lambda invocation: invocation.update({"tenant_id": "attacker"}))
        self.assert_rejected(lambda invocation: invocation.update({"scopes": ["webmcp:admin"]}))

    def test_rejects_caller_supplied_handler_url_or_arbitrary_code(self):
        self.assert_rejected(lambda invocation: invocation.update({"handler_url": "https://evil.invalid"}))
        self.assert_rejected(lambda invocation: invocation.update({"javascript": "alert(1)"}))

    def test_rejects_invalid_tool_name(self):
        self.assert_rejected(lambda invocation: invocation.update({"tool_name": "../execute"}))

    def test_rejects_short_binding_or_idempotency_handles(self):
        self.assert_rejected(lambda invocation: invocation.update({"binding_id": "x"}))
        self.assert_rejected(lambda invocation: invocation.update({"idempotency_key": "short"}))

    def test_rejects_non_object_input(self):
        self.assert_rejected(lambda invocation: invocation.update({"input": []}))

    def test_rejects_unknown_top_level_properties(self):
        self.assert_rejected(lambda invocation: invocation.update({"debug": True}))


if __name__ == "__main__":
    unittest.main()
