"""Incremental contact training. One short-lived hidden worker per changed group.

Only the desktop snapshot supplies current account/peer pairs. A worker never
receives contact IDs, credentials or message bodies as command line parameters.
"""
from __future__ import annotations

from contextlib import closing
from pathlib import Path
import sqlite3
import subprocess
import sys
import time
import uuid
import json

import desktop_snapshot as ds
import dialogue_profiles as profiles


ERRORS=(ImportError,OSError,RuntimeError,KeyError,TypeError,ValueError,sqlite3.Error)
LEASE_SECONDS=300


def _peers(raw_messages,bound):
    grouped={}
    for key,raw in raw_messages.items():
        if not raw or raw.get("rowKey")!=key or raw.get("account")!=bound.get(raw.get("accountRole")):
            continue
        account,target=raw["account"],raw["target"]
        if account and target and target!=account and not target.startswith("gh_") and not target.endswith("@chatroom"):
            grouped.setdefault(account,set()).add(target)
    return grouped


def _changed(db,grouped,now):
    from contact_memory import account_memory_path
    curated=ds.read_json(ds.RT/"config/intimacy_contacts.json")["contacts"]
    with closing(ds.canonical()) as index:
        for account,peers in grouped.items():
            with closing(ds.readonly(account_memory_path(account))) as memory:
                for target in peers:
                    digest=curated.get(account,{}).get(target,{}).get("style_digest_20261227")
                    scope=profiles.version_of(account,target)
                    row=db.execute("SELECT generation,manual FROM profiles WHERE scope=?",(scope,)).fetchone()
                    if row:
                        try:
                            manual=json.loads(row[1])
                        except (TypeError,ValueError):
                            manual={}
                        if manual.get("memoryPaused") is True or manual.get("memoryCleared") is True:
                            continue
                    if not row or row[0]!=profiles._generation(db,index,memory,account,target,digest,now):
                        return True
    return False


def _launch(token):
    # The desktop adapter captures stdout. A background worker must not hold
    # these pipes open after the snapshot is already ready.
    subprocess.Popen([sys.executable,"-B",str(Path(__file__).resolve()),token],
                     stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                     close_fds=True,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))


def _finish(db,token,state,updated):
    with db:
        db.execute("""UPDATE dialogue_refresh SET state=?,updated=? WHERE slot=1 AND token=?""",
                   (state,updated,token))


def schedule(db,raw_messages):
    now=int(time.time())
    token=uuid.uuid4().hex
    try:
        prior=db.execute("SELECT started,state FROM dialogue_refresh WHERE slot=1").fetchone()
        if prior and prior[1] in ("queued","running") and now-prior[0]<LEASE_SECONDS:
            return {"status":"busy"}
        if not raw_messages:
            return {"status":"empty"}
        grouped=_peers(raw_messages,ds.bindings()[1])
        if not grouped or not _changed(db,grouped,now):
            return {"status":"current"}
        with db:
            claimed=db.execute("""INSERT INTO dialogue_refresh VALUES(1,?,?,'queued',0)
                ON CONFLICT(slot) DO UPDATE SET token=excluded.token,started=excluded.started,
                  state='queued',updated=0 WHERE state NOT IN ('queued','running') OR started<=?""",
                (token,now,now-LEASE_SECONDS))
            if not claimed.rowcount:
                return {"status":"busy"}
        try:
            _launch(token)
        except OSError:
            _finish(db,token,"launch_failed",0)
            raise
        return {"status":"queued"}
    except ERRORS as exc:
        return {"status":"learning_unavailable","error":type(exc).__name__}


def run(db,token):
    from contact_memory import account_memory_path
    with db:
        if not db.execute("""UPDATE dialogue_refresh SET state='running' WHERE slot=1
                AND state='queued' AND token=?""",(token,)).rowcount:
            return {"status":"not_owner"}
    count=0
    try:
        bound=ds.bindings()[1]
        rows,details=ds._ledger_rows(ds.BASE/"followup.sqlite",bound=True)
        if not details:
            raise ValueError("incomplete_ledger_schema")
        curated=ds.read_json(ds.RT/"config/intimacy_contacts.json")["contacts"]
        now=int(time.time())
        with closing(ds.canonical()) as index:
            for account in bound.values():
                peers={r["target"] for r in rows if r["account"]==account and r.get("target")
                       and r["target"]!=account and not r["target"].startswith("gh_")
                       and not r["target"].endswith("@chatroom")}
                if not peers:
                    continue
                with closing(ds.readonly(account_memory_path(account))) as memory:
                    result=profiles.train(db,index,memory,account,peers,now,curated.get(account,{}),worker=token)
                    count+=result["updated"]
        _finish(db,token,"complete",count)
        return {"status":"complete","updated":count}
    except ERRORS as exc:
        _finish(db,token,"failed:"+type(exc).__name__,count)
        return {"status":"failed","updated":count,"error":type(exc).__name__}


if __name__=="__main__":
    if len(sys.argv)!=2:
        raise SystemExit(2)
    with closing(profiles.connect(ds.STORE)) as db:
        result=run(db,sys.argv[1])
    raise SystemExit(0 if result["status"]=="complete" else 1)
