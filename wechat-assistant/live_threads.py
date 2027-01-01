"""Join current Weixin session cursors to private threads, without changing any follow-up item."""
from __future__ import annotations

import re
import sqlite3
import time

from wechat_todo_v3 import (MEDIA, normalize_messages, is_promotion, profile_summary,
                            effective_classification, _priority_for_classification,
                            version_of, _preview)
from wechat_todo_readonly import _display_name

ERRORS=(OSError,RuntimeError,ValueError,LookupError,TypeError,sqlite3.Error,ImportError)
WINDOW=24


def exact_head(account,target,mid,stamp,reader):
    """Accept cached messages only if the current account session proves their exact head."""
    request=dict(user=target,expected_latest_local_id=str(mid),expected_latest_time=stamp,limit=WINDOW)
    data=reader.weixin_read_messages_cached(**request,lookup_budget_seconds=.25)
    if not data.get("ok"):
        data=reader.weixin_read_messages_head(**request)
    if data.get("ok") is not True or data.get("account_wxid")!=account or data.get("user")!=target:
        return []
    messages=[]
    for m in (data.get("messages") or []):
        if (type(m.get("local_id")) is not int or m["local_id"]<=0
                or type(m.get("create_time")) is not int or type(m.get("sort_seq")) is not int
                or m.get("direction_known") is not True or type(m.get("is_self")) is not bool
                or m.get("sender_username")!=(account if m["is_self"] else target)):
            break
        kind=str(int(m["type_code"]) & 0xffffffff)
        if kind not in MEDIA:
            break
        messages.append(dict(account=account,target=target,local_id=m["local_id"],sort_seq=m["sort_seq"],
            create_time=m["create_time"],type=kind,is_self=m["is_self"],
            content=m.get("content") or "",server_id=m.get("server_id"),transcript=m.get("transcript")))
    messages.sort(key=order)
    if not messages or not matches(messages[-1],mid,stamp):
        return []
    return messages


def order(m):
    return m["create_time"],m["sort_seq"],m["local_id"]


def matches(m,mid,stamp):
    return str(m["local_id"])==str(mid) and m["create_time"]==stamp


def indexed(index,a,t):
    records=index.execute("""SELECT sender_wxid,local_id,local_type,sort_seq,create_time,message_text
        FROM messages INDEXED BY ix_messages_account_chat_head WHERE account_wxid=? AND chat_wxid=?
        ORDER BY create_time DESC,sort_seq DESC,local_id DESC LIMIT ?""",(a,t,WINDOW))
    out=[]
    for m in records:
        if (m["sender_wxid"] not in (a,t) or not m["local_id"] or not m["create_time"]
                or type(m["sort_seq"]) is not int or str(m["local_type"] & 0xffffffff) not in MEDIA):
            break
        kind=str(m["local_type"] & 0xffffffff)
        out.append(dict(account=a,target=t,type=kind,
            local_id=m["local_id"],sort_seq=m["sort_seq"],create_time=m["create_time"],
            is_self=m["sender_wxid"]==a,content=m["message_text"] or ""))
    return out[::-1]


def thread_version(a,t,head):
    return version_of("chat-v1",a,t,*order(head),head["is_self"],head["type"],head["content"])


def special(role,a,t,display,flag,messages,current,live):
    head=messages[-1]
    scope=version_of(a,t)
    key=role+":C"+scope
    version=thread_version(a,t,head)
    first=len(messages)-1
    if live:
        while first and not messages[first-1]["is_self"]:
            first-=1
    return dict(account=a,target=t,accountRole=role,rowKey=key,itemVersion=version,
        contactKey=scope,continuousOnly=not live,liveOnly=live,current=current,
        continuousChat=bool(flag.get("continuous")),pinned=bool(flag.get("pinned")),
        id=0,displayName=_display_name(display),stamp=head["create_time"],mid=head["local_id"],
        sort_seq=head["sort_seq"],is_self=head["is_self"],fallback=False,
        messages=messages[first:],context=messages[max(0,first-12):first],contextComplete=first<WINDOW,
        previous_own=[m["content"] for m in messages if m["is_self"] and m["type"]=="1" and m["content"]][-2:])


def project(raw,profile):
    profile=profile or {}
    incoming=raw["liveOnly"]
    messages=normalize_messages(raw["messages"])
    summary=profile_summary(profile) or {}
    classification=(summary.get("classification") if summary.get("classification") in ("promote","normal","important","auto")
                    else summary.get("similarPolicy") if summary.get("similarPolicy") in ("promote","normal","important","auto")
                    else "auto")
    effective=effective_classification(summary,messages) if incoming else classification
    promo=incoming and effective=="promote"
    safe=bool(messages and len(messages)==len(raw["messages"]) and
              not any(m.get("masked") or m.get("truncated") or m["text"]=="[内容暂不可读]" for m in messages))
    item={k:raw[k] for k in ("rowKey","contactKey","itemVersion","accountRole","pinned","continuousChat",
                             "liveOnly","displayName","contextComplete")}
    priority=({"code": 2, "label": "普通"} if classification == "normal" else
              _priority_for_classification(effective,{"code":2,"label":"新消息" if incoming else "持续聊"}))
    item.update(continuityOnly=not incoming,state="live" if incoming else "continuous",
        currentHead=raw["current"],waitingSinceMs=messages[0]["atMs"] if messages else raw["stamp"]*1000,
        bindingComplete=True,messagesComplete=safe,context=normalize_messages(raw["context"]),messages=messages,
        classification=classification,similarPolicy=summary.get("similarPolicy"),priority=priority,
        topic="活动推广" if promo else "新消息" if incoming else "持续对话",promotion=promo,
        profile=summary,directions=profile.get("directions",[]),
        enabledActions=[],options=[],optionsVersion=None,suggestionSource="none")
    if (avatar:=_preview(raw.get("avatar"))):
        item["avatar"]=avatar
    return item


def sessions(a,known,scan,focus,roster,reader,now):
    """Read recent friends plus all exact tracked contacts in one account-scoped call."""
    recent={}
    if scan:
        page=reader.weixin_list_sessions(limit=200)
        if page.get("ok") and page.get("account_wxid")==a:
            for recent_row in page.get("sessions",[]):
                t=recent_row.get("username")
                if (t in roster and re.fullmatch(r"[A-Za-z0-9_.-]{3,128}",t) and t!=a
                        and not t.startswith("gh_") and scan<=int(recent_row.get("last_time") or 0)<=now+30):
                    recent[t]=recent_row.get("display_name")
    targets=sorted(set(known)|set(recent),key=lambda t:(version_of(a,t)!=focus,t not in known,t))
    cursors={}
    for k in range(0,len(targets),500):
        sample=reader.weixin_contact_sessions(targets[k:k+500])
        if not sample.get("ok") or sample.get("account_wxid")!=a:
            raise ValueError("session_account_mismatch")
        for t,entry in sample["results"].items():
            state=entry.get("contact_state") or {}
            cur=entry.get("session") or {}
            if (state.get("account_wxid")==a and state.get("user")==t and state.get("active") is True
                    and cur.get("username")==t and type(cur.get("last_time")) is int and 0<cur["last_time"]<=now+30
                    and type(cur.get("last_message_local_id")) is int and cur["last_message_local_id"]>0):
                cursors[t]=(cur["last_message_local_id"],cur["last_time"])
    return cursors,recent


def reconcile(index,ledger,bound,rows,flags,scans,online,focus,rosters,reader_for,now,*,check_only=False):
    """Output only separate live/continuous rows and proven superseded ledger IDs."""
    dropped=set()
    threads={}
    warnings=set()
    for role,a in bound.items():
        ordinary={r["target"]:r for r in rows if r["account"]==a}
        tracked={t for (account,t),v in flags.items() if a==account and (v["continuous"] or v["pinned"])}
        known=tracked|set(ordinary)
        if check_only and not known and not rosters[role]:
            continue
        cursors,recent={},{}
        if role in online:
            try:
                reader=reader_for(a,lock_timeout_seconds=.35)
                cursors,recent=sessions(a,known,0 if check_only and known else scans.get(role,0),focus,rosters[role],reader,now)
            except ERRORS:
                warnings.add("live_sessions_unavailable")
        deadline=time.monotonic()+1.6
        for t in sorted(known|set(recent),key=lambda x:(version_of(a,x)!=focus,x not in tracked,
                          -cursors.get(x,(0,0))[1])):
            flag=flags.get((a,t),{})
            keep=bool(flag.get("continuous"))
            row=ordinary.get(t)
            cursor=cursors.get(t)
            if row and cursor and cursor[1]==row["stamp"] and str(cursor[0])==str(row["mid"]):
                continue
            if not cursor and not row and not keep:
                continue
            history=indexed(index,a,t)
            current=bool(cursor and history and matches(history[-1],*cursor))
            if cursor and not current and time.monotonic()<deadline:
                try:
                    fresh=exact_head(a,t,*cursor,reader)
                except ERRORS:
                    fresh=[]
                if fresh and (not history or order(history[-1])<=order(fresh[-1])):
                    history=([m for m in history if order(m)<order(fresh[0])]+fresh)[-WINDOW:]
                    current=True
            if not history:
                if keep or cursor:
                    warnings.add("live_head_pending")
                continue
            head=history[-1]
            if not current and cursor:
                warnings.add("live_head_pending")
            if row:
                if matches(head,row["mid"],row["stamp"]):
                    continue
                if head["create_time"]<row["stamp"]:
                    continue
                if not current:
                    # An index alone may lag. Hide only with the exact inbound followed by our own reply.
                    if not (head["is_self"] and any(matches(m,row["mid"],row["stamp"]) and not m["is_self"]
                                                   for m in history[:-1])):
                        continue
                dropped.add(row["id"])
            prior=row or ledger.execute("""SELECT id,name,status,stamp,mid FROM items WHERE account=? AND target=?
                                               ORDER BY id DESC LIMIT 1""",(a,t)).fetchone()
            handled=bool(prior and not row and (head["create_time"]<prior["stamp"] or matches(head,prior["mid"],prior["stamp"])))
            incoming=bool(current and not head["is_self"] and not handled)
            if not incoming and not keep:
                continue
            name=(row or {}).get("display_name") or (prior["name"] if prior and not row else None) or recent.get(t)
            if not name or name==t:
                name=flag.get("name") or "微信联系人"
            raw=special(role,a,t,name,flag,history,current,incoming)
            threads[raw["rowKey"]]=raw
    return dropped,threads,sorted(warnings)
