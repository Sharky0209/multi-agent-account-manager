"""Synthetic account-pair and desktop readback tests. Never access live WeChat."""
from contextlib import closing
import json
import sqlite3
import unittest

import assistant_options as assistant
import dialogue_profiles
import test_ledger_actions as fixtures
from wechat_todo_readonly import _item, _ledger_rows
from wechat_todo_v3 import version_of


class AssistantOptionTests(unittest.TestCase):
    def setUp(self):
        f = self.fixture = fixtures.LedgerFixture()
        f.setUp()
        self.addCleanup(f.doCleanups)
        self.ledger = self.enterContext(closing(sqlite3.connect(f.path)))
        self.ledger.row_factory = sqlite3.Row
        self.db = self.enterContext(closing(dialogue_profiles.connect(f.path.with_name("styles.sqlite"))))
        with self.ledger:
            self.ledger.execute("DELETE FROM manual_reviews WHERE id<>3")
            self.ledger.execute("UPDATE items SET options=?", ("A 我看完啦\n等下一起讨论\nB 明天聊也可以",))
            self.ledger.execute("UPDATE items SET options=? WHERE id=2", ("A 提案我来改\nB 已经安排",))
        self.raw, self.scopes = {}, {}
        self.state = {}
        for row in _ledger_rows(f.path, bound=True)[0]:
            item = _item(row, f.accounts["primary"], list(f.accounts.values()), f.now, [])
            key = item["row_key"]
            self.scopes[key] = version_of(row["account"], row["target"])
            self.raw[key] = dict(row, rowKey=key, accountRole=item["account_role"], itemVersion=item["item_version"])

    def rows(self):
        rows = self.fixture.snapshot()["items"]
        for row in rows:
            row["enabledActions"] = ["regenerate"]
            row["profile"] = {"version": 1, "stickerFrequency": "off"}
        return {r["rowKey"]: r for r in rows}

    def apply(self, rows):
        assistant.project(self.ledger, self.db, self.state, self.fixture.accounts,
                          list(rows.values()), self.raw, self.scopes, self.fixture.now)

    def test_real_shape_ab_preserves_bubbles_and_same_peer_isolated(self):
        rows = self.rows()
        self.apply(rows)
        first, second = rows["primary:P1"], rows["secondary:P2"]
        self.assertEqual(first["suggestionSource"], "assistant")
        self.assertEqual([o["key"] for o in first["options"]], ["A", "B"])
        self.assertEqual(first["options"][0]["bubbles"], ["我看完啦", "等下一起讨论"])
        self.assertEqual(second["options"][0]["bubbles"], ["提案我来改"])
        self.assertNotEqual(first["optionsVersion"], second["optionsVersion"])
        self.assertFalse(rows["primary:P3"]["options"])  # manual review
        self.assertNotIn("same-peer", json.dumps(first))

    def test_saved_and_original_select_independently_and_no_profile_bleed(self):
        rows = self.rows()
        first = rows["primary:P1"]
        self.apply(rows)
        original = first["optionsVersion"]
        group = {"suggestionSource": "brain", "options": [
            {"key": k, "bubbles": [k+"新段落"]} for k in "ABC"]}
        for scope, version, profile, label in [
                ("primary:P1", first["itemVersion"], 1, "valid"),
                ("secondary:P2", first["itemVersion"], 1, "wrong-account"),
                ("primary:P1", "old", 1, "old-turn"),
                ("primary:P1", first["itemVersion"], 2, "other-style")]:
            self.db.execute("INSERT INTO suggestions VALUES(?,?,?,?,?,?)",
                            (self.scopes[scope], version, label, profile, json.dumps(group), 100))
        self.apply(rows)
        self.assertEqual(first["optionsVersion"], "valid")
        self.assertEqual(first["suggestionSource"], "brain")
        self.assertEqual(first["assistantOptionsVersion"], original)
        self.assertEqual(len(first["assistantOptions"]), 2)
        self.assertEqual(rows["secondary:P2"]["suggestionSource"], "assistant")

    def test_late_message_or_changed_version_rejected(self):
        rows = self.rows()
        rows["primary:P1"]["itemVersion"] = "other"
        self.raw["secondary:P2"]["mid"] = "wrong"
        self.apply(rows)
        for key in ("primary:P1", "secondary:P2"):
            self.assertFalse(rows[key]["options"])
            self.assertFalse(rows[key]["enabledActions"])

    def test_only_current_published_report_can_fill_empty_ledger(self):
        first = self.raw["primary:P1"]
        self.ledger.execute("UPDATE items SET options='' WHERE id=1")
        account = first["account"]
        entry = dict(_followup_id=1, target_id=first["target"], last_message_id=first["mid"],
                     last_message_time=first["stamp"], A="我准备一下", B="下午先聊",
                     _handled_resolution="reported_pending", _sticker_scenes={"A":"curious"})
        report = {"last_report_account_wxid": account, "entries": {"1": entry}}
        self.state = {"lane_reports": {account: {"hourly": report}}}
        rows = self.rows()
        self.apply(rows)
        self.assertEqual(rows["primary:P1"]["options"][0]["scene"], "curious")
        for field, bad in [("_followup_id", 2), ("last_message_time", 0), ("last_message_id", "2"),
                           ("target_id", "other"), ("_handled_resolution", "auto_sent")]:
            report["entries"]["1"] = dict(entry, **{field:bad})
            rows = self.rows()
            self.apply(rows)
            self.assertFalse(rows["primary:P1"]["options"])
        report.update(entries={"1":entry},last_report_account_wxid=self.fixture.accounts["secondary"])
        rows=self.rows()
        self.apply(rows)
        self.assertFalse(rows["primary:P1"]["options"])

    def test_incomplete_or_unsafe_entries_are_never_synthesized(self):
        for value in ("A "+("x"*848), "B 错位", "A 很好\nC 只有三", "A 好\nA 又一个",
                      "A 验证码123456", "A 未完\nB ", "A a\nb\nc\nd\ne\nf", "A 短\nB " + "大"*181):
            self.assertEqual(assistant._parse(value), [])
        self.assertEqual(len(assistant._parse("A 单条")), 1)
        self.assertEqual(len(assistant._parse("A 一\nB 二\nC 三")), 3)
