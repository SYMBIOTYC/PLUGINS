import copy
import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker, ValidationError


ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATH = ROOT / "contracts" / "browseract-operation-v1.schema.json"


class BrowserActOperationSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(cls.schema)
        cls.validator = Draft202012Validator(
            cls.schema,
            format_checker=FormatChecker(),
        )

    def valid_operation(self):
        return {
            "schema_version": "1.0",
            "request_id": "8f8b3a0e-9d61-4ef0-9c8e-8f8b3a0e9d61",
            "session_id": "browser_session_01HZX3M4K5N6P7Q8R9S0",
            "operation_id": "browser.page.inspect",
            "idempotency_key": "browser:inspect:000000000001",
            "input": {"selector": "main", "max_chars": 4000},
        }

    def assert_rejected(self, mutate):
        operation = copy.deepcopy(self.valid_operation())
        mutate(operation)
        with self.assertRaises(ValidationError):
            self.validator.validate(operation)

    def test_accepts_a_read_only_browser_inspection_operation(self):
        self.validator.validate(self.valid_operation())

    def test_accepts_an_opaque_approval_reference(self):
        operation = self.valid_operation()
        operation["approval_id"] = "approval_01HZX3M4K5N6P7Q8R9S0"
        self.validator.validate(operation)

    def test_rejects_caller_supplied_identity_and_scopes(self):
        self.assert_rejected(lambda operation: operation.update({"tenant_id": "attacker"}))
        self.assert_rejected(lambda operation: operation.update({"scopes": ["browser:admin"]}))

    def test_rejects_credentials_and_browser_storage_exports(self):
        self.assert_rejected(lambda operation: operation.update({"cookies": ["secret"]}))
        self.assert_rejected(lambda operation: operation.update({"authorization": "Bearer secret"}))

    def test_rejects_shell_and_arbitrary_javascript_execution_fields(self):
        self.assert_rejected(lambda operation: operation.update({"shell": "id"}))
        self.assert_rejected(lambda operation: operation.update({"javascript": "fetch('/secret')"}))

    def test_rejects_unregistered_operation_namespaces(self):
        self.assert_rejected(lambda operation: operation.update({"operation_id": "browser.shell.exec"}))
        self.assert_rejected(lambda operation: operation.update({"operation_id": "webmcp.tool.invoke"}))

    def test_rejects_short_session_or_idempotency_handles(self):
        self.assert_rejected(lambda operation: operation.update({"session_id": "x"}))
        self.assert_rejected(lambda operation: operation.update({"idempotency_key": "short"}))

    def test_rejects_non_object_input(self):
        self.assert_rejected(lambda operation: operation.update({"input": "click"}))

    def test_rejects_unknown_top_level_properties(self):
        self.assert_rejected(lambda operation: operation.update({"debug": True}))


if __name__ == "__main__":
    unittest.main()
