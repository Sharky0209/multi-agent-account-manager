"""Run the real phone command gate against a disposable ledger and fake reader."""
import json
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

    def published_ignore(self,op="published",live=True):
        """Publish a short-lived fixture exactly where the gateway would read it."""
        f=self.fixture
        snap,scopes,raw=self.refresh()
        item=next(r for r in snap["items"] if r["rowKey"]=="primary:P1")
        snap["actionScope"]="row-v1"
        item["enabledActions"]=["ignore"]
        path=f.path.parent/(ds.LIVE_SNAPSHOT.name if live else ds.SNAPSHOT.name)
        path.write_text(json.dumps(snap))
        cmd=f.command("ignore",op)
        if live:
            cmd["contactKey"]=item["contactKey"]
        return cmd

    def test_ignore_does_not_rebuild_board_in_either_client(self):
        f=self.fixture
        for live in (True,False):
            cmd=self.published_ignore("exact-"+str(live),live)
            with patch.object(ds,"collect",side_effect=AssertionError("board rebuild")), \
                    patch.object(ds,"atomic_json",side_effect=AssertionError("snapshot write")):
                if live:
                    self.source["ok"]=False
                    result=phone_command.process(cmd,None,home=f.path.parent)
                    self.assertEqual(result["status"],"stale")
                    self.source["ok"]=True
                else:
                    result=phone_command.process(cmd,None,home=f.path.parent)
                    self.assertEqual(result["status"],"verified",result)
        self.assertEqual(f.query("SELECT count(*) FROM actions"),[(1,)])

    def test_live_ignore_is_scoped_and_newer_ledger_version_is_rejected(self):
        f=self.fixture
        cmd=self.published_ignore()
        def process(change):
            return phone_command.process(dict(cmd,**change),None,home=f.path.parent)
        self.assertEqual(process(dict(contactKey="e"*32,operationId="wrong"))["status"],"stale")
        with closing(sqlite3.connect(f.path)) as ledger, ledger:
            ledger.execute("UPDATE item_details SET changed=changed+1 WHERE id=1")
        self.assertEqual(process({})["status"],"stale")
        self.assertEqual(f.query("SELECT count(*) FROM actions"),[(0,)])
        fresh=self.published_ignore("updated")
        self.assertEqual(phone_command.process(fresh,None,home=f.path.parent)["status"],"verified")

    def test_late_ignore_readback_only_checks_original_committed_effect(self):
        f=self.fixture
        cmd=f.command("ignore","late")
        with patch.object(actions,"verify",return_value=False):
            self.assertEqual(self.process(cmd)["status"],"unknown")
        f.add(4,"primary","same-peer")
        lookup={"operationId":"late","action":"receipt"}
        with patch.object(actions,"execute",side_effect=AssertionError("do not replay")), \
                patch.object(actions,"_latest",side_effect=AssertionError("do not bind newer head")):
            result=self.process(lookup)
            self.assertEqual(result["status"],"verified")
            self.assertEqual(self.process(lookup),result)
        self.assertEqual(f.query("SELECT id,status FROM items WHERE id IN (1,4) ORDER BY id"),
                         [(1,"dismissed"),(4,"open")])
        self.assertEqual(f.query("SELECT count(*) FROM actions"),[(1,)])
        with closing(sqlite3.connect(f.path.parent/"phone-operations.sqlite")) as log:
            self.assertEqual(json.loads(log.execute("SELECT receipt FROM operations").fetchone()[0]),result)

    def test_late_ignore_never_confirms_different_or_incomplete_action(self):
        f=self.fixture
        cmd=f.command("ignore","late")
        with patch.object(actions,"verify",return_value=False):
            self.assertEqual(self.process(cmd)["status"],"unknown")
        lookup={"operationId":"late","action":"receipt"}
        with closing(sqlite3.connect(f.path)) as ledger:
            prior=ledger.execute("SELECT response FROM actions").fetchone()[0]
            for edit in [dict(id=2),dict(expected={}),dict(identity="wrong"),dict(intent="wrong")]:
                with ledger:
                    ledger.execute("UPDATE actions SET response=?",(json.dumps(dict(json.loads(prior),**edit)),))
                self.assertEqual(self.process(lookup)["status"],"unknown")
            with ledger:
                ledger.execute("UPDATE actions SET response=?",(prior,))
                ledger.execute("UPDATE items SET target='other-peer' WHERE id=1")
            self.assertEqual(self.process(lookup)["status"],"unknown")
            with ledger:
                ledger.execute("DELETE FROM actions")
            self.assertEqual(self.process(lookup)["status"],"unknown")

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
