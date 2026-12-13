import copy
import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator, FormatChecker, ValidationError


ROOT = Path(__file__).resolve().parents[1]
SCHEMA_PATH = ROOT / "contracts" / "remoteview-command-v1.schema.json"


class RemoteViewCommandSchemaTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
        Draft202012Validator.check_schema(cls.schema)
        cls.validator = Draft202012Validator(
            cls.schema,
            format_checker=FormatChecker(),
        )

    def valid_command(self):
        return {
            "schema_version": "1.0",
            "command_id": "8f8b3a0e-9d61-4ef0-9c8e-8f8b3a0e9d61",
            "device_id": "device_01HZX3M4K5N6P7Q8R9S0",
            "operation_id": "remoteview.device.status",
            "lease_id": "lease_01HZX3M4K5N6P7Q8R9S0",
            "sequence": 1,
            "idempotency_key": "remoteview:device-status:00000001",
            "request_hash": "a" * 64,
            "issued_at": "2026-12-03T10:00:00Z",
            "expires_at": "2026-12-03T10:01:00Z",
            "input": {"detail": "summary"},
            "signature": "base64url-signature-material-at-least-32-chars",
        }

    def assert_rejected(self, mutate):
        command = copy.deepcopy(self.valid_command())
        mutate(command)
        with self.assertRaises(ValidationError):
            self.validator.validate(command)

    def test_accepts_a_well_formed_signed_command_envelope(self):
        self.validator.validate(self.valid_command())

    def test_rejects_caller_supplied_tenant_or_actor_identity(self):
        self.assert_rejected(lambda command: command.update({"tenant_id": "attacker"}))
        self.assert_rejected(lambda command: command.update({"actor_id": "attacker"}))

    def test_rejects_caller_supplied_scopes_or_approval_claims(self):
        self.assert_rejected(lambda command: command.update({"scopes": ["device:admin"]}))
        self.assert_rejected(lambda command: command.update({"approval": {"approved": True}}))

    def test_rejects_shell_or_arbitrary_endpoint_fields(self):
        self.assert_rejected(lambda command: command.update({"shell": "rm -rf /"}))
        self.assert_rejected(lambda command: command.update({"endpoint_url": "https://evil.invalid"}))

    def test_rejects_non_opaque_or_short_identifiers(self):
        self.assert_rejected(lambda command: command.update({"lease_id": "x"}))
        self.assert_rejected(lambda command: command.update({"idempotency_key": "short"}))

    def test_rejects_invalid_request_digest(self):
        self.assert_rejected(lambda command: command.update({"request_hash": "not-a-digest"}))

    def test_rejects_non_positive_sequence(self):
        self.assert_rejected(lambda command: command.update({"sequence": 0}))
        self.assert_rejected(lambda command: command.update({"sequence": -1}))

    def test_rejects_invalid_timestamps(self):
        self.assert_rejected(lambda command: command.update({"issued_at": "yesterday"}))
        self.assert_rejected(lambda command: command.update({"expires_at": "not-a-time"}))

    def test_rejects_unknown_operation_namespace(self):
        self.assert_rejected(lambda command: command.update({"operation_id": "shell.execute"}))

    def test_rejects_missing_signature(self):
        self.assert_rejected(lambda command: command.pop("signature"))

    def test_rejects_unknown_top_level_properties(self):
        self.assert_rejected(lambda command: command.update({"debug": True}))


if __name__ == "__main__":
    unittest.main()
