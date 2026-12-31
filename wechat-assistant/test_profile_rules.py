from contextlib import closing
import tempfile
import time
import unittest
from pathlib import Path

import dialogue_profiles as profiles
from wechat_todo_v3 import effective_classification, to_phone_snapshot, validate_command, version_of


def generator(**_):
    return [
        {"action": "回应", "bubbles": ["好，我记下了"]},
        {"action": "推进", "bubbles": ["我先看一下", "再给你安排"]},
        {"action": "确认", "bubbles": ["这个方向可以"]},
    ]


class ProfileRulesTests(unittest.TestCase):
    def test_profile_policy_accepts_one_field_and_requires_exact_contact(self):
        now = int(time.time())
        contact = "a" * 32
        snapshot = {
            "contract": "wechat-todo/v3", "completeness": "complete", "isCurrent": True,
            "actionScope": "row-v1", "countsComplete": True, "sourceAtMs": now * 1000,
            "expiresAtMs": (now + 4500) * 1000, "enabledActions": ["profile"],
            "items": [{"rowKey": "primary:P1", "itemVersion": "iv1", "accountRole": "primary",
                       "contactKey": contact, "bindingComplete": True, "profile": {"version": 0},
                       "state": "open", "enabledActions": ["profile"], "messages": [{"direction": "in"}]}],
        }
        base = {"operationId": "policy", "action": "profile", "confirmed": True,
                "createdAtMs": now * 1000, "rowKey": "primary:P1", "itemVersion": "iv1",
                "accountRole": "primary", "profileVersion": 0, "contactKey": contact}
        self.assertTrue(validate_command({**base, "classification": "promote"}, snapshot, now=now)["ok"])
        self.assertTrue(validate_command({**base, "similarPolicy": "important"}, snapshot, now=now)["ok"])
        self.assertEqual(validate_command({**base, "classification": "normal", "contactKey": "b" * 32}, snapshot, now=now)["reason"],
                         "contact_binding_changed")

    def test_memory_clear_pause_reset_and_account_policy_recovery(self):
        with tempfile.TemporaryDirectory() as folder:
            with closing(profiles.connect(Path(folder) / "profiles.sqlite")) as db:
                first, second = version_of("acct", "peer1"), version_of("acct", "peer2")
                profiles.store(db, first, "g", {"style": "学习风格", "memory": ["旧记忆"],
                              "sampleCount": 3, "incomingCount": 3}, {}, 1)
                profiles.store(db, second, "g", {"style": "另一风格", "memory": [],
                              "sampleCount": 1, "incomingCount": 1}, {}, 1)
                db.commit()
                p = profiles.edit_profile(db, first, {"profileVersion": 1, "memory": ["手动记忆"],
                                                      "memoryPaused": True})
                self.assertEqual(p["memory"], ["手动记忆"])
                self.assertTrue(p["memoryPaused"])
                p = profiles.edit_profile(db, first, {"profileVersion": 2, "memoryCleared": True})
                self.assertEqual(p["memory"], [])
                self.assertTrue(p["memoryCleared"])
                p = profiles.edit_profile(db, first, {"profileVersion": 3, "memoryCleared": False,
                                                      "resetStyle": True})
                self.assertEqual(p["memory"], [])
                self.assertEqual(p["style"], "")
                self.assertIsInstance(p["updatedAtMs"], int)
                self.assertIn("user_edit", p["memorySources"])
                p = profiles.edit_profile(db, first, {"profileVersion": 4, "similarPolicy": "promote",
                                                      "itemVersion": "iv1"}, account="acct", target="peer1")
                other = profiles.load_profile(db, second, item_version="iv2", account="acct")
                self.assertEqual(other["classification"], "promote")
                profiles.edit_profile(db, first, {"profileVersion": 5, "similarPolicy": "auto",
                                                  "itemVersion": "iv1"}, account="acct", target="peer1")
                recovered = profiles.load_profile(db, second, item_version="iv2", account="acct")
                self.assertEqual(recovered["classification"], "auto")

    def test_item_priority_and_auto_suggestion_are_classification_bound(self):
        now = int(time.time())
        common = {"display_id": "P1", "row_key": "primary:P1", "account_role": "primary",
                  "display_name": "anonymous", "topic": "", "state": "open", "item_version": "iv1",
                  "waiting_since": now, "waiting_seconds": 1, "_bound": True, "context": [],
                  "messages": [{"kind": "text", "local_id": 1,
                                "text": "年终盛典活动价格低至299，私信发福利",
                                "direction": "in", "at": now}],
                  "profile": {"version": 0, "classification": "important", "memory": []}}
        important = to_phone_snapshot({"completeness": "complete", "counts_complete": True,
            "is_current": True, "source_at": now, "scan_at_min": now, "counts": {"total": 1},
            "items": [common]}, accounts=[{"accountRole": "primary", "displayName": "A"},
                                         {"accountRole": "secondary", "displayName": "B"}],
            generator=generator, now=now)
        self.assertEqual(important["items"][0]["classification"], "important")
        self.assertEqual(important["items"][0]["priority"]["code"], 4)
        self.assertFalse(important["items"][0]["promotion"])
        self.assertIsInstance(important["items"][0]["suggestionGeneratedAtMs"], int)
        self.assertTrue(important["items"][0]["suggestionUsesMemory"])
        auto = dict(common, profile={"version": 0, "classification": "auto", "memory": []})
        projected = to_phone_snapshot({"completeness": "complete", "counts_complete": True,
            "is_current": True, "source_at": now, "scan_at_min": now, "counts": {"total": 1},
            "items": [auto]}, accounts=[{"accountRole": "primary", "displayName": "A"},
                                         {"accountRole": "secondary", "displayName": "B"}],
            generator=generator, now=now)
        self.assertEqual(projected["items"][0]["classification"], "auto")
        self.assertEqual(effective_classification(projected["items"][0], projected["items"][0]["messages"]), "promote")
        self.assertTrue(projected["items"][0]["promotion"])
        self.assertEqual(projected["items"][0]["priority"]["code"], 3)
        self.assertNotIn("suggestionGeneratedAtMs", projected["items"][0])


if __name__ == "__main__":
    unittest.main()