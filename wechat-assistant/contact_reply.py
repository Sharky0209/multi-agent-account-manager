"""Exact account + private contact controls. No lookup by display name."""
import json
import re
import sqlite3
import sys
import time
from contextlib import closing
import desktop_snapshot as ds

def resolve(req):
    focus=req["contactKey"]
    with closing(ds.profiles.connect(ds.STORE)) as db:
        board,scopes,raw=ds.collect(db,live=True,focus=focus,check_only=True)
    rows=[r for r in board["items"] if r["accountRole"]==req["accountRole"] and r.get("contactKey")==focus
          and r.get("bindingComplete") and r["rowKey"]==req["rowKey"] and r["itemVersion"]==req["itemVersion"]]
    if len(rows)!=1 or board.get("actionScope")!="row-v1":
        raise ValueError("unbound")
    item=rows[0]
    source=raw.get(item["rowKey"])
    if not source or not item["displayName"] or scopes[item["rowKey"]]!=focus:
        raise ValueError("unbound")
    a,t=source["account"],source["target"]
    if (a!=ds.bindings()[1].get(req["accountRole"]) or not t or a==t or t.endswith("@chatroom")
            or t.startswith("gh_") or ds.version_of(a,t)!=focus):
        raise ValueError("invalid")
    return a,t,item["displayName"]

def control(req,api,lookup=resolve,path=ds.HOME/"auto-controls.sqlite"):
    if not re.fullmatch("[a-f0-9]{32}",str(req.get("contactKey",""))) or req.get("accountRole") not in ds.ROLES:
        return {"ok":False,"error":"invalid"}
    a,t,name=lookup(req)
    def read():
        info=api.auto_contact_status(a,t)
        return dict(ok=True,mode=("on" if info["enabled"] else "off") if info["explicit"] else "inherit",
            enabled=info["enabled"],globalEnabled=info["global_enabled"],epoch=api.auto_global_status()["mode_epoch"])
    if req["action"]=="read":
        return read()
    mode=req.get("mode")
    op=req.get("operationId")
    if (req["action"]!="set" or req.get("confirmed") is not True or mode not in ("on","off","inherit")
        or not isinstance(op,str) or not re.fullmatch("[A-Za-z0-9_-]{8,100}",op)
        or type(req.get("createdAtMs"))!=int or abs(req["createdAtMs"]-time.time()*1000)>60000
        or type(req.get("expectedEpoch"))!=int):
        return {"ok":False,"error":"invalid"}
    with closing(sqlite3.connect(path,timeout=2)) as db,db:
        db.execute("CREATE TABLE IF NOT EXISTS contact_controls(op TEXT PRIMARY KEY,scope TEXT,mode TEXT,result TEXT)")
        db.execute("BEGIN IMMEDIATE")
        prior=db.execute("SELECT scope,mode,result FROM contact_controls WHERE op=?",(op,)).fetchone()
        if prior:
            if prior[:2]!=(req["contactKey"],mode) or not prior[2]:
                return {"ok":False,"error":"conflict"}
            return json.loads(prior[2])
        before=read()
        if req["expectedEpoch"]!=before["epoch"] or before["mode"]==mode:
            return {"ok":False,"error":"conflict"}
        db.execute("INSERT INTO contact_controls VALUES(?,?,?,NULL)",(op,req["contactKey"],mode))
        db.commit()
        if read()!=before:
            return {"ok":False,"error":"conflict"}
        def apply(value):
            if value=="inherit":
                api.clear_auto_contact_override(a,t)
            else:
                api.set_auto_contact_enabled(a,t,value=="on",display_name=name)
        apply(mode)
        try:
            api.sync_auto_listener_task(api.listener_should_run())
        except Exception:
            if read()["epoch"]==before["epoch"]+1:
                apply(before["mode"])
                api.sync_auto_listener_task(api.listener_should_run())
            raise
        result=read()
        if result["mode"]!=mode or result["epoch"]!=before["epoch"]+1:
            return {"ok":False,"error":"conflict"}
        result["operationId"]=op
        db.execute("UPDATE contact_controls SET result=? WHERE op=?",(json.dumps(result),op))
        return result

if __name__=="__main__" and sys.argv[1:]==["--stdio"]:
    import assistant_mode_control as api
    try:
        print(json.dumps(control(json.loads(sys.stdin.buffer.read(4096)),api)))
    except (ValueError,KeyError,TypeError):
        print(json.dumps({"ok":False,"error":"conflict"}))
