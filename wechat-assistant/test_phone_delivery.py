"""Isolated, explicit test doubles. No production IPC, network, account, or message."""
import json
import sys
import unittest
import uuid
from contextlib import closing, nullcontext
from types import SimpleNamespace
from unittest.mock import patch, Mock
from pathlib import Path

import phone_delivery as sender
import phone_command
import test_phone_actions as fixtures


class PrivateDelivery(unittest.TestCase):
    def setUp(self):
        self.base=fixtures.PhoneActionsTests()
        self.base.setUp()
        self.addCleanup(self.base.doCleanups)
        self.f=self.base.fixture
        self.home=self.f.path.parent
        self.calls=[]
        self.receipts={}
        self.devices={"device_id":"test-paired","claimed_at":"test-epoch"}
        self.learn=Mock(return_value={"status":"recorded"})
        self.fs=self.home/"confirmed-replies"
        self.enterContext(patch.object(sender,"MOBILE",self.home))
        (self.home/"device-claims.json").write_text(json.dumps({"device":self.devices}))
        self.enterContext(patch.object(sender.profiles,"record_delivery",self.learn))
        self.enterContext(patch.object(sender,"available",return_value=True))
        self.enterContext(patch.object(sender.actions,"capabilities",return_value=["send","ignore"]))
        self.modules={
            "contact_send_lock":SimpleNamespace(contact_send_lock=lambda *a,**k:nullcontext()),
            "auto_reply_delivery":SimpleNamespace(_safe_private_target=lambda t,a:t=="same-peer"),
            "wechat_account_router":SimpleNamespace(resolve_account=lambda a:dict(ok=True,pid=2,account_wxid=a)),
            "delivery_readback":SimpleNamespace(terminal_not_executed=lambda r:r.get("outcome")=="not_executed"
                and r.get("delivery_confirmed") is False and r.get("readback_confirmed") is not True),
            "direct_delivery_local":SimpleNamespace(IPC_DIR=self.home,_call_direct=self.dispatch,lookup_delivery=lambda op:self.receipts.get(op,{}),
                receipt_matches=lambda r,**k:r.get("verified") is True and all(r.get(a)==b for a,b in k.items()))}
        self.enterContext(patch.dict(sys.modules,self.modules))
        self.cmd=self.f.command("send",str(uuid.uuid4()),choice="A",optionsVersion="orig",
                      confirmedAccount="account-one",confirmedRecipient="重名",bubbles=["原始建议"],_confirmedDevice="test-paired")

    def refresh(self,db):
        s,scopes,raw=self.base.refresh()
        self.base.fixture.now=int(sender.time.time())
        for a in s["accounts"]:
            a.update(online=True,stickerStatus="ready",stickerChoices=[dict(id="a"*32,preview="fixture")])
        s.update(actionScope="row-v1",enabledActions=["send","ignore"])
        for item in s["items"]:
            item.update(enabledActions=["send","ignore"],optionsVersion="new",
                      options=[dict(key="A",bubbles=["重新生成"])],displayName="重名",
                      assistantOptionsVersion="orig",assistantOptions=[dict(key="A",bubbles=["原始建议"],stickerSuggestion={"id":"sample"})])
        return s,scopes,raw

    def dispatch(self,target,message,dry_run,*,operation_key,account_wxid,sender_pid,timeout_seconds,wait_for_receipt=True):
        grant=json.loads((self.fs/(operation_key+".json")).read_text(encoding="utf8"))
        self.assertEqual((grant["device_id"],grant["operation_id"],grant["sender_pid"]),("test-paired",operation_key,2))
        self.assertEqual((grant["account_wxid"],grant["target"],grant["message"]),(account_wxid,target,message))
        self.assertFalse(dry_run)
        self.calls.append((account_wxid,target,message))
        r=dict(verified=True,account_wxid=account_wxid,target=target,message=message,operation_key=operation_key,
            delivery_proof=dict(message_id="12:1",create_time=self.f.now))
        self.receipts[operation_key]=r
        return r

    def process(self,cmd):
        return phone_command.process(cmd,None,home=self.home,refresh=self.refresh)

    def test_post_claim_projection_is_bound_once_and_rechecked(self):
        count=0
        def changed_after_claim(db):
            nonlocal count
            count+=1
            snapshot,scopes,raw=self.refresh(db)
            if count==2:
                snapshot["items"][0]["displayName"]="已变化"
            return snapshot,scopes,raw
        result=phone_command.process(self.cmd,None,home=self.home,refresh=changed_after_claim)
        self.assertEqual(result["status"],"stale")
        self.assertEqual(count,2)
        self.assertFalse(self.calls)

    def test_no_duplicate_full_board_read_at_dispatch(self):
        refresh=Mock(side_effect=self.refresh)
        result=phone_command.process(self.cmd,None,home=self.home,refresh=refresh)
        self.assertEqual(result["status"],"verified")
        # Before claim, after claim, and final readback only.
        self.assertEqual(refresh.call_count,3)

    def test_async_receipt_skips_final_board_refresh(self):
        refresh=Mock(side_effect=self.refresh)
        result=phone_command.process(dict(self.cmd,asyncReceipt=True),None,home=self.home,refresh=refresh)
        self.assertEqual(result["status"],"verified")
        self.assertEqual(refresh.call_count,2)

    def test_original_a_exact_binding_and_readback(self):
        r=self.process(self.cmd)
        self.assertEqual(r["status"],"verified",r.get("reason"))
        self.assertEqual(self.calls,[("account-one","same-peer","原始建议")])
        self.assertEqual(self.process(self.cmd),r)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.f.query("SELECT id,status FROM items ORDER BY id"),[(1,"replied"),(2,"open"),(3,"open")])
        self.assertEqual(list(self.fs.iterdir()),[])
        self.assertEqual(self.learn.call_count,1)
        self.assertNotIn("原始建议",json.dumps(r,ensure_ascii=False))
        self.assertEqual(self.process({"action":"receipt","operationId":self.cmd["operationId"]}),r)

    def test_async_receipt_transport_flag_preserves_idempotent_intent(self):
        first=self.process(dict(self.cmd,asyncReceipt=True))
        second=self.process(self.cmd)
        self.assertEqual(first["status"],"verified",first.get("reason"))
        self.assertEqual(second,first)
        self.assertEqual(len(self.calls),1)

    def test_confirmation_account_recipient_device_and_text(self):
        for edit in [dict(confirmed=False),dict(confirmedAccount="account-two"),dict(confirmedRecipient="other"),
                     dict(_confirmedDevice="other-device"),dict(itemVersion="changed"),dict(accountRole="secondary"),
                     dict(bubbles=["未知"]),dict(optionsVersion="new"),dict(stickerId="unexpected")]:
            r=self.process(dict(self.cmd,operationId=str(uuid.uuid4()),**edit))
            self.assertIn(r["status"],("unavailable","rejected","stale"),r)
        self.assertFalse(self.calls)

    def test_unknown_is_fenced_across_restart(self):
        called=Mock(side_effect=TimeoutError())
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",called):
            self.assertEqual(self.process(self.cmd)["status"],"unknown")
            self.assertEqual(self.process(self.cmd)["status"],"unknown")
            self.assertEqual(self.process(dict(self.cmd,operationId=str(uuid.uuid4())))["status"],"unknown")
            self.assertEqual(called.call_count,1)
        self.learn.assert_not_called()
        self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])

    def poll(self):
        return self.process({"action":"receipt","operationId":self.cmd["operationId"]})

    def durable(self,cmd,part=1,*,source=None,**fields):
        folder=self.home/"durable-ledger"
        folder.mkdir(exist_ok=True)
        op=sender._part_id(cmd,part)
        text=cmd["bubbles"][part-1]
        request=dict(action="send",account_wxid="account-one",target="same-peer",message=text)
        r=dict(**request,operation_id=op,operation_key=op,verified=True,payload_sha256=sender._payload(text),
               delivery_proof=dict(message_id=f"12:{part}",create_time=self.f.now))
        r.update(fields)
        (folder/(op+".receipt.json")).write_text(json.dumps(r))
        (folder/(op+".retry-source.json")).write_text(json.dumps(request if source is None else source))

    def test_late_text_receipt_closes_and_records_only_once(self):
        cmd=dict(self.cmd,choice="D",bubbles=["原始建议"])
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",side_effect=TimeoutError()) as send:
            pending=self.process(cmd)
            self.assertEqual(pending["reason"],"text_pending")
            self.assertEqual(self.poll(),pending)
            with closing(sender.ds.readonly(self.home/"phone-operations.sqlite")) as log:
                binding=json.loads(log.execute("SELECT binding FROM text_checks").fetchone()[0])
                self.assertNotIn(cmd["bubbles"][0],json.dumps(binding,ensure_ascii=False))
            self.durable(cmd)
            resolved=self.poll()
            self.assertEqual(resolved["status"],"verified")
            self.assertEqual(self.poll(),resolved)
            self.assertEqual(self.process(cmd),resolved)
            send.assert_called_once()
        self.assertEqual(self.f.query("SELECT id,status FROM items ORDER BY id"),[(1,"replied"),(2,"open"),(3,"open")])
        self.learn.assert_called_once()
        evidence=self.learn.call_args.args[2]
        self.assertEqual(evidence["choice"],"D")
        self.assertIn("原始建议",sender.profiles._option_texts(evidence["displayedOptions"]))

    def test_late_text_requires_original_account_contact_operation_payload_and_proof(self):
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",side_effect=TimeoutError()):
            pending=self.process(self.cmd)
        for change in [dict(operation_id="shadow"),dict(account_wxid="account-two"),dict(target="other"),
                       dict(payload_sha256="wrong"),dict(verified=False),dict(source={}),dict(source=[]),
                       dict(source=dict(action="send",account_wxid="account-one",target="same-peer",message="changed")),
                       dict(delivery_proof=dict(message_id="12:2",create_time=1)),dict(delivery_proof=[])]:
            with self.subTest(change=change):
                self.durable(self.cmd,**change)
                self.assertEqual(self.poll(),pending)
        self.durable(self.cmd)
        with patch.object(sender.ds,"bindings",return_value=({},{"primary":"account-two"})):
            self.assertEqual(self.poll(),pending)
        self.assertEqual(sender.reconcile(self.home/"phone-operations.sqlite",dict(pending,itemVersion="different"),None)["status"],"unknown")
        self.learn.assert_not_called()
        self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])

    def test_bound_ipc_dequeue_never_replays_an_expired_request(self):
        response=dict(operation_id=sender._part_id(self.cmd,1),account_wxid="account-one",target="same-peer",
                      ok=False,outcome="not_executed",retryable=True,delivery_confirmed=False,timed_out=True,
                      error="DIRECT_TEXT_TIMEOUT_EXPIRED_WITHOUT_DISPATCH_INTENT",payload_sha256=sender._payload("原始建议"))
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",return_value=response) as send:
            result=self.process(self.cmd)
            self.assertEqual(result["status"],"unavailable")
            self.assertEqual(self.process(self.cmd),result)
            send.assert_called_once()
            # The exact same native response cannot unlock a new operation.
            self.assertEqual(self.process(dict(self.cmd,operationId=str(uuid.uuid4())))["reason"],"text_pending")
        self.learn.assert_not_called()

    def test_late_non_execution_only_unlocks_on_exact_terminal_receipt(self):
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",side_effect=TimeoutError()) as send:
            pending=self.process(self.cmd)
            negative=dict(outcome="not_executed",ok=False,verified=False,retryable=False,
                          delivery_confirmed=False,delivery_proof=None)
            for wrong in [dict(native_submitted=True),dict(verification_pending=True),dict(retryable=True),
                          dict(account_wxid="account-two"),dict(payload_sha256="different")]:
                self.durable(self.cmd,**{**negative,**wrong})
                self.assertEqual(self.poll(),pending)
            self.durable(self.cmd,**negative)
            final=self.poll()
            self.assertEqual(final["status"],"unavailable")
            self.assertEqual(self.process(self.cmd),final)
            send.assert_called_once()
        self.learn.assert_not_called()
        self.assertEqual(self.process(dict(self.cmd,operationId=str(uuid.uuid4())))["status"],"verified")

    def test_late_last_part_requires_separate_proof_for_each_bubble(self):
        cmd=dict(self.cmd,choice="D",bubbles=["请稍等","马上回来"])
        def dispatch(*args,**kwargs):
            if self.calls:
                raise TimeoutError()
            return self.dispatch(*args,**kwargs)
        with patch.object(sender,"_unchanged",return_value=True),patch.object(
                self.modules["direct_delivery_local"],"_call_direct",side_effect=dispatch) as send:
            pending=self.process(cmd)
            self.assertEqual(pending["reason"],"text_pending")
            self.durable(cmd,2,delivery_proof=dict(message_id="12:1",create_time=self.f.now))
            self.assertEqual(self.poll(),pending)
            self.durable(cmd,1)
            self.assertEqual(self.poll(),pending)
            self.durable(cmd,2)
            self.assertEqual(self.poll()["status"],"verified")
            self.assertEqual(send.call_count,2)
        self.learn.assert_called_once()
        self.assertEqual(self.learn.call_args.args[2]["bubbles"],cmd["bubbles"])

    def test_late_first_part_never_sends_missing_bubble(self):
        cmd=dict(self.cmd,choice="D",bubbles=["请稍等","马上回来"])
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",side_effect=TimeoutError()) as send:
            self.assertEqual(self.process(cmd)["reason"],"text_pending")
            self.durable(cmd)
            self.assertEqual(self.poll()["reason"],"partial_delivery")
            self.assertEqual(self.process(cmd)["status"],"unknown")
            send.assert_called_once()
        self.learn.assert_not_called()
        self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])

    def test_partial_stops_at_new_message(self):
        cmd=dict(self.cmd,choice="D",bubbles=["好的","一会联系"])
        with patch.object(sender,"_unchanged",side_effect=[True,False]):
            result=self.process(cmd)
            self.assertEqual(result["reason"],"partial_delivery")
            self.assertEqual(self.process(cmd),result)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])
        self.learn.assert_not_called()

    def test_new_options_and_manual_text_each_confirmed_exactly(self):
        cmd=dict(self.cmd,choice="D",bubbles=["一会联系","提前准备资料"])
        with patch.object(sender,"_unchanged",return_value=True):
            result=self.process(cmd)
        self.assertEqual(result["status"],"verified",result)
        self.assertEqual([r[2] for r in self.calls],cmd["bubbles"])
        self.assertEqual(len(self.receipts),2)

    def combo(self):
        return dict(self.cmd,stickerId="a"*32,stickerConfirmed=True)

    def media(self, *, ready=True, pending=False, wrong_target=False):
        import sqlite3
        from contextlib import closing
        import time
        asset="a"*32
        root=self.home/"assets"
        path=root/asset
        path.mkdir(parents=True)
        (path/"manifest.json").write_text(json.dumps({"accountWxid":"account-one","assetId":asset,
           "source":"verified_weixin_favorite","md5":asset,"frames":3}))
        (path/"preview.gif").write_bytes(b"demo")
        self.enterContext(patch.object(sender.stickers,"_asset_root",return_value=root))
        self.enterContext(patch.object(sender,"_unchanged",return_value=True))
        self.enterContext(patch.object(sender.ds,"canonical",side_effect=lambda:sqlite3.connect(self.home/"messages.db")))
        with closing(sender.ds.canonical()) as conn,conn:
            conn.execute("CREATE TABLE messages(account_wxid,chat_wxid,sender_wxid,local_id,server_id,local_type,create_time,message_text)")
            conn.execute("INSERT INTO messages VALUES('account-one','same-peer','account-one',99,'101',47,?,?)",(int(time.time()),asset))
        self.events=[]
        self.sent={}
        def api(token,route,body=None):
            self.events.append(route.split("?")[0])
            if route.startswith("/api/media/capabilities?"):
                return {"accountWxid":"account-one","productionMedia":True,"liveTestOnly":False,
                    "sticker":{"ready":ready,"draftAvailable":True,"route":"/api/media/send"}}
            if route=="/api/media/stickers/draft":
                self.assertEqual(body["stickerIds"],[asset])
                return {"draftId":"d"*32}
            if route=="/api/media/plans":
                self.assertEqual(body["targetWxids"],["same-peer"])
                self.assertEqual(body["accountWxid"],"account-one")
                return {"planId":body["clientPlanId"],"accountWxid":body["accountWxid"],"draftId":body["draftId"],
                        "items":[{"targetWxid":"other" if wrong_target else body["targetWxids"][0],
                                  "materialId":asset,"kind":"sticker","nativeSubmitted":False}]}
            self.assertEqual(route,"/api/media/send")
            self.assertEqual(len(self.receipts),1)
            self.sent.update(planId=body["planId"],accountWxid="account-one",state="confirmed_all",
                 items=[dict(account="account-one",target="same-peer",file_kind="sticker",state="confirmed",
                     verification_level="sender_server_confirmed",material_id=asset,server_id="101",
                     sender_ids=[dict(local_id=99,server_id="101",asset_md5=asset)])])
            if pending:raise TimeoutError()
            return {"submitted":True}
        fake=SimpleNamespace(_api=api,_panel_token=lambda:"test",_settings=lambda a:({"enabled":True,
            "account_wxid":a,"all_private_contacts_enabled":True},False),_ledger=lambda a,b:self.home/"media",
            _catalog=lambda a,c:{},_eligible_assets=lambda c:[dict(asset_id=asset,scene="laugh")])
        self.enterContext(patch.dict(sys.modules,{"native_sticker_auto":fake,
            "sticker_reconcile":SimpleNamespace(load_receipt=lambda op:self.sent)}))

    def test_text_plus_verified_sticker_uses_media_readback_and_no_fallback(self):
        self.media()
        cmd=self.combo()
        result=self.process(cmd)
        self.assertEqual(result["status"],"verified",result)
        self.assertEqual(self.events[-3:],["/api/media/stickers/draft","/api/media/plans","/api/media/send"])
        self.assertEqual(self.process(cmd),result)
        self.assertEqual(self.events.count("/api/media/send"),1)
        self.assertEqual(self.f.query("SELECT id,status FROM items ORDER BY id"),[(1,"replied"),(2,"open"),(3,"open")])
        record=json.loads(next((self.home/"media").glob("*.json")).read_text())
        for field in ["account","target","asset_id","plan_id"]:
            self.assertIsNone(sender.stickers.readback(dict(record,**{field:"wrong"})))
        self.sent["items"][0]["sender_ids"][0]["local_id"]=100
        self.assertIsNone(sender.stickers.readback(record))

    def test_missing_media_confirmation_and_unavailable_route_never_send_text(self):
        self.media(ready=False)
        cmd=self.combo()
        for edit in [dict(stickerConfirmed=False),dict(stickerId="b"*32),{}]:
            self.assertNotEqual(self.process(dict(cmd,operationId=str(uuid.uuid4()),**edit))["status"],"verified")
        self.assertFalse(self.calls)
        self.assertNotIn("/api/media/send",self.events)

    def test_reject_changed_plan_before_first_bubble(self):
        self.media(wrong_target=True)
        self.assertEqual(self.process(self.combo())["status"],"unavailable")
        self.assertFalse(self.calls)
        self.assertNotIn("/api/media/send",self.events)

    def test_media_timeout_does_not_repeat_text_or_sticker(self):
        self.media(pending=True)
        cmd=self.combo()
        result=self.process(cmd)
        self.assertEqual(result["reason"],"sticker_pending")
        self.assertTrue(result["text_verified"])
        self.assertFalse(result["sticker_verified"])
        self.assertEqual(self.process(cmd),result)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.events.count("/api/media/send"),1)
        late=self.process({"action":"receipt","operationId":cmd["operationId"]})
        self.assertEqual(late["status"],"verified")
        self.assertTrue(late["text_verified"])
        self.assertTrue(late["sticker_verified"])
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.events.count("/api/media/send"),1)
        self.assertEqual(self.process(cmd),late)

    def test_own_custom_reply_with_sticker_and_no_media_on_text_failure(self):
        self.media()
        cmd=dict(self.combo(),choice="D",bubbles=["手写"])
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",side_effect=TimeoutError()):
            self.assertEqual(self.process(cmd)["status"],"unknown")
            self.durable(cmd)
            self.assertEqual(self.poll()["reason"],"partial_delivery")
        self.learn.assert_not_called()
        self.assertNotIn("/api/media/send",self.events)

    def retained(self,*,live=False,sticker=False):
        from wechat_todo_v3_producer import CommandGate
        import live_threads
        a,t="account-one","same-peer"
        messages=[dict(account=a,target=t,local_id=7,sort_seq=6,create_time=self.f.now-2,
                       type="1",is_self=not live,content="聊天记录")]
        raw=live_threads.special("primary",a,t,"重名",{"continuous":not live},messages,True,live)
        item=live_threads.project(raw,{})
        item["enabledActions"]=["proactive"]
        cmd=dict(self.combo() if sticker else self.cmd,action="proactive",contactKey=raw["contactKey"],
                 rowKey=raw["rowKey"],itemVersion=raw["itemVersion"],
                 proactiveConfirmed=True,choice="D",bubbles=["我再补一句"])
        self.auth=Mock(return_value=True)
        self.head=dict(is_self=not live,direction_known=True,sort_seq=6,local_id=7,create_time=raw["stamp"],
                       content="聊天记录",type_code=1,sender_username=raw["target"] if live else raw["account"])
        def read(**kw):
            return dict(ok=True,user=raw["target"],account_wxid=raw["account"],messages=[
                *[dict(is_self=True,direction_known=True,sender_username=raw["account"],content=text,
                       sort_seq=12,local_id=n,create_time=self.f.now) for n,(_,_,text) in enumerate(self.calls,1)],
                self.head])
        self.reader=Mock(side_effect=read)
        self.enterContext(patch.dict(sys.modules,{"contact_flags":SimpleNamespace(authorized=self.auth),
              "reader_contract":SimpleNamespace(realtime_account_reader=lambda *a,**kw:
                                                  SimpleNamespace(weixin_read_messages=self.reader))}))
        self.enterContext(patch.object(sender.actions,"_transaction",side_effect=AssertionError("ledger write")))
        self.enterContext(patch.object(sender,"_original",side_effect=AssertionError("ledger check")))
        self.journal=self.home/"phone-operations.sqlite"
        CommandGate(path=self.journal)
        return cmd,raw,item

    def deliver_retained(self,cmd,raw,item):
        return sender.deliver(cmd,raw,None,item,"test-paired",self.journal)

    def remember_retained(self,cmd,result):
        receipt={k:cmd[k] for k in ("action","operationId","rowKey","itemVersion","accountRole")}
        receipt.update(status=result["status"],reason=result["reason"])
        with closing(sender.sqlite3.connect(self.journal)) as db,db:
            db.execute("INSERT INTO operations VALUES(?,?,?,?,1,?)",
                       (cmd["operationId"],"intent",cmd["rowKey"],cmd["itemVersion"],json.dumps(receipt)))
        return receipt

    def test_proactive_confirmed_self_head_and_multiple_bubbles(self):
        cmd,raw,item=self.retained()
        cmd["bubbles"].append("还有，下周再讨论")
        def emit(*args,**kwargs):
            result=self.dispatch(*args,**kwargs)
            result["delivery_proof"]["message_id"]=f"12:{len(self.calls)}"
            return result
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",side_effect=emit):
            result=self.deliver_retained(cmd,raw,item)
        self.assertEqual(result["status"],"verified",result)
        self.assertTrue(sender.verify(cmd,result))
        self.assertFalse(sender.verify(dict(cmd,contactKey="changed"),result))
        self.assertEqual(self.reader.call_count,2)
        self.assertEqual(self.auth.call_count,2)
        self.assertEqual(self.learn.call_count,1)
        self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])

    def test_retained_phone_command_rechecks_contact_then_fences_duplicates(self):
        import contact_flags as real_flags
        cmd,raw,item=self.retained()
        snapshot=self.refresh(None)[0]
        snapshot.update(enabledActions=["proactive"],items=[item])
        db=sender.profiles.connect(self.home/"dialogue.sqlite")
        self.addCleanup(db.close)
        real_flags.execute(dict(cmd,action="continuous",enabled=False),raw,db)
        key=cmd["rowKey"]
        def run(command):
            return phone_command.process(command,db,home=self.home,
                refresh=lambda _: (snapshot,{key:cmd["contactKey"]},{key:raw}))
        with patch.dict(sys.modules,{"contact_flags":real_flags}):
            self.assertEqual(run(dict(cmd,operationId=str(uuid.uuid4())))["status"],"stale")
            self.assertFalse(self.calls)
            self.assertEqual(real_flags.execute(dict(cmd,action="continuous",enabled=True),raw,db)["status"],"verified")
            for invalid in [dict(confirmedAccount="account-two"),dict(confirmedRecipient="wrong"),
                            dict(_confirmedDevice="other"),dict(proactiveConfirmed=False)]:
                denied=run(dict(cmd,operationId=str(uuid.uuid4()),**invalid))
                self.assertIn(denied["status"],["stale","rejected"])
            self.assertFalse(self.calls)
            result=run(cmd)
            self.assertEqual(result["status"],"verified",result)
            self.assertEqual(run(cmd),result)
            self.assertEqual(run(dict(cmd,operationId=str(uuid.uuid4())))["reason"],"prior_operation_requires_readback")
            self.assertEqual(len(self.calls),1)
            self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])

    def test_proactive_live_inbound_and_changed_head(self):
        cmd,raw,item=self.retained(live=True)
        for field,value in [("is_self",True),("sender_username","someone"),("direction_known",False),
                            ("local_id",8),("sort_seq",2),("create_time",1),("type_code",3),("content","changed")]:
            with patch.dict(self.head,{field:value}):
                self.assertEqual(self.deliver_retained(cmd,raw,item)["status"],"stale")
        self.assertFalse(self.calls)
        result=self.deliver_retained(cmd,raw,item)
        self.assertTrue(sender.verify(cmd,result))
        self.learn.assert_called_once()

    def test_proactive_requires_binding_and_separate_confirmation(self):
        cmd,raw,item=self.retained()
        for field,change in [(cmd,dict(contactKey="other")),(cmd,dict(proactiveConfirmed=False)),
                            (item,dict(state="open")),(item,dict(continuousChat=False)),
                            (item,dict(continuityOnly=False)),(item,dict(liveOnly=True)),
                            (raw,dict(itemVersion="changed")),(raw,dict(continuousOnly=False)),
                            (raw,dict(is_self=None))]:
            with patch.dict(field,change):
                self.assertEqual(self.deliver_retained(cmd,raw,item)["status"],"rejected")
        self.auth.return_value=False
        self.assertEqual(self.deliver_retained(cmd,raw,item)["status"],"stale")
        self.assertFalse(self.calls)
        self.learn.assert_not_called()

    def test_proactive_stops_on_intervening_message(self):
        cmd,raw,item=self.retained()
        cmd["bubbles"].append("一会说")
        read=self.reader.side_effect
        def changed(**kwargs):
            response=read(**kwargs)
            if self.calls:
                response["messages"].append(dict(self.head,create_time=self.f.now+2,local_id=909))
            return response
        self.reader.side_effect=changed
        self.assertEqual(self.deliver_retained(cmd,raw,item)["reason"],"partial_delivery")
        self.assertEqual(len(self.calls),1)

    def test_proactive_late_text_never_closes_followup(self):
        cmd,raw,item=self.retained()
        with patch.object(self.modules["direct_delivery_local"],"_call_direct",side_effect=TimeoutError()) as send:
            pending=self.remember_retained(cmd,self.deliver_retained(cmd,raw,item))
            self.assertEqual(pending["reason"],"text_pending")
            self.durable(cmd,target="other")
            self.assertEqual(self.poll(),pending)
            self.durable(cmd)
            resolved=self.poll()
            self.assertEqual(resolved["status"],"verified")
            self.assertEqual(self.poll(),resolved)
            send.assert_called_once()
        self.learn.assert_called_once()
        self.assertEqual(self.learn.call_args.args[2]["action"],"proactive")
        self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])

    def test_proactive_late_sticker_no_resubmit(self):
        self.media(pending=True)
        cmd,raw,item=self.retained(sticker=True)
        pending=self.remember_retained(cmd,self.deliver_retained(cmd,raw,item))
        self.assertEqual(pending["reason"],"sticker_pending")
        self.assertEqual(self.poll()["status"],"verified")
        self.assertEqual(self.poll()["status"],"verified")
        self.assertEqual(self.events.count("/api/media/send"),1)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(self.f.query("SELECT status FROM items WHERE id=1"),[("open",)])

    def test_proactive_verified_sticker(self):
        self.media()
        cmd,raw,item=self.retained(sticker=True)
        result=self.deliver_retained(cmd,raw,item)
        self.assertEqual(result["status"],"verified",result)
        self.assertTrue(sender.verify(cmd,result))
        self.assertEqual(self.events.count("/api/media/send"),1)
        self.learn.assert_called_once()

    def test_changed_head_or_unbound_pid(self):
        self.base.head["is_self"]=True
        self.assertEqual(self.process(self.cmd)["status"],"stale")
        with patch.object(self.modules["wechat_account_router"],"resolve_account",return_value={"ok":False}):
            self.assertEqual(self.process(dict(self.cmd,operationId=str(uuid.uuid4())))["status"],"unavailable")
        self.assertFalse(self.calls)
