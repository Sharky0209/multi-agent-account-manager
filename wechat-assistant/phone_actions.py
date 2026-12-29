"""Confirmed single-card operations on the existing follow-up ledger."""
from __future__ import annotations

import json
import re
import sqlite3
import time
from contextlib import closing

import desktop_snapshot as ds
from ledger_actions import _identity, _intent, _open_item, _update
from wechat_todo_readonly import _item
from wechat_todo_v3 import version_of
from wechat_todo_v3_producer import scoped_version

_LEDGER_STATE = ds.BASE / "state.json"
_ACTIONS = ("ignore", "defer", "resume")


def capabilities():
    from phone_delivery import available
    return list(_ACTIONS)+["pin", "continuous"]+(["send"] if available() else [])


def ledger_ignore(command):
    return (command.get("action")=="ignore" and
            re.fullmatch(r"(primary|secondary):P[1-9][0-9]{0,11}",str(command.get("rowKey"))) is not None)


def inspect_ignore(home, command):
    """Use the adapter's fresh projection for admission, never for native message identity."""
    key=command["rowKey"]
    path=home/(ds.LIVE_SNAPSHOT.name if command.get("contactKey") else ds.SNAPSHOT.name)
    try:
        snapshot=ds.read_json(path)
        if not isinstance(snapshot,dict) or snapshot.get("actionScope")!="row-v1":
            return {},{},{}
        with closing(ds.readonly(_LEDGER_STATE.with_name("followup.sqlite"))) as ledger:
            row=_open_item(ledger,int(key.split(":P")[1]))
        if not row:
            return dict(snapshot,items=[]),{},{}
        _,accounts=ds.bindings()
        issues=[]
        item=_item(row,accounts["primary"],list(accounts.values()),int(time.time()),issues)
        scope=version_of(row["account"],row["target"])
        if (not item or issues or item["row_key"]!=key or scoped_version(row,item)!=command.get("itemVersion")
                or ("contactKey" in command and command["contactKey"]!=scope)):
            return dict(snapshot,items=[]),{},{}
        raw=dict(row,rowKey=key,accountRole=item["account_role"],itemVersion=item["item_version"])
        return snapshot,{key:scope},{key:raw}
    except (ImportError,OSError,KeyError,ValueError,RuntimeError,sqlite3.Error):
        return {},{},{}


def _latest(raw):
    # Never use an old published snapshot as proof of the current chat head.
    from reader_contract import realtime_account_reader
    account, target = raw["account"], raw["target"]
    reader = realtime_account_reader(account, lock_timeout_seconds=.5)
    result = reader.weixin_read_messages_head(user=target, limit=3,
        expected_latest_local_id=str(raw["mid"]), expected_latest_time=raw["stamp"])
    if (result.get("ok") is not True or result.get("account_wxid") != account or
            result.get("user") != target or not result.get("messages")):
        return False
    head = max(result["messages"], key=lambda m: (m["create_time"], m["sort_seq"], m["local_id"]))
    return (head["create_time"] == raw["stamp"] and str(head["local_id"]) == str(raw["mid"])
            and head.get("sender_username") == target and head.get("is_self") is False
            and head.get("direction_known") is True)


def _transaction():
    from followup_ledger import transaction
    return transaction(_LEDGER_STATE)


def _update_one(ledger, command, row, now):
    if command["action"] != "ignore":
        return _update(ledger, row, command, now)
    from followup_ledger import close
    close(ledger, row["id"], "dismissed", epoch=now)
    return {"status": "dismissed", "closed": now}


def _previous(ledger, operation):
    record = ledger.execute("SELECT response FROM actions WHERE source=?",
                            ("sharky-todo:" + operation,)).fetchone()
    return json.loads(record[0]) if record else None


def _matches(row, raw, command, accounts, now):
    if not row or any(raw.get(k) != row[k] for k in ("account", "target", "mid", "stamp")):
        return False
    if accounts.get(command["accountRole"]) != row["account"]:
        return False
    issues = []
    item = _item(row, accounts["primary"], list(accounts.values()), now, issues)
    # Conversation carries the base item version. The phone carries the scoped
    # version, including the real account, peer and last inbound message.
    return (not issues and item and item["row_key"] == command["rowKey"] == raw["rowKey"]
            and raw["itemVersion"] == item["item_version"]
            and scoped_version(row, item) == command["itemVersion"]
            and (item["state"] == "deferred") == (command["action"] == "resume"))


def execute(command, raw, db=None):
    """Called only after CommandGate validation and a second snapshot binding."""
    def result(status, reason):
        return {"status": status, "reason": reason}

    action = command.get("action")
    if action not in _ACTIONS or command.get("confirmed") is not True:
        return result("rejected", "confirmation_required")
    operation = command.get("operationId")
    if not isinstance(operation, str) or not re.fullmatch("[A-Za-z0-9_-]{1,100}", operation):
        return result("rejected", "invalid_operation")
    match = re.fullmatch(r"(primary|secondary):P([1-9][0-9]{0,11})", command["rowKey"])
    if (not match or not raw or match[1] != command["accountRole"] or
            raw.get("accountRole") != match[1] or raw.get("rowKey") != command["rowKey"]
            or raw.get("id") != int(match[2])):
        return result("stale", "ledger_identity_changed")
    target = raw["target"]
    if not target or target == raw["account"] or target.endswith("@chatroom") or target.startswith("gh_"):
        return result("rejected", "not_private_contact")
    if action == "defer" and (type(command.get("minutes")) is not int or
                               not 1 <= command["minutes"] <= 10080):
        return result("rejected", "defer_range")
    if not _LEDGER_STATE.with_name("followup.sqlite").is_file():
        return result("unavailable", "ledger_missing")
    try:
        _, accounts = ds.bindings()
        if accounts.get(match[1]) != raw["account"] or not _latest(raw):
            return result("stale", "current_head_mismatch")
    except (ImportError, OSError, ValueError, KeyError, RuntimeError, sqlite3.Error):
        return result("unavailable", "reader_unavailable")
    try:
        with _transaction() as ledger:
            record = _previous(ledger, operation)
            if record:
                if record["intent"] != _intent(command):
                    return result("rejected", "operation_conflict")
            else:
                now = int(time.time())
                row = _open_item(ledger, int(match[2]))
                if not _matches(row, raw, command, accounts, now):
                    return result("stale", "ledger_identity_changed")
                expected = _update_one(ledger, command, row, now)
                record = {"id": row["id"], "identity": _identity(row), "intent": _intent(command),
                          "expected": expected}
                ledger.execute("INSERT INTO actions(source,response) VALUES(?,?)",
                               ("sharky-todo:" + operation, json.dumps(record)))
    except (ImportError, OSError, ValueError, KeyError, RuntimeError, sqlite3.Error):
        return result("unknown", "ledger_readback_required")
    # CommandGate calls verify() after this transaction has committed.
    return result("verified", "ledger_updated")


def verify(command, value):
    """Independent readback of the committed receipt, original row and effect."""
    if command["action"] not in _ACTIONS or value.get("status") != "verified":
        return False
    try:
        with closing(ds.readonly(_LEDGER_STATE.with_name("followup.sqlite"))) as ledger:
            ledger.execute("BEGIN")
            record = _previous(ledger, command["operationId"])
            if not record or record["intent"] != _intent(command):
                return False
            row = ledger.execute("""
                SELECT i.*, d.closed, d.changed, d.outcome,
                       EXISTS(SELECT 1 FROM manual_reviews WHERE id=i.id) AS pending_review
                FROM items i JOIN item_details d ON d.id=i.id WHERE i.id=?
            """, (record["id"],)).fetchone()
            if not row or record["identity"] != _identity(row) or any(
                    row[k] != v for k, v in record["expected"].items()):
                return False
            if command["action"] == "ignore":
                return (command["rowKey"]==f"{command['accountRole']}:P{row['id']}"
                        and row["status"]=="dismissed" and row["closed"]>0
                        and record["expected"]=={"status":"dismissed","closed":row["closed"]}
                        and not row["pending_review"] and not row["alarm"] and not row["options"]
                        and row["outcome"] == "dismissed")
            return not row["closed"] and (command["action"] == "resume" or not row["alarm"])
    except (OSError, ValueError, KeyError, IndexError, TypeError, sqlite3.Error):
        return False


def reconcile_ignore(path, receipt):
    """Only the exact original action and its committed effects can resolve a late receipt."""
    if (not ledger_ignore(receipt) or receipt.get("status")!="unknown"
            or type(receipt.get("createdAtMs")) is not int):
        return receipt
    try:
        with closing(sqlite3.connect(path,timeout=2)) as log,log:
            log.execute("BEGIN IMMEDIATE")
            row=log.execute("""SELECT receipt FROM operations
                WHERE id=? AND row_key=? AND version=? AND guarded=1""",
                (receipt["operationId"],receipt["rowKey"],receipt["itemVersion"])).fetchone()
            if not row:
                return receipt
            current=json.loads(row[0])
            if current!=receipt:
                return current
            updated=dict(receipt,status="verified",reason="ledger_updated")
            if not verify(dict(receipt,confirmed=True),updated):
                return receipt
            log.execute("UPDATE operations SET receipt=? WHERE id=?",
                        (json.dumps(updated),receipt["operationId"]))
            return updated
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error):
        return receipt
