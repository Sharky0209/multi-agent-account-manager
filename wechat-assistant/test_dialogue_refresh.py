"""Anonymous fixtures for scoped learning and desktop draft routing. No real IPC."""
import json
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import dialogue_model as model
import dialogue_profiles as profiles
import dialogue_refresh as refresh


def connect():
    db=sqlite3.connect(":memory:")
    db.row_factory=sqlite3.Row
    return db


def examples():
    return [{"action":"回应","bubbles":["可以，等下看看"]},
            {"action":"提议","bubbles":["我先列一下清单"]},
            {"action":"表态","bubbles":["这个方向我觉得不错"]}]


class LearningTests(unittest.TestCase):
    def setUp(self):
        folder=tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root=Path(folder.name)
        self.db=profiles.connect(self.root/"profiles.sqlite")
        self.addCleanup(self.db.close)
        self.scope=profiles.version_of("account","peer")
        self.raw=dict(rowKey="primary:P1",accountRole="primary",account="account",target="peer",stamp=int(time.time())-30)
        self.cmd=dict(action="send",choice="D",confirmed=True,rowKey="primary:P1",accountRole="primary",itemVersion="v1",
                      operationId="proof-1",bubbles=["好呀，明天见"],displayedOptions=examples())
        self.proof=dict(verified=True,account="account",target="peer",operationId="proof-1",parts=[dict(text=self.cmd["bubbles"][0],messageId="123:1",at=int(time.time()))])
        self.index=connect()
        self.addCleanup(self.index.close)
        self.index.executescript("""
            CREATE TABLE messages(account_wxid,chat_wxid,local_id,server_id,sort_seq,sender_wxid,create_time,message_text,local_type);
            CREATE TABLE chats(account_wxid,chat_wxid,indexed_max_sort_seq,indexed_max_create_time);
        """)
        self.memory=connect()
        self.addCleanup(self.memory.close)
        self.memory.executescript("""
            CREATE TABLE reply_examples(target_id,sort_seq,local_id,create_time,text);
            CREATE TABLE confirmed_auto_outbound(target_id,local_id,observed_at);
            CREATE TABLE reply_feedback(id,account_wxid,target_id,source,suggested_a,suggested_b,suggested_c,actual_text);
            CREATE TABLE auto_reply_decisions(account_wxid,target_id,created_at);
            CREATE TABLE contacts(target_id,message_count,self_reply_count);
            CREATE TABLE memory_items(target_id,value,source_time,source_sort_seq,source_local_id,status,source_role,explicitness,expires_at,updated_at);
        """)
        self.enterContext(patch.dict(sys.modules,{
            "contact_memory":SimpleNamespace(_style_training_example_eligible=lambda target,text:True,account_memory_path=lambda a:a),
            "contact_dialogue_style":SimpleNamespace(_scene=lambda x:"other"),
            "fast_lane_reply":SimpleNamespace(classify_simple=lambda conv:("明天" not in conv["messages"][0]["content"],"fixture"),
                                        PERSONA={"account":"本账号对应语气"}),
            "contact_prompt":SimpleNamespace(get_prompt=lambda a,t:{"voice":"语速稍慢","boundaries":"密码不要说"}),
            "intimacy_mode":SimpleNamespace(contact_enabled=lambda a,t:False,_contact_profile=lambda a,t:{}),
        }))

    def add(self,local_id,sender,text):
        stamp=self.proof["parts"][0]["at"]
        seq=local_id+122
        self.index.execute("INSERT INTO messages VALUES(?,?,?,?,?,?,?,?,?)",("account","peer",local_id,1,seq,sender,stamp,text,1))
        if sender=="account":
            self.memory.execute("INSERT INTO reply_examples VALUES(?,?,?,?,?)",("peer",seq,local_id,stamp,text))
        self.index.execute("DELETE FROM chats")
        self.index.execute("INSERT INTO chats VALUES(?,?,?,?)",("account","peer",seq,stamp))

    def train(self):
        return profiles.train(self.db,self.index,self.memory,"account",{"peer"},int(time.time()),{})

    def test_verified_manual_updates_only_exact_scope_and_never_counts_twice(self):
        self.assertEqual(profiles.record_delivery(self.db,self.raw,self.cmd,self.proof)["learned"],1)
        self.assertEqual(profiles.record_delivery(self.db,self.raw,self.cmd,self.proof)["status"],"duplicate")
        self.add(1,"account",self.cmd["bubbles"][0])
        self.add(2,"peer","我喜欢喝咖啡")
        self.train()
        p=profiles.profile_summary(profiles.load_profile(self.db,self.scope))
        self.assertEqual(p["sampleCount"],1)
        self.assertIn("咖啡","".join(p["memory"]))
        self.assertNotIn("好呀，明天见",json.dumps(p,ensure_ascii=False))
        for a,t in [("other","peer"),("account","other")]:
            other=profiles.load_profile(self.db,profiles.version_of(a,t))
            self.assertFalse(other.get("sampleCount"))
            self.assertFalse(other.get("memory"))
        self.assertEqual(self.train()["updated"],0)

    def test_auto_and_unchanged_suggestions_never_enter_style(self):
        for i,choice in enumerate(("A","D"),1):
            text=examples()[i-1]["bubbles"][0]
            op=f"op{i}"
            proof=dict(self.proof,operationId=op,parts=[dict(self.proof["parts"][0],text=text,messageId=f"{i+122}:{i}")])
            cmd=dict(self.cmd,choice=choice,bubbles=[text],operationId=op)
            self.assertEqual(profiles.record_delivery(self.db,self.raw,cmd,proof)["learned"],0)
            self.add(i,"account",text)
        self.add(3,"account","这句是自动回复")
        self.memory.execute("INSERT INTO confirmed_auto_outbound VALUES('peer',3,12)")
        self.add(4,"account","不是本人写的")
        self.memory.execute("INSERT INTO reply_feedback VALUES(1,'account','peer','auto',NULL,NULL,NULL,'不是本人写的')")
        self.assertEqual(self.train()["sample_count"],0)

    def test_paused_profile_blocks_delivery_learning_and_train(self):
        profiles.store(self.db,self.scope,"",{"style":"自然","memory":[],"intimacy":"朋友","stickerFrequency":"less","sampleCount":0,"incomingCount":0,"excluded":0},{"memoryPaused":True},1)
        self.db.commit()
        self.assertEqual(profiles.record_delivery(self.db,self.raw,self.cmd,self.proof)["learned"],0)
        self.add(6,"account",self.cmd["bubbles"][0])
        profiles.train(self.db,self.index,self.memory,"account",{"peer"},int(time.time()),{})
        p=profiles.load_profile(self.db,self.scope)
        self.assertTrue(p["memoryPaused"])
        self.assertFalse(p.get("phoneStyle"))

    def test_wrong_operation_wrong_recipient_and_unknown_delivery_do_not_learn(self):
        for change in (dict(operationId="other"),dict(verified=False),dict(target="another"),dict(parts=[])):
            profiles.record_delivery(self.db,self.raw,self.cmd,dict(self.proof,**change))
        self.assertEqual(self.db.execute("SELECT count(*) FROM phone_reply_evidence").fetchone()[0],0)
        self.assertEqual(profiles.load_profile(self.db,self.scope)["version"],0)

    def test_memory_hint_requires_exact_source_and_expires(self):
        text="我平时喜欢骑车"
        self.add(3,"peer",text)
        stamp=self.proof["parts"][0]["at"]
        self.memory.execute("INSERT INTO memory_items VALUES(?,?,?,?,?,?,?,?,?,?)",
            ("peer",text,stamp,125,3,"active","contact","explicit",stamp+60,stamp))
        self.train()
        self.assertEqual(profiles.load_profile(self.db,self.scope)["verifiedHints"][0]["sourceId"],3)
        self.memory.execute("UPDATE memory_items SET value='我平时喜欢游泳',updated_at=updated_at+1")
        self.train()
        self.assertFalse(profiles.load_profile(self.db,self.scope)["verifiedHints"])
        self.memory.execute("UPDATE memory_items SET value=?,expires_at=?,updated_at=updated_at+1",(text,stamp-1))
        self.train()
        self.assertFalse(profiles.load_profile(self.db,self.scope)["verifiedHints"])

    def test_keep_manual_override_during_new_evidence_and_late_worker(self):
        self.add(1,"peer","我喜欢骑车")
        self.train()
        p=profiles.load_profile(self.db,self.scope)
        profiles.edit_profile(self.db,self.scope,dict(profileVersion=p["version"],style=p["style"],intimacy="同学"))
        profiles.record_delivery(self.db,self.raw,self.cmd,self.proof)
        p=profiles.load_profile(self.db,self.scope)
        self.assertIn("亲写",p["style"])
        self.assertEqual(p["intimacy"],"同学")
        profiles.edit_profile(self.db,self.scope,dict(profileVersion=p["version"],style="书面简短"))
        self.add(3,"peer","我喜欢咖啡")
        self.train()
        self.assertEqual(profiles.load_profile(self.db,self.scope)["style"],"书面简短")
        self.add(4,"peer","我喜欢海边")
        with self.assertRaises(RuntimeError):
            profiles.train(self.db,self.index,self.memory,"account",{"peer"},int(time.time()),{},worker="stale-owner")

    def test_worker_coalesces_updates_and_releases_failed_launch(self):
        active={self.raw["rowKey"]:self.raw}
        with patch.object(refresh.ds,"bindings",return_value=({},{"primary":"account"})), \
             patch.object(refresh,"_changed",return_value=True),patch.object(refresh,"_launch") as launch:
            launch.side_effect=OSError()
            self.assertEqual(refresh.schedule(self.db,active)["status"],"learning_unavailable")
            launch.side_effect=None
            self.assertEqual(refresh.schedule(self.db,active)["status"],"queued")
            self.assertEqual(refresh.schedule(self.db,active)["status"],"busy")
            self.assertEqual(launch.call_count,2)
            self.assertEqual(refresh.run(self.db,"wrong")["status"],"not_owner")
            refresh._finish(self.db,launch.call_args.args[0],"complete",1)
            with patch.object(refresh,"_changed",return_value=False):
                self.assertEqual(refresh.schedule(self.db,active)["status"],"current")
                self.assertEqual(launch.call_count,2)

    def test_computer_route_uses_current_classifier_and_cannot_fall_back_to_rules(self):
        local,dot=Mock(return_value=examples()),Mock(return_value=examples())
        args=dict(messages=[dict(direction="in",kind="text",text="一起玩吧")],profile=dict(
            style="口语",intimacy="同事",memory=["密码不能外传","2026年12月29日 · 对方曾说喜欢骑车（待核实）"]),
            directions=["更简短"],instruction="简短一点")
        engine=model.AssistantGenerator(local,dot,None,self.raw)
        self.assertIsNone(engine.generate(args,[])[1])
        self.assertEqual(engine.selected,"local")
        dot.assert_not_called()
        data=json.loads(model.model_input(local.call_args.kwargs))
        self.assertEqual(data["request"],"简短一点")
        self.assertEqual(data["directions"],["更简短"])
        self.assertEqual(data["contactStyle"],dict(voice="语速稍慢",persona="本账号对应语气"))
        self.assertEqual(len(data["memory"]),1)
        args["messages"][0]["text"]="明天几点出发"
        self.assertIsNone(engine.generate(args,[])[1])
        self.assertEqual(engine.selected,"dot")
        dot.side_effect=OSError()
        local.side_effect=TimeoutError()
        self.assertEqual(engine.generate(args,[])[0],[])
        self.assertEqual([a[0] for a in engine.attempts],["dot","local"])


if __name__=="__main__":
    unittest.main()
