"""Synthetic follow-up rows only. No production paths or external senders."""
import sqlite3
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

from ledger_actions import ACTIONS, FIXTURE_ID, LedgerActions
from wechat_todo_readonly import _ledger_rows, build_snapshot
from wechat_todo_v3_producer import CommandGate, compose_snapshot


class LedgerFixture(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "demo.sqlite"
        self.log = Path(tmp.name) / "operations.sqlite"
        self.now = int(time.time())
        self.accounts = {"primary": "account-one", "secondary": "account-two"}
        self.heads = {}
        with closing(sqlite3.connect(self.path)) as db, db:
            db.executescript(f"""
                PRAGMA application_id={FIXTURE_ID};
                CREATE TABLE items(id INTEGER PRIMARY KEY, account TEXT, target TEXT, mid TEXT,
                   stamp INTEGER, name TEXT, status TEXT, wake INTEGER DEFAULT 0, alarm INTEGER DEFAULT 7,
                   options TEXT DEFAULT 'initial');
                CREATE TABLE item_details(id INTEGER PRIMARY KEY, first_at INTEGER,
                   topic TEXT DEFAULT '示例', priority INTEGER DEFAULT 2, override INTEGER,
                   changed INTEGER DEFAULT 0, closed INTEGER DEFAULT 0, outcome TEXT DEFAULT '');
                CREATE TABLE preferred_contacts(account TEXT,target TEXT,PRIMARY KEY(account,target));
                CREATE TABLE manual_reviews(id INTEGER PRIMARY KEY,reason TEXT,observed INTEGER);
                CREATE TABLE actions(source TEXT PRIMARY KEY,response TEXT NOT NULL);
            """)
        self.add(1, "primary", "same-peer")
        self.add(2, "secondary", "same-peer")
        self.add(3, "primary", "other-peer")
        self.adapter = LedgerActions(self.path, accounts=self.accounts, enabled=True, read_head=self.head)

    def add(self, key, role, peer):
        account = self.accounts[role]
        now = self.now - 20
        self.heads[(account, peer)] = dict(account=account, target=peer, mid=str(key),
                                          stamp=now, pending=True, is_self=False)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("""INSERT INTO items(id,account,target,mid,stamp,name,status)
                          VALUES(?,?,?,?,?,'重名','open')""", (key, account, peer, str(key), now))
            db.execute("INSERT INTO item_details(id,first_at) VALUES(?,?)", (key, now))
            db.execute("INSERT INTO manual_reviews VALUES(?,'待复核',?)", (key, now))

    def head(self, role, account, target):
        self.assertEqual(account, self.accounts[role])
        return self.heads[(account, target)]

    def query(self, sql, args=()):
        with closing(sqlite3.connect(self.path)) as db, db:
            return db.execute(sql, args).fetchall()

    def snapshot(self):
        now = int(time.time())
        rows, details = _ledger_rows(self.path, bound=True)
        self.assertTrue(details)
        base = build_snapshot(rows, owner_account=self.accounts["primary"],
                              allowed_accounts=list(self.accounts.values()), source_at=now,
                              coverage_complete=True, stale_after_seconds=4500, read_at=now)
        roster = [dict(accountRole=r, account=a, displayName=a) for r, a in self.accounts.items()]
        anchors, conversations = {}, {}
        for item in base["items"]:
            k = item["row_key"]
            a = anchors[k] = next(row for row in rows if row["id"] == int(item["display_id"][1:]))
            msg = dict(account=a["account"], target=a["target"], local_id=a["mid"],
                       create_time=a["stamp"], is_self=False, content="示例消息")
            conversations[k] = dict(a, rowKey=k, accountRole=item["account_role"],
                                    itemVersion=item["item_version"], messages=[msg])
        snap = compose_snapshot(base, accounts=roster, anchors=anchors,
                                conversation_for=conversations.get, now=now)
        self.assertEqual(snap["completeness"], "complete")
        snap["enabledActions"] = sorted(ACTIONS)
        return snap

    def command(self, action, op, key="primary:P1", **extra):
        item = next(r for r in self.snapshot()["items"] if r["rowKey"] == key)
        return dict(action=action, operationId=op, accountRole=item["accountRole"], rowKey=key,
                    itemVersion=item["itemVersion"], confirmed=True, createdAtMs=int(time.time())*1000, **extra)

    def gate(self):
        return CommandGate(path=self.log, executor=self.adapter, verify=self.adapter.verify,
                           reload_snapshot=self.snapshot)

    def test_ignore_only_one_pending_row_and_readback_survives_reopen(self):
        cmd = self.command("ignore", "first")
        result = self.gate().apply(cmd)
        self.assertEqual(result["receipt"]["status"], "verified")
        self.assertEqual(self.query("SELECT id,status,alarm,options FROM items ORDER BY id"),
                         [(1, "dismissed", 0, ""), (2, "open", 7, "initial"), (3, "open", 7, "initial")])
        self.assertEqual(self.query("SELECT id FROM manual_reviews ORDER BY id"), [(2,), (3,)])
        self.assertEqual(self.query("SELECT outcome,closed>0 FROM item_details WHERE id=1"),
                         [("dismissed", 1)])
        self.assertTrue(self.adapter.verify(cmd))
        self.add(4, "primary", "same-peer")
        self.assertEqual(self.gate().apply(cmd), result)
        self.assertEqual(self.gate().lookup("first"), result["receipt"])
        self.assertEqual(self.query("SELECT status FROM items WHERE id=4"), [("open",)])
        self.assertEqual(self.gate().apply(dict(cmd, operationId="new"))["receipt"]["status"], "stale")
        self.assertEqual(self.query("SELECT count(*) FROM actions"), [(1,)])

    def test_defer_resume_and_old_version_does_not_revive(self):
        cmd = self.command("defer", "delay", minutes=30)
        self.assertEqual(self.gate().apply(cmd)["receipt"]["status"], "verified")
        wake, alarm = self.query("SELECT wake,alarm FROM items WHERE id=1")[0]
        self.assertTrue(self.now + 1800 <= wake <= int(time.time()) + 1800)
        self.assertEqual(alarm, 0)
        self.assertEqual(self.query("SELECT wake FROM items WHERE id=2"), [(0,)])
        resume = self.command("resume", "wake")
        self.assertEqual(self.gate().apply(resume)["receipt"]["status"], "verified")
        self.assertEqual(self.query("SELECT wake,status FROM items WHERE id=1"), [(0, "open")])
        self.assertFalse(self.adapter.verify(cmd))
        self.assertEqual(self.gate().apply(dict(cmd, operationId="stale"))["receipt"]["status"], "stale")
        fresh = self.command("ignore", "finish")
        self.assertNotEqual(fresh["itemVersion"], cmd["itemVersion"])
        self.assertEqual(self.gate().apply(fresh)["receipt"]["status"], "verified")

    def test_duplicate_across_connections_and_changed_operation(self):
        cmd = self.command("defer", "delay", minutes=3)
        snap = self.snapshot()
        with ThreadPoolExecutor(2) as workers:
            statuses = list(workers.map(lambda _: self.adapter(cmd, snap)["status"], range(2)))
        self.assertEqual(statuses, ["verified", "verified"])
        self.assertEqual(self.query("SELECT count(*) FROM actions"), [(1,)])
        other = self.adapter(dict(cmd, minutes=30), snap)
        self.assertEqual(other["reason"], "operation_conflict")
        self.assertFalse(self.adapter.verify(dict(cmd, minutes=30)))

    def test_new_message_wrong_peer_account_or_self_reply_is_stale(self):
        cmd, snap = self.command("ignore", "one"), self.snapshot()
        k = self.accounts["primary"], "same-peer"
        original = self.heads[k]
        for diff in (dict(is_self=True), dict(is_self=None), dict(pending=False),
                     dict(mid="different"), dict(stamp=self.now), dict(account="account-two"),
                     dict(target="other-peer")):
            with self.subTest(diff=diff):
                self.heads[k] = dict(original, **diff)
                self.assertEqual(self.adapter(cmd, snap)["status"], "stale")
        self.heads[k] = original
        self.add(4, "primary", "same-peer")
        self.assertEqual(self.adapter(cmd, snap)["status"], "stale")
        self.assertEqual(self.query("SELECT count(*) FROM actions"), [(0,)])
        self.assertEqual(self.query("SELECT count(*) FROM items WHERE status='open'"), [(4,)])

    def test_priorities_identity_and_expected_status_are_checked_under_lock(self):
        for sql in ("UPDATE item_details SET override=1 WHERE id=1",
                    "UPDATE items SET status='new' WHERE id=1",
                    "UPDATE items SET mid='999' WHERE id=1",
                    "UPDATE items SET target='wrong' WHERE id=1"):
            cmd, snap = self.command("defer", "update", minutes=20), self.snapshot()
            self.query(sql)
            self.assertEqual(self.adapter(cmd, snap)["status"], "stale")
        self.assertEqual(self.query("SELECT count(*) FROM actions"), [(0,)])

    def test_unauthorized_or_invalid_commands_never_change_source(self):
        cmd, snap = self.command("ignore", "one"), self.snapshot()
        default = LedgerActions(self.path, accounts=self.accounts, read_head=self.head)
        self.assertEqual(default(cmd, snap)["status"], "unavailable")
        for edits in (dict(action="send"), dict(confirmed=False), dict(accountRole="secondary"),
                      dict(rowKey="primary:P3"), dict(action="resume"), dict(action="defer", minutes=0),
                      dict(action="defer", minutes=10081), dict(action="defer", minutes=True)):
            self.assertIn(self.adapter(dict(cmd, **edits), snap)["status"], {"rejected", "stale"})
        self.assertEqual(self.query("SELECT count(*) FROM actions"), [(0,)])
        self.query("PRAGMA application_id=0")
        self.assertEqual(self.adapter(cmd, snap)["status"], "unavailable")

    def test_insertion_error_rolls_back_every_source_change(self):
        self.query("""CREATE TRIGGER fail BEFORE INSERT ON actions
                      BEGIN SELECT RAISE(ABORT,'fixture failure'); END""")
        cmd = self.command("ignore", "failed")
        self.assertEqual(self.gate().apply(cmd)["receipt"]["status"], "unavailable")
        self.assertEqual(self.query("SELECT status,alarm,options FROM items WHERE id=1"),
                         [("open", 7, "initial")])
        self.assertEqual(self.query("SELECT closed,outcome FROM item_details WHERE id=1"), [(0, "")])
        self.assertEqual(self.query("SELECT count(*) FROM manual_reviews"), [(3,)])

    def test_failed_readback_never_reports_completion(self):
        self.query("""CREATE TRIGGER diverge AFTER INSERT ON actions
                      BEGIN UPDATE items SET alarm=4 WHERE id=1; END""")
        result = self.gate().apply(self.command("ignore", "badread"))
        self.assertEqual(result["receipt"]["status"], "unknown")
        self.assertEqual(self.gate().lookup("badread")["status"], "unknown")


if __name__ == "__main__":
    unittest.main()
