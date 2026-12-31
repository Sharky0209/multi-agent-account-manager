"""A single UTF-8 command per invocation, only via the authorized device gateway."""
from __future__ import annotations

import json
import re
import sqlite3
import sys
import time
from contextlib import closing

import desktop_snapshot as ds
import dialogue_profiles as profiles
import phone_actions
import phone_delivery
import contact_flags
from sticker_preview import suggest_pairing
from dialogue_model import routes
from wechat_todo_v3 import MUTATIONS, build_options, version_of, receipt, validate_command
from wechat_todo_v3_producer import CommandGate


def process(command,db,*,home=ds.HOME,refresh=ds.refresh,model=None):
    # ``asyncReceipt`` is transport metadata owned by the paired-device gateway.
    # Excluding it from the command intent keeps retries idempotent when a client
    # switches between the immediate and accepted response paths.  The confirmed
    # device binding remains in the command for phone_delivery.
    command=dict(command or {})
    async_receipt=command.get("asyncReceipt") is True
    command.pop("asyncReceipt",None)
    operation=command.get("operationId")
    if not isinstance(operation,str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}",operation):
        return {"operationId":None,"status":"rejected","reason":"invalid_operation"}
    path=home/"phone-operations.sqlite"
    if command.get("action")=="receipt":
        if not path.is_file():
            return {"operationId":operation,"status":"unknown","reason":"not_found"}
        with closing(ds.readonly(path)) as log:
            row=log.execute("SELECT receipt FROM operations WHERE id=?",(operation,)).fetchone()
        if row:
            import phone_stickers
            stored=json.loads(row[0])
            if stored.get("operationId")!=operation:
                return {"operationId":operation,"status":"unknown","reason":"receipt_mismatch"}
            if phone_actions.ledger_ignore(stored):
                return phone_actions.reconcile_ignore(path,stored)
            result=phone_delivery.reconcile(path,stored,db)
            return phone_stickers.reconcile(path,result)
        return {"operationId":operation,"status":"unknown","reason":"not_found"}

    inspect=refresh
    if refresh is ds.refresh and phone_actions.ledger_ignore(command):
        inspect=lambda _:phone_actions.inspect_ignore(home,command)
    elif refresh is ds.refresh and command.get("contactKey"):
        focus=command["contactKey"]
        if not isinstance(focus,str) or not re.fullmatch(r"[a-f0-9]{32}",focus):
            return receipt(operation,command,status="rejected",reason="invalid_contact")["receipt"]
        inspect=lambda current_db:ds.collect(current_db,live=True,focus=focus,check_only=True,
                                            check_sticker=bool(command.get("stickerId")))
        refresh=lambda current_db:ds.refresh(current_db,live=True,focus=focus)
    projection=None

    def reload_snapshot():
        nonlocal projection
        projection=inspect(db)
        return projection[0]

    def execute(cmd,snapshot):
        key=cmd["rowKey"]
        # CommandGate has just read and validated a second projection after
        # claiming a mutation. Use its exact scopes and messages together.
        if cmd["action"] in MUTATIONS and projection is not None and projection[0] is snapshot:
            latest,scopes,raw=projection
        else:
            latest,scopes,raw=inspect(db)
        check=validate_command(command,latest)
        if not check["ok"]:
            return check
        item=next(i for i in latest["items"] if i["rowKey"]==key)
        scope=scopes[key]
        if cmd["action"] in ("send","proactive"):
            if not latest.get("actionScope")=="row-v1":
                return {"status":"unavailable","reason":"dispatch_unavailable"}
            return phone_delivery.deliver(cmd,raw.get(key),db,item,command.get("_confirmedDevice"),path)
        if cmd["action"] in contact_flags.ACTIONS:
            result=contact_flags.execute(cmd, raw.get(key), db)
            if result["status"]=="verified":
                refresh(db)
            return result
        if phone_actions.ledger_ignore(cmd):
            # CommandGate verifies the committed action independently. The next
            # mobile GET will publish the new board outside this request.
            return phone_actions.execute(cmd,raw.get(key),db)
        if cmd["action"] in phone_actions.capabilities():
            result=phone_actions.execute(cmd, raw.get(key), db)
            if result["status"]=="verified":
                refresh(db)
            return result
        if cmd["action"]=="profile":
            bound_raw=raw.get(key) or {}
            profile=profiles.edit_profile(db,scope,cmd,
                                          account=bound_raw.get("account"),
                                          target=bound_raw.get("target"))
            if profile is None:
                return {"status":"stale","reason":"profile_changed"}
            updated=refresh(db)[0]
            saved=next((row for row in updated["items"] if row["rowKey"]==key and
                        row["itemVersion"]==cmd["itemVersion"]),None)
            if not saved or saved["profile"]!=profile:
                return {"status":"unknown","reason":"profile_readback_required"}
            return {"status":"verified","reason":"profile_saved","profile":profile,
                    "profileVersion":profile["version"]}
        if cmd["action"]!="regenerate":
            return {"status":"unavailable","reason":"action_not_enabled"}
        route=cmd["route"]
        if route=="brain":
            generator=lambda **_:cmd["brainOptions"]
        else:
            generator=model or routes(ds.RT,route,contact=raw[key])
        profile=item["profile"] or {}
        use_memory=cmd.get("useMemory",True)
        if use_memory is False:
            profile={**profile,"memory":[],"style":"","intimacy":"","memoryPaused":True}
        options,err=build_options(generator=generator,account_role=cmd["accountRole"],target_key=key,
                    messages=item["messages"],context=item.get("context",[]),profile=profile,directions=cmd["directions"],
                    instruction=cmd["instruction"],previous_text=item["messages"][-1]["text"],
                    previous_own=raw[key]["previous_own"],bubble_count=cmd.get("bubbleCount"),
                    chat_intent=cmd.get("chatIntent","reply"))
        if err:
            if any(code=="bubble_count_mismatch" for _,code in getattr(generator,"attempts",[])):
                err="bubble_count_mismatch"
            return {"status":"unavailable","reason":err,
                    "attemptedRoutes":[name for name,_ in getattr(generator,"attempts",[])],
                    "routeErrors":[code for _,code in getattr(generator,"attempts",[]) if code]}
        source=getattr(generator,"selected",None) or route
        attempted=[name for name,_ in getattr(generator,"attempts",[])] or [source]
        if not item.get("promotion"):
            suggest_pairing(options,raw.get(key),profile,requested="带表情包感" in cmd["directions"])
        if options==item["options"]:
            return {"status":"unavailable","reason":"no_new_safe_options"}
        latest=inspect(db)[0]
        check=validate_command(command,latest)
        if not check["ok"]:
            return check
        row=next(i for i in latest["items"] if i["rowKey"]==key)
        if row["profile"]["version"]!=profile["version"] or (row["optionsVersion"]!=item["optionsVersion"] and not row.get("autoFilled")):
            return {"status":"stale","reason":"suggestions_changed"}
        opt_version=version_of(cmd["itemVersion"],options,operation)
        generated_ms=time.time_ns()//1_000_000
        suggestion_uses_memory=bool(use_memory and not profile.get("memoryPaused")
                                    and not profile.get("memoryCleared")
                                    and (profile.get("memory") or profile.get("style")
                                         or profile.get("intimacy")))
        body={"options":options,"suggestionSource":source,
              "suggestionGeneratedAtMs":generated_ms,
              "suggestionUsesMemory":suggestion_uses_memory}
        with db:
            db.execute("BEGIN IMMEDIATE")
            if profiles.load_profile(db,scope)["version"]!=profile["version"]:
                return {"status":"stale","reason":"profile_changed"}
            db.execute("INSERT INTO suggestions VALUES(?,?,?,?,?,?)",
                (scope,cmd["itemVersion"],opt_version,profile["version"],json.dumps(body,ensure_ascii=False),
                 time.time_ns()//1_000_000))
            for direction in cmd["directions"]:
                db.execute("""INSERT INTO preferences VALUES(?,?,1)
                  ON CONFLICT(scope,direction) DO UPDATE SET uses=uses+1""",(scope,direction))
        actual=refresh(db)[0]
        row=next((i for i in actual["items"] if i["rowKey"]==key),None)
        if (not row or row["optionsVersion"]!=opt_version or row["options"]!=options
                or row.get("suggestionSource")!=source):
            return {"status":"unknown","reason":"suggestions_readback_required"}
        return {"status":"verified","reason":"new_suggestions","optionsVersion":opt_version,"options":options,
                "suggestionSource":source,"attemptedRoutes":attempted,
                "suggestionGeneratedAtMs":generated_ms,
                "suggestionUsesMemory":suggestion_uses_memory}

    def verify(cmd,value):
        if cmd["action"] in ("send","proactive"):
            ok=phone_delivery.verify(cmd,value)
            if ok and not async_receipt:
                refresh(db)
            return ok
        if cmd["action"] in contact_flags.ACTIONS:
            return contact_flags.verify(cmd,value,db)
        return phone_actions.verify(cmd,value)
    gate=CommandGate(path=path,executor=execute,reload_snapshot=reload_snapshot,verify=verify)
    return gate.apply(command)["receipt"]


def main():
    if sys.argv[1:]!=["--stdio"]:
        raise SystemExit(2)
    command={}
    try:
        payload=sys.stdin.buffer.read(32769)
        if len(payload)>32768:
            raise ValueError("oversized")
        req=json.loads(payload.decode("utf-8"))
        if not isinstance(req,dict):
            raise ValueError("invalid command")
        command=req
        ds.HOME.mkdir(exist_ok=True,parents=True)
        with closing(profiles.connect(ds.STORE)) as db:
            result=process(command,db)
    except (ValueError,TypeError,KeyError,sqlite3.Error,OSError):
        result=receipt(command.get("operationId"),command,status="unknown",reason="local_readback_required")["receipt"]
    sys.stdout.buffer.write(json.dumps(result,ensure_ascii=False).encode("utf-8")+b"\n")


if __name__=="__main__":
    main()
