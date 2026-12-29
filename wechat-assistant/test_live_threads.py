"""Synthetic two-account session cursors and isolated phone commands. No live Weixin."""
import json
import sqlite3
import unittest
import uuid
from unittest.mock import Mock

import contact_flags
import desktop_snapshot as ds
import dialogue_model
import live_threads
import phone_command
import test_phone_delivery as delivery_fixture
from wechat_todo_v3 import ReplyGenerator, build_options, validate_command, version_of


class LiveThreadTests(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.executescript("""
            CREATE TABLE messages(account_wxid,chat_wxid,sender_wxid,local_id,local_type,
                                  sort_seq,create_time,message_text);
            CREATE INDEX ix_messages_account_chat_head ON messages(account_wxid,chat_wxid,create_time);
            CREATE TABLE items(id,account,target,mid,stamp,name,status);
            INSERT INTO items VALUES (1,'account-one','same-peer','11',111,'小舟','open');
        """)
        self.bound = {"primary":"account-one","secondary":"account-two"}
        self.rows = [dict(id=1,account="account-one",target="same-peer",mid="11",stamp=111,
                          display_name="小舟")]
        self.readers = {a:Mock() for a in self.bound.values()}
        self.heads = {a:{} for a in self.bound.values()}
        for account, reader in self.readers.items():
            reader.weixin_list_sessions.return_value = dict(ok=True,account_wxid=account,sessions=[])
            reader.weixin_contact_sessions.side_effect = lambda users,a=account: dict(
                ok=True,account_wxid=a,results={t:self.heads[a][t] for t in users if t in self.heads[a]})
            reader.weixin_read_messages_cached.return_value = {"ok":False}
            reader.weixin_read_messages_head.return_value = {"ok":False}
        self.message(11)

    def message(self,n,own=False,a="account-one",t="same-peer",indexed=True):
        if indexed:
            self.db.execute("INSERT INTO messages VALUES(?,?,?,?,1,?,?,?)",
                            (a,t,a if own else t,n,n,100+n,f"示例{n}"))
        self.heads[a][t]=dict(contact_state=dict(account_wxid=a,user=t,active=True),
            session=dict(username=t,last_time=100+n,last_message_local_id=n))

    def flag(self,action,enabled=True):
        raw=dict(account="account-one",accountRole="primary",target="same-peer",rowKey="primary:P1",
                 display_name="小舟")
        cmd=dict(action=action,accountRole="primary",rowKey=raw["rowKey"],enabled=enabled,confirmed=True,
                 contactKey=version_of(raw["account"],raw["target"]))
        result=contact_flags.execute(cmd,raw,self.db)
        self.assertTrue(contact_flags.verify(cmd,result,self.db))

    def collect(self):
        return live_threads.reconcile(self.db,self.db,self.bound,self.rows,contact_flags.read(self.db),
             {"primary":100,"secondary":100},set(self.bound),"",
             {role:{"same-peer"} for role in self.bound},lambda a,**kw:self.readers[a],150)

    def only(self):
        dropped,threads,warnings=self.collect()
        self.assertEqual(warnings,[])
        self.assertEqual(len(threads),1)
        return dropped,live_threads.project(next(iter(threads.values())),{})

    def test_trailing_system_notice_does_not_hide_an_inbound_message(self):
        self.db.execute("ALTER TABLE messages ADD COLUMN server_id")
        self.db.execute("INSERT INTO messages VALUES ('account-one','same-peer','same-peer',12,10000,12,112,'notice',99)")
        anchor=dict(self.rows[0],first_at=111)
        turn=ds.conversation(self.db,dict(row_key="primary:P1",account_role="primary",item_version="v"),anchor,{})
        self.assertTrue(turn["noticeAfter"])
        self.assertEqual([m["local_id"] for m in turn["messages"]],[11])

    def test_unchanged_poll_does_not_renew_superseded_or_expired_data(self):
        from unittest.mock import patch
        s=dict(liveRevision="one",completeness="complete",sourceAtMs=1000,expiresAtMs=80000,
               items=[dict(bindingComplete=True)])
        with patch.object(ds,"read_json",return_value=s):
            self.assertIs(ds._unchanged_live("one",6000),s)
            self.assertEqual(s["sourceAtMs"],1000)
            self.assertIsNone(ds._unchanged_live("other",6000))
            self.assertIsNone(ds._unchanged_live("one",24000))
            s["items"][0]["bindingComplete"]=False
            self.assertIsNone(ds._unchanged_live("one",6000))

    def test_native_reply_removes_ordinary_and_pin_without_changing_ledger(self):
        self.assertEqual(self.collect(),(set(),{},[]))
        self.message(12,own=True)
        self.assertEqual(self.collect(),({1},{},[]))
        self.flag("pin")
        self.assertEqual(self.collect(),({1},{},[]))
        self.assertEqual(self.db.execute("SELECT status FROM items").fetchone()[0],"open")

    def test_retained_reply_survives_closure_then_promotes_once_and_hands_off(self):
        self.flag("pin")
        self.flag("continuous")
        self.message(12,own=True)
        dropped,kept=self.only()
        self.assertEqual(dropped,{1})
        self.assertEqual(kept["state"],"continuous")
        self.assertTrue(kept["continuityOnly"] and kept["currentHead"])
        self.assertEqual(kept["messages"][-1]["direction"],"out")
        self.assertEqual(kept["context"][-1]["direction"],"in")
        self.db.execute("UPDATE items SET status='replied'")
        self.rows=[]
        self.assertEqual(self.only(),(set(),kept))
        self.message(13)
        self.message(14)
        _,incoming=self.only()
        self.assertEqual(incoming["state"],"live")
        self.assertTrue(incoming["pinned"] and incoming["continuousChat"])
        self.assertEqual(incoming["contactKey"],kept["contactKey"])
        self.assertNotEqual(incoming["itemVersion"],kept["itemVersion"])
        self.assertEqual([m["text"] for m in incoming["messages"]],["示例13","示例14"])
        self.assertEqual(incoming["context"][-1]["direction"],"out")
        self.rows=[dict(id=2,account="account-one",target="same-peer",mid="14",stamp=114)]
        self.assertEqual(self.collect(),(set(),{},[]))
        self.flag("continuous",False)
        self.message(15,own=True)
        self.assertEqual(self.collect(),({2},{},[]))
        self.assertTrue(contact_flags.read(self.db)[("account-one","same-peer")]["pinned"])

    def test_untracked_new_inbound_and_flags_are_account_scoped(self):
        self.flag("pin")
        self.message(12,a="account-two")
        self.readers["account-two"].weixin_list_sessions.return_value["sessions"]=[
            dict(username="same-peer",last_time=112,display_name="小舟")]
        dropped,row=self.only()
        self.assertFalse(dropped)
        self.assertEqual(row["accountRole"],"secondary")
        self.assertEqual(row["contactKey"],version_of("account-two","same-peer"))
        self.assertFalse(row["pinned"] or row["continuousChat"])
        self.assertFalse({"account","target","mid","stamp"} & row.keys())

    def test_reader_lag_requires_matching_identity_and_version(self):
        self.message(12,own=True,indexed=False)
        reader=self.readers["account-one"]
        result=dict(ok=True,account_wxid="account-one",user="same-peer",messages=[
            dict(local_id=12,create_time=112,sort_seq=12,direction_known=True,is_self=True,
                 sender_username="account-one",type_code=1,content="已回复")])
        for change in [dict(account_wxid="account-two"),dict(user="other-peer"),
                       dict(messages=[dict(result["messages"][0],local_id=13)])]:
            reader.weixin_read_messages_head.return_value=dict(result,**change)
            dropped,threads,_=self.collect()
            self.assertFalse(dropped or threads)
        reader.weixin_read_messages_head.return_value=result
        self.assertEqual(self.collect(),({1},{},[]))

    def test_stale_continuous_is_readable_without_send_or_generation(self):
        self.flag("continuous")
        self.message(12,own=True)
        self.heads["account-one"].clear()
        _,item=self.only()
        self.assertFalse(item["currentHead"])
        snap=dict(items=[item],accounts=[dict(accountRole="primary",nameComplete=True,displayName="示例")],
                  completeness="complete")
        ds.mark_actions(snap,{"primary"},{"primary":145},150,["send","ignore","defer"])
        self.assertFalse(set(item["enabledActions"]) & {"proactive","regenerate","send","ignore","defer"})

    def test_pin_and_continuous_do_not_consume_send_claim(self):
        fixture=delivery_fixture.PrivateDelivery()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        scope=version_of("account-one","same-peer")
        def refresh(db):
            snap,keys,turns=fixture.refresh(db)
            snap["enabledActions"].extend(["pin","continuous"])
            for row in snap["items"]:
                if row["rowKey"]==fixture.cmd["rowKey"]:
                    row.update(contactKey=scope,enabledActions=snap["enabledActions"])
            return snap,keys,turns
        def run(cmd):
            return phone_command.process(dict(cmd,contactKey=scope),self.db,home=fixture.home,refresh=refresh)
        for action in ("pin","continuous"):
            cmd=dict(fixture.cmd,action=action,enabled=True,operationId=str(uuid.uuid4()))
            self.assertEqual(run(cmd)["status"],"verified")
            self.assertEqual(run(cmd)["status"],"verified")
        self.assertFalse(fixture.calls)
        self.assertEqual(run(fixture.cmd)["status"],"verified")
        self.assertEqual(run(fixture.cmd)["status"],"verified")
        self.assertEqual(len(fixture.calls),1)


class BubbleTests(unittest.TestCase):
    def test_validation_prompt_and_all_choices_obey_exact_count(self):
        text=["我先整理一下细节","我们可以明天讨论","收到这份资料了"]
        messages=[dict(text="示例来信",kind="text",direction="in")]
        row=dict(accountRole="primary",rowKey="primary:P1",itemVersion="v1",bindingComplete=True,
                 state="open",messagesComplete=True,messages=messages)
        snap=dict(contract="wechat-todo/v3",sourceAtMs=100000,expiresAtMs=150000,completeness="complete",
                  isCurrent=True,countsComplete=True,items=[row],enabledActions=["regenerate"])
        cmd=dict(operationId="sample",action="regenerate",createdAtMs=100000,accountRole="primary",
                 rowKey="primary:P1",itemVersion="v1")
        for n in (0,6,True,1.5,"2"):
            self.assertEqual(validate_command(dict(cmd,bubbleCount=n),snap,now=101)["reason"],"invalid_bubble_count")
        for n in range(1,6):
            request=validate_command(dict(cmd,bubbleCount=n),snap,now=101)
            options=[dict(action=str(i),bubbles=[s]*n) for i,s in enumerate(text)]
            model=Mock(return_value=options)
            args=dict(account_role="primary",target_key="primary:P1",messages=messages,
                      bubble_count=request["bubbleCount"],chat_intent="followup")
            choices,error=build_options(generator=ReplyGenerator(dot=model),**args)
            self.assertIsNone(error)
            self.assertEqual([len(i["bubbles"]) for i in choices],[n]*3)
            payload=json.loads(dialogue_model.model_input(model.call_args.kwargs))
            self.assertEqual((payload["bubbleCount"],payload["chatIntent"]),(n,"followup"))
            options[2]["bubbles"]=[text[2]]*(2 if n==1 else 1)
            choices,error=build_options(generator=lambda **_:options,**args)
            self.assertEqual((choices,error),([],"bubble_count_mismatch"))
