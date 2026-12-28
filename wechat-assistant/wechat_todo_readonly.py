"""Minimal read-only WeChat todo summary candidate (stage 1, isolated).

This module is deliberately not wired into the live assistant.  It reads only
the columns needed for the Sharky WORK summary from an existing follow-up
ledger, opened SQLite read-only, and strips every other field.  It returns only the approved display name and short topic; never wxids,
targets, message text or reply options,
and it never writes to the ledger.

The caller (a future, separately authorised integration) must supply:
  * the owner account and the allowed account roster, from the assistant's
    existing control/whitelist state;
  * ``source_at`` -- the as-of time of the ledger view. Check the oldest
    per-account successful scan independently when computing coverage;
  * ``coverage_complete`` -- whether every expected account was covered by
    that source view;
  * ``stale_after_seconds`` -- the freshness budget.  There is no default:
    inventing one here would let old data masquerade as current.

A missing/corrupt ledger is ``read_failed`` with null counts, never an
empty list.  Only a complete, fresh, successfully read view may report a
trustworthy zero.
"""
from __future__ import annotations

import hashlib
import re
import sqlite3
import time
from collections import Counter
from contextlib import closing
from pathlib import Path
from typing import Any, Iterable, Mapping, Optional, Sequence

CONTRACT = "wechat-todo-readonly/v2"
PRIORITY_LABELS = {0: "紧急", 1: "重要", 2: "普通", 3: "低频", 4: "收尾"}
OPEN_STATUSES = {"open", "new"}
_PRIVATE = re.compile(
    r"(?:\d[\s-]*){7,}|身份证|证件号|银行卡|密码|登录码|动态码|验证码|核销码|授权码|取件码|"
    r"病历号|家庭住址|详细地址|手机号|联系方式|微信号|收件地址|api[ _-]?key|token|[@＠]\w+|https?://|www\.|wxid_",
    re.I)
_CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]+")


def _clean(value: Any, limit: int) -> str:
    return " ".join(_CONTROL.sub(" ", str(value or "")).split())[:limit]


def _display_name(value: Any) -> str:
    name = _clean(value, 32)
    if not name or _PRIVATE.search(name) or name.startswith("<"):
        return "微信联系人"
    return name


def _topic(value: Any) -> tuple[str, bool]:
    topic = _clean(value, 64)
    if not topic:
        return "待复核", False
    if _PRIVATE.search(topic):
        return "含私密信息，查看电脑面板", True
    return topic, False


def _role(account: Any, owner: Any, allowed: Sequence[Any]) -> str:
    if account and owner and account == owner:
        return "primary"
    roster = [a for a in allowed if a]
    if (
        account
        and owner
        and len(roster) == 2
        and account in roster
        and owner in roster
    ):
        return "secondary"
    return "unknown"


def _valid_epoch(value: Any) -> Optional[int]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    epoch = int(value)
    return epoch if epoch > 0 else None


def _item(row: Mapping[str, Any], owner: Any, allowed: Sequence[Any],
          source_at: Optional[int], issues: list[str]) -> Optional[dict[str, Any]]:
    raw_id = row.get("id")
    if isinstance(raw_id, bool) or not isinstance(raw_id, int) or raw_id <= 0:
        issues.append("invalid_item_id")
        return None
    role = _role(row.get("account"), owner, allowed)
    if role == "unknown":
        issues.append("unknown_account_role")

    ledger_status = row.get("status")
    if ledger_status not in OPEN_STATUSES:
        issues.append("unknown_ledger_status")
        ledger_status = "unknown"

    priority_code = row.get("priority")
    if isinstance(priority_code, bool) or priority_code not in PRIORITY_LABELS:
        priority = None
        issues.append("unknown_priority")
    else:
        priority = {"code": priority_code, "label": PRIORITY_LABELS[priority_code]}

    first_at = _valid_epoch(row.get("first_at"))
    waiting = None
    if first_at is not None and source_at is not None:
        if first_at <= source_at:
            waiting = source_at - first_at
        else:
            issues.append("first_at_after_source")
    elif first_at is None:
        issues.append("unknown_first_at")

    wake_at = _valid_epoch(row.get("wake"))
    deferred = bool(wake_at and source_at is not None and wake_at > source_at)
    if wake_at and source_at is None:
        issues.append("deferred_state_unknown_without_source_time")

    version_basis = "|".join(
        str(x) for x in (raw_id, role, ledger_status, priority_code,
                         first_at, wake_at)
    )
    return {
        "row_key": f"{role}:P{raw_id}",
        "display_id": f"P{raw_id}",
        "account_role": role,
        "display_name": _display_name(row.get("display_name", row.get("name"))),
        "topic": _topic(row.get("topic"))[0],
        "topic_masked": _topic(row.get("topic"))[1],
        "ledger_status": ledger_status,
        "state": "deferred" if deferred else "open",
        "priority": priority,
        "waiting_seconds": waiting,
        "waiting_since": first_at,
        "wake_at": wake_at if deferred else None,
        "item_version": hashlib.sha256(version_basis.encode()).hexdigest()[:16],
    }


def build_snapshot(
    rows: Iterable[Mapping[str, Any]],
    *,
    owner_account: Any,
    allowed_accounts: Sequence[Any],
    source_at: Optional[int],
    coverage_complete: bool,
    stale_after_seconds: int,
    read_at: Optional[int] = None,
) -> dict[str, Any]:
    """Map ledger rows to the minimal summary. Pure; performs no I/O."""
    if stale_after_seconds <= 0:
        raise ValueError("stale_after_seconds must be positive")
    read_epoch = _valid_epoch(read_at) or int(time.time())
    source_epoch = _valid_epoch(source_at)
    issues: list[str] = []
    if source_epoch is None:
        issues.append("source_time_unknown")
    elif source_epoch > read_epoch:
        issues.append("source_time_after_read")
        source_epoch = None
    if not coverage_complete:
        issues.append("coverage_incomplete")
    if not owner_account or not [a for a in allowed_accounts if a]:
        issues.append("account_roster_unknown")

    items: list[dict[str, Any]] = []
    seen_keys: set[str] = set()
    seen_display: set[str] = set()
    for row in rows:
        item = _item(row, owner_account, allowed_accounts, source_epoch, issues)
        if item is None:
            continue
        if item["row_key"] in seen_keys:
            issues.append("duplicate_row_key")
            continue
        if item["display_id"] in seen_display:
            # Same P number under two roles must never merge; keep both rows
            # but the view cannot be called complete.
            issues.append("duplicate_display_id_across_roles")
        seen_keys.add(item["row_key"])
        seen_display.add(item["display_id"])
        items.append(item)

    items.sort(key=lambda i: (
        i["priority"]["code"] if i["priority"] else 99,
        -(i["waiting_seconds"] or 0),
        i["display_id"],
    ))

    stale = bool(
        source_epoch is not None
        and read_epoch - source_epoch > stale_after_seconds
    )
    if stale:
        issues.append("source_stale")
    issues = sorted(set(issues))

    if issues and not (stale and issues == ["source_stale"]):
        completeness = "partial"
    elif stale:
        completeness = "stale"
    else:
        completeness = "complete"

    counts_complete = completeness in ("complete", "stale")
    return {
        "contract": CONTRACT,
        "completeness": completeness,
        "counts_complete": counts_complete,
        "is_current": completeness == "complete",
        "source_at": source_epoch,
        "last_successful_read_at": read_epoch,
        "stale_after_seconds": stale_after_seconds,
        "counts": {
            "total": len(items),
            "by_role": dict(Counter(i["account_role"] for i in items)),
            "by_state": dict(Counter(i["state"] for i in items)),
        },
        "items": items,
        "issues": issues,
    }


def failure_snapshot(*, read_attempt_at: Optional[int] = None,
                     last_successful_read_at: Optional[int] = None,
                     last_source_at: Optional[int] = None) -> dict[str, Any]:
    """A failed read: counts are null, never zero."""
    return {
        "contract": CONTRACT,
        "completeness": "read_failed",
        "counts_complete": False,
        "is_current": False,
        "source_at": _valid_epoch(last_source_at),
        "last_successful_read_at": _valid_epoch(last_successful_read_at),
        "read_attempt_at": _valid_epoch(read_attempt_at) or int(time.time()),
        "counts": None,
        "items": [],
        "issues": ["read_failed"],
    }


def _columns(db: sqlite3.Connection, table: str) -> set[str]:
    return {r[1] for r in db.execute(f"PRAGMA table_info({table})")}


def _ledger_rows(path: Path, *, bound: bool = False) -> tuple[list[dict], bool]:
    """Local only. The v3 producer also needs the exact ledger anchor."""
    if not path.is_file():
        raise FileNotFoundError(path)
    anchor = "i.target, i.mid, i.stamp," if bound else ""
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro",
                                 uri=True, timeout=2)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        with db:
            db.execute("BEGIN")
            item_cols = _columns(db, "items")
            required = {"id", "account", "status", "wake", "stamp", "name"}
            if not required.issubset(item_cols):
                raise ValueError("incomplete ledger schema")
            detail_cols = _columns(db, "item_details")
            has_details = {"id", "priority", "first_at", "override", "topic"}.issubset(detail_cols)
            has_pins = {"account", "target"}.issubset(
                _columns(db, "preferred_contacts"))
            if has_details:
                if bound:
                    anchor += " d.override AS manual_priority,"
                if bound and "changed" in detail_cols:
                    anchor += " COALESCE(d.changed, 0) AS changed,"
                pin_join = (
                    "LEFT JOIN preferred_contacts AS p"
                    " ON p.account = i.account AND p.target = i.target"
                    if has_pins else "")
                pinned = "p.target IS NOT NULL" if has_pins else "0"
                query = f"""
                    SELECT i.id, i.account, i.status, i.wake,
                           {anchor} i.name AS display_name,
                           COALESCE(d.topic, '待复核') AS topic,
                           CASE WHEN d.priority = 0 THEN 0
                                WHEN d.override IS NOT NULL THEN d.override
                                WHEN {pinned} THEN 1
                                ELSE d.priority END AS priority,
                           COALESCE(d.first_at, i.stamp) AS first_at
                    FROM items AS i
                    LEFT JOIN item_details AS d ON d.id = i.id
                    {pin_join}
                    WHERE i.status IN ('open', 'new')
                """
            else:
                query = f"""
                    SELECT i.id, i.account, i.status, i.wake,
                           {anchor} i.name AS display_name, '待复核' AS topic,
                           NULL AS priority, i.stamp AS first_at
                    FROM items AS i
                    WHERE i.status IN ('open', 'new')
                """
            return [dict(r) for r in db.execute(query)], has_details


def read_ledger_snapshot(
    ledger_path: str | Path,
    *,
    owner_account: Any,
    allowed_accounts: Sequence[Any],
    source_at: Optional[int],
    coverage_complete: bool,
    stale_after_seconds: int,
    read_at: Optional[int] = None,
) -> dict[str, Any]:
    """Read only v2 columns. Missing files and invalid schemas are never zero."""
    attempt = _valid_epoch(read_at) or int(time.time())
    try:
        rows, has_details = _ledger_rows(Path(ledger_path))
    except (sqlite3.Error, OSError, ValueError):
        return failure_snapshot(read_attempt_at=attempt)

    # Rows outside the roster are kept as account_role="unknown" (P number
    # only, no identity) so an unexpected account surfaces as partial data
    # instead of being silently dropped from the counts.
    snapshot = build_snapshot(
        rows,
        owner_account=owner_account,
        allowed_accounts=allowed_accounts,
        source_at=source_at,
        coverage_complete=coverage_complete,
        stale_after_seconds=stale_after_seconds,
        read_at=attempt,
    )
    if not has_details:
        snapshot["issues"] = sorted(set(snapshot["issues"] + ["item_details_missing"]))
        if snapshot["completeness"] == "complete":
            snapshot["completeness"] = "partial"
            snapshot["counts_complete"] = False
            snapshot["is_current"] = False
    return snapshot
