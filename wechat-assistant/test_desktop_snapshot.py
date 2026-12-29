"""Local fixtures only, with an in-memory Canonical and a simulated avatar origin."""
import io
import json
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from email.message import Message
from pathlib import Path
from unittest.mock import patch

from PIL import Image

import desktop_snapshot as ds


class DesktopSnapshotTests(unittest.TestCase):
    def test_history_is_ordered_bound_and_separate_from_current_round(self):
        db=sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory=sqlite3.Row
        db.executescript("""
            CREATE TABLE messages(account_wxid,chat_wxid,sender_wxid,local_id,local_type,
                                  sort_seq,create_time,message_text,server_id);
            CREATE INDEX ix_messages_account_chat_head ON messages(account_wxid,chat_wxid,create_time,sort_seq);
        """)
        def add(n,account="me",target="peer",sender="peer",kind=1):
            db.execute("INSERT INTO messages VALUES (?,?,?,?,?,?,?,?,?)",
                       (account,target,sender,n,kind,n,100+n,str(n),n))
        for n in range(1,17):
            add(n,sender="peer" if n%2 else "me")
        add(17,account="other")
        add(18,target="other")
        add(19,sender="system",kind=10000)
        add(20)
        add(21)
        row=dict(row_key="primary:P1",account_role="primary",item_version="v1")
        anchor=dict(account="me",target="peer",first_at=120,mid=21,stamp=121)
        result=ds.conversation(db,row,anchor,{})
        self.assertTrue(result["contextComplete"])
        self.assertEqual([m["local_id"] for m in result["context"]],list(range(5,17)))
        self.assertEqual([m["is_self"] for m in result["context"]],[False,True]*6)
        self.assertEqual([m["local_id"] for m in result["messages"]],[20,21])
        self.assertEqual(result["previous_own"],["16","14"])
        add(17,sender="stranger")
        partial=ds.conversation(db,row,anchor,{})
        self.assertFalse(partial["contextComplete"])
        self.assertNotIn(17,[m["local_id"] for m in partial["context"]])
        add(22,sender="me")
        self.assertIsNone(ds.conversation(db,row,anchor,{}))

    def test_missing_index_head_requires_matching_account_contact_and_direction(self):
        from unittest.mock import Mock
        anchor=dict(account="me",target="peer",mid=42,first_at=120,stamp=121)
        reader=Mock()
        msgs=[dict(local_id=i+41,create_time=120+i,sender_username="peer",type_code=1,
                   sort_seq=i,is_self=False,direction_known=True,content="fixture") for i in range(2)]
        result=dict(ok=True,account_wxid="me",user="peer",messages=msgs)
        source=reader.return_value
        source.weixin_read_messages_cached.return_value=dict(ok=False)
        source.weixin_read_messages_head.return_value=result
        self.assertEqual(len(ds.fresh_turn(anchor,reader)),2)
        for change in (dict(account_wxid="other"),dict(user="other"),dict(messages=msgs[1:]),
                       dict(messages=msgs[:1]),dict(messages=[msgs[0],dict(msgs[1],is_self=True)])):
            source.weixin_read_messages_head.return_value=dict(result,**change)
            self.assertEqual(ds.fresh_turn(anchor,reader),[])

    def test_published_turn_accepts_verified_labels_and_exact_head_only(self):
        anchor=dict(account="me",target="peer",mid=42,first_at=120,stamp=121)
        state={"runtime_snapshot_bindings":{"one":dict(account_wxid="me",lane="hourly",
                                                      snapshot_epoch=122,created_at=123)}}
        first=dict(local_id=41,create_time=120,sender_username="peer",type="文本",
                   sort_seq=0,is_self=False,direction_known=True,content="fixture")
        last=dict(first,local_id=42,create_time=121,sort_seq=1)
        chat=dict(target_id="peer",messages=[last,first])
        snapshot=dict(account_wxid="me",ok=True,collected_at_epoch=122,conversations=[chat])
        with patch.object(Path,"is_file",return_value=True),patch.object(ds,"read_json",return_value=snapshot):
            for label,code in (("文本",1),("图片",3),("动画表情",47),("文件/链接/卡片",49)):
                last["type"]=label
                turn=ds.published_turn(state,anchor)
                self.assertEqual([m["local_type"] for m in turn],[1,code])
                self.assertEqual([m["local_id"] for m in turn],[41,42])
            last.update(type="文本",type_code=1)
            for bad in ([],[last],[first],[first,last,last],[None,last],
                        [dict(first,sender_username="other"),last],[first,dict(last,is_self=True)],
                        [first,dict(last,local_id=44)],[first,dict(last,type_code=3)]):
                chat["messages"]=bad
                self.assertEqual(ds.published_turn(state,anchor),[])

    def test_bad_published_message_falls_back_to_bound_reader_or_stays_unbound(self):
        from unittest.mock import Mock
        anchor=dict(account="me",target="peer",mid=42,first_at=120,stamp=120)
        row=dict(row_key="primary:P1",account_role="primary",item_version="v1")
        state={"runtime_snapshot_bindings":{"one":dict(account_wxid="me",lane="hourly",
                                                      snapshot_epoch=122,created_at=123)}}
        msg=dict(local_id=42,create_time=120,sender_username="peer",type="文本",
                 sort_seq=1,is_self=False,direction_known=True,content="fixture")
        chat=dict(target_id="peer")
        snapshot=dict(account_wxid="me",ok=True,collected_at_epoch=122,conversations=[chat])
        reader,db=Mock(),Mock()
        db.execute.return_value.fetchall.return_value=[]
        db.execute.return_value.__iter__=Mock(return_value=iter(()))
        cached=reader.return_value.weixin_read_messages_cached
        with patch.object(Path,"is_file",return_value=True),patch.object(ds,"read_json",return_value=snapshot):
            for change in (dict(type="unknown"),dict(type=None),dict(local_id=None),dict(type_code=False),
                           dict(sort_seq="x"),dict(create_time=None),dict(content=None)):
                chat["messages"]=[dict(msg,**change)]
                cached.return_value=dict(ok=True,account_wxid="me",user="peer",messages=[msg])
                turn=ds.conversation(db,row,anchor,state,reader)
                self.assertEqual(turn["fallback"],"account_reader")
                self.assertEqual(turn["messages"][0]["type"],"1")
                cached.return_value["messages"]=chat["messages"]
                self.assertIsNone(ds.conversation(db,row,anchor,state,reader))

    def test_avatar_scope_rotation_and_only_known_cdn(self):
        url="https://wx.qlogo.cn/mmhead/demo/photo/132"
        def opened(request,timeout):
            self.assertFalse(request.has_header("Cookie"))
            data=io.BytesIO()
            Image.new("RGB",(256,256)).save(data,format="PNG")
            data.seek(0)
            data.status=200
            data.headers=Message()
            data.headers["Content-Type"]="image/png"
            return data
        with tempfile.TemporaryDirectory() as home,patch.object(ds,"HOME",Path(home)), \
                patch.object(ds.urllib.request,"build_opener") as opener:
            opener.return_value.open.side_effect=opened
            for bad in (None,"http://wx.qlogo.cn/mmhead/demo/photo/132",
                        url.replace("cn/","cn.example/"),url+"?id=1",url+"/../another"):
                self.assertIsNone(ds.account_avatar("a",bad))
            opener.assert_not_called()
            self.assertIsNone(ds._NoRedirect().redirect_request(None,None,302,None,None,url))
            image=ds.account_avatar("a",url)
            self.assertTrue(image.startswith("data:image/jpeg;base64,"))
            self.assertEqual(image,ds.account_avatar("a",url))
            self.assertEqual(opener.call_count,1)
            ds.account_avatar("b",url)
            ds.account_avatar("a",url.replace("photo","new"))
            self.assertEqual(opener.call_count,3)
            self.assertIsNone(ds.account_avatar("b",url,target="peer",cache_only=True))
            ds.account_avatar("b",url,target="peer")
            self.assertTrue(ds.account_avatar("b",url,target="peer",cache_only=True))
            self.assertIsNone(ds.account_avatar("a",url,target="peer",cache_only=True))
            self.assertIsNone(ds.account_avatar("b",url,target="different",cache_only=True))
            for f in (Path(home)/"avatars").glob("*.json"):
                self.assertNotIn(url,f.read_text())

    def test_exact_contact_avatar_lookup_excludes_duplicate_and_other_account(self):
        with tempfile.TemporaryDirectory() as home,patch.object(ds,"BASE",Path(home)), \
                patch.object(ds,"directory_for",side_effect=lambda a:Path(home)/a):
            for a in ("first","second"):
                root=Path(home)/"reader-cache"/"published"/a
                root.mkdir(parents=True)
                with closing(sqlite3.connect(root/"contact__contact.db")) as db,db:
                    db.execute("CREATE TABLE contact(username,nick_name,small_head_url)")
                    db.executemany("INSERT INTO contact VALUES (?,'same nickname',?)",
                                   [(a,a),("peer",a+"-friend"),("ambiguous","x"),
                                    ("ambiguous","y"),("unrequested","z")])
            urls={}
            for a in ("first","second"):
                _,_,urls[a]=ds.contacts(a,peers={"peer","ambiguous","absent"})
                self.assertEqual(urls[a],{a:a,"peer":a+"-friend"})
            rows={i:{"account":a,"target":"peer"} for i,a in enumerate(urls)}
            with patch.object(ds,"account_avatar",side_effect=lambda a,url,**kw:url):
                ds.fill_avatars([],rows,urls)
            self.assertEqual([r["avatar"] for r in rows.values()],["first-friend","second-friend"])

    def test_unavailable_network_does_not_hold_up_snapshot(self):
        release,finished=threading.Event(),threading.Event()
        def blocked(a,url,cache_only=False,**kwargs):
            if cache_only:
                return None
            release.wait(timeout=1)
            finished.set()
            return "late"
        rows={"key":{"account":"first","target":"peer"}}
        with patch.object(ds,"account_avatar",side_effect=blocked):
            try:
                ds.fill_avatars([],rows,{"first":{"peer":"url"}},budget=.05)
                self.assertFalse(finished.is_set())
            finally:
                release.set()
            self.assertTrue(finished.wait(timeout=1))
            self.assertNotIn("avatar",rows["key"])

    def test_fill_previews_requires_unique_account_chat_local_id(self):
        db=sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.row_factory=sqlite3.Row
        db.executescript("""
            CREATE TABLE messages(account_wxid,chat_wxid,local_id,create_time,local_type,sort_seq);
            CREATE INDEX ix_messages_account_chat_head
              ON messages(account_wxid,chat_wxid,create_time,sort_seq,local_id);
        """)
        db.execute("INSERT INTO messages VALUES (?,?,?,?,?,?)",("me","peer",11,100,3,1))
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            previous=ds.BASE
            ds.BASE=root
            try:
                path=root/"vision-cache"/"acct"/"peer"/"11_normal.jpg"
                path.parent.mkdir(parents=True)
                Image.new("RGB",(12,12),(8,120,180)).save(path,format="JPEG")
                msg={"account":"me","target":"peer","type":"3","local_id":11,
                     "create_time":100,"content":"<img>"}
                chats={"one":{"account":"me","target":"peer","messages":[msg],"context":[]}}
                with patch.object(ds,"directory_for",return_value=Path("acct")):
                    ds.fill_previews(db,chats)
                self.assertIn("preview",msg)
                db.execute("INSERT INTO messages VALUES (?,?,?,?,?,?)",("me","peer",11,101,3,2))
                msg.pop("preview",None)
                with patch.object(ds,"directory_for",return_value=Path("acct")):
                    ds.fill_previews(db,chats)
                self.assertNotIn("preview",msg)
            finally:
                ds.BASE=previous
    def test_sticker_cache_uses_exact_message_when_local_id_repeats(self):
        db=sqlite3.connect(":memory:")
        self.addCleanup(db.close)
        db.executescript("""
            CREATE TABLE messages(account_wxid,chat_wxid,local_id,create_time,local_type,sort_seq,message_text);
            CREATE INDEX ix_messages_account_chat_head
                ON messages(account_wxid,chat_wxid,create_time,sort_seq,local_id);
            INSERT INTO messages VALUES ('me','peer',11,100,47,1,'this');
            INSERT INTO messages VALUES ('me','peer',11,101,47,2,'other');
        """)
        with tempfile.TemporaryDirectory() as folder:
            path=Path(folder)/"example.jpg"
            Image.new("RGB",(8,8)).save(path)
            msg=dict(account="me",target="peer",type="47",local_id=11,create_time=100,content="this")
            chats={"one":dict(account="me",target="peer",messages=[msg],context=[])}
            with patch.object(ds,"directory_for",return_value=Path("acct")),patch.object(ds,"_preview_paths",return_value=[path]):
                ds.fill_previews(db,chats)
                self.assertIn("preview",msg)
                msg.pop("preview")
                msg["content"]="other"
                ds.fill_previews(db,chats)
                self.assertNotIn("preview",msg)

    def test_budget_sheds_oldest_history_before_current_round(self):
        current=[{"atMs":999,"text":"keep"}]
        row={"context":[{"atMs":1,"text":"a"*300},{"atMs":2,"text":"b"}],
             "contextComplete":True,"messages":current}
        data={"items":[row],"issues":[]}
        with patch.object(ds,"BUDGET",240):
            ds._fit_snapshot(data)
        self.assertLess(len(json.dumps(data)),240)
        self.assertFalse(row["contextComplete"])
        self.assertEqual(row["context"],[{"atMs":2,"text":"b"}])
        self.assertEqual(row["messages"],[{"atMs":999,"text":"keep"}])
