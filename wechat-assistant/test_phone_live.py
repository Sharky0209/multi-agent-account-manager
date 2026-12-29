from contextlib import closing
import tempfile
import sqlite3
import time
import unittest
from pathlib import Path
from unittest.mock import Mock
import contact_reply
import phone_media
import wechat_todo_v3 as model
import dialogue_profiles as profiles


class Settings(unittest.TestCase):
    def test_exact_contact_and_inherit(self):
        api=Mock()
        state={"global_enabled":False,"explicit":False,"enabled":False}
        epoch=[0]
        api.auto_contact_status.side_effect=lambda a,t:dict(state)
        api.auto_global_status.side_effect=lambda:dict(mode_epoch=epoch[0])
        def apply(a,t,val=None,**kwargs):
            self.assertEqual((a,t),("account","peer"))
            epoch[0]+=1
            state.update(explicit=val is not None,enabled=bool(val))
        api.clear_auto_contact_override.side_effect=apply
        api.set_auto_contact_enabled.side_effect=apply
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"control.sqlite"
            def request(req):
                return contact_reply.control(req,api,lambda r:("account","peer","same name"),path)
            for i,mode in enumerate(["on","off","inherit"]):
                q=dict(action="set",contactKey="a"*32,accountRole="primary",mode=mode,operationId="operation"+str(i),
                    expectedEpoch=i,confirmed=True,createdAtMs=int(time.time()*1000))
                self.assertFalse(request({**q,"confirmed":False})["ok"])
                self.assertEqual(request(q)["mode"],mode)
                self.assertEqual(request(q)["mode"],mode)
                self.assertFalse(request({**q,"contactKey":"b"*32})["ok"])
                self.assertEqual(epoch[0],i+1)
            self.assertEqual(api.sync_auto_listener_task.call_count,3)

    def test_cards_and_no_external_entities(self):
        self.assertEqual(model.card_text("<msg><appmsg><type>57</type><title>new</title><refermsg><content>quote</content></refermsg></appmsg></msg>"),"[引用] · new · quote")
        self.assertEqual(model.card_text("<!DOCTYPE x><appmsg/>"),"")
        self.assertEqual(model.card_text("<appmsg><type>6</type><title><![CDATA[demo.pdf]]></title></appmsg>"),"[文件] · demo.pdf")

    def test_voice_never_changes_original_head(self):
        with closing(sqlite3.connect(":memory:")) as db:
            db.row_factory=sqlite3.Row
            db.executescript("""
            CREATE TABLE messages(account_wxid,chat_wxid,sender_wxid,local_id,local_type,create_time,message_text,server_id);
            CREATE INDEX ix_messages_account_chat_head ON messages(account_wxid,chat_wxid,create_time);
            INSERT INTO messages VALUES ('a','peer','peer',3,34,123,'<msg/>','94');
            INSERT INTO messages VALUES ('b','peer','peer',3,34,123,'<msg/>','95');
            """)
            turns={a:dict(account=a,target="peer",messages=[dict(account=a,target="peer",local_id=3,type="34",
                create_time=123,content="<msg/>")],context=[]) for a in ("a","b")}
            jobs=phone_media.hydrate(db,db,turns,"",True)
            self.assertEqual(len(jobs),2)
            db.execute("INSERT INTO phone_media VALUES(?,?,?,?,?,?,?)",(model.version_of("a","peer"),3,123,"34","94",0,"demo"))
            phone_media.hydrate(db,db,turns,"",False)
            self.assertEqual(turns["a"]["messages"][0]["content"],"<msg/>")
            self.assertEqual(model.normalize_messages(turns["a"]["messages"])[0]["text"],"demo")
            self.assertNotIn("transcript",turns["b"]["messages"][0])

    def test_memory_pause_and_clear_are_scoped_and_readable(self):
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"profiles.sqlite"
            with closing(profiles.connect(path)) as db:
                profiles.store(db,"scope-a","g",{"style":"自然","memory":["偏好咖啡"],"intimacy":"朋友","stickerFrequency":"less"},{},1)
                db.commit()
                p=profiles.edit_profile(db,"scope-a",{"profileVersion":1,"memoryPaused":True,"memoryCleared":False})
                self.assertTrue(p["memoryPaused"])
                p=profiles.edit_profile(db,"scope-a",{"profileVersion":2,"memory":["喜欢茶"],"memoryPaused":False,"memoryCleared":False,"resetStyle":True})
                self.assertEqual(p["memory"],["喜欢茶"])
                p=profiles.edit_profile(db,"scope-a",{"profileVersion":3,"memoryPaused":True,"memoryCleared":True})
                self.assertTrue(p["memoryCleared"])
                self.assertEqual(p["memory"],[])
                self.assertTrue(profiles.load_profile(db,"scope-a")["memoryPaused"])
                self.assertIsInstance(p["updatedAtMs"],int)
                self.assertIsInstance(p["memorySources"],list)
