"""Anonymous tests for the stage-1 read-only candidate. No real data."""
import sqlite3
import tempfile
import unittest
from pathlib import Path

from wechat_todo_readonly import (
    build_snapshot,
    failure_snapshot,
    read_ledger_snapshot,
)

OWNER = "acct-owner-fixture"
SECOND = "acct-second-fixture"
SOURCE = 1_800_000_000
READ = SOURCE + 600
STALE = 4500


def row(**kw):
    base = dict(id=12, account=OWNER, status="open", priority=1,
                first_at=SOURCE - 3600, wake=0,
                name="示例联系人", target="不应出现", topic="示例事项",
                options="不应出现")
    base.update(kw)
    return base


def snap(rows, **kw):
    args = dict(owner_account=OWNER, allowed_accounts=[OWNER, SECOND],
                source_at=SOURCE, coverage_complete=True,
                stale_after_seconds=STALE, read_at=READ)
    args.update(kw)
    return build_snapshot(rows, **args)


class BuildSnapshotTests(unittest.TestCase):
    def test_complete_minimal_and_stripped(self):
        s = snap([row(), row(id=13, account=SECOND, priority=0,
                             first_at=SOURCE - 7200)])
        self.assertEqual(s["completeness"], "complete")
        self.assertTrue(s["is_current"])
        self.assertEqual(s["counts"]["total"], 2)
        self.assertEqual(s["counts"]["by_role"],
                         {"primary": 1, "secondary": 1})
        text = repr(s)
        for leaked in ("不应出现", OWNER, SECOND):
            self.assertNotIn(leaked, text)
        self.assertEqual(s["items"][0]["display_name"], "示例联系人")
        self.assertEqual(s["items"][0]["topic"], "示例事项")
        self.assertEqual(s["items"][0]["display_id"], "P13")  # 紧急 first
        self.assertEqual(s["items"][0]["waiting_seconds"], 7200)
        self.assertEqual(s["source_at"], SOURCE)
        self.assertEqual(s["last_successful_read_at"], READ)

    def test_complete_empty_is_trustworthy_zero(self):
        s = snap([])
        self.assertEqual(s["completeness"], "complete")
        self.assertEqual(s["counts"]["total"], 0)

    def test_incomplete_coverage_empty_is_not_zero_claim(self):
        s = snap([], coverage_complete=False)
        self.assertEqual(s["completeness"], "partial")
        self.assertFalse(s["counts_complete"])
        self.assertFalse(s["is_current"])

    def test_unknown_source_time_is_partial(self):
        s = snap([row()], source_at=None)
        self.assertEqual(s["completeness"], "partial")
        self.assertIsNone(s["items"][0]["waiting_seconds"])

    def test_stale_keeps_counts_but_not_current(self):
        s = snap([row()], read_at=SOURCE + STALE + 1)
        self.assertEqual(s["completeness"], "stale")
        self.assertTrue(s["counts_complete"])
        self.assertFalse(s["is_current"])
        self.assertEqual(s["counts"]["total"], 1)

    def test_deferred_state_and_wake(self):
        s = snap([row(wake=SOURCE + 1800)])
        self.assertEqual(s["items"][0]["state"], "deferred")
        self.assertEqual(s["items"][0]["wake_at"], SOURCE + 1800)
        self.assertEqual(s["counts"]["by_state"], {"deferred": 1})

    def test_same_p_across_roles_not_merged_but_partial(self):
        s = snap([row(id=12), row(id=12, account=SECOND)])
        self.assertEqual(s["counts"]["total"], 2)
        self.assertEqual({i["row_key"] for i in s["items"]},
                         {"primary:P12", "secondary:P12"})
        self.assertEqual(s["completeness"], "partial")
        self.assertIn("duplicate_display_id_across_roles", s["issues"])

    def test_unknown_account_and_priority_are_partial(self):
        s = snap([row(account="acct-third-fixture", priority=None)])
        self.assertEqual(s["items"][0]["account_role"], "unknown")
        self.assertIsNone(s["items"][0]["priority"])
        self.assertEqual(s["completeness"], "partial")

    def test_roster_over_two_never_guesses_secondary(self):
        s = snap([row(account=SECOND)],
                 allowed_accounts=[OWNER, SECOND, "acct-third-fixture"])
        self.assertEqual(s["items"][0]["account_role"], "unknown")

    def test_new_message_changes_identity_and_version(self):
        old = snap([row(id=12)])["items"][0]
        new = snap([row(id=14, first_at=SOURCE - 60)])["items"][0]
        self.assertNotEqual(old["row_key"], new["row_key"])
        self.assertNotEqual(old["item_version"], new["item_version"])

    def test_priority_four_is_closing_label(self):
        s = snap([row(priority=4)])
        self.assertEqual(s["items"][0]["priority"],
                         {"code": 4, "label": "收尾"})
        self.assertEqual(s["completeness"], "complete")

    def test_private_topic_and_name_are_masked(self):
        s = snap([row(name="wxid_secret", topic="验证码 123456")])
        self.assertEqual(s["items"][0]["display_name"], "微信联系人")
        self.assertTrue(s["items"][0]["topic_masked"])
        self.assertNotIn("123456", repr(s))

    def test_failure_counts_are_null_not_zero(self):
        s = failure_snapshot(read_attempt_at=READ,
                             last_successful_read_at=SOURCE,
                             last_source_at=SOURCE - 60)
        self.assertEqual(s["completeness"], "read_failed")
        self.assertIsNone(s["counts"])
        self.assertEqual(s["last_successful_read_at"], SOURCE)


class LedgerReaderTests(unittest.TestCase):
    def make_ledger(self, tmp, with_details=True):
        path = Path(tmp) / "followup.sqlite"
        db = sqlite3.connect(path)
        db.execute("""CREATE TABLE items(
            id INTEGER PRIMARY KEY, account TEXT, target TEXT, mid TEXT,
            stamp INTEGER, name TEXT, status TEXT, wake INTEGER,
            seen INTEGER, options TEXT)""")
        db.execute("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?)",
                   (12, OWNER, "tgt", "mid", SOURCE - 3600, "示例联系人",
                    "open", 0, SOURCE, "不应出现"))
        db.execute("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?)",
                   (13, SECOND, "tgt2", "mid2", SOURCE - 7200, "示例联系人二",
                    "new", SOURCE + 1800, SOURCE, ""))
        db.execute("INSERT INTO items VALUES (?,?,?,?,?,?,?,?,?,?)",
                   (9, OWNER, "tgt3", "mid3", SOURCE - 9000, "不应出现",
                    "dismissed", 0, SOURCE, ""))
        if with_details:
            db.execute("""CREATE TABLE item_details(
                id INTEGER PRIMARY KEY, priority INTEGER, topic TEXT,
                first_at INTEGER, opened INTEGER, closed INTEGER,
                outcome TEXT, override INTEGER, changed INTEGER)""")
            db.execute("INSERT INTO item_details VALUES (12,1,'示例事项',?,?,0,'',NULL,0)",
                       (SOURCE - 3600, SOURCE - 3600))
            db.execute("INSERT INTO item_details VALUES (13,0,'示例事项二',?,?,0,'',NULL,0)",
                       (SOURCE - 7200, SOURCE - 7200))
        db.commit()
        db.close()
        return path

    def read(self, path, **kw):
        args = dict(owner_account=OWNER, allowed_accounts=[OWNER, SECOND],
                    source_at=SOURCE, coverage_complete=True,
                    stale_after_seconds=STALE, read_at=READ)
        args.update(kw)
        return read_ledger_snapshot(path, **args)

    def test_reads_only_open_minimal_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = self.read(self.make_ledger(tmp))
        self.assertEqual(s["completeness"], "complete")
        self.assertEqual(s["counts"]["total"], 2)
        self.assertNotIn("不应出现", repr(s))
        states = {i["display_id"]: i["state"] for i in s["items"]}
        self.assertEqual(states, {"P12": "open", "P13": "deferred"})

    def test_missing_ledger_is_read_failed_not_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = self.read(Path(tmp) / "followup.sqlite")
        self.assertEqual(s["completeness"], "read_failed")
        self.assertIsNone(s["counts"])

    def test_missing_details_table_is_partial(self):
        with tempfile.TemporaryDirectory() as tmp:
            s = self.read(self.make_ledger(tmp, with_details=False))
        self.assertEqual(s["completeness"], "partial")
        self.assertIn("item_details_missing", s["issues"])
        self.assertEqual(s["counts"]["total"], 2)

    def test_reader_does_not_modify_ledger(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = self.make_ledger(tmp)
            before = path.read_bytes()
            self.read(path)
            self.assertEqual(path.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
