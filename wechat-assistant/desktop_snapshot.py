"""Desktop-only WeChat projection. Reads two bound accounts, never writes production."""
from __future__ import annotations

import argparse
import base64
import http.client
import io
import json
import os
import re
import sqlite3
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from collections import Counter
from contextlib import closing
from pathlib import Path
from queue import Empty, SimpleQueue

import dialogue_profiles as profiles
import contact_flags
import live_threads
from dialogue_model import offline_drafts
from wechat_todo_readonly import _ledger_rows, build_snapshot, failure_snapshot
from wechat_todo_v3 import (PRIVATE, ROLES, _preview, build_options, to_phone_snapshot, version_of)
from wechat_todo_v3_producer import compose_snapshot

RT=Path("C:/Users/shark/.devspace/runtime/wechat-unanswered-assistant")
BASE=Path("C:/ProgramData/WeChatUnansweredAssistant")
CAN=Path("D:/WeixinGroupRelayData/weixin-message-canonical-v2.sqlite")
HOME=Path("D:/SharkyLocalData-20261228")
STORE=HOME/"dialogue.sqlite"
LIVE_SNAPSHOT=HOME/"sharky-wechat-live-snapshot.json"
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


def contacts(account, *, roster=False, peers=()):
    key=directory_for(account).name
    paths=[p for p in (BASE/"reader-cache").glob("*/"+key+"/contact__contact.db") if p.is_file()]
    newest=max(paths,key=lambda p:p.stat().st_mtime_ns,default=None)
    if not newest:
        return None,set(),{}
    with closing(readonly(newest)) as db:
        has_url=any(row[1]=="small_head_url" for row in db.execute("PRAGMA table_info(contact)"))
        columns="nick_name,small_head_url" if has_url else "nick_name,NULL"
        own=db.execute(f"SELECT {columns} FROM contact WHERE username=?",(account,)).fetchall()
        name=own[0][0] if len(own)==1 and own[0][0]!=account else None
        urls={account:own[0][1]} if len(own)==1 else {}
        if has_url and peers:
            params=",".join("?" for _ in peers)
            # Never use remarks or display names to resolve an avatar. A duplicated
            # username in this account's published contact data is ambiguous.
            urls.update(db.execute(f"""SELECT username,small_head_url FROM contact
                WHERE username IN ({params}) AND username<>?
                GROUP BY username HAVING COUNT(*)=1""",(*peers,account)))
        targets=set()
        if roster:
            from contact_historical_timeline import eligible
            rows=db.execute("""SELECT username FROM contact WHERE (flag&1)=1 AND delete_flag=0
                               AND verify_flag=0 AND username<>?""",(account,))
            targets={row[0] for row in rows if eligible(row[0])}
    return name,targets,urls


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def account_avatar(account,url, *, target=None,cache_only=False):
    """Use only a scoped, current thumbnail. Never publish the CDN URL to the phone."""
    if not isinstance(url,str) or len(url)>2048 or not re.fullmatch(
            r"https://wx\.qlogo\.cn/mmhead/(?:[A-Za-z0-9_-]+/){1,4}[A-Za-z0-9_-]+",url):
        return None
    scope=(account,target) if target else (account,)
    cache=HOME/"avatars"/(version_of(*scope)+".json")
    revision=version_of(*scope,url)
    if cache.is_file():
        try:
            entry=read_json(cache)
            if isinstance(entry,dict) and entry.get("revision")==revision:
                cached=_preview(entry.get("avatar"))
                if cached:
                    return cached
        except (OSError,ValueError):
            # A damaged local copy can be rebuilt from this account's exact URL.
            pass
    if cache_only:
        return None
    request=urllib.request.Request(url,headers={"Accept":"image/jpeg, image/png, image/webp"})
    try:
        with urllib.request.build_opener(_NoRedirect()).open(request,timeout=2) as response:
            if response.status!=200 or response.headers.get_content_type() not in {
                    "image/jpeg","image/png","image/webp"}:
                return None
            data=response.read(256*1024+1)
    except urllib.error.HTTPError as error:
        error.close()
        return None
    except (OSError,ValueError,http.client.HTTPException):
        return None
    if not data or len(data)>256*1024:
        return None
    avatar=_image(io.BytesIO(data),edge=72 if target else 112)
    if avatar:
        atomic_json(cache,{"revision":revision,"avatar":avatar})
    return avatar


def fill_avatars(accounts,conversations,urls,*,budget=.5):
    """Keep cached portraits and the conversation available even when the CDN stalls."""
    pending=SimpleQueue()
    received=SimpleQueue()
    count=0
    for entry in [*accounts,*conversations.values()]:
        if not entry:
            continue
        account=entry["account"]
        target=entry.get("target")
        url=urls[account].get(target or account)
        if not url:
            continue
        avatar=account_avatar(account,url,target=target,cache_only=True)
        if avatar:
            entry["avatar"]=avatar
        else:
            pending.put((entry,account,target,url))
            count+=1
    deadline=time.monotonic()+budget

    def fetch():
        while time.monotonic()<deadline:
            try:
                entry,account,target,url=pending.get_nowait()
            except Empty:
                return
            try:
                avatar=account_avatar(account,url,target=target)
            except OSError:
                avatar=None  # Failure to cache an optional thumbnail cannot block the turn.
            received.put((entry,avatar))

    # This producer is invoked once per refresh. A timed-out request must not
    # keep the process alive, or mutate a snapshot after it has been returned.
    for _ in range(min(4,count)):
        threading.Thread(target=fetch,daemon=True).start()
    for _ in range(count):
        try:
            entry,avatar=received.get(timeout=max(0,deadline-time.monotonic()))
        except Empty:
            break
        if avatar:
            entry["avatar"]=avatar


def _image(path, *, edge=512):
    from PIL import Image, ImageOps
    try:
        with Image.open(path) as image:
            if image.width*image.height>24_000_000:
                return None
            image.thumbnail((edge,edge))
            frame=ImageOps.exif_transpose(image).convert("RGB")
            for size in (edge,320,224):
                frame.thumbnail((size,size))
                output=io.BytesIO()
                frame.save(output,format="JPEG",quality=74)
                if output.tell()<=85000:
                    return "data:image/jpeg;base64,"+base64.b64encode(output.getvalue()).decode("ascii")
    except (OSError,ValueError,Image.DecompressionBombError):
        return None
    return None


def _preview_paths(root,target,msg):
    cache=BASE/"vision-cache"
    if msg["type"]=="47":
        from wechat_vision import _image_attrs
        digest=_image_attrs(msg["content"]).get("md5","").lower()
        if re.fullmatch("[a-f0-9]{32}",digest):
            yield cache/"inbound-stickers"/root.name/(digest+".jpg")
    else:
        # The image XML checksum can be absent. The cache key is the
        # verified account directory, exact chat and unique local message ID.
        for variant in ("hd","normal","thumb"):
            yield cache/root.name/target/f"{msg['local_id']}_{variant}.jpg"


def _request_preview(root,msg):
    """Use the installed local vision service, never fetch a URL from a message."""
    import wechat_vision as vision
    account,target=msg["account"],msg["target"]
    conv={"target_id":target}
    if msg["type"]=="47":
        vision._resolve_plain_sticker(account,conv,msg)
        return
    source=vision._resolve_plain_image(account,conv,msg)
    if source:
        return source
    # Vision normally requests full quality. A downloaded thumbnail is
    # also useful for a phone preview if the original is not on this PC.
    if vision.IMAGE_PROVIDER_ROOT.is_dir():
        if str(vision.IMAGE_PROVIDER_ROOT) not in sys.path:
            sys.path.insert(0,str(vision.IMAGE_PROVIDER_ROOT))
        import image_media_provider
        attrs=vision._image_attrs(msg["content"])
        digest=attrs.get("md5") or attrs.get("originsourcemd5") or ""
        result=image_media_provider.get_image(root.name,target,msg["local_id"],
            md5=digest if re.fullmatch("[a-fA-F0-9]{32}",digest) else None,
            data_root=str(vision.WEIXIN_ROOT),min_variant="thumb")
        if digest and not (isinstance(result,dict) and result.get("ok") is True):
            # The same message may use a distinct local filename. Use only
            # the account- and chat-bound match from the desktop reader.
            alias=vision._local_media_basename(root,target,msg["create_time"],attrs)
            if alias and alias!=digest and re.fullmatch("[a-fA-F0-9]{32}",alias):
                result=image_media_provider.get_image(root.name,target,msg["local_id"],md5=alias,
                    data_root=str(vision.WEIXIN_ROOT),min_variant="thumb")
        if isinstance(result,dict) and result.get("ok") is True:
            return result.get("path")


def fill_previews(index,conversations,*,resolve_missing=False,budget=.6):
    """Resolve existing previews first. Only snapshot reads warm missing media."""
    pending=[]
    roots={}
    for chat in conversations.values():
        if not chat:
            continue
        account,target=chat["account"],chat["target"]
        media=[(msg,edge) for section,edge in (("messages",512),("context",320))
               for msg in chat[section] if msg["type"] in ("3","47")
               and msg["account"]==account and msg["target"]==target
               and type(msg["local_id"]) is int and msg["local_id"]>0]
        if not media or not re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}",target):
            continue
        if account not in roots:
            roots[account]=directory_for(account)
        root=roots[account]
        ids={msg["local_id"] for msg,_ in media}
        # local_id can repeat in another database shard of the same chat.
        # Never serve a local-ID cache entry for such a collision.
        params=",".join("?" for _ in ids)
        unique=dict(index.execute(f"""SELECT local_id,create_time FROM messages
            INDEXED BY ix_messages_account_chat_head WHERE account_wxid=? AND chat_wxid=?
            AND local_id IN ({params}) AND (local_type & 4294967295) IN (3,47)
            GROUP BY local_id HAVING count(*)=1""",(account,target,*ids)))
        for msg,edge in media:
            if unique.get(msg["local_id"])!=msg["create_time"]:
                # A sticker is cached by its exact asset, never by local_id.
                # Require a unique matching source record before reading it.
                if msg["type"]!="47" or index.execute("""SELECT count(*) FROM messages
                        INDEXED BY ix_messages_account_chat_head WHERE account_wxid=? AND chat_wxid=?
                        AND create_time=? AND local_id=? AND (local_type & 4294967295)=47
                        AND message_text=?""",(account,target,msg["create_time"],msg["local_id"],
                                              msg["content"])).fetchone()[0]!=1:
                    continue
            paths=tuple(_preview_paths(root,target,msg))
            for path in paths:
                if path.is_file() and (preview:=_image(path,edge=edge)):
                    msg["preview"]=preview
                    break
            else:
                if resolve_missing and paths:
                    pending.append((root,msg,edge,paths))
    # Work on recent pending images before historical and sticker thumbnails.
    pending.sort(key=lambda x:(x[2]!=512,x[1]["type"]!="3",-x[1]["create_time"]))
    deadline=time.monotonic()+budget
    for root,msg,edge,paths in pending:
        if time.monotonic()>=deadline:
            break
        try:
            _request_preview(root,msg)
        except (ImportError,OSError,ValueError):
            continue  # Missing optional media must not suppress the message text.
        # Read back only a verified path, never a path supplied by chat XML.
        for path in paths:
            if path.is_file() and (preview:=_image(path,edge=edge)):
                msg["preview"]=preview
                break


# Some hourly reports carry only the Reader label, without the numeric type.
_TURN_TYPES={"文本":1,"图片":3,"语音":34,"视频":43,"动画表情":47,"表情":47,"文件/链接/卡片":49}


def _bound_turn(rows,anchor,*,limit=None):
    """Reject the whole fallback turn on a bad entry. Never omit a bubble or guess it is text."""
    if not isinstance(rows,list):
        return []
    target=anchor["target"]
    turn=[]
    seen=set()
    for m in rows:
        if not isinstance(m,dict) or type(m.get("create_time")) is not int or m["create_time"]<=0:
            return []
        if m["create_time"]<anchor["first_at"]:
            continue
        mid=m.get("local_id")
        if (m.get("sender_username")!=target or m.get("is_self") is not False
                or m.get("direction_known") is not True or type(mid) is not int or mid<=0 or mid in seen
                or type(m.get("sort_seq")) is not int or not isinstance(m.get("content"),str)):
            return []
        seen.add(mid)
        label=m.get("type")
        named=_TURN_TYPES.get(label) if isinstance(label,str) else None
        code=m.get("type_code",named)
        if isinstance(code,str) and re.fullmatch(r"[0-9]{1,20}",code):
            code=int(code)
        if type(code) is not int or code<=0 or (named and code & 0xffffffff != named):
            return []
        turn.append(dict(m,sender_wxid=target,local_type=code,message_text=m["content"]))
    if not turn or (limit and len(turn)>=limit):
        return []
    turn.sort(key=lambda m:(m["create_time"],m["sort_seq"],m["local_id"]))
    if (turn[0]["create_time"]!=anchor["first_at"] or turn[-1]["create_time"]!=anchor["stamp"]
            or str(turn[-1]["local_id"])!=str(anchor["mid"])):
        return []
    return turn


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
        return _bound_turn(matches[0].get("messages"),anchor)
    return []


def history_context(db,account,target,before):
    """Read just the preceding conversation window from the same Canonical transaction."""
    rows=db.execute("""SELECT sender_wxid,local_id,local_type,sort_seq,create_time,message_text
        FROM messages INDEXED BY ix_messages_account_chat_head
        WHERE account_wxid=? AND chat_wxid=? AND create_time<?
          AND (local_type & 4294967295) NOT IN (10000,10002)
        ORDER BY create_time DESC,sort_seq DESC,local_id DESC LIMIT 12""",
        (account,target,before)).fetchall()
    context=[]
    complete=True
    for m in reversed(rows):
        if (m["sender_wxid"] not in (account,target) or not m["local_id"] or
                not m["create_time"] or m["create_time"]<=0):
            complete=False
            continue
        kind=str(m["local_type"] & 0xffffffff)
        msg={"account":account,"target":target,"type":kind,"create_time":m["create_time"],
             "sort_seq":m["sort_seq"],"is_self":m["sender_wxid"]==account,
             "local_id":m["local_id"],"content":m["message_text"] or ""}
        if kind=="50":
            msg["content"]="[通话记录]"
        context.append(msg)
    return context,complete


def fresh_turn(anchor,reader):
    """When the index lags, require the current account-specific reader to prove the full turn."""
    a,t=anchor["account"],anchor["target"]
    request=dict(user=t,limit=48,expected_latest_local_id=str(anchor["mid"]),
                 expected_latest_time=anchor["stamp"])
    try:
        source=reader(a,lock_timeout_seconds=.5)
        result=source.weixin_read_messages_cached(**request,lookup_budget_seconds=.4)
        if not result.get("ok"):
            result=source.weixin_read_messages_head(**request)
    except (ImportError,OSError,RuntimeError,TimeoutError,sqlite3.Error,ValueError):
        return []
    if (result.get("ok") is not True or result.get("account_wxid")!=a or result.get("user")!=t):
        return []
    return _bound_turn(result.get("messages"),anchor,limit=request["limit"])


def conversation(db,row,anchor,state,reader=None):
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
        origin="published"
        if reader and not newer:
            newer=fresh_turn(anchor,reader)
            origin="account_reader"
        if newer and all(any(m["local_id"]==r["local_id"] and m["create_time"]==r["create_time"]
                      and m["sender_wxid"]==r["sender_wxid"] for m in newer) for r in raw):
            raw=newer
            fallback=origin
    # A trailing Weixin service notice is not a reply. Keep the original
    # message visible, but never infer permission to send past that notice.
    notice=False
    current=[]
    seen=set()
    for m in raw:
        tcode=str(m["local_type"] & 0xffffffff)
        if tcode in ("10000","10002"):
            if m["create_time"]>=anchor["stamp"]:
                notice=True
                continue
            if "拍了拍" in (m["message_text"] or ""):
                continue
        if m["sender_wxid"]!=t or not m["local_id"] or m["local_id"] in seen:
            return None
        seen.add(m["local_id"])
        msg={"account":a,"target":t,"type":tcode,"create_time":m["create_time"],
             "sort_seq":m["sort_seq"],"is_self":False,"local_id":m["local_id"],
             "content":m["message_text"] or ""}
        current.append(msg)
    if (not current or str(current[-1]["local_id"])!=str(anchor["mid"]) or
            current[-1]["create_time"]!=anchor["stamp"] or current[0]["create_time"]!=anchor["first_at"]):
        return None
    context,context_complete=history_context(db,a,t,anchor["first_at"])
    previous=db.execute("""SELECT message_text FROM messages INDEXED BY ix_messages_account_chat_head WHERE account_wxid=? AND chat_wxid=?
        AND create_time<? AND sender_wxid=? AND local_type=1 ORDER BY create_time DESC, sort_seq DESC LIMIT 2""",
        (a,t,anchor["first_at"],a))
    return {**anchor,"rowKey":row["row_key"],"accountRole":row["account_role"],"fallback":fallback,
            "itemVersion":row["item_version"],"messages":current,"noticeAfter":notice,
            "previous_own":[r[0] for r in previous if r[0]],
            "context":context,"contextComplete":context_complete}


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
            _,targets,_=contacts(account,roster=True)
            with closing(readonly(account_memory_path(account))) as memory:
                stats[role]=profiles.train(db,index,memory,account,targets,int(time.time()),
                                          curated.get(account,{}),evaluate,replay=replay)
    stats["offline_replay"]={**results,"scenes":dict(cases)}
    stats["all_cases"]=dict(full)
    if results["cases"]==100:
        atomic_json(HOME/"learning-summary.json",stats)
    return stats


def mark_actions(result, online, scans, now, controls):
    """Capabilities belong to the current, independently bound row, never another account."""
    result["enabledActions"]=[]
    if result["completeness"] not in ("complete","partial"):
        return
    valid={a["accountRole"] for a in result["accounts"] if a.get("nameComplete") and a.get("displayName")}
    result["actionScope"]="row-v1"
    for account in result["accounts"]:
        role=account["accountRole"]
        account["online"]=role in online
        account["lastScanMs"]=scans.get(role,0)*1000 or None
    for row in result["items"]:
        role=row["accountRole"]
        row["enabledActions"]=[]
        if not row["bindingComplete"] or role not in valid or not row.get("displayName"):
            continue
        allowed=["profile"]
        allowed.extend(("pin", "continuous"))
        pending=row["state"]=="open"
        safe=bool(row["messagesComplete"] and row["messages"] and row["messages"][-1]["direction"]=="in")
        independent=row["state"] in ("live","continuous")
        if pending and safe:
            allowed.append("regenerate")
        if (independent and row.get("currentHead") and row["messagesComplete"] and row["messages"]
                and (row["state"]=="continuous" or safe) and role in online
                and 0<=now-scans.get(role,0)<TTL and row["displayName"]!="微信联系人"):
            allowed.append("regenerate")
            if "send" in controls:
                allowed.append("proactive")
        if pending:
            allowed.extend(a for a in ("ignore","defer") if a in controls)
            if ("send" in controls and safe and role in online and
                0<=now-scans.get(role,0)<TTL):
                allowed.append("send")
        elif row["state"]=="deferred" and "resume" in controls:
            allowed.append("resume")
        row["enabledActions"]=allowed
    result["enabledActions"]=sorted({a for row in result["items"] for a in row["enabledActions"]})


def _palette(bound,online):
    from phone_stickers import populate
    # Get previews independently while reading conversations, by account only.
    result={"accounts":[dict(accountRole=role,nameComplete=True,online=role in online) for role in bound]}
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda card:populate({"accounts":[card]},bound),result["accounts"]))
    return {a["accountRole"]:{k:a[k] for k in ("stickerChoices","stickerStatus") if k in a}
            for a in result["accounts"]}


def _live_revision(db,rows,raw,scans,online,accounts,warnings):
    # Compare conversation identities and generation counters before doing
    # thumbnail work. Never advance a snapshot timestamp on an unchanged read.
    profiles_stamp=tuple(db.execute("SELECT count(*),sum(version),max(updated) FROM profiles").fetchone())
    drafts_stamp=tuple(db.execute("SELECT count(*),max(created) FROM suggestions").fetchone())
    heads=[(key,r["account"],r["target"],r["mid"],r["stamp"],r["itemVersion"],r.get("current"),
            r.get("noticeAfter"),r.get("continuousChat"),r.get("pinned"),r.get("displayName"),
            [(m["local_id"],m["create_time"],m["is_self"]) for m in r["context"]])
           for key,r in sorted(raw.items()) if r]
    marker=HOME/"media-ready"
    return version_of(heads,rows,scans,sorted(online),accounts,warnings,profiles_stamp,drafts_stamp,
                      marker.stat().st_mtime_ns if marker.exists() else 0)


def _unchanged_live(revision,now_ms):
    try:
        saved=read_json(LIVE_SNAPSHOT)
        if (saved.get("liveRevision")==revision and saved.get("completeness")=="complete"
                and 0<=now_ms-saved["sourceAtMs"]<23000 and saved["expiresAtMs"]>now_ms
                and all(i["bindingComplete"] for i in saved["items"])):
            return saved
    except (OSError,ValueError,KeyError,TypeError,AttributeError):
        return None


def collect(db, *, resolve_missing=False, live=False, focus="", check_only=False, check_sticker=False):
    state,bound=bindings()
    source_ms=time.time_ns()//1_000_000
    now=source_ms//1000
    coverage=read_json(BASE/"hourly-account-coverage.json")
    scans={}
    accounts=[]
    rows,details=_ledger_rows(BASE/"followup.sqlite",bound=True)
    flags=contact_flags.read(db)
    if check_only:
        # Never publish a partial projection. It exists only to validate a single command.
        if not focus or not live or resolve_missing:
            raise ValueError("missing_contact_scope")
        rows=[r for r in rows if version_of(r["account"],r["target"])==focus]
        flags={k:v for k,v in flags.items() if version_of(*k)==focus}
    rosters={}
    extras={}
    warnings=[]
    urls={}
    for role,a in bound.items():
        report=state.get("lane_reports",{}).get(a,{}).get("hourly",{})
        stamp=report.get("last_successful_scan_epoch")
        if type(stamp) is int and 0<stamp<=now and report.get("last_report_account_wxid")==a:
            scans[role]=stamp
        peers={row["target"] for row in rows if row["account"]==a}
        peers.update(target for (account,target), flag in flags.items()
                     if account==a and flag.get("continuous"))
        name,rosters[role],urls[a]=contacts(a,peers=peers,roster=live)
        if check_only:
            rosters[role]={t for t in rosters[role] if version_of(a,t)==focus}
        accounts.append({"accountRole":role,"account":a,"displayName":name})
    complete=(details and len(scans)==2 and coverage.get("all_accounts_available") is True
        and not coverage.get("offline_accounts") and all(sorted(coverage.get(k,[]))==sorted(bound.values())
            for k in ("active_accounts","expected_accounts")))
    data=build_snapshot(rows,owner_account=bound["primary"],allowed_accounts=list(bound.values()),
                        source_at=now,coverage_complete=complete,stale_after_seconds=TTL,read_at=now)
    # Offline account history should not expire the fresh ledger of another account.
    online={role for role,a in bound.items() if a in coverage.get("active_accounts",[])
            and a not in coverage.get("offline_accounts",[])}
    fresh={role for role in online if 0<=now-scans.get(role,0)<TTL}
    if len(fresh)<2 and data["completeness"]=="complete":
        data.update(completeness="partial",counts_complete=False,is_current=False)
        data["issues"].append("scan_incomplete")
    data["scan_at_min"]=min((scans[role] for role in fresh),default=now)
    row_map={r["id"]:r for r in rows}
    from reader_contract import realtime_account_reader
    anchors={}
    raw_messages={}
    # Keep a delayed reader from stalling the whole board.
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=1) as media, closing(canonical()) as index:
        palette=media.submit(_palette,bound,online) if live and not check_only else None
        revision=None
        index.execute("BEGIN")
        if live:
            with closing(readonly(BASE/"followup.sqlite")) as ledger:
                ledger.execute("BEGIN")
                dropped,extras,warnings=live_threads.reconcile(index,ledger,bound,rows,flags,scans,online,
                    focus,rosters,realtime_account_reader,now,check_only=check_only)
            if dropped:
                data["items"]=[i for i in data["items"] if int(i["display_id"][1:]) not in dropped]
                data["counts"]["total"]=len(data["items"])
            for account in (() if check_only else set(m["account"] for m in extras.values())):
                missing={m["target"] for m in extras.values() if m["account"]==account and m["target"] not in urls[account]}
                if missing:
                    urls[account].update(contacts(account,peers=missing)[2])
            raw_messages.update(extras)
        reader_deadline=time.monotonic()+3
        for item in data["items"]:
            anchor=row_map[int(item["display_id"][1:])]
            if bound.get(item["account_role"])!=anchor["account"]:
                continue
            flag=flags.get((anchor["account"],anchor["target"]),{})
            anchor=dict(anchor,pinned=bool(flag.get("pinned")),
                        continuousChat=bool(flag.get("continuous")))
            key=item["row_key"]
            anchors[key]=anchor
            raw_messages[key]=conversation(index,item,anchor,state,realtime_account_reader if time.monotonic()<reader_deadline else None)
        if live and not check_only:
            revision=_live_revision(db,rows,raw_messages,scans,online,accounts,warnings)
            if (resolve_missing and not focus and complete and len(fresh)==2 and "live_sessions_unavailable" not in warnings
                    and (previous:=_unchanged_live(revision,source_ms))):
                return previous,None,None
        if not check_only:
            fill_previews(index,raw_messages,resolve_missing=False)
        from phone_media import hydrate,start
        jobs=hydrate(index,db,raw_messages,focus,resolve_missing)
        if jobs:
            start(jobs)
    if not check_only:
        fill_avatars(accounts,raw_messages,urls)
    scopes={k:version_of(x["account"],x["target"]) for k,x in anchors.items()}
    scopes.update({key:raw["contactKey"] for key,raw in extras.items()})
    if resolve_missing:
        profiles.refresh_active(db, raw_messages)
    def profile_for_item(key,item_version=None):
        anchor=anchors.get(key) or extras.get(key)
        return profiles.load_profile(db,scopes[key],item_version=item_version,
                                     account=anchor.get("account") if anchor else None)
    result=compose_snapshot(data,accounts=accounts,anchors=anchors,conversation_for=raw_messages.get,
        profile_for=profile_for_item,generator=offline_drafts,now=now)
    if live:
        result["liveThreads"]=True
        if revision:
            result["liveRevision"]=revision
        result["issues"].extend(warnings)
    for key,raw in extras.items():
        result["items"].append(live_threads.project(raw,profiles.load_profile(
            db,scopes[key],item_version=raw.get("itemVersion"),account=raw.get("account"))))
    if result["counts"] is not None and live:
        result["counts"]={"total":len(result["items"]),
            "by_role":dict(Counter(i["accountRole"] for i in result["items"])),
            "by_state":dict(Counter(i["state"] for i in result["items"]))}
    result["sourceAtMs"]=source_ms
    if result.get("lastSuccessfulReadAtMs")==now*1000:
        result["lastSuccessfulReadAtMs"]=source_ms
    for source in ("account_reader","published"):
        if any(m and m["fallback"]==source for m in raw_messages.values()):
            result["issues"].append("assistant_"+source+"_turn")
    if (details and sorted(coverage.get("expected_accounts",[]))==sorted(bound.values())
            and not (set(data.get("issues",[]))-{"coverage_incomplete","scan_incomplete"})):
        from phone_actions import capabilities
        mark_actions(result,online,scans,now,capabilities())
        for item in result["items"]:
            turn=raw_messages.get(item["rowKey"])
            if turn and turn.get("noticeAfter"):
                item.update(currentHead=False,enabledActions=["profile","pin","continuous"],
                            topic="有后续系统消息，请到微信核对")
        import assistant_options
        with closing(readonly(BASE/"followup.sqlite")) as ledger:
            ledger.execute("BEGIN")
            assistant_options.project(ledger,db,state,bound,result["items"],raw_messages,scopes,now)
        if (not check_only or check_sticker) and set(result["enabledActions"]) & {"send","proactive"}:
            if palette:
                palettes=palette.result()
                for card in result["accounts"]:
                    if card["nameComplete"] and card["online"]:
                        card.update(palettes[card["accountRole"]])
            else:
                from phone_stickers import populate
                populate(result,bound)
    return result,scopes,raw_messages


def _fit_snapshot(result):
    """Shed historical thumbnails and oldest context first, never truncate the pending turn."""
    size=lambda obj:len(json.dumps(obj,ensure_ascii=False,separators=(",",":")).encode())
    remaining=size(result)
    if remaining<=BUDGET:
        return
    for card in result.get("accounts",[]):
        if remaining>BUDGET and card.get("stickerChoices"):
            remaining-=size(card.pop("stickerChoices"))
            card["stickerStatus"]="unavailable"
    # Optional pairings must not crowd out the original conversation.
    for row in result["items"]:
        for option in row.get("options",[])+row.get("assistantOptions",[]):
            if remaining>BUDGET and option.get("stickerSuggestion"):
                remaining-=size(option.pop("stickerSuggestion"))
    history=sorted(((row,m) for row in result["items"] for m in row.get("context",[])),
                   key=lambda pair:pair[1]["atMs"])
    for _,msg in history:
        if remaining<=BUDGET:
            break
        if "preview" in msg:
            remaining-=size(msg)
            msg.pop("preview")
            msg["previewOmitted"]=True
            remaining+=size(msg)
    if remaining>BUDGET and history:
        result["issues"].append("context_budget")
        remaining=size(result)
        for row,msg in history:
            if remaining<=BUDGET:
                break
            row["context"].pop(0)
            row["contextComplete"]=False
            remaining-=size(msg)-1
    if size(result)>BUDGET:
        for row in result["items"]:
            for msg in row["messages"]:
                if msg.pop("preview",None):
                    msg["previewOmitted"]=True
        result["issues"].append("preview_budget")
    if size(result)>BUDGET:
        raise ValueError("payload_too_large")


def refresh(db, *, resolve_missing=False, live=False, focus=""):
    result,scopes,raw=collect(db,resolve_missing=resolve_missing,live=live,focus=focus)
    if raw is None:
        return result,scopes,raw
    _fit_snapshot(result)
    atomic_json(LIVE_SNAPSHOT if live else SNAPSHOT,result)
    if resolve_missing:
        import suggestion_fill
        suggestion_fill.schedule(db,result)
    return result,scopes,raw


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--learn",action="store_true")
    parser.add_argument("--evaluate",action="store_true")
    parser.add_argument("--live",action="store_true")
    parser.add_argument("--focus",default="")
    args=parser.parse_args()
    if args.focus and not re.fullmatch(r"[a-f0-9]{32}",args.focus):
        parser.error("invalid contact key")
    start=time.monotonic()
    HOME.mkdir(exist_ok=True,parents=True)
    with closing(profiles.connect(STORE)) as db:
        if args.learn or args.evaluate:
            print(json.dumps(learn(db,replay=args.evaluate)),flush=True)
        try:
            result,_,_=refresh(db,resolve_missing=True,live=args.live,focus=args.focus)
        except (sqlite3.Error,ValueError,OSError,KeyError) as exc:
            result=to_phone_snapshot(failure_snapshot(last_source_at=int(time.time())))
            result["issues"].append(type(exc).__name__)
            atomic_json(LIVE_SNAPSHOT if args.live else SNAPSHOT,result)
        published=LIVE_SNAPSHOT if args.live else SNAPSHOT
        saved=read_json(published)
        print(json.dumps({"readback":saved==result,"state":result["completeness"],"counts":result["counts"],
               "accounts":sum(a["nameComplete"] for a in saved["accounts"]),
               "issues":saved["issues"],"messages":sum(len(i["messages"]) for i in saved["items"]),
               "bound":sum(bool(i["messages"]) for i in saved["items"]),
               "previews":sum(bool(m.get("preview")) for i in saved["items"] for m in i["messages"]),
               "suggestions":sum(bool(i["options"]) for i in saved["items"]),
               "bytes":published.stat().st_size,"elapsed":round(time.monotonic()-start,3)}))


if __name__=="__main__":
    main()
