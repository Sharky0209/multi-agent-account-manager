import unittest
from wechat_todo_v3 import version_of

from wechat_todo_v3_producer import CommandGate, compose_snapshot, learn_manual_reply


def generator(**kwargs):
    return [
        {"bubbles": ["收到，我先记下"], "action": "回应"},
        {"bubbles": ["我今晚先看一下"], "action": "推进"},
        {"bubbles": ["这个方向可以，下一步很清楚"], "action": "确认"},
    ]


class ProducerTests(unittest.TestCase):
    def snap(self):
        return {
            "contract": "wechat-todo-readonly/v2", "completeness": "complete",
            "counts_complete": True, "is_current": True, "source_at": 1800000000, "last_successful_read_at": 1800000000,
            "counts": {"total": 1}, "items": [{"row_key": "primary:P1",
            "display_id": "P1", "account_role": "primary", "item_version": "v1",
            "display_name": "Example", "topic": "Topic", "state": "open", "ledger_status": "open", "priority": 1, "waiting_since": 1800000000}], "issues": []
        }

    def test_mismatched_conversation_never_exposes_messages(self):
        out = compose_snapshot(
            self.snap(),
            accounts=[{"accountRole": "primary", "account": "wx-primary", "displayName": "Example"},
                      {"accountRole": "secondary", "account": "wx-secondary", "displayName": "Other"}],
            anchors={"primary:P1": {"account": "wx-primary", "target": "contact-1", "id": "1", "mid": "1", "stamp": 1800000000}},
            conversation_for=lambda _: {"rowKey": "primary:P1", "itemVersion": "old", "accountRole": "primary",
                                        "messages": [{"create_time": 1800000000, "content": "secret"}]},
            generator=generator, now=1800004000,
        )
        self.assertEqual(out["items"][0]["messages"], [])
        self.assertEqual(out["items"][0]["options"], [])
        self.assertIn("conversation_binding_mismatch", out["issues"])

    def test_matching_conversation_exposes_only_current_round(self):
        anchor = {"account": "wx-primary", "target": "contact-1", "id": "1", "mid": "1", "stamp": 1800000000}
        out = compose_snapshot(
            self.snap(), anchors={"primary:P1": anchor},
            accounts=[{"accountRole": "primary", "account": "wx-primary", "displayName": "Example"},
                      {"accountRole": "secondary", "account": "wx-secondary", "displayName": "Other"}],
            conversation_for=lambda _: {"rowKey": "primary:P1", "itemVersion": "v1", "accountRole": "primary", "account": "wx-primary", "target": "contact-1", "mid": "1", "stamp": 1800000000,
                                        "messages": [{"create_time": 1800000000, "is_self": False,
                                                      "account": "wx-primary", "target": "contact-1", "local_id": "1",
                                                      "type": "text", "content": "Are you there?"}]},
            profile_for=lambda _: {"scope": version_of(anchor["account"], anchor["target"]),
                                   "style": "简短", "memory": ["我喜欢简短的回答"], "version": 2},
            generator=generator, now=1800004000,
        )
        self.assertEqual(out["completeness"], "complete")
        self.assertEqual(len(out["items"][0]["messages"]), 1)
        self.assertEqual(len(out["items"][0]["options"]), 3)
        self.assertEqual(out["items"][0]["profile"]["version"], 2)
        self.assertTrue(out["items"][0]["bindingComplete"])
        self.assertNotIn("contact-1", repr(out))
        self.assertNotIn("wx-primary", repr(out))

    def test_command_gate_defaults_fail_closed(self):
        snap = {"items": [{"rowKey": "primary:P1", "itemVersion": "v1", "accountRole": "primary"}]}
        gate = CommandGate()
        command = {"operationId": "op", "rowKey": "primary:P1", "itemVersion": "v1",
                   "accountRole": "primary", "action": "ignore"}
        self.assertEqual(gate.apply(command, snap)["receipt"]["status"], "unavailable")
        self.assertEqual(gate.apply(command, snap)["receipt"]["reason"], "executor_not_configured")

    def test_learning_only_manual_and_versioned(self):
        with self.assertRaises(ValueError):
            learn_manual_reply({}, actual_text="x", source="auto")
        profile = learn_manual_reply({}, actual_text="my edited sentence", source="manual_custom", confirmed=True, now=1800000000)
        self.assertEqual(profile["version"], 1)
        self.assertEqual(profile["updatedAtMs"], 1800000000000)


if __name__ == "__main__":
    unittest.main()
