"""Run the real phone command gate against a disposable ledger and fake reader."""
import sqlite3
import sys
import time
import unittest
from contextlib import closing, contextmanager
from types import SimpleNamespace
from unittest.mock import patch

import desktop_snapshot as ds
import phone_actions as actions
import phone_command
import test_ledger_actions as fixtures
from wechat_todo_readonly import _item, _ledger_rows


class PhoneActionsTests(unittest.TestCase):
    def setUp(self):
        fixture = self.fixture = fixtures.LedgerFixture()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.path = fixture.path.rename(fixture.path.with_name("followup.sqlite"))

        @contextmanager
        def transaction(state_path):
            self.assertEqual(state_path.with_name("followup.sqlite"), fixture.path)
            with closing(sqlite3.connect(fixture.path)) as ledger, ledger:
                ledger.row_factory = sqlite3.Row
                ledger.execute("BEGIN IMMEDIATE")
                yield ledger

        def close(ledger, key, status, *, epoch):
            ledger.execute("UPDATE items SET status=?,alarm=0,options='' WHERE id=?", (status,key))
            ledger.execute("DELETE FROM manual_reviews WHERE id=?", (key,))
            ledger.execute("UPDATE item_details SET closed=?,outcome=? WHERE id=?", (epoch,status,key))

        self.head = dict(local_id=1, create_time=fixture.now-20, sort_seq=1,
                         sender_username="same-peer", is_self=False, direction_known=True)
        self.source = dict(ok=True, account_wxid=fixture.accounts["primary"],
                           user="same-peer", messages=[self.head])
        def reader(account, **kwargs):
            return SimpleNamespace(weixin_read_messages_head=lambda **kwargs: self.source)
        modules = {"followup_ledger": SimpleNamespace(transaction=transaction,close=close),
                   "reader_contract": SimpleNamespace(realtime_account_reader=reader)}
        self.enterContext(patch.dict(sys.modules, modules))
        self.enterContext(patch.object(actions, "_LEDGER_STATE",fixture.path.with_name("state.json")))
        self.enterContext(patch.object(ds, "bindings", return_value=({},fixture.accounts)))

    def refresh(self, db=None):
        f=self.fixture
        snapshot=f.snapshot()
        snapshot["enabledActions"]=actions.capabilities()
        rows={}
        for row in _ledger_rows(f.path,bound=True)[0]:
            item=_item(row,f.accounts["primary"],list(f.accounts.values()),int(time.time()),[])
            rows[item["row_key"]]=dict(row,itemVersion=item["item_version"],
                rowKey=item["row_key"],accountRole=item["account_role"])
        return snapshot,dict.fromkeys(rows),rows

    def process(self, cmd):
        return phone_command.process(cmd,None,home=self.fixture.path.parent,refresh=self.refresh)

    def test_partial_offline_secondary_does_not_disable_bound_primary(self):
        snap=self.refresh()[0]
        snap.update(completeness="partial",countsComplete=False,isCurrent=False,accounts=[
            dict(accountRole=role,nameComplete=True,displayName="fixture") for role in actions.ds.ROLES])
        for item in snap["items"]:
            item.update(displayName="peer",messages=[dict(text="你好",direction="in")],messagesComplete=True)
        ds.mark_actions(snap,{"primary"},{"primary":self.fixture.now},self.fixture.now,actions.capabilities()+["send"])
        for item in snap["items"]:
            if item["state"]=="open" and item["bindingComplete"]:
                self.assertIn("regenerate",item["enabledActions"])
                self.assertEqual("send" in item["enabledActions"],item["accountRole"]=="primary")
        cmd=self.fixture.command("ignore","row-check")
        self.assertTrue(phone_command.validate_command(cmd,snap)["ok"])
        self.assertFalse(phone_command.validate_command(cmd,dict(snap,actionScope=None))["ok"])
        snap["items"][0]["enabledActions"]=[]
        self.assertFalse(phone_command.validate_command(cmd,snap)["ok"])

    def test_ignore_readback_restart_and_no_duplicate(self):
        cmd=self.fixture.command("ignore","one")
        self.assertNotEqual(cmd["itemVersion"],self.refresh()[2]["primary:P1"]["itemVersion"])
        result=self.process(cmd)
        self.assertEqual(result["status"],"verified")
        self.assertEqual(self.process(cmd),result)
        self.assertEqual(self.fixture.query("SELECT id,status FROM items ORDER BY id"),
                         [(1,"dismissed"),(2,"open"),(3,"open")])
        self.assertTrue(actions.verify(cmd,result))
        with closing(sqlite3.connect(self.fixture.path)) as db, db:
            db.execute("UPDATE items SET target='someone-else' WHERE id=1")
        self.assertFalse(actions.verify(cmd,result))

    def test_defer_then_resume_requires_new_version(self):
        cmd=self.fixture.command("defer","delay",minutes=5)
        self.assertEqual(self.process(cmd)["status"],"verified")
        self.assertEqual(self.process(dict(cmd,action="resume",operationId="old"))["status"],"stale")
        self.assertEqual(self.process(self.fixture.command("resume","now"))["status"],"verified")
        self.assertEqual(self.fixture.query("SELECT wake FROM items WHERE id=1"),[(0,)])

    def test_stale_head_and_wrong_account_do_not_write(self):
        self.head["is_self"]=True
        self.assertEqual(self.process(self.fixture.command("ignore","a"))["status"],"stale")
        self.head["is_self"]=False
        self.source["account_wxid"]="wrong-account"
        self.assertEqual(self.process(self.fixture.command("ignore","b"))["status"],"stale")
        self.assertEqual(self.fixture.query("SELECT count(*) FROM actions"),[(0,)])

    def test_no_confirmation_or_send(self):
        cmd=self.fixture.command("ignore","missing")
        self.assertEqual(self.process(dict(cmd,confirmed=False))["status"],"rejected")
        with patch("phone_delivery.available",return_value=False):
            self.assertNotIn("send",actions.capabilities())
        self.assertEqual(actions.execute(dict(cmd,action="send"),{})["status"],"rejected")
        self.assertEqual(self.fixture.query("SELECT count(*) FROM actions"),[(0,)])
