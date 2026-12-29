"""Per-account contact flags for the mobile conversation shelf."""
from __future__ import annotations

import re
import time

from wechat_todo_v3 import version_of


ACTIONS = {"pin", "continuous"}


def _init(db):
    db.execute("""CREATE TABLE IF NOT EXISTS contact_flags(
        account TEXT NOT NULL, target TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        continuous INTEGER NOT NULL DEFAULT 0,
        updated INTEGER NOT NULL, name TEXT,
        PRIMARY KEY(account,target))""")


def _valid(command, raw):
    if not raw or not isinstance(raw,dict):
        return False
    a,t=raw.get("account"),raw.get("target")
    return (all(isinstance(v,str) and re.fullmatch(r"[A-Za-z0-9_.-]{3,128}",v) for v in (a,t))
            and a!=t and not t.startswith("gh_")
            and command.get("accountRole")==raw.get("accountRole")
            and command.get("rowKey")==raw.get("rowKey")
            and command.get("contactKey")==version_of(a,t))


def authorized(raw,cmd,db):
    """Permission for the exact, independently confirmed non-ledger conversation."""
    if (cmd.get("action")!="proactive" or cmd.get("proactiveConfirmed") is not True
            or cmd.get("confirmed") is not True or not _valid(cmd,raw)
            or not raw.get("current") or cmd.get("itemVersion")!=raw.get("itemVersion")
            or raw.get("contactKey")!=cmd["contactKey"]):
        return False
    if raw.get("liveOnly") is True and not raw.get("continuousOnly"):
        return raw.get("is_self") is False
    if raw.get("continuousOnly") is True and not raw.get("liveOnly"):
        row=db.execute("SELECT continuous FROM contact_flags WHERE account=? AND target=?",
                       (raw["account"],raw["target"])).fetchone()
        return bool(row and row[0]==1)
    return False


def execute(command, raw, db):
    if command.get("action") not in ACTIONS or command.get("confirmed") is not True:
        return {"status": "rejected", "reason": "confirmation_required"}
    if not _valid(command, raw):
        return {"status": "stale", "reason": "contact_binding_changed"}
    enabled = command.get("enabled")
    if type(enabled) is not bool:
        return {"status": "rejected", "reason": "flag_value_required"}
    field = "pinned" if command["action"] == "pin" else "continuous"
    account, target = raw["account"], raw["target"]
    _init(db)
    now = int(time.time() * 1000)
    with db:
        db.execute("INSERT OR IGNORE INTO contact_flags(account,target,updated,name) VALUES(?,?,?,?)",
                   (account, target, now,raw.get("displayName") or raw.get("display_name")))
        db.execute(f"UPDATE contact_flags SET {field}=?,updated=? WHERE account=? AND target=?",
                   (int(enabled), now, account, target))
    return {"status": "verified", "reason": "contact_flag_saved", "enabled": enabled,
            "account": account, "target": target}


def verify(command, value, db):
    if value.get("status") != "verified" or command.get("action") not in ACTIONS:
        return False
    account, target = value.get("account"), value.get("target")
    if not account or not target:
        return False
    _init(db)
    row = db.execute("SELECT pinned,continuous FROM contact_flags WHERE account=? AND target=?",
                     (account, target)).fetchone()
    if not row:
        return not command.get("enabled")
    field = 0 if command["action"] == "pin" else 1
    return bool(row[field]) == command.get("enabled")


def read(db):
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contact_flags'").fetchone():
        return {}
    return {(row["account"], row["target"]):
            {"pinned": bool(row["pinned"]), "continuous": bool(row["continuous"]), "name":row["name"]}
            for row in db.execute("SELECT account,target,pinned,continuous,name FROM contact_flags")}
