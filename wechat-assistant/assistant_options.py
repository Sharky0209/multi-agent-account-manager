"""Project published desktop replies for one precisely identified, actionable card."""
from __future__ import annotations

import json
import re

from ledger_actions import _open_item
from phone_actions import _matches
from sticker_preview import suggest_pairing
from wechat_todo_v3 import PRIVATE, _command_bubbles, version_of


def _parse(text):
    # followup_ledger.commit writes "A ...\nB ...", capped at 850 characters.
    # Continuation lines are bubbles, not extra choices. Never relabel B as A.
    if not isinstance(text, str) or not text or len(text) >= 850:
        return []
    options = []
    for line in text.split("\n"):
        match = re.fullmatch(r"([ABC]) (.+)", line)
        if match:
            if len(options) == 3 or match[1] != "ABC"[len(options)]:
                return []
            options.append({"key": match[1], "bubbles": [match[2]]})
        elif options and line and not re.match(r"^[A-Z] ", line):
            options[-1]["bubbles"].append(line)
        else:
            return []
    if any(not _command_bubbles(o["bubbles"]) or PRIVATE.search(" ".join(o["bubbles"]))
           for o in options):
        return []
    return options


def _published(state, row):
    """Only the actionable entries of a committed account report can fill gaps."""
    account = row["account"]
    lanes = state.get("lane_reports", {}).get(account, {})
    reports = [state.get("account_reports", {}).get(account, {}), *lanes.values()]
    matches = []
    for report in reports:
        if report.get("last_report_account_wxid") != account:
            continue
        for e in report.get("entries", {}).values():
            if (e.get("_followup_id") == row["id"] and e.get("target_id") == row["target"]
                    and str(e.get("last_message_id")) == str(row["mid"])
                    and e.get("last_message_time") == row["stamp"]
                    and e.get("_handled_resolution") in ("reported_pending", "previously_reported_confirmed")):
                matches.append(e)
    if not matches:
        return None
    # Two reports disagreeing on this same turn are not a unique source.
    if any(any(e.get(k) != matches[0].get(k) for k in "ABC") for e in matches[1:]):
        return None
    return matches[0]


def _original(ledger, state, row, raw, now):
    record = ledger.execute("""SELECT options FROM items WHERE id=? AND account=? AND target=?
           AND mid=? AND stamp=? AND status='open'
           AND NOT EXISTS(SELECT 1 FROM manual_reviews WHERE id=items.id)""",
           (raw["id"], raw["account"], raw["target"], raw["mid"], raw["stamp"])).fetchone()
    if not record:
        return []
    original = record["options"] or ""
    entry = _published(state, raw)
    report_text = ""
    if entry:
        report_text = "\n".join(k+" "+entry[k] for k in "ABC" if isinstance(entry.get(k), str) and entry[k])
    opts = _parse(original or report_text)
    if not opts:
        return []
    if entry and (not original or report_text == original):
        hints = entry.get("_sticker_scenes") or {}
        for opt in opts:
            scene = hints.get(opt["key"]) if isinstance(hints, dict) else None
            if isinstance(scene, str) and re.fullmatch("[a-z_]{1,32}", scene):
                opt["scene"] = scene
    if not row.get("promotion") and (any(o.get("scene") for o in opts)
                                     or (row.get("profile") or {}).get("stickerFrequency") == "more"):
        suggest_pairing(opts, raw, row.get("profile") or {}, now=now)
    return opts


def project(ledger, db, state, accounts, items, raw_messages, scopes, now):
    """Overlay originals before newer, explicitly regenerated suggestions."""
    for item in items:
        key = item["rowKey"]
        raw = raw_messages.get(key)
        if (not raw or item["state"] not in ("open","continuous","live") or not item.get("bindingComplete")
                or not item.get("messagesComplete") or "regenerate" not in item.get("enabledActions", [])):
            continue
        independent=item["state"] in ("continuous","live")
        if not independent and not _matches(_open_item(ledger,raw["id"]), raw, dict(item, action="regenerate"), accounts, now):
            item.update(options=[], optionsVersion=None, suggestionSource="none", enabledActions=[])
            continue
        original = [] if independent else _original(ledger, state, item, raw, now)
        if original:
            # Decorative previews do not change the bound text or invalidate it.
            version = version_of("assistant", item["itemVersion"], [(o["key"], o["bubbles"]) for o in original])
            item.update(options=original, optionsVersion=version, suggestionSource="assistant")
        if not item.get("profile"):
            continue
        saved = db.execute("""SELECT body,options_version FROM suggestions
                WHERE scope=? AND item_version=? AND profile_version=? ORDER BY created DESC,rowid DESC LIMIT 1""",
                (scopes[key], item["itemVersion"], item["profile"]["version"])).fetchone()
        if saved:
            body = json.loads(saved["body"])
            if isinstance(body,dict) and body.get("autoFilled") is True:
                if original:
                    continue
                item["autoFilled"]=True
            if original:
                item.update(assistantOptions=original, assistantOptionsVersion=version)
            item["options"] = body["options"] if isinstance(body, dict) else body
            item["suggestionSource"] = body.get("suggestionSource", "unknown") if isinstance(body, dict) else "unknown"
            if isinstance(body, dict):
                generated=body.get("suggestionGeneratedAtMs")
                uses_memory=body.get("suggestionUsesMemory")
                if type(generated) is int and generated > 0:
                    item["suggestionGeneratedAtMs"] = generated
                if type(uses_memory) is bool:
                    item["suggestionUsesMemory"] = uses_memory
            item["optionsVersion"] = saved["options_version"]
