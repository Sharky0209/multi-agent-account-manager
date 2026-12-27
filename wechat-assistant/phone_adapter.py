"""Adapt the PC read-only snapshot (v2) to the phone sync-event shape.

Pure mapping, no I/O.  The resulting payload is what a future
``wechat_todo_snapshot`` SyncEventPayload variant carries through the
existing self-hosted sync (generic kind + ciphertext on the server, so no
server change is needed).  Times become milliseconds for the phone UI.
"""
from __future__ import annotations

from typing import Any, Mapping


def _ms(epoch: Any) -> int | None:
    return int(epoch) * 1000 if isinstance(epoch, (int, float)) and epoch > 0 else None


def to_phone_snapshot(snapshot: Mapping[str, Any]) -> dict[str, Any]:
    items = []
    for item in snapshot.get("items") or []:
        display = str(item.get("display_id") or "")
        items.append({
            "rowKey": item.get("row_key"),
            "p": int(display[1:]) if display.startswith("P") and display[1:].isdigit() else None,
            "accountRole": item.get("account_role"),
            "displayName": item.get("display_name"),
            "topic": item.get("topic"),
            "topicMasked": bool(item.get("topic_masked")),
            "priority": item.get("priority"),
            "state": item.get("state"),
            "waitingSinceMs": _ms(item.get("waiting_since")),
            "waitingSeconds": item.get("waiting_seconds"),
            "wakeAtMs": _ms(item.get("wake_at")),
            "itemVersion": item.get("item_version"),
        })
    return {
        "contract": snapshot.get("contract"),
        "completeness": snapshot.get("completeness"),
        "countsComplete": bool(snapshot.get("counts_complete")),
        "isCurrent": bool(snapshot.get("is_current")),
        "sourceAtMs": _ms(snapshot.get("source_at")),
        "lastSuccessfulReadAtMs": _ms(snapshot.get("last_successful_read_at")),
        "counts": snapshot.get("counts"),
        "items": items,
        "issues": list(snapshot.get("issues") or []),
    }


def to_sync_event(snapshot: Mapping[str, Any]) -> dict[str, Any]:
    return {"type": "wechat_todo_snapshot",
            "snapshot": to_phone_snapshot(snapshot)}
