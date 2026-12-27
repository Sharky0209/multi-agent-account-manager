"""Desktop-only WeChat projection. Reads two bound accounts, never writes production."""
from __future__ import annotations

import argparse
import base64
import io
import json
import os
import re
import sqlite3
import sys
import tempfile
import time
from collections import Counter
from contextlib import closing
from pathlib import Path

import dialogue_profiles as profiles
from dialogue_model import offline_drafts
from wechat_todo_readonly import _ledger_rows, build_snapshot, failure_snapshot
from wechat_todo_v3 import (PRIVATE, ROLES, build_options, to_phone_snapshot, version_of)
from wechat_todo_v3_producer import compose_snapshot

RT=Path("C:/Users/shark/.devspace/runtime/wechat-unanswered-assistant")
BASE=Path("C:/ProgramData/WeChatUnansweredAssistant")
CAN=Path("D:/WeixinGroupRelayData/weixin-message-canonical-v2.sqlite")
HOME=Path("D:/SharkyLocalData-20261228")
STORE=HOME/"dialogue.sqlite"
SNAPSHOT=HOME/"sharky-wechat-todo-snapshot.json"
TTL=4500  # one hourly scan, with 15 minutes for index publication
BUDGET=1_200_000
if str(RT) not in sys.path:
    sys.path.append(str(RT))


def readonly(path):
    db=sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=2)
    db.row_factory=sqlite3.Row
    db.execute("PRAGMA query_only=ON")
    return db


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def atomic_json(path,body):
    path.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",dir=path.parent,delete=False) as f:
        temp=Path(f.name)
        try:
            json.dump(body,f,ensure_ascii=False,separators=(",",":"))
            f.flush()
            os.fsync(f.fileno())
        finally:
            f.close()
    try:
        os.replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)


def bindings():
    from account_whitelist import whitelist
    from mode_state import read_state
    state=read_state()
    owner=(state.get("control") or {}).get("account_wxid")
    accounts=whitelist() or set()
    if not owner or owner not in accounts or len(accounts)!=2:
        raise ValueError("unknown_account_roster")
    return state,{ROLES[0]:owner,ROLES[1]:next(iter(accounts-{owner}))}


def directory_for(account):
    root=Path("D:/weixinfiles/xwechat_files")
    roots=[p for p in root.iterdir() if p.is_dir() and (p.name==account or p.name.startswith(account+"_"))]
    if len(roots)!=1:
        raise ValueError("ambiguous_account_directory")
    return roots[0]


def contacts(account, *, roster=False):
    from contact_historical_timeline import eligible
    key=directory_for(account).name
    paths=[p for p in (BASE/"reader-cache").glob("*/"+key+"/contact__contact.db") if p.is_file()]
    newest=max(paths,key=lambda p:p.stat().st_mtime_ns,default=None)
    if not newest:
        return None,set()
    with closing(readonly(newest)) as db:
        own=db.execute("SELECT nick_name FROM contact WHERE username=?",(account,)).fetchall()
        name=own[0][0] if len(own)==1 and own[0][0]!=account else None
        targets=set()
        if roster:
            rows=db.execute("""SELECT username FROM contact WHERE (flag&1)=1 AND delete_flag=0
                               AND verify_flag=0 AND username<>?""",(account,))
            targets={row[0] for row in rows if eligible(row[0])}
    return name,targets


def _image(path):
    from PIL import Image, ImageOps
    try:
        with Image.open(path) as image:
            if image.width*image.height>24_000_000:
                return None
            image.thumbnail((512,512))
            output=io.BytesIO()
            ImageOps.exif_transpose(image).convert("RGB").save(output,format="JPEG",quality=74)
            if output.tell()<=85000:
                return "data:image/jpeg;base64,"+base64.b64encode(output.getvalue()).decode("ascii")
    except (OSError,ValueError,Image.DecompressionBombError):
        return None
    return None


def cached_preview(account,target,message):
    from wechat_vision import _image_attrs
    root=directory_for(account)
    digest=_image_attrs(message["content"]).get("md5","")
    if not re.fullmatch("[a-fA-F0-9]{32}",digest):
        return None
    if message["type"]=="47":
        path=BASE/"vision-cache"/"inbound-stickers"/root.name/(digest.lower()+".jpg")
        return _image(path) if path.is_file() else None
    safe=lambda value:re.sub(r"[^A-Za-z0-9_.-]","_",value)[:64]
    if safe(root.name)!=root.name or safe(target)!=target:
        return None
    for variant in ("hd","normal","thumb"):
        path=BASE/"vision-cache"/root.name/target/f"{message['local_id']}_{variant}.jpg"
        if path.is_file():
            return _image(path)
    return None


def published_turn(state,anchor):
    """Resolve only an already-published hourly read for this exact missing head."""
    a,t=anchor["account"],anchor["target"]
    candidates=[(k,b) for k,b in state.get("runtime_snapshot_bindings",{}).items()
        if b.get("account_wxid")==a and b.get("lane")=="hourly" and
        b.get("snapshot_epoch",0)>=anchor["stamp"] and re.fullmatch("[a-zA-Z0-9_-]+",k)]
    for key,meta in sorted(candidates,key=lambda x:x[1]["created_at"],reverse=True)[:6]:
        path=BASE/"runtime-snapshots"/(key+".json")
        if not path.is_file():
            continue
        snapshot=read_json(path)
        if (snapshot.get("account_wxid")!=a or snapshot.get("ok") is not True or
            snapshot.get("collection_degraded") or meta["snapshot_epoch"]!=snapshot.get("collected_at_epoch")):
            continue
        matches=[co for co in snapshot.get("conversations",[]) if co.get("target_id")==t]
        if len(matches)!=1:
            continue
        msgs=[m for m in matches[0].get("messages",[]) if m.get("create_time",0)>=anchor["first_at"]]
        if not msgs or not all(m.get("is_self") is False and m.get("direction_known") is True and
                           m.get("sender_username")==t for m in msgs):
            return []
        return [dict(m,sender_wxid=t,local_type=int(m["type_code"]),message_text=m.get("content"))
                for m in sorted(msgs,key=lambda x:(x["create_time"],x["sort_seq"],x["local_id"]))]
    return []


def conversation(db,row,anchor,state):
    """Require a unique inbound ledger head and no intervening authored turn."""
    a,t=anchor["account"],anchor["target"]
    if a==t or t.endswith("@chatroom") or t.startswith("gh_") or not anchor["first_at"]:
        return None
    raw=db.execute("""SELECT sender_wxid,local_id,local_type,sort_seq,create_time,message_text,server_id
        FROM messages WHERE account_wxid=? AND chat_wxid=? AND create_time>=?
        ORDER BY create_time,sort_seq,local_id""",(a,t,anchor["first_at"])).fetchall()
    fallback=False
    if not raw or raw[-1]["create_time"]<anchor["stamp"]:
        newer=published_turn(state,anchor)
        if newer and all(any(m["local_id"]==r["local_id"] and m["create_time"]==r["create_time"]
                      and m["sender_wxid"]==r["sender_wxid"] for m in newer) for r in raw):
            raw=newer
            fallback=True
    current=[]
    seen=set()
    for m in raw:
        tcode=str(m["local_type"] & 0xffffffff)
        if tcode in ("10000","10002") and "拍了拍" in (m["message_text"] or ""):
            continue
        if m["sender_wxid"]!=t or not m["local_id"] or m["local_id"] in seen:
            return None
        seen.add(m["local_id"])
        msg={"account":a,"target":t,"type":tcode,"create_time":m["create_time"],
             "sort_seq":m["sort_seq"],"is_self":False,"local_id":m["local_id"],
             "content":m["message_text"] or ""}
        if tcode in ("3","47"):
            msg["preview"]=cached_preview(a,t,msg)
        current.append(msg)
    if (not current or str(current[-1]["local_id"])!=str(anchor["mid"]) or
            current[-1]["create_time"]!=anchor["stamp"] or current[0]["create_time"]!=anchor["first_at"]):
        return None
    previous=db.execute("""SELECT message_text FROM messages INDEXED BY ix_messages_account_chat_head WHERE account_wxid=? AND chat_wxid=?
        AND create_time<? AND sender_wxid=? AND local_type=1 ORDER BY create_time DESC, sort_seq DESC LIMIT 2""",
        (a,t,anchor["first_at"],a))
    return {**anchor,"rowKey":row["row_key"],"accountRole":row["account_role"],"fallback":fallback,
            "itemVersion":row["item_version"],"messages":current,
            "previous_own":[r[0] for r in previous if r[0]]}


def canonical():
    db=readonly(CAN)
    schema=db.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
    if not schema or int(schema[0])<2:
        db.close()
        raise ValueError("canonical_schema_missing")
    return db


def learn(db,*,replay=False):
    from contact_memory import account_memory_path
    _,bound=bindings()
    curated=read_json(RT/"config/intimacy_contacts.json")["contacts"]
    stats={}
    results=Counter()
    full=Counter()
    cases=Counter()
    def evaluate(case):
        incoming,actual,scene,previous=case
        full["cases"]+=1
        full[role]+=1
        options,err=build_options(generator=offline_drafts,account_role=role,target_key="case",
            messages=[{"kind":"text","text":incoming,"direction":"in"}],
            previous_text=incoming,previous_own=previous)
        full["abstained_or_rejected" if err else "quality_gate_passed"]+=1
        if results["cases"]>=100:
            return
        results["cases"]+=1
        cases[scene]+=1
        if err:
            results["abstained_or_rejected"]+=1
        else:
            results["quality_gate_passed"]+=1
            results["identical_to_human"]+=any(" ".join(o["bubbles"])==actual for o in options)
    with closing(canonical()) as index:
        for role,account in bound.items():
            _,targets=contacts(account,roster=True)
            with closing(readonly(account_memory_path(account))) as memory:
                stats[role]=profiles.train(db,index,memory,account,targets,int(time.time()),
                                          curated.get(account,{}),evaluate,replay=replay)
    stats["offline_replay"]={**results,"scenes":dict(cases)}
    stats["all_cases"]=dict(full)
    if results["cases"]==100:
        atomic_json(HOME/"learning-summary.json",stats)
    return stats


def collect(db):
    state,bound=bindings()
    now=int(time.time())
    coverage=read_json(BASE/"hourly-account-coverage.json")
    scans=[]
    accounts=[]
    for role,a in bound.items():
        report=state.get("lane_reports",{}).get(a,{}).get("hourly",{})
        stamp=report.get("last_successful_scan_epoch")
        if type(stamp) is int and 0<stamp<=now and report.get("last_report_account_wxid")==a:
            scans.append(stamp)
        name,_=contacts(a)
        accounts.append({"accountRole":role,"account":a,"displayName":name})
    rows,details=_ledger_rows(BASE/"followup.sqlite",bound=True)
    complete=(details and len(scans)==2 and coverage.get("all_accounts_available") is True
        and not coverage.get("offline_accounts") and all(sorted(coverage.get(k,[]))==sorted(bound.values())
            for k in ("active_accounts","expected_accounts")))
    data=build_snapshot(rows,owner_account=bound["primary"],allowed_accounts=list(bound.values()),
                        source_at=now,coverage_complete=complete,stale_after_seconds=TTL,read_at=now)
    data["scan_at_min"]=min(scans,default=None)
    row_map={r["id"]:r for r in rows}
    anchors={}
    raw_messages={}
    with closing(canonical()) as index:
        index.execute("BEGIN")
        for item in data["items"]:
            anchor=row_map[int(item["display_id"][1:])]
            if bound.get(item["account_role"])!=anchor["account"]:
                continue
            key=item["row_key"]
            anchors[key]=anchor
            raw_messages[key]=conversation(index,item,anchor,state)
    scopes={k:version_of(x["account"],x["target"]) for k,x in anchors.items()}
    result=compose_snapshot(data,accounts=accounts,anchors=anchors,conversation_for=raw_messages.get,
        profile_for=lambda k:profiles.load_profile(db,scopes[k]),generator=offline_drafts,now=now)
    if any(m and m["fallback"] for m in raw_messages.values()):
        result["issues"].append("assistant_published_turn")
    if result["completeness"]=="complete":
        result["enabledActions"]=["profile","regenerate"]
        for row in result["items"]:
            if row["state"]!="open" or not row["messagesComplete"]:
                continue
            saved=db.execute("""SELECT body,options_version FROM suggestions
                WHERE scope=? AND item_version=? AND profile_version=? ORDER BY created DESC,rowid DESC LIMIT 1""",
                (scopes[row["rowKey"]],row["itemVersion"],row["profile"]["version"])).fetchone()
            if saved:
                row["options"]=json.loads(saved["body"])
                row["optionsVersion"]=saved["options_version"]
    return result,scopes,raw_messages


def refresh(db):
    result,scopes,raw=collect(db)
    size=lambda:len(json.dumps(result,ensure_ascii=False,separators=(",",":")).encode())
    if size()>BUDGET:
        for row in result["items"]:
            for msg in row["messages"]:
                if msg.pop("preview",None):
                    msg["previewOmitted"]=True
        result["issues"].append("preview_budget")
    if size()>BUDGET:
        raise ValueError("payload_too_large")
    atomic_json(SNAPSHOT,result)
    return result,scopes,raw


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--learn",action="store_true")
    parser.add_argument("--evaluate",action="store_true")
    args=parser.parse_args()
    start=time.monotonic()
    HOME.mkdir(exist_ok=True,parents=True)
    with closing(profiles.connect(STORE)) as db:
        if args.learn or args.evaluate:
            print(json.dumps(learn(db,replay=args.evaluate)),flush=True)
        try:
            result,_,_=refresh(db)
        except (sqlite3.Error,ValueError,OSError,KeyError) as exc:
            result=to_phone_snapshot(failure_snapshot(last_source_at=int(time.time())))
            result["issues"].append(type(exc).__name__)
            atomic_json(SNAPSHOT,result)
        saved=read_json(SNAPSHOT)
        print(json.dumps({"readback":saved==result,"state":result["completeness"],"counts":result["counts"],
               "accounts":sum(a["nameComplete"] for a in saved["accounts"]),
               "issues":saved["issues"],"messages":sum(len(i["messages"]) for i in saved["items"]),
               "bound":sum(bool(i["messages"]) for i in saved["items"]),
               "previews":sum(bool(m.get("preview")) for i in saved["items"] for m in i["messages"]),
               "suggestions":sum(bool(i["options"]) for i in saved["items"]),
               "bytes":SNAPSHOT.stat().st_size,"elapsed":round(time.monotonic()-start,3)}))


if __name__=="__main__":
    main()
