"""No real model, device, or ledger: exercise a complete background pass in SQLite."""
import copy
import json
from pathlib import Path
from contextlib import closing
import sqlite3
import tempfile
import time
import unittest
from unittest.mock import Mock, patch

import suggestion_fill as fill
from wechat_todo_v3 import ReplyGenerator, version_of


class FillTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.db = fill.profiles.connect(self.home/"profile.sqlite")
        self.addCleanup(self.db.close)
        self.enterContext(patch.object(fill.ds,"HOME",self.home))
        self.permission=self.home/"automatic-drafts.json"
        self.permission.write_text('{"route":"assistant","policy":"private-text-v1","enabled":true}')
        self.launch = self.enterContext(patch.object(fill,"_launch"))
        self.latest = self.enterContext(patch.object(fill,"_latest",return_value=True))
        self.model = Mock(return_value=[
            {"action":"接住","bubbles":["好，我看到了"]},
            {"action":"推进","bubbles":["我先整理一下","再确认顺序"]},
            {"action":"建议","bubbles":["可以优先试试第二种办法"]}])
        self.forbidden = Mock(side_effect=AssertionError("unrequested provider"))
        self.routes = self.enterContext(patch.object(fill,"routes",return_value=ReplyGenerator(
            local=self.model)))
        now = int(time.time()*1000)
        self.snapshot = dict(contract="wechat-todo/v3",actionScope="row-v1",completeness="complete",
            sourceAtMs=now,expiresAtMs=now+300000,enabledActions=["regenerate"],
            accounts=[dict(accountRole=role,online=True,lastScanMs=now,nameComplete=True)
                      for role in ("primary","secondary")],items=[])
        self.scopes,self.raw={},{}
        self.enterContext(patch.object(fill.ds,"collect",side_effect=lambda db:
            (copy.deepcopy(self.snapshot),dict(self.scopes),copy.deepcopy(self.raw))))
        self.item=self.add(1)

    def add(self,n,role="primary"):
        key=f"{role}:P{n}"
        peer="sample-contact"
        scope=version_of(role,peer)
        self.scopes[key]=scope
        self.raw[key]=dict(rowKey=key,accountRole=role,account=role,target=peer,previous_own=[])
        row=dict(rowKey=key,accountRole=role,itemVersion="card-"+str(n),state="open",
            enabledActions=["regenerate"],bindingComplete=True,messagesComplete=True,options=[],
            profile={"version":0,"style":"亲切"},context=[{"text":"前文","direction":"out","kind":"text"}],
            messages=[{"kind":"text","direction":"in","text":"下周有空见面吗？"}])
        self.snapshot["items"].append(row)
        return row

    def schedule(self):
        return fill.schedule(self.db,self.snapshot)

    def run_once(self):
        info=self.schedule()
        self.assertEqual(info["status"],"queued",info)
        return fill.run(self.db,self.launch.call_args.args[0])

    def previous(self,status):
        with closing(sqlite3.connect(self.home/"phone-operations.sqlite")) as ops, ops:
            ops.execute("CREATE TABLE operations(row_key TEXT,version TEXT,guarded INTEGER,receipt TEXT)")
            ops.execute("INSERT INTO operations VALUES (?,?,0,?)",(self.item["rowKey"],self.item["itemVersion"],
                        json.dumps(dict(action="regenerate",status=status))))

    def test_computer_assistant_route_once_and_scope_separation(self):
        self.previous("unavailable")
        self.add(2,"secondary")
        self.assertEqual(self.run_once()["stored"],2)
        self.assertEqual(self.launch.call_count,1)
        self.assertEqual(fill.run(self.db,self.launch.call_args.args[0])["status"],"not_owner")
        self.assertEqual(self.schedule()["status"],"current")
        for call in self.routes.call_args_list:
            self.assertEqual(call.args[1],"assistant")
        self.forbidden.assert_not_called()
        self.assertEqual(self.model.call_count,2)
        rows=self.db.execute("SELECT scope,body FROM suggestions").fetchall()
        self.assertEqual({r[0] for r in rows},set(self.scopes.values()))
        for _,body in rows:
            data=json.loads(body)
            self.assertTrue(data["autoFilled"])
            self.assertEqual(data["suggestionSource"],"local")
            self.assertEqual([o["key"] for o in data["options"]],list("ABC"))

    def test_unavailable_or_unknown_is_not_automatically_retried(self):
        self.model.side_effect=TimeoutError()
        self.assertEqual(self.run_once()["stored"],0)
        self.assertEqual(self.schedule()["status"],"current")
        self.assertEqual(self.model.call_count,1)
        self.item["itemVersion"]="next-turn"
        self.assertEqual(self.schedule()["status"],"queued")
        self.assertEqual(self.launch.call_count,2)
        self.forbidden.assert_not_called()

    def test_existing_unknown_or_confirmed_operation_never_replayed(self):
        self.previous("unknown")
        self.assertEqual(self.schedule()["status"],"current")
        with closing(sqlite3.connect(self.home/"phone-operations.sqlite")) as ops, ops:
            ops.execute("UPDATE operations SET receipt=?", (json.dumps(dict(action="regenerate",status="verified")),))
        self.assertEqual(self.schedule()["status"],"current")
        self.launch.assert_not_called()

    def test_no_automatic_remote_call_without_opt_in_or_after_revoke(self):
        self.assertEqual(self.schedule()["status"],"queued")
        self.permission.unlink()
        self.assertEqual(fill.run(self.db,self.launch.call_args.args[0])["stored"],0)
        for content in [None,'{}','bad json','{"route":"assistant","policy":"private-text-v1","enabled":false}']:
            if content:
                self.permission.write_text(content)
            self.assertEqual(self.schedule()["status"],"disabled")
        self.model.assert_not_called()
        self.launch.assert_called_once()

    def test_sensitive_history_and_memory_never_sent(self):
        self.item["context"][0]["text"]="这是病历信息"
        self.item["profile"]["memory"]=["支付密码","之前讨论行程"]
        self.assertEqual(self.run_once()["stored"],1)
        self.assertEqual(self.model.call_args.kwargs["context"],[])
        self.assertEqual(self.model.call_args.kwargs["profile"]["memory"],["之前讨论行程"])

    def test_live_inbound_uses_assistant_but_retained_thread_is_manual(self):
        self.item.update(state="live",liveOnly=True,currentHead=True)
        self.assertEqual(self.run_once()["stored"],1)
        self.assertEqual(self.routes.call_args.args[1],"assistant")
        self.item.update(itemVersion="new",state="continuous",continuityOnly=True,continuousChat=True)
        self.assertEqual(self.schedule()["status"],"current")
        self.item.update(state="live",currentHead=False)
        self.assertEqual(self.schedule()["status"],"current")
        self.assertEqual(self.model.call_count,1)

    def test_busy_and_batch_limit(self):
        for n in range(2,9):
            self.add(n)
        self.assertEqual(self.schedule()["count"],fill.BATCH_SIZE)
        self.assertEqual(self.schedule()["status"],"busy")
        self.assertEqual(self.launch.call_count,1)
        self.assertEqual(fill.run(self.db,self.launch.call_args.args[0])["stored"],fill.BATCH_SIZE)
        self.assertEqual(self.schedule()["count"],fill.BATCH_SIZE)

    def test_excluded_and_nontext_cards(self):
        original=copy.deepcopy(self.item)
        for field,value in [("options",[{"key":"A"}]),("assistantOptions",[{"key":"B"}]),("promotion",True),
                            ("state","deferred"),("messagesComplete",False),("bindingComplete",False),
                            ("enabledActions",[])]:
            self.snapshot["items"]=[dict(original,**{field:value})]
            self.assertEqual(self.schedule()["status"],"current",field)
        for variation in [dict(masked=True),dict(kind="image"),dict(direction="out"),dict(truncated=True),
                          dict(text="发个验证码"),dict(text="想退款"),dict(text="限时特惠快来抢购")]:
            self.snapshot["items"]=[dict(original,messages=[dict(original["messages"][0],**variation)])]
            self.assertEqual(self.schedule()["status"],"current",variation)
        self.snapshot["items"]=[original]
        self.snapshot["accounts"][0]["online"]=False
        self.assertEqual(self.schedule()["status"],"current")
        self.launch.assert_not_called()

    def test_new_assistant_or_manual_reply_wins_during_generation(self):
        def publish(**args):
            self.item["options"]=[{"key":"A","bubbles":["已确认原建议"]}]
            return self.model.return_value
        self.model.side_effect=publish
        self.assertEqual(self.run_once()["stored"],0)
        self.assertEqual(self.db.execute("SELECT count(*) FROM suggestions").fetchone()[0],0)

    def test_concurrent_manual_commit_is_never_overwritten(self):
        def publish(**args):
            with self.db:
                self.db.execute("INSERT INTO suggestions VALUES (?,?,?,0,?,1)",
                                (self.scopes[self.item["rowKey"]],self.item["itemVersion"],"manual","{}"))
            return self.model.return_value
        self.model.side_effect=publish
        self.assertEqual(self.run_once()["stored"],0)
        self.assertEqual(self.db.execute("SELECT options_version FROM suggestions").fetchone()[0],"manual")

    def test_queued_learning_defers_launch_and_interrupted_job_stays_fenced(self):
        with self.db:
            self.db.execute("INSERT INTO dialogue_refresh VALUES (1,'sample',?,'running',0)",(int(time.time()),))
        self.assertEqual(self.schedule()["status"],"learning")
        with self.db:
            self.db.execute("UPDATE dialogue_refresh SET state='complete'")
        self.assertEqual(self.schedule()["status"],"queued")
        token=self.launch.call_args.args[0]
        with self.db:
            self.db.execute("UPDATE suggestion_fill SET started=0,state='running'")
        self.add(2)
        self.assertEqual(self.schedule()["count"],1)
        self.assertEqual(fill.run(self.db,token)["status"],"not_owner")
        self.assertEqual(self.db.execute("SELECT state FROM suggestion_fill WHERE token=?",(token,)).fetchone()[0],"unknown")
        self.model.assert_not_called()

    def test_freshness_and_contact_scope_are_required(self):
        self.latest.return_value=False
        self.assertEqual(self.run_once()["stored"],0)
        self.latest.return_value=True
        self.item["itemVersion"]="fresh"
        self.scopes[self.item["rowKey"]]=version_of("other","sample-contact")
        self.assertEqual(self.run_once()["stored"],0)
        self.model.assert_not_called()


if __name__=="__main__":
    unittest.main()
