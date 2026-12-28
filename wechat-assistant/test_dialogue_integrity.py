"""Anonymous contracts: no production data, network calls, or live executors."""
import io
import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock

import dialogue_profiles as profiles
from dialogue_model import api_route, dot_route
from phone_command import process
from wechat_todo_v3 import (ReplyGenerator, build_options, normalize_messages, profile_summary,
                            sticker_allowed, to_phone_snapshot, validate_command,version_of)
from wechat_todo_v3_producer import CommandGate, compose_snapshot, scoped_version


def good(**_):
    return [{"action":"接住","bubbles":["好，我看到了"]},
            {"action":"推进","bubbles":["先对一下需求","再把顺序排好"]},
            {"action":"态度","bubbles":["这个方向可以考虑"]}]


class IntegrityTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home=Path(folder.name)
        self.path=self.home/"operations.sqlite"
        self.now=int(time.time())
        self.command={"operationId":"first","action":"send","confirmed":True,"rowKey":"primary:P1",
                      "accountRole":"primary","itemVersion":"v1","choice":"A","optionsVersion":"a1",
                      "createdAtMs":self.now*1000,"bubbles":["第一段","第二段"],"stickerId":"sample"}
        self.card={"rowKey":"primary:P1","accountRole":"primary","itemVersion":"v1","state":"open",
                   "messages":[{"atMs":self.now*1000,"kind":"text","text":"收到请回复","direction":"in"}],
                   "optionsVersion":"a1","profile":{"version":0},"bindingComplete":True,"messagesComplete":True,
                   "options":[{"key":"A","bubbles":["第一段","第二段"],"sticker":{"id":"sample"}}]}
        self.snap={"contract":"wechat-todo/v3","completeness":"complete","sourceAtMs":self.now*1000,
                   "expiresAtMs":(self.now+4500)*1000,"isCurrent":True,"countsComplete":True,
                   "enabledActions":["profile","regenerate","send","ignore","defer","resume"],"items":[self.card]}
        self.calls=Mock(return_value={"status":"verified"})

    def gate(self,verified=True,reload=None):
        return CommandGate(path=self.path,reload_snapshot=reload or (lambda:self.snap),
                           executor=self.calls,verify=lambda c,r:verified)

    def test_cross_instance_replay_and_operation_tampering(self):
        first=self.gate().apply(self.command)
        self.assertEqual(first["receipt"]["status"],"verified")
        self.assertEqual(self.gate().apply(self.command),first)
        self.assertEqual(self.gate().apply(dict(self.command,action="ignore"))["receipt"]["reason"],"operation_conflict")
        self.assertEqual(self.calls.call_count,1)
        self.assertEqual(self.calls.call_args.args[0]["bubbles"],self.command["bubbles"])
        self.assertEqual(self.calls.call_args.args[0]["stickerId"],"sample")
        self.assertEqual(self.gate().lookup("first"),first["receipt"])

    def test_unknown_fences_new_operation_on_same_version(self):
        self.assertEqual(self.gate(False).apply(self.command)["receipt"]["status"],"unknown")
        self.assertEqual(self.gate().apply(dict(self.command,operationId="second"))["receipt"]["status"],"unknown")
        self.assertEqual(self.calls.call_count,1)

    def test_crash_then_restart_does_not_dispatch(self):
        self.calls.side_effect=KeyboardInterrupt
        with self.assertRaises(KeyboardInterrupt):
            self.gate().apply(self.command)
        self.assertEqual(self.gate().apply(self.command)["receipt"]["status"],"unknown")
        self.assertEqual(self.calls.call_count,1)

    def test_checked_again_just_before_dispatch(self):
        newer=dict(self.snap,items=[dict(self.card,itemVersion="new")])
        gate=self.gate(reload=Mock(side_effect=[self.snap,newer]))
        self.assertEqual(gate.apply(self.command)["receipt"]["status"],"stale")
        self.calls.assert_not_called()

    def test_old_and_malicious_cards_blocked(self):
        for change in ({"accountRole":"secondary"},{"itemVersion":"v2"},{"rowKey":"other"},
                       {"stickerId":"other"},{"optionsVersion":"changed"},{"bubbles":["第二段","第一段"]},
                       {"bubbles":["第一段","第二段 "]},{"choice":"D"},{"confirmed":1},
                       {"choice":"D","bubbles":["x"*181],"stickerId":None},{"createdAtMs":(self.now-501)*1000}):
            self.assertFalse(validate_command(dict(self.command,**change),self.snap)["ok"],list(change))
        for change in ({"completeness":"partial"},{"countsComplete":False},{"expiresAtMs":123},
                       {"isCurrent":False},{"contract":"wechat-todo-readonly/v2"}):
            self.assertFalse(validate_command(self.command,dict(self.snap,**change))["ok"])

    def test_missing_binding_blocks_only_one_row(self):
        item={"row_key":"primary:P1","account_role":"primary","item_version":"v1","display_id":"P1",
              "ledger_status":"open","state":"open","priority":2,"waiting_since":self.now}
        anchor={"account":"own","target":"friend","mid":"3","stamp":self.now,"id":1}
        supplied={**anchor,"rowKey":"primary:P1","accountRole":"primary","itemVersion":"v1",
                  "messages":[{**anchor,"is_self":False,"local_id":3,"create_time":self.now,"content":"收到请回复"}]}
        for change in ({"account":"other"},{"target":"other"},{"mid":"4"},{"stamp":self.now-1}):
            self.assertNotEqual(scoped_version(anchor,item),scoped_version(dict(anchor,**change),item))
            snap=compose_snapshot({"source_at":self.now,"completeness":"complete","counts_complete":True,
                                   "counts":{"total":1},"items":[item]},anchors={"primary:P1":anchor},
                      conversation_for=lambda _:dict(supplied,**change),generator=good,
                      accounts=[{"accountRole":r,"account":a,"displayName":"Name"} for r,a in
                                (("primary","own"),("secondary","second"))])
            self.assertEqual(snap["items"][0]["messages"],[])
            self.assertEqual(snap["counts"]["total"],1)
            self.assertFalse(snap["items"][0]["bindingComplete"])

    def test_oldest_scan_blocks_generation_before_provider(self):
        spy=Mock()
        result=to_phone_snapshot({"completeness":"complete","source_at":self.now,"scan_at_min":self.now-4601,
            "items":[{"account_role":"primary","messages":[{"at":self.now,"text":"hey"}],"_bound":True}]},
            generator=spy)
        self.assertEqual(result["completeness"],"stale")
        spy.assert_not_called()

    def test_media_round_is_not_silently_truncated(self):
        items=[{"at":self.now,"local_id":i,"content":str(i)} for i in reversed(range(20))]
        items.extend([{"at":self.now+3600,"kind":"voice","transcript":"转写"},
                      {"at":self.now+3601,"kind":"image","preview":"https://invalid.example/"},
                      {"at":self.now+3602,"kind":"sticker","preview":"data:image/svg+xml;base64,PHN2Zz4="},
                      {"at":self.now+3603,"kind":"video"},{"at":self.now+3604,"text":"长"*1100},
                      {"at":self.now+3605,"type":"10000","content":"拍了拍"}])
        rows=normalize_messages(items)
        self.assertEqual(len(rows),25)
        self.assertEqual([x["text"] for x in rows[:20]],list(map(str,range(20))))
        self.assertEqual([x["kind"] for x in rows[20:24]],["voice","image","sticker","video"])
        self.assertEqual(rows[20]["text"],"转写")
        self.assertTrue(rows[20]["gapBefore"])
        self.assertNotIn("preview",rows[21])
        self.assertNotIn("preview",rows[22])
        self.assertEqual(len(rows[-1]["text"]),1100)

    def test_protected_samples_never_in_summary(self):
        p=profile_summary({"memory":["本人回复样本：测试","wxid_synthetic","普通线索"],"localExamples":["private"]})
        self.assertEqual(p["memory"],["普通线索"])
        self.assertNotIn("localExamples",p)
        self.assertFalse(sticker_allowed({"stickerFrequency":"off"},1))
        self.assertFalse(sticker_allowed({},self.now-299,now=self.now))
        self.assertTrue(sticker_allowed({},self.now-300,now=self.now))
        self.assertFalse(sticker_allowed({},self.now-330,now=self.now,minimum_seconds=2100))

    def test_preview_promotion_prompts_and_protected_requests(self):
        from wechat_todo_v3 import is_promotion
        from dialogue_model import model_input
        def msg(body):
            return {"kind":"text","text":body,"direction":"in"}
        for body in ("年终盛典活动价格低至299，私信发福利", "活动力度很大，周末来看看，可面诊了解、安排免费接车"):
            self.assertTrue(is_promotion([msg(body)]))
            self.assertFalse(is_promotion([msg(body),msg("我想退款，帮我看看")]))
            self.assertFalse(is_promotion([msg(body),msg("有点疼痛，术后怎么处理")]))
        self.assertFalse(is_promotion([msg("活动价多少钱？可以帮我预约吗")]))
        prompt=json.loads(model_input({"messages":[msg("现在方便吗")],
             "context":[dict(msg("隐藏"),masked=True),dict(msg("前文"),direction="out")]}))
        self.assertEqual(prompt["context"],[dict(speaker="out",text="前文")])

    def test_app_brain_has_exact_receipt_and_never_calls_desktop_model(self):
        db=profiles.connect(self.home/"profiles.sqlite")
        self.addCleanup(db.close)
        scope=version_of("demo","contact")
        def refresh(db):
            saved=db.execute("SELECT body,options_version FROM suggestions").fetchone()
            if saved:
                self.card.update(json.loads(saved["body"]),optionsVersion=saved["options_version"])
            return self.snap,{"primary:P1":scope},{"primary:P1":{"previous_own":[]}}
        cmd={k:self.command[k] for k in ("createdAtMs","rowKey","accountRole","itemVersion","operationId")}
        cmd.update(action="regenerate",route="brain",directions=[],instruction="",brainOptions=good())
        model=Mock(side_effect=AssertionError())
        r=process(cmd,db,home=self.home,refresh=refresh,model=model)
        self.assertEqual(r["status"],"verified")
        self.assertEqual(r["suggestionSource"],"brain")
        self.assertEqual(len(r["options"]),3)
        self.assertEqual(process({"action":"receipt","operationId":"first"},db,home=self.home),r)
        self.assertEqual(process(cmd,db,home=self.home,refresh=refresh,model=model),r)
        self.assertEqual(db.execute("SELECT count(*) FROM suggestions").fetchone()[0],1)
        model.assert_not_called()
        self.assertFalse(validate_command(dict(cmd,route="dot"),self.snap)["ok"])

    def test_auto_reply_switch_is_independent_confirmed_and_versioned(self):
        from reply_settings import control
        state=dict(enabled=False,listener_enabled=True,contact_override_count=2,mode_epoch=8)
        def set_mode(target):
            state.update(enabled=target,mode_epoch=state["mode_epoch"]+1)
        setter=Mock(side_effect=set_mode)
        def run(cmd):
            return control(cmd,lambda:state.copy(),setter,path=self.home/"demo.sqlite")
        self.assertFalse(run({"action":"read"})["enabled"])
        cmd=dict(action="set",enabled=True,expectedEpoch=8,confirmed=True,
                 operationId="demo-test",createdAtMs=int(time.time()*1000))
        for change in ({"expectedEpoch":7},{"confirmed":False},{"enabled":"false"},{"apiKey":"fake"}):
            self.assertFalse(run(dict(cmd,**change))["ok"])
        setter.assert_not_called()
        r=run(cmd)
        self.assertEqual(r,run(cmd))
        self.assertTrue(r["enabled"])
        self.assertEqual(r["overrideCount"],2)
        self.assertFalse(run(dict(cmd,enabled=False))["ok"])
        setter.assert_called_once_with(True)

    def test_route_falls_back_after_repeat_check(self):
        dot=Mock(return_value=good())
        api=Mock(return_value=[{"action":"1","bubbles":["看到啦"]},*good()[1:]])
        gen=ReplyGenerator(api=api,dot=dot)
        opts,err=build_options(generator=gen,account_role="primary",target_key="primary:P1",messages=[],
                               previous_text=good()[0]["bubbles"][0])
        self.assertIsNone(err)
        self.assertEqual((gen.selected,len(opts)),("api",3))
        self.assertEqual(gen.attempts[0][1],"previous_message_repeat")
        self.assertFalse(build_options(generator=lambda **k:[{"action":str(i),"text":"ok"+"!"*i}
            for i in range(3)],account_role="primary",target_key="test",messages=[])[0])

    def test_api_and_dot_wire_protocol_locally(self):
        args=dict(messages=self.card["messages"],target_key="never-share-key",account_role="primary")
        body=json.dumps({"options":good()})
        opener=Mock()
        opener.open.return_value=io.BytesIO(json.dumps({"choices":[{"message":{"content":body}}]}).encode())
        route=api_route("https://example.invalid/v1/chat/completions","fixture","example-model",opener=opener)
        self.assertEqual(route(**args),good())
        request=opener.open.call_args.args[0]
        self.assertNotIn(b"never-share-key",request.data)
        self.assertEqual(request.headers["Authorization"],"Bearer fixture")
        execute=Mock(return_value=SimpleNamespace(returncode=0,stdout=json.dumps({"ok":True,
            "provider":"dot_bridge_lion","request_id":"fixture","assistant_text":body})))
        self.assertEqual(dot_route(self.home,execute=execute)(**args),good())
        self.assertNotIn("never-share-key",execute.call_args.kwargs["input"])
        with self.assertRaises(ValueError):
            api_route("http://example.invalid/api","fixture","example-model")

    def test_profile_edit_and_rollback_verified_by_reopening(self):
        store=self.home/"profiles.sqlite"
        db=profiles.connect(store)
        self.addCleanup(db.close)
        scope=version_of("fixture-account","fixture-peer")
        def refresh(db):
            self.card["profile"]=profile_summary(profiles.load_profile(db,scope))
            return self.snap,{"primary:P1":scope},{}
        base={k:v for k,v in self.command.items() if k in ("createdAtMs","itemVersion","rowKey","accountRole","confirmed")}
        def edit(op,v,**changes):
            return process(dict(base,action="profile",operationId=op,profileVersion=v,**changes),
                           db,home=self.home,refresh=refresh)
        a=edit("a",0,style="自然",intimacy="克制",stickerFrequency="less")
        self.assertEqual(a["status"],"verified")
        self.assertEqual(edit("b",1,style="热情")["status"],"verified")
        self.assertEqual(edit("c",1,style="旧")["status"],"stale")
        self.assertEqual(edit("d",2,restoreVersion=1)["status"],"verified")
        db2=profiles.connect(store)
        self.addCleanup(db2.close)
        p=profiles.load_profile(db2,scope)
        self.assertEqual((p["style"],p["version"]),("自然",3))
        self.assertFalse(profiles.load_profile(db2,"other").get("style"))
        self.assertEqual(process({"operationId":"a","action":"receipt"},db,home=self.home),a)
