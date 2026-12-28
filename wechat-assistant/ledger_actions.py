"""Offline follow-up actions against a marked, disposable SQLite fixture only.

Use as the executor and verifier of CommandGate. The ledger's own actions table
retains the mutation receipt in the same transaction as the item. A phone can
neither supply a local database path nor enable this adapter.
"""
from __future__ import annotations

import json
import re
import sqlite3
import time
from contextlib import closing
from pathlib import Path

from wechat_todo_readonly import _item
from wechat_todo_v3 import ROLES, validate_command, version_of
from wechat_todo_v3_producer import scoped_version


FIXTURE_ID = 0x53544F44
ACTIONS = frozenset(("ignore", "defer", "resume"))


def _result(status, reason):
    return {"status": status, "reason": reason}


def _intent(command):
    # checkedAtMs is internal and changes on a second validation.
    return version_of(*(command.get(k) for k in (
        "operationId", "action", "rowKey", "accountRole", "itemVersion",
        "minutes", "confirmed", "createdAtMs")))


def _identity(row):
    return version_of(row["id"], row["account"], row["target"], row["mid"], row["stamp"])


def _open_item(db, key):
    row = db.execute("""
        SELECT i.id, i.account, i.target, i.mid, i.stamp, i.status, i.wake,
               d.first_at, d.changed, CASE WHEN d.priority=0 THEN 0
                 WHEN d.override IS NOT NULL THEN d.override
                 WHEN p.target IS NOT NULL THEN 1 ELSE d.priority END AS priority
        FROM items i JOIN item_details d ON d.id=i.id
        LEFT JOIN preferred_contacts p ON p.account=i.account AND p.target=i.target
        WHERE i.id=? AND i.status IN ('open','new') AND d.closed=0
          AND NOT EXISTS (
            SELECT 1 FROM items t WHERE t.account=i.account AND t.target=i.target
              AND t.id<>i.id AND (t.id>i.id OR t.stamp>i.stamp OR t.status IN ('open','new'))
          )
    """, (key,)).fetchone()
    return dict(row) if row else None


def _update(db, row, command, now):
    key = row["id"]
    action = command["action"]
    if action == "ignore":
        db.execute("UPDATE items SET status='dismissed', alarm=0, options='' WHERE id=?", (key,))
        db.execute("DELETE FROM manual_reviews WHERE id=?", (key,))
        db.execute("UPDATE item_details SET closed=?, outcome='dismissed' WHERE id=?", (now, key))
        return {"status": "dismissed", "closed": now}
    wake = now + command["minutes"] * 60 if action == "defer" else 0
    # The revision must advance even if defer and resume happen in one second.
    changed = max(now, row["changed"] + 1)
    if action == "defer":
        db.execute("UPDATE items SET wake=?, alarm=0 WHERE id=?", (wake, key))
    else:
        db.execute("UPDATE items SET wake=0 WHERE id=?", (key,))
    db.execute("UPDATE item_details SET changed=? WHERE id=?", (changed, key))
    return {"status": row["status"], "wake": wake, "changed": changed}


class LedgerActions:
    def __init__(self, path: Path, *, enabled=False, accounts=None, read_head=None):
        self.path = Path(path)
        self.accounts = dict(accounts or {})
        self.read_head = read_head
        self.enabled = enabled is True

    def _connect(self, mode):
        path = self.path.resolve(strict=True)
        if (path.name.casefold() == "followup.sqlite" or self.path.is_symlink()
                or path.stat().st_nlink != 1):
            raise ValueError("fixture_required")
        db = sqlite3.connect(path.as_uri() + "?mode=" + mode, uri=True, timeout=2)
        db.row_factory = sqlite3.Row
        if db.execute("PRAGMA application_id").fetchone()[0] != FIXTURE_ID:
            db.close()
            raise ValueError("fixture_required")
        return db

    @staticmethod
    def _previous(db, operation):
        record = db.execute("SELECT response FROM actions WHERE source=?",
                            ("sharky-todo:" + operation,)).fetchone()
        return json.loads(record[0]) if record else None

    def _matches(self, row, cmd, now):
        role = cmd["accountRole"]
        if not row or row["account"] != self.accounts[role]:
            return False
        peer = row["target"]
        if not peer or peer == row["account"] or peer.endswith("@chatroom") or peer.startswith("gh_"):
            return False
        issues = []
        item = _item(row, self.accounts["primary"], list(self.accounts.values()), now, issues)
        if (issues or item["row_key"] != cmd["rowKey"] or
                scoped_version(row, item) != cmd["itemVersion"] or
                (item["state"] == "deferred") != (cmd["action"] == "resume")):
            return False
        head = self.read_head(role, row["account"], peer)
        return bool(head and head.get("pending") is True and head.get("is_self") is False and
                    all(head.get(k) == row[k] for k in ("account", "target", "mid", "stamp")))

    def __call__(self, command, snapshot):
        if (not self.enabled or not callable(self.read_head) or set(self.accounts) != set(ROLES)
                or not all(self.accounts.values()) or len(set(self.accounts.values())) != 2):
            return _result("unavailable", "fixture_not_enabled_or_roster_invalid")
        if not isinstance(command.get("action"), str) or command["action"] not in ACTIONS:
            return _result("rejected", "unsupported_action")
        if not isinstance(command.get("operationId"), str) or not re.fullmatch(
                r"[A-Za-z0-9_-]{1,100}", command["operationId"]):
            return _result("rejected", "invalid_operation")
        operation = command["operationId"]
        try:
            with closing(self._connect("rw")) as db, db:
                db.execute("BEGIN IMMEDIATE")
                previous = self._previous(db, operation)
                if previous:
                    if previous["intent"] != _intent(command):
                        return _result("rejected", "operation_conflict")
                else:
                    now = int(time.time())
                    checked = validate_command(command, snapshot, now=now)
                    if not checked["ok"]:
                        return _result(checked["status"], checked["reason"])
                    match = re.fullmatch(r"(primary|secondary):P([1-9][0-9]{0,11})", checked["rowKey"])
                    if not match or match[1] != checked["accountRole"]:
                        return _result("stale", "row_binding_mismatch")
                    row = _open_item(db, int(match[2]))
                    if not self._matches(row, checked, now):
                        return _result("stale", "current_turn_changed")
                    expected = _update(db, row, checked, now)
                    record = {"intent": _intent(checked), "identity": _identity(row),
                              "id": row["id"], "expected": expected}
                    db.execute("INSERT INTO actions(source,response) VALUES (?,?)",
                               ("sharky-todo:" + operation, json.dumps(record)))
        except (ValueError, OSError, sqlite3.Error) as exc:
            return _result("unavailable", "fixture_error_" + type(exc).__name__)
        if not self.verify(command):
            return _result("unknown", "ledger_readback_required")
        return _result("verified", "fixture_ledger_readback")

    def verify(self, command, result=None):
        """Fresh read against both the original item and the operation receipt."""
        if not self.enabled:
            return False
        try:
            with closing(self._connect("ro")) as db:
                db.execute("BEGIN")
                record = self._previous(db, command["operationId"])
                if not record or record["intent"] != _intent(command):
                    return False
                row = db.execute("""
                    SELECT i.*, d.changed, d.closed, d.outcome,
                           EXISTS(SELECT 1 FROM manual_reviews WHERE id=i.id) AS pending_review
                    FROM items i JOIN item_details d ON i.id=d.id WHERE i.id=?
                """, (record["id"],)).fetchone()
                if (not row or _identity(row) != record["identity"] or
                        row["account"] != self.accounts.get(command["accountRole"]) or
                        any(row[k] != v for k, v in record["expected"].items())):
                    return False
                if command["action"] == "ignore":
                    return (not row["pending_review"] and not row["alarm"]
                            and row["outcome"] == "dismissed" and row["options"] == "")
                return not row["closed"] and (command["action"] == "resume" or not row["alarm"])
        except (ValueError, OSError, sqlite3.Error):
            return False
