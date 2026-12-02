import json
import unittest
from pathlib import Path

from jsonschema import Draft202012Validator


ROOT = Path(__file__).resolve().parents[1]
SCHEMA = json.loads((ROOT / "contracts" / "tool-registry-v1.schema.json").read_text(encoding="utf-8"))
REGISTRY = json.loads((ROOT / "registry" / "remoteview-browseract-webmcp-v1.json").read_text(encoding="utf-8"))


class RemoteViewBrowserActWebMCPRegistryTests(unittest.TestCase):
    def test_registry_matches_v1_schema(self):
        Draft202012Validator.check_schema(SCHEMA)
        Draft202012Validator(SCHEMA).validate(REGISTRY)

    def test_every_new_tool_and_invocation_is_non_callable_contract_only(self):
        self.assertTrue(REGISTRY["tools"])
        for tool in REGISTRY["tools"].values():
            self.assertEqual(tool["status"], "contract_only")
            self.assertTrue(tool["invocations"])
            for invocation in tool["invocations"].values():
                self.assertEqual(invocation["status"], "contract_only")

    def test_nvidia_is_optional_compute_not_a_browser_or_device_adapter(self):
        nvidia = REGISTRY["tools"]["tool.nvidia.vision"]
        self.assertEqual(set(nvidia["invocations"]), {"nvidia.vision.detect"})
        self.assertEqual(nvidia["invocations"]["nvidia.vision.detect"]["side_effect"], "compute")


if __name__ == "__main__":
    unittest.main()
