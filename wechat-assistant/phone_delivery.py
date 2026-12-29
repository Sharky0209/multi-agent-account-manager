"""One confirmed private text reply, admitted by the paired phone and the local broker."""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import time
import phone_stickers as stickers
from contextlib import closing
from pathlib import Path

import desktop_snapshot as ds
import dialogue_profiles as profiles
import phone_actions as actions
from ledger_actions import _open_item
from wechat_todo_v3 import MAX_BUBBLES, _command_bubbles

MOBILE = Path.home()/".devspace"/"var"/"sharkydesk-mobile"
UUID = re.compile(r"[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}")
PRIVATE_ID = re.compile(r"[A-Za-z0-9_.-]{3,128}")


def _device():
    return ds.read_json(MOBILE/"device-claims.json").get("device") or {}


def available():
    try:
        from direct_delivery_local import IPC_DIR
        current=ds.read_json(IPC_DIR/"broker-runtime.json")
        return (current.get("sharky_private_reply")==1 and current.get("memory_admission") is True
                and 0<=time.time()*1000-current["heartbeat_epoch_ms"]<20000
                and bool(_device().get("device_id")))
    except (OSError, ImportError, KeyError, ValueError, TypeError):
        return False


def _part_id(cmd,number):
    return "sharky-private-"+cmd["operationId"].replace("-","")+"-"+str(number)


def _proof(cmd,raw,number,text):
    from direct_delivery_local import lookup_delivery, receipt_matches
    op=_part_id(cmd,number)
    receipt=lookup_delivery(op)
    if not receipt_matches(receipt,operation_key=op,account_wxid=raw["account"],target=raw["target"],message=text):
        return None
    evidence=receipt["delivery_proof"]
    return {"text":text,"messageId":evidence["message_id"],"at":evidence["create_time"]}


def _unchanged(raw,parts):
    if not parts:
        return actions._latest(raw)
    # Between bubbles, the only newer messages may be those just verified.
    from reader_contract import realtime_account_reader
    account,target=raw["account"],raw["target"]
    reader=realtime_account_reader(account,lock_timeout_seconds=.5)
    result=reader.weixin_read_messages(user=target,limit=len(parts)+2,offset=0)
    if result.get("ok") is not True or result.get("account_wxid")!=account or result.get("user")!=target:
        return False
    rows=sorted(result["messages"],key=lambda r:(r["create_time"],r["sort_seq"],r["local_id"]))
    if len(rows)<len(parts)+1:
        return False
    inbound=rows[-len(parts)-1]
    return (inbound.get("is_self") is False and inbound.get("sender_username")==target
            and str(inbound["local_id"])==str(raw["mid"]) and inbound["create_time"]==raw["stamp"]
            and all(m.get("is_self") is True and m.get("direction_known") is True
                    and f"{m['sort_seq']}:{m['local_id']}"==proof["messageId"]
                    for m,proof in zip(rows[-len(parts):],parts)))


def _admit(cmd,raw,device,number,text,pid):
    """Create a single, short-lived broker authorization outside the public job queue."""
    from direct_delivery_local import _call_direct
    op=_part_id(cmd,number)
    now=time.time_ns()//1_000_000
    folder=MOBILE/"confirmed-replies"
    folder.mkdir(exist_ok=True)
    path=folder/(op+".json")
    data={"source":"sharky_paired_confirmation","device_id":device["device_id"],
          "claimed_at":device["claimed_at"],"operation_id":op,"sender_pid":pid,
          "account_wxid":raw["account"],"target":raw["target"],"message":text,
          "row_key":cmd["rowKey"],"version":cmd["itemVersion"],"confirmed":True,
          "issued_at":now,"expires_at":now+45000}
    with path.open("x",encoding="utf-8") as f:
        json.dump(data,f,ensure_ascii=True)
        f.flush()
        os.fsync(f.fileno())
    try:
        return _call_direct(raw["target"],text,False,operation_key=op,sender_pid=pid,
                            account_wxid=raw["account"],timeout_seconds=35)
    finally:
        path.unlink(missing_ok=True)


def _original(cmd,raw,accounts):
    with closing(ds.readonly(actions._LEDGER_STATE.with_name("followup.sqlite"))) as ledger:
        row=_open_item(ledger,raw["id"])
        return actions._matches(row,raw,cmd,accounts,int(time.time()))


def _finish(cmd,raw,proof,db,item):
    from followup_ledger import close
    # Never close a different inbound that arrived during the send.
    with actions._transaction() as ledger:
        row=ledger.execute("SELECT account,target,mid,stamp,status FROM items WHERE id=?",(raw["id"],)).fetchone()
        if not row or any(row[k]!=raw[k] for k in ("account","target","mid","stamp")):
            return False
        if row["status"] in ("open","new"):
            close(ledger,raw["id"],"replied",epoch=int(proof["parts"][0]["at"]))
    displayed=[*(item.get("options") or []),*(item.get("assistantOptions") or [])]
    if not cmd.get("stickerId"):
        profiles.record_delivery(db,raw,{**cmd,"displayedOptions":displayed},proof)
    return True


def _payload(text):
    # Same per-message binding as direct_delivery_local.receipt_matches.
    return hashlib.sha256(text.encode("utf8")).hexdigest()


def _remember_pending(log_path,cmd,raw,item,attempted):
    # The native broker already owns the exact request text. Do not duplicate it
    # in the mobile journal. Preserve only which D parts were copied suggestions.
    displayed=[*(item.get("options") or []),*(item.get("assistantOptions") or [])]
    proposed={"".join(s.split()) for s in profiles._option_texts(displayed)}
    texts=cmd["bubbles"]
    binding={k:raw[k] for k in ("account","target","id","mid","stamp")}
    binding.update({k:cmd[k] for k in ("operationId","accountRole","rowKey","itemVersion","choice")})
    binding.update(attempted=attempted,withSticker=bool(cmd.get("stickerId")),
                   payloads=[_payload(s) for s in texts],
                   copied=[i for i,s in enumerate(texts) if "".join(s.split()) in proposed],
                   copiedAll="".join("".join(texts).split()) in proposed)
    with closing(sqlite3.connect(log_path)) as log,log:
        log.execute("CREATE TABLE IF NOT EXISTS text_checks(operation TEXT PRIMARY KEY,binding TEXT NOT NULL)")
        log.execute("INSERT INTO text_checks VALUES(?,?)",(cmd["operationId"],json.dumps(binding)))


def _bound(record,op,account,target,payload):
    return (isinstance(record,dict) and record.get("operation_id")==op and record.get("account_wxid")==account
            and record.get("target")==target and record.get("payload_sha256")==payload)


def _not_sent(record):
    from delivery_readback import terminal_not_executed
    return (terminal_not_executed(record) and record.get("ok") is False and not record.get("verification_pending")
            and not record.get("native_submitted") and not record.get("delivery_proof"))


def _late_result(binding,db):
    from direct_delivery_local import IPC_DIR, receipt_matches
    parts=[]
    account,target=binding["account"],binding["target"]
    _,accounts=ds.bindings()
    if accounts.get(binding["accountRole"])!=account:
        return None
    total=len(binding["payloads"])
    if not 1<=binding["attempted"]<=total<=MAX_BUBBLES:
        return None
    for i in range(binding["attempted"]):
        op=_part_id(binding,i+1)
        root=IPC_DIR/"durable-ledger"
        receipt=ds.read_json(root/(op+".receipt.json"))
        if not _bound(receipt,op,account,target,binding["payloads"][i]):
            return None
        if _not_sent(receipt):
            if receipt.get("retryable") is not False or i+1!=binding["attempted"]:
                return None
            return ("unknown","partial_delivery") if parts else ("unavailable","dispatch_unavailable")
        source=ds.read_json(root/(op+".retry-source.json"))
        evidence=receipt.get("delivery_proof")
        if not isinstance(source,dict) or not isinstance(evidence,dict):
            return None
        text=source.get("message")
        if (source.get("action")!="send" or source.get("target")!=target or source.get("account_wxid")!=account
                or not isinstance(text,str) or _payload(text)!=binding["payloads"][i]
                or not receipt_matches(receipt,operation_key=op,account_wxid=account,target=target,message=text)):
            return None
        if (not re.fullmatch(r"[0-9]+:[1-9][0-9]*",str(evidence.get("message_id")))
                or any(p["messageId"]==evidence["message_id"] for p in parts)
                or not binding["stamp"]-2<=int(evidence["create_time"])<=int(time.time())+30):
            return None
        parts.append({"text":text,"messageId":evidence["message_id"],"at":evidence["create_time"]})
    if len(parts)!=total or binding["withSticker"]:
        # Dispatch stopped on the uncertain part. Never continue it from a GET.
        return "unknown","partial_delivery"
    proof={"verified":True,"operationId":binding["operationId"],"account":account,"target":target,"parts":parts}
    texts=[p["text"] for p in parts]
    displayed=[{"bubbles":[texts[i]]} for i in binding["copied"]]
    if binding["copiedAll"]:
        displayed.append({"bubbles":texts})
    cmd=dict(binding,action="send",confirmed=True,bubbles=texts)
    if not _finish(cmd,binding,proof,db,{"options":displayed}):
        return None
    with closing(ds.readonly(actions._LEDGER_STATE.with_name("followup.sqlite"))) as ledger:
        row=ledger.execute("SELECT status FROM items WHERE id=? AND account=? AND target=? AND mid=? AND stamp=?",
                           tuple(binding[k] for k in ("id","account","target","mid","stamp"))).fetchone()
    if not row or row[0] in ("open","new"):
        return None
    return "verified","delivery_verified"


def reconcile(path,receipt,db):
    """Reconcile only the original operation. No authorization, model call or send."""
    if (receipt.get("action")!="send" or receipt.get("status")!="unknown"
            or receipt.get("reason")!="text_pending" or not UUID.fullmatch(str(receipt.get("operationId") or ""))):
        return receipt
    op=receipt["operationId"]
    try:
        with closing(sqlite3.connect(path,timeout=2)) as log,log:
            log.execute("BEGIN IMMEDIATE")
            current=log.execute("""SELECT o.receipt,c.binding FROM operations o JOIN text_checks c ON c.operation=o.id
                WHERE o.id=? AND o.guarded=1 AND o.row_key=? AND o.version=?""",
                (op,receipt["rowKey"],receipt["itemVersion"])).fetchone()
            if not current or json.loads(current[0])!=receipt:
                return receipt
            binding=json.loads(current[1])
            if any(receipt[k]!=binding[k] for k in ("operationId","rowKey","itemVersion","accountRole")):
                return receipt
            state=_late_result(binding,db)
            if not state:
                return receipt
            updated=dict(receipt,status=state[0],reason=state[1])
            log.execute("UPDATE operations SET receipt=?,guarded=? WHERE id=?",
                        (json.dumps(updated),int(state[0]!="unavailable"),op))
            return updated
    except (ImportError,OSError,RuntimeError,TypeError,ValueError,KeyError,IndexError,sqlite3.Error):
        return receipt


def deliver(cmd,raw,db,item,device_id,log_path):
    def result(status,reason):
        return {"status":status,"reason":reason}
    def stopped(reason):
        return result("unknown","partial_delivery") if parts else result("unavailable",reason)

    parts=[]
    if (cmd.get("action")!="send" or cmd.get("confirmed") is not True or not raw or not device_id
            or not UUID.fullmatch(str(cmd.get("operationId") or ""))
            or not _command_bubbles(cmd.get("bubbles")) or not cmd.get("confirmedRecipient")
            or not cmd.get("confirmedAccount") or "send" not in item.get("enabledActions",[])
            or item.get("displayName")!=cmd["confirmedRecipient"]
            or any(item.get(k)!=cmd.get(k) for k in ("accountRole","rowKey","itemVersion"))):
        return result("rejected","confirmation_required")
    if not available():
        return result("unavailable","dispatch_unavailable")
    from auto_reply_delivery import _safe_private_target
    from contact_send_lock import contact_send_lock
    from wechat_account_router import resolve_account
    account,target=raw["account"],raw["target"]
    if (not PRIVATE_ID.fullmatch(target) or not PRIVATE_ID.fullmatch(account) or account==target
            or not _safe_private_target(target,account) or raw.get("accountRole")!=cmd["accountRole"]
            or raw.get("rowKey")!=cmd["rowKey"]):
        return result("rejected","not_private_contact")
    device=_device()
    if device.get("device_id")!=device_id or not device.get("claimed_at"):
        return result("rejected","device_changed")
    try:
        with contact_send_lock(account,target,timeout_seconds=5,stale_seconds=240):
            _,accounts=ds.bindings()
            if accounts.get(cmd["accountRole"])!=account or not _original(cmd,raw,accounts):
                return result("stale","ledger_identity_changed")
            prepared=None
            if cmd.get("stickerId"):
                if cmd.get("stickerConfirmed") is not True or not _unchanged(raw,[]):
                    return result("stale","current_head_mismatch")
                try:
                    prepared,reason=stickers.prepare(cmd,raw,item)
                except stickers.ERRORS:
                    return result("unavailable","sticker_unavailable")
                if not prepared:
                    return result("unavailable",reason)
            for number,text in enumerate(cmd["bubbles"],1):
                route=resolve_account(account)
                if (route.get("ok") is not True or route.get("account_wxid")!=account
                        or int(route.get("pid") or 0)<=0):
                    return stopped("account_offline")
                if (not _unchanged(raw,parts) or _device()!=device or
                        not -30000<=time.time()*1000-cmd["createdAtMs"]<=120000):
                    return stopped("current_head_mismatch") if parts else result("stale","current_head_mismatch")
                try:
                    response=_admit(cmd,raw,device,number,text,int(route["pid"]))
                    # IPC may dequeue an expired request before the broker sees it.
                    # Only this explicit timeout proves no durable receipt will come.
                    if (_bound(response,_part_id(cmd,number),account,target,_payload(text))
                            and response.get("error")=="DIRECT_TEXT_TIMEOUT_EXPIRED_WITHOUT_DISPATCH_INTENT"
                            and response.get("timed_out") is True and _not_sent(response)):
                        return stopped("dispatch_unavailable")
                    proof=_proof(cmd,raw,number,text)
                except (OSError,ValueError,RuntimeError,TimeoutError):
                    proof=None
                if not proof:
                    _remember_pending(log_path,cmd,raw,item,number)
                    return result("unknown","text_pending")
                parts.append(proof)
            receipt={"verified":True,"operationId":cmd["operationId"],"account":account,"target":target,"parts":parts}
            if prepared:
                # All text parts have already been independently verified. Register
                # their authorship even when media reconciliation will finish later.
                profiles.record_delivery(db,raw,{**cmd,"displayedOptions":[*(item.get("options") or []),*(item.get("assistantOptions") or [])]},receipt)
                if _device()!=device or not _unchanged(raw,parts) or time.time()*1000-cmd["createdAtMs"]>120000:
                    return result("unknown","sticker_failed")
                try:
                    sticker=stickers.submit(prepared,log_path)
                except stickers.ERRORS:
                    return result("unknown","sticker_pending")
                if not sticker:
                    return result("unknown","sticker_failed" if sticker is False else "sticker_pending")
                receipt["sticker"]=sticker
                receipt["mediaRecord"]=prepared[2]
            if not _finish(cmd,raw,receipt,db,item):
                return result("unknown","readback_required")
            return {"status":"verified","reason":"delivery_verified","evidence":receipt,"ledgerId":raw["id"]}
    except (OSError,RuntimeError,ValueError,KeyError,sqlite3.Error):
        return result("unknown","partial_delivery" if parts else "readback_required")


def verify(cmd,value):
    proof=value.get("evidence") or {}
    if (value.get("status")!="verified" or proof.get("verified") is not True
            or proof.get("operationId")!=cmd["operationId"] or not proof.get("parts")):
        return False
    with closing(ds.readonly(actions._LEDGER_STATE.with_name("followup.sqlite"))) as ledger:
        row=ledger.execute("SELECT account,target,status FROM items WHERE id=?",(value["ledgerId"],)).fetchone()
    if (not row or row["status"] in ("open","new") or row["account"]!=proof["account"]
            or row["target"]!=proof["target"]):
        return False
    readback=[_proof(cmd,proof,n,text) for n,text in enumerate(cmd["bubbles"],1)]
    if readback!=proof["parts"]:
        return False
    if not cmd.get("stickerId"):
        return True
    media=proof.get("mediaRecord") or {}
    return (media.get("operationId")==cmd["operationId"] and media.get("account")==proof["account"]
            and media.get("target")==proof["target"] and media.get("asset_id")==cmd["stickerId"]
            and bool(proof.get("sticker")) and stickers.readback(media)==proof["sticker"])
