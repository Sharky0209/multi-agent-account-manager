"""Fill missing, bound text suggestions with one opt-in gateway pass per pending turn.

No write to the follow-up ledger, no message dispatch, and no reuse of a phone
operation. The next normal projection reads results from the suggestions store.
"""
from __future__ import annotations

from contextlib import closing
from pathlib import Path
import json
import re
import sqlite3
import subprocess
import sys
import time
import uuid

import desktop_snapshot as ds
import dialogue_profiles as profiles
from dialogue_model import routes
from phone_actions import _latest
from wechat_todo_v3 import PRIVATE, ROLES, build_options, is_promotion, version_of

BATCH_SIZE = 3
LEASE_SECONDS = 180
ERRORS = (OSError, sqlite3.Error, RuntimeError, ValueError, TypeError, KeyError, ImportError)
SENSITIVE = re.compile(r"转账|收款|支付|借钱|隐私|病情|诊断|病历|术后|处方|过敏|出血|未成年|投诉|退款|密码|含私密信息")


def _enabled():
    # Reuse the computer unanswered-assistant route. This keeps the same
    # Dot/API/local ordering as a manual computer generation.
    try:
        config=ds.read_json(ds.HOME/"automatic-drafts.json")
    except (OSError,ValueError):
        return False
    return (isinstance(config,dict) and config.get("enabled") is True
            and config.get("route")=="assistant" and config.get("policy")=="private-text-v1")


def _eligible(snapshot, now_ms):
    stamp = snapshot.get("sourceAtMs", 0)
    if (snapshot.get("contract") != "wechat-todo/v3" or snapshot.get("actionScope") != "row-v1"
            or snapshot.get("completeness") not in ("complete", "partial")
            or not 0 <= now_ms-stamp < 60000 or snapshot.get("expiresAtMs", 0) <= now_ms
            or "regenerate" not in snapshot.get("enabledActions", [])):
        return
    live = {a["accountRole"] for a in snapshot["accounts"] if a.get("online") is True
            and a.get("nameComplete") is True and a.get("accountRole") in ROLES
            and 0 <= now_ms-(a.get("lastScanMs") or 0) < ds.TTL*1000}
    for item in snapshot["items"]:
        messages = item.get("messages") or []
        if (item.get("accountRole") not in live or item.get("state") not in ("open","live")
                or item.get("promotion") or item.get("classification") == "promote"
                or item.get("state")=="live" and not (item.get("liveOnly") and item.get("currentHead"))
                or item.get("bindingComplete") is not True or item.get("messagesComplete") is not True
                or not item.get("itemVersion") or not item.get("rowKey") or not item.get("profile")
                or "regenerate" not in item.get("enabledActions", [])
                or item.get("options") or item.get("assistantOptions") or item.get("optionsVersion")
                or not messages or any(m.get("kind") != "text" or m.get("direction") != "in"
                    or m.get("masked") or m.get("truncated") or not m.get("text", "").strip()
                    or PRIVATE.search(m["text"]) or SENSITIVE.search(m["text"]) for m in messages)
                or is_promotion(messages)):
            continue
        yield item


def _reserved(key, version):
    path = ds.HOME / "phone-operations.sqlite"
    if not path.is_file():
        return False
    with closing(ds.readonly(path)) as log:
        for guarded, body in log.execute("SELECT guarded,receipt FROM operations WHERE row_key=? AND version=?",
                                         (key, version)):
            record = json.loads(body)
            if guarded or record.get("status") in ("pending", "unknown"):
                return True
            if record.get("action") == "regenerate" and record.get("status") != "unavailable":
                return True
    return False


def _launch(token):
    subprocess.Popen([sys.executable, "-B", str(Path(__file__).resolve()), token],
                     stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     close_fds=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))


def schedule(db, snapshot):
    """Non-blocking handoff; the worker gets a random claim token, never a transcript."""
    if not _enabled():
        return {"status":"disabled"}
    now = int(time.time())
    try:
        db.execute("""CREATE TABLE IF NOT EXISTS suggestion_fill(
            row_key TEXT, item_version TEXT, token TEXT NOT NULL, started INTEGER NOT NULL,
            state TEXT NOT NULL, reason TEXT, PRIMARY KEY(row_key,item_version))""")
        jobs = []
        for item in _eligible(snapshot, int(time.time()*1000)):
            key = item["rowKey"], item["itemVersion"]
            if db.execute("SELECT 1 FROM suggestion_fill WHERE row_key=? AND item_version=?", key).fetchone():
                continue
            if not _reserved(*key):
                jobs.append(key)
                if len(jobs) == BATCH_SIZE:
                    break
        if not jobs:
            return {"status":"current"}
        token = uuid.uuid4().hex
        with db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute("""SELECT 1 FROM dialogue_refresh WHERE state IN ('queued','running')
                              AND started>?""", (now-300,)).fetchone():
                return {"status":"learning"}
            # A killed worker may have already submitted its operation. Never reclaim it.
            db.execute("""UPDATE suggestion_fill SET state='unknown',reason='interrupted'
                          WHERE state IN ('queued','running') AND started<=?""", (now-LEASE_SECONDS,))
            if db.execute("SELECT 1 FROM suggestion_fill WHERE state IN ('queued','running')").fetchone():
                return {"status":"busy"}
            added = db.executemany("""INSERT OR IGNORE INTO suggestion_fill
                       VALUES(?,?,?,?,'queued',NULL)""", [(k,v,token,now) for k,v in jobs]).rowcount
        if not added:
            return {"status":"current"}
        try:
            _launch(token)
        except OSError:
            with db:
                db.execute("DELETE FROM suggestion_fill WHERE token=? AND state='queued'", (token,))
            raise
        return {"status":"queued","count":added}
    except ERRORS as exc:
        return {"status":"fill_unavailable","error":type(exc).__name__}


def _current(db, key, version):
    match=re.fullmatch(r"(?:primary|secondary):C([a-f0-9]{32})",key)
    snapshot, scopes, raw = (ds.collect(db,live=True,focus=match[1],check_only=True)
                             if match else ds.collect(db))
    card = next((i for i in _eligible(snapshot, int(time.time()*1000))
                 if i["rowKey"] == key and i["itemVersion"] == version), None)
    turn = raw.get(key)
    if (not card or not turn or turn["rowKey"] != key or turn["accountRole"] != card["accountRole"]
            or scopes.get(key) != version_of(turn["account"], turn["target"])
            or _reserved(key, version) or not _latest(turn)):
        return None
    return card, scopes[key], turn


def _fill(db, key, version, token):
    current = _current(db, key, version)
    if not current:
        return "skipped","not_current"
    card, scope, turn = current
    if not _enabled():
        return "skipped","disabled"
    def permitted(text):
        return isinstance(text,str) and not PRIVATE.search(text) and not SENSITIVE.search(text)
    source = card["profile"]
    profile = dict(source,memory=[m for m in source.get("memory",[]) if permitted(m)][:4])
    uses_memory = bool(not profile.get("memoryPaused") and not profile.get("memoryCleared")
                       and (profile.get("memory") or profile.get("style") or profile.get("intimacy")))
    if not all(permitted(profile.get(k,"")) for k in ("style","intimacy")):
        return "skipped","sensitive_style"
    context = [m for m in card.get("context",[])[-6:] if m.get("kind")=="text"
               and not m.get("masked") and not m.get("truncated") and permitted(m.get("text"))]
    # This is the same route used by the computer unanswered assistant. It
    # applies its normal Dot/API/local selection and contact-scoped style.
    generator = routes(ds.RT, "assistant", contact=turn)
    options, error = build_options(generator=generator, account_role=card["accountRole"], target_key=key,
        messages=card["messages"], context=context, profile=profile,
        previous_text=card["messages"][-1]["text"], previous_own=turn.get("previous_own",[]))
    if error:
        return "unavailable",generator.attempts[0][1] if generator.attempts else error
    latest = _current(db, key, version)
    if not latest or latest[1] != scope or latest[0]["profile"]["version"] != profile["version"]:
        return "skipped","changed_during_generation"
    with db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("""SELECT 1 FROM suggestion_fill WHERE token=? AND row_key=? AND item_version=?
                              AND state='running'""", (token,key,version)).fetchone():
            return "skipped","lost_ownership"
        if (profiles.load_profile(db,scope)["version"] != profile["version"]
                or db.execute("""SELECT 1 FROM suggestions WHERE scope=? AND item_version=? AND profile_version=?""",
                              (scope,version,profile["version"])).fetchone()):
            return "skipped","profile_or_options_changed"
        source = getattr(generator,"selected",None) or "assistant"
        body = {"options":options,"suggestionSource":source,"autoFilled":True,
                "suggestionGeneratedAtMs":time.time_ns()//1_000_000,
                "suggestionUsesMemory":uses_memory}
        db.execute("INSERT INTO suggestions VALUES(?,?,?,?,?,?)",
            (scope,version,version_of(version,options,token),profile["version"],
             json.dumps(body,ensure_ascii=False),time.time_ns()//1_000_000))
    return "stored",None


def run(db,token):
    """Run serially once per token. Never write the phone snapshot from a slow worker."""
    with db:
        if not db.execute("""UPDATE suggestion_fill SET state='running' WHERE token=? AND state='queued'
                              AND started>?""", (token,int(time.time())-LEASE_SECONDS)).rowcount:
            return {"status":"not_owner"}
    jobs = db.execute("""SELECT row_key,item_version FROM suggestion_fill
                        WHERE token=? AND state='running' ORDER BY rowid LIMIT ?""", (token,BATCH_SIZE)).fetchall()
    stored = 0
    for key,version in jobs:
        try:
            state,reason = _fill(db,key,version,token)
        except ERRORS as exc:
            state,reason = "unavailable",type(exc).__name__
        with db:
            db.execute("""UPDATE suggestion_fill SET state=?,reason=? WHERE token=?
                          AND row_key=? AND item_version=? AND state='running'""",(state,reason,token,key,version))
        stored += state == "stored"
    return {"status":"complete","attempted":len(jobs),"stored":stored}


if __name__ == "__main__":
    if len(sys.argv)!=2:
        raise SystemExit(2)
    with closing(profiles.connect(ds.STORE)) as db:
        result=run(db,sys.argv[1])
        if result.get("stored"):
            (ds.HOME/"suggestions-ready").touch()
    raise SystemExit(0 if result["status"]=="complete" else 1)
