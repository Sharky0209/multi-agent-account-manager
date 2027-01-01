"""Join native anchors before projecting cards. All side effects require a durable claim."""
from __future__ import annotations

import json
import re
import sqlite3
import time
from collections.abc import Mapping
from contextlib import closing
from pathlib import Path

from wechat_todo_v3 import (CONTRACT, MUTATIONS, ROLES, PRIVATE, profile_summary,
                            effective_classification, receipt, to_phone_snapshot, validate_command, version_of,
                            _priority_for_classification)

ANCHOR = ("account","target","mid","stamp")


def scoped_version(row, item):
    return version_of(*(row[k] for k in ANCHOR),item["account_role"],item["row_key"],
                      item["state"],item["ledger_status"],item["priority"],item["waiting_since"],
                      item.get("wake_at"),item["item_version"],row.get("changed",0))


def compose_snapshot(v2: Mapping, *, accounts=None, anchors=None, conversation_for=None,
                     profile_for=None, generator=None, now=None) -> dict:
    """anchors is the desktop-only row map of the very same ledger read as v2.

    Never infer an identity from a phone role, P number, name, message text,
    or from the conversation provider's own claims.
    """
    source = dict(v2,contract=CONTRACT,items=[])
    issues = list(v2.get("issues") or [])
    role_accounts = {a["accountRole"]:a.get("account") for a in accounts or []}
    known = len(role_accounts)==2 and len(set(role_accounts.values()))==2 and all(role_accounts.values())
    for raw in v2.get("items") or []:
        item = {k:v for k,v in raw.items() if k not in (
            "_bound","messages","profile","previous_own","directions","options")}
        key, role = item["row_key"],item["account_role"]
        anchor = (anchors or {}).get(key)
        supplied = conversation_for(key) if conversation_for and anchor else None
        if (known and role in ROLES and anchor and supplied and
                anchor.get("account")==role_accounts[role] and
                f"{role}:P{anchor.get('id')}"==key and
                all(anchor.get(k) and anchor[k]==supplied.get(k) for k in ANCHOR) and
                supplied.get("rowKey")==key and supplied.get("itemVersion")==item["item_version"]
                and supplied.get("accountRole")==role and supplied.get("messages")
                and all(m.get("account")==anchor["account"] and m.get("target")==anchor["target"]
                        and m.get("is_self") is False for m in supplied["messages"])
                and str(supplied["messages"][-1].get("local_id"))==str(anchor["mid"])
                and supplied["messages"][-1].get("create_time")==anchor["stamp"]):
            item["item_version"]=scoped_version(anchor,item)
            item.update(_bound=True,messages=supplied["messages"],previous_own=supplied.get("previous_own",[]),
                        manual_priority=anchor.get("manual_priority"),avatar=supplied.get("avatar"),
                        contactKey=version_of(anchor["account"],anchor["target"]),
                        pinned=bool(anchor.get("pinned")),continuousChat=bool(anchor.get("continuousChat")),
                        continuityOnly=False)
            history=supplied.get("context",[])
            # Prior messages are display context, never part of the pending turn.
            if isinstance(history,list) and all(isinstance(m,Mapping) and
                    m.get("account")==anchor["account"] and m.get("target")==anchor["target"]
                    and type(m.get("is_self")) is bool and type(m.get("create_time")) is int
                    and 0<m["create_time"]<supplied["messages"][0]["create_time"] for m in history):
                item.update(context=history[-12:],contextComplete=supplied.get("contextComplete") is True)
            else:
                issues.append("context_binding_mismatch")
            profile = None
            if profile_for:
                try:
                    profile = profile_for(key,item["item_version"])
                except TypeError:
                    profile = profile_for(key)
            if profile and profile.get("scope")==version_of(anchor["account"],anchor["target"]):
                item.update(profile=profile,directions=profile.get("directions",[]),
                            classification=profile.get("classification","auto"),
                            similarPolicy=profile.get("similarPolicy"))
                classification=item.get("classification") if item.get("classification") in ("promote","normal","important","auto") else "auto"
                item["classification"]=classification
                item["priority"]=(
                    {"code": 2, "label": "普通"} if classification == "normal" else
                    _priority_for_classification(effective_classification(item, item.get("messages",[])),
                                                 item.get("priority")))
            elif profile:
                issues.append("profile_binding_mismatch")
        else:
            issues.append("conversation_binding_mismatch" if supplied or conversation_for else "conversation_unavailable")
        source["items"].append(item)
    source["issues"] = sorted(set(issues))
    return to_phone_snapshot(source,accounts=accounts,generator=generator,now=now)


class CommandGate:
    """Claim before executing. Unknown deliveries remain fenced across process restarts."""
    def __init__(self, *, path: Path | None = None, executor=None, reload_snapshot=None, verify=None):
        self.path = path
        self.executor = executor
        self.reload_snapshot = reload_snapshot
        self.verify = verify
        if path is not None:
            with closing(sqlite3.connect(path)) as db, db:
                db.executescript("""
                  CREATE TABLE IF NOT EXISTS operations(
                      id TEXT PRIMARY KEY, intent TEXT NOT NULL, row_key TEXT NOT NULL,
                      version TEXT NOT NULL, guarded INTEGER NOT NULL, receipt TEXT NOT NULL);
                  CREATE UNIQUE INDEX IF NOT EXISTS outstanding
                    ON operations(row_key,version) WHERE guarded=1;
                """)

    def lookup(self,op):
        if self.path is not None:
            with closing(sqlite3.connect(self.path)) as db:
                row=db.execute("SELECT receipt FROM operations WHERE id=?",(op,)).fetchone()
                if row:
                    return json.loads(row[0])
        return {"operationId":op,"status":"unknown","reason":"not_found"}

    def apply(self, command, snapshot=None, *, now=None):
        op=command.get("operationId")
        def reply(status,reason):
            reply_value=receipt(op,command,status=status,reason=reason,at=now)
            if command.get("action")=="ignore" and type(command.get("createdAtMs")) is int:
                # Needed to check the immutable desktop action intent after a late commit.
                reply_value["receipt"]["createdAtMs"]=command["createdAtMs"]
            return reply_value
        if not isinstance(op,str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}",op):
            return reply("rejected","invalid_operation")
        if self.path is None or self.executor is None or self.reload_snapshot is None:
            return reply("unavailable","executor_not_configured")
        intent=version_of(command)
        current=self.reload_snapshot()
        checked=validate_command(command,current,now=now)
        guarded=bool(checked["ok"] and checked["action"] in MUTATIONS)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("BEGIN IMMEDIATE")
            prior=db.execute("SELECT intent,receipt FROM operations WHERE id=?",(op,)).fetchone()
            if prior:
                if prior[0]!=intent:
                    return reply("rejected","operation_conflict")
                return {"type":"wechat_todo_receipt","receipt":json.loads(prior[1])}
            if not checked["ok"]:
                pending=reply(checked["status"],checked["reason"])
            elif guarded and self.verify is None:
                pending=reply("unavailable","verifier_missing")
                guarded=False
            else:
                pending=reply("unknown","readback_required")
            try:
                db.execute("INSERT INTO operations VALUES (?,?,?,?,?,?)",
                           (op,intent,checked.get("rowKey",""),checked.get("itemVersion",""),
                            int(guarded),json.dumps(pending["receipt"],ensure_ascii=False)))
            except sqlite3.IntegrityError:
                return reply("unknown","prior_operation_requires_readback")
        if pending["receipt"]["status"]!="unknown":
            return pending
        result=self.execute_once(checked, current, reply, now, guarded)
        with closing(sqlite3.connect(self.path)) as db,db:
            db.execute("UPDATE operations SET receipt=?,guarded=? WHERE id=?",
                (json.dumps(result["receipt"],ensure_ascii=False),
                 int(guarded and checked["action"] not in ("pin","continuous")
                     and result["receipt"]["status"] in ("verified","unknown")),op))
        return result

    def execute_once(self, checked, current, reply, now, guarded):
        if guarded:
            current=self.reload_snapshot()
            check=validate_command(checked,current,now=now)
            if not check["ok"]:
                return reply(check["status"],check["reason"])
        try:
            value=self.executor(dict(checked),current)
            if not isinstance(value,Mapping):
                return reply("unknown","invalid_executor_result")
            status=value.get("status")
            if status not in ("verified","rejected","stale","unknown","unavailable"):
                return reply("unknown","invalid_executor_status")
            if guarded and status=="verified" and self.verify(checked,value) is not True:
                return reply("unknown","readback_required")
            result=reply(status,value.get("reason",""))
            if status=="unavailable" and checked["action"]=="regenerate":
                for field in ("attemptedRoutes","routeErrors"):
                    if value.get(field):
                        result["receipt"][field]=value[field]
            if status=="verified":
                for field in ("options","optionsVersion","profile","profileVersion","suggestionSource",
                              "attemptedRoutes","suggestionGeneratedAtMs","suggestionUsesMemory"):
                    if field in value:
                        result["receipt"][field]=value[field]
            for field in ("text_verified","sticker_verified"):
                if field in value and type(value[field]) is bool:
                    result["receipt"][field]=value[field]
            return result
        except Exception:
            # Never issue a second attempt after an executor has been entered.
            return reply("unknown","executor_failed_readback_required")


def learn_manual_reply(profile, *, actual_text, source, confirmed=False, now=None):
    """Update aggregate style, only after positive author verification."""
    if not confirmed or source not in {"manual","manual_custom","manual_edit"}:
        raise ValueError("verified_human_message_required")
    text=" ".join(actual_text.split())
    if not text or PRIVATE.search(text):
        raise ValueError("unusable_manual_reply")
    old=profile_summary(profile or {})
    old["sampleCount"]+=1
    old["evidence"]=(["本人确认回复，长度 %d 字"%len(text)] + old["evidence"])[:8]
    old["version"]+=1
    old["updatedAtMs"]=int(now or time.time())*1000
    return old
