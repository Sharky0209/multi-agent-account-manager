"""Versioned, explicitly confirmed control of the existing computer auto-reply mode.

This endpoint never stores model keys, edits contact overrides, or sends a draft.
The phone's API key belongs exclusively to its existing built-in brain.
"""
import json
import re
import sqlite3
import sys
import time
from contextlib import closing
from pathlib import Path

RUNTIME = Path("C:/Users/shark/.devspace/runtime/wechat-unanswered-assistant")
OPERATIONS = Path("D:/SharkyLocalData-20261228/auto-controls.sqlite")


def status(read):
    state = read()
    if (type(state.get("enabled")) is not bool or type(state.get("listener_enabled")) is not bool
            or type(state.get("contact_override_count")) is not int or type(state.get("mode_epoch")) is not int):
        raise ValueError("auto_status_unavailable")
    return {"ok": True, "enabled": state["enabled"], "listener": state["listener_enabled"],
            "overrideCount": state["contact_override_count"], "epoch": state["mode_epoch"]}


def control(request, read, apply, *, path=OPERATIONS):
    if request == {"action": "read"}:
        return status(read)
    if (set(request) != {"action", "operationId", "enabled", "expectedEpoch", "confirmed", "createdAtMs"}
            or request["action"] != "set" or request["confirmed"] is not True
            or type(request["enabled"]) is not bool or type(request["expectedEpoch"]) is not int
            or type(request["createdAtMs"]) is not int or abs(request["createdAtMs"]-time.time()*1000)>60000
            or not isinstance(request["operationId"],str)
            or not re.fullmatch("[A-Za-z0-9_-]{1,100}",request["operationId"])):
        return {"ok": False, "error": "invalid"}
    op, desired, epoch = request["operationId"], request["enabled"], request["expectedEpoch"]
    with closing(sqlite3.connect(path, timeout=2)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS auto_controls(
            operation TEXT PRIMARY KEY, epoch INTEGER UNIQUE, desired INTEGER, result TEXT)""")
        db.execute("BEGIN IMMEDIATE")
        prior = db.execute("SELECT epoch,desired,result FROM auto_controls WHERE operation=?", (op,)).fetchone()
        if prior:
            if prior[:2] != (epoch,int(desired)):
                return {"ok":False,"error":"conflict"}
            return json.loads(prior[2]) if prior[2] else {"ok":False,"error":"unknown"}
        before = status(read)
        if before["epoch"] != epoch or before["enabled"] == desired:
            return {"ok":False,"error":"conflict"}
        try:
            db.execute("INSERT INTO auto_controls VALUES (?,?,?,NULL)", (op,epoch,int(desired)))
        except sqlite3.IntegrityError:
            return {"ok":False,"error":"conflict"}
        db.commit()
        # Persist the reservation before calling the only approved action.
        if status(read) != before:
            return {"ok":False,"error":"conflict"}
        apply(desired)
        after = status(read)
        if (after["enabled"] != desired or after["epoch"] != epoch + 1
                or after["overrideCount"] != before["overrideCount"]):
            return {"ok":False,"error":"unknown"}
        result = dict(after, operationId=op)
        db.execute("UPDATE auto_controls SET result=? WHERE operation=?", (json.dumps(result),op))
        return result


if __name__ == "__main__":
    if sys.argv[1:] != ["--stdio"]:
        raise SystemExit(2)
    sys.path.insert(0,str(RUNTIME))
    from assistant_mode_control import auto_global_status, set_auto_global
    req = json.loads(sys.stdin.buffer.read(2049).decode("utf-8"))
    print(json.dumps(control(req,auto_global_status,set_auto_global)))
