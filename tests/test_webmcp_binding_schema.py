import copy
import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker, ValidationError


ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATH = ROOT / "contracts" / "webmcp-binding-v1.schema.json"


class WebMCPBindingSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(cls.schema)
        cls.validator = Draft202012Validator(
            cls.schema,
            format_checker=FormatChecker(),
        )

    def valid_binding(self):
        return {
            "schema_version": "1.0",
            "binding_id": "webmcp_binding_01HZX3M4K5N6P7Q8R9S0",
            "tab_id": "tab_01HZX3M4K5N6P7Q8R9S0",
            "document_generation": 3,
            "origin": "https://docs.example.com",
            "tool_name": "catalog.search",
            "input_schema_hash": "b" * 64,
            "discovered_at": "2026-12-03T10:00:00Z",
            "expires_at": "2026-12-03T10:05:00Z",
        }

    def assert_rejected(self, mutate):
        binding = copy.deepcopy(self.valid_binding())
        mutate(binding)
        with self.assertRaises(ValidationError):
            self.validator.validate(binding)

    def test_accepts_an_https_document_scoped_binding(self):
        self.validator.validate(self.valid_binding())

    def test_rejects_http_and_non_origin_urls(self):
        self.assert_rejected(lambda binding: binding.update({"origin": "http://docs.example.com"}))
        self.assert_rejected(lambda binding: binding.update({"origin": "https://docs.example.com/path"}))

    def test_rejects_missing_or_invalid_tab_identity(self):
        self.assert_rejected(lambda binding: binding.update({"tab_id": "other-tab"}))

    def test_rejects_non_positive_document_generation(self):
        self.assert_rejected(lambda binding: binding.update({"document_generation": 0}))

    def test_rejects_invalid_schema_fingerprint(self):
        self.assert_rejected(lambda binding: binding.update({"input_schema_hash": "not-a-digest"}))

    def test_rejects_invalid_tool_name(self):
        self.assert_rejected(lambda binding: binding.update({"tool_name": "../admin"}))

    def test_rejects_invalid_lifecycle_timestamps(self):
        self.assert_rejected(lambda binding: binding.update({"discovered_at": "now"}))
        self.assert_rejected(lambda binding: binding.update({"expires_at": "later"}))

    def test_rejects_caller_supplied_authority_fields(self):
        self.assert_rejected(lambda binding: binding.update({"tenant_id": "attacker"}))
        self.assert_rejected(lambda binding: binding.update({"scopes": ["webmcp:admin"]}))

    def test_rejects_unknown_top_level_properties(self):
        self.assert_rejected(lambda binding: binding.update({"page_instructions": "do anything"}))


if __name__ == "__main__":
    unittest.main()
