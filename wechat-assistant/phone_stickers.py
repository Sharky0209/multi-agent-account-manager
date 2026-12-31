"""Paired manual replies only. Use the registered, same-account media pipeline."""
from contextlib import closing
from pathlib import Path
from urllib.parse import quote
import json
import os
import http.client
import re
import sqlite3
import time
import uuid

import desktop_snapshot as ds
from sticker_preview import _asset_root, _last_used, MIN_GAP_SECONDS
from wechat_todo_v3 import version_of

SCENES={"affection":"喜欢","shy":"害羞","curious":"好奇","bedtime":"晚安","comfort":"安慰",
        "tease":"逗趣","laugh":"开心","celebrate":"庆祝","surprised":"惊讶","gentle":"可爱","pout":"委屈"}
ERRORS=(http.client.HTTPException,OSError,ValueError,KeyError,TypeError,RuntimeError,ImportError,sqlite3.Error)
ASSET=re.compile("[a-f0-9]{32}")


def _assets(account,cfg,native):
    if not cfg.get("enabled") or cfg.get("account_wxid")!=account:
        return
    for entry in native._eligible_assets(native._catalog(account,cfg)):
        key=entry.get("asset_id")
        if not isinstance(key,str) or not ASSET.fullmatch(key):
            continue
        root=_asset_root(account)/key
        if not (root/"manifest.json").is_file():
            continue
        meta=ds.read_json(root/"manifest.json")
        if (meta.get("accountWxid")==account and meta.get("assetId")==key and
                meta.get("source")=="verified_weixin_favorite" and meta.get("md5")==key and meta.get("frames",0)>=2 and
                (root/"preview.gif").is_file()):
            yield key,entry["scene"],root/"preview.gif"


def _status(native,token,account):
    route="/api/media/capabilities?accountWxid="+quote(account,safe="")
    data=native._api(token,route)
    if data.get("accountWxid")!=account:
        return "unavailable"
    if "NEXT_LOGIN_REQUIRED" in (data.get("sendBlockedReason") or ""):
        return "login"
    sticker=data.get("sticker") or {}
    if (data.get("productionMedia") is True and data.get("liveTestOnly") is False and
        not data.get("sendBlockedReason") and sticker.get("ready") is True and
        sticker.get("draftAvailable") is True and sticker.get("route")=="/api/media/send"):
        return "ready"
    return "unavailable"


class _LocalPanel:
    """Short read-only deadline for the loopback capability query."""
    @staticmethod
    def _api(token,route):
        from ggxoz_sticker_auto import PANEL
        if PANEL!="http://127.0.0.1:18865":
            raise ValueError("unexpected panel origin")
        connection=http.client.HTTPConnection("127.0.0.1",18865,timeout=1.5)
        try:
            connection.request("GET",route,headers={"X-FastGroup-Token":token})
            response=connection.getresponse()
            if response.status!=200:
                raise ValueError("panel not ready")
            return json.loads(response.read(131072))
        finally:
            connection.close()


def populate(result,bound):
    """Bounded preview palette, once per account. A missing panel never locks text."""
    import native_sticker_auto as native
    try:
        token=native._panel_token()
    except ERRORS:
        return
    for card in result["accounts"]:
        card.update(stickerStatus="unavailable",stickerChoices=[])
        if not card.get("online") or not card["nameComplete"]:
            continue
        account=bound[card["accountRole"]]
        try:
            status=_status(_LocalPanel,token,account)
            if status!="ready":
                card["stickerStatus"]=status
                continue
            cfg,_=native._settings(account)
            choices=[]
            for key,scene,path in _assets(account,cfg,native):
                preview=ds._image(path,edge=80)
                if preview and len(preview)<16000:
                    choices.append({"id":key,"preview":preview,"label":SCENES.get(scene,"表情包")})
                if len(choices)>=24:
                    break
            if choices:
                card.update(stickerStatus="ready",stickerChoices=choices)
        except ERRORS:
            continue


def _identity(raw):
    return f"{raw['account']}:{raw['target']}:{raw['mid']}"


def _claim(raw,native,legacy):
    key=uuid.uuid5(uuid.NAMESPACE_URL,("sweetheart-sticker:" if legacy else "native-sticker:")+_identity(raw)).hex
    return native._ledger(raw["account"],legacy)/(key+".json")


def prepare(cmd,raw,item):
    import native_sticker_auto as native
    account,target=raw["account"],raw["target"]
    key=cmd["stickerId"]
    cfg,legacy=native._settings(account)
    if (cmd.get("stickerConfirmed") is not True or
        (item.get("profile") or {}).get("stickerFrequency")=="off" or
        key not in {k for k,_,_ in _assets(account,cfg,native)} or
        not (cfg.get("all_private_contacts_enabled") is True or target in (cfg.get("contacts") or []))):
        return None,"sticker_unavailable"
    path=_claim(raw,native,legacy)
    gap=max(MIN_GAP_SECONDS,int(float(cfg.get("min_gap_minutes") or 5)*60))
    if path.exists() or time.time()-_last_used(path.parent,account,target)<gap:
        return None,"sticker_cooldown"
    token=native._panel_token()
    if _status(native,token,account)!="ready":
        return None,"sticker_unavailable"
    draft=native._api(token,"/api/media/stickers/draft",{
        "accountWxid":account,"imageDraftId":None,"text":None,"stickerIds":[key]})
    draft_id=draft.get("draftId")
    if not isinstance(draft_id,str) or not ASSET.fullmatch(draft_id):
        return None,"sticker_unavailable"
    plan=uuid.uuid5(uuid.NAMESPACE_URL,"sharky-private-sticker:"+cmd["operationId"]).hex
    prepared=native._api(token,"/api/media/plans",{
        "clientPlanId":plan,"accountWxid":account,"draftId":draft_id,
        "targetWxids":[target],"confirmPlan":True})
    items=prepared.get("items") or []
    if (prepared.get("planId")!=plan or prepared.get("accountWxid")!=account or
        prepared.get("draftId")!=draft_id or prepared.get("campaignId") or len(items)!=1 or
        items[0].get("targetWxid")!=target or items[0].get("materialId")!=key or
        items[0].get("kind")!="sticker" or items[0].get("nativeSubmitted") is True):
        return None,"sticker_unavailable"
    return (path,token,{"operationId":cmd["operationId"],"account":account,"target":target,
        "action":cmd["action"],"contactKey":cmd.get("contactKey"),
        "asset_id":key,"draft_id":draft_id,"plan_id":plan,"inbound_id":str(raw["mid"]),
        "state":"submit_requested_unknown","source":"phone_confirmed",
        "id":raw["id"],"mid":raw["mid"],"stamp":raw["stamp"],"rowKey":cmd["rowKey"],
        "accountRole":cmd["accountRole"],"itemVersion":cmd["itemVersion"]}),None


def readback(record):
    from sticker_reconcile import load_receipt
    rec=load_receipt(record["plan_id"])
    a,t,key=record["account"],record["target"],record["asset_id"]
    if not rec or rec.get("planId")!=record["plan_id"] or rec.get("accountWxid")!=a:
        return None
    items=rec.get("items") or []
    if len(items)!=1:
        return None
    row=items[0]
    if (row.get("account")!=a or row.get("target")!=t or row.get("material_id")!=key
            or row.get("file_kind")!="sticker"):
        return None
    if rec.get("state")=="not_executed_preflight" and not row.get("dispatch_started"):
        return False
    if (rec.get("state")!="confirmed_all" or row.get("state")!="confirmed" or
        row.get("verification_level") not in ("sender_server_confirmed","dual_reader") or
        row.get("dual_reader_required") and row.get("remote_delivery_verified") is not True):
        return None
    ids=row.get("sender_ids") or []
    if len(ids)!=1 or ids[0].get("asset_md5")!=key:
        return None
    local_id=ids[0].get("local_id")
    server=str(ids[0].get("server_id") or "")
    if not local_id or not server.isdigit() or int(server)<=0 or server!=str(row.get("server_id")):
        return None
    with closing(ds.canonical()) as db:
        hits=db.execute("""SELECT create_time,message_text FROM messages
            WHERE account_wxid=? AND chat_wxid=? AND sender_wxid=? AND local_id=?
            AND CAST(server_id AS TEXT)=? AND (local_type & 4294967295)=47""",
            (a,t,a,local_id,server)).fetchall()
    if len(hits)!=1 or key not in (hits[0][1] or "") or hits[0][0]<int(record["submitted_at"])-2:
        return None
    return {"planId":record["plan_id"],"messageId":str(local_id),"at":hits[0][0]}


def reconcile(path,receipt):
    """Look up a late media receipt only. Never call the submit route twice."""
    if receipt.get("action") not in ("send","proactive") or receipt.get("status")!="unknown" or receipt.get("reason")!="sticker_pending":
        return receipt
    op=receipt["operationId"]
    try:
        with closing(ds.readonly(path)) as log:
            found=log.execute("""SELECT c.binding,o.receipt FROM sticker_checks c
                JOIN operations o ON o.id=c.operation WHERE o.id=? AND o.guarded=1
                AND o.row_key=? AND o.version=?""",(op,receipt["rowKey"],receipt["itemVersion"])).fetchone()
        if not found or json.loads(found[1])!=receipt:
            return receipt
        record=json.loads(found[0])
        if record.get("action","send")!=receipt["action"]:
            return receipt
        if receipt["action"]=="proactive":
            _,accounts=ds.bindings()
            if (accounts.get(record["accountRole"])!=record["account"] or
                    record.get("contactKey")!=version_of(record["account"],record["target"])):
                return receipt
        if any(record.get(k)!=receipt.get(k) for k in ("operationId","rowKey","accountRole","itemVersion")):
            return receipt
        proof=readback(record)
        if proof is None:
            return receipt
        if proof is False:
            return dict(receipt,reason="sticker_failed")
        if receipt["action"]=="send":
            import phone_actions as actions
            from followup_ledger import close
            with actions._transaction() as ledger:
                row=ledger.execute("SELECT account,target,mid,stamp,status FROM items WHERE id=?",(record["id"],)).fetchone()
                if not row or any(row[k]!=record[k] for k in ("account","target","mid","stamp")):
                    return receipt
                if row["status"] in ("open","new"):
                    close(ledger,record["id"],"replied",epoch=proof["at"])
            with closing(ds.readonly(actions._LEDGER_STATE.with_name("followup.sqlite"))) as ledger:
                row=ledger.execute("SELECT status FROM items WHERE id=? AND account=? AND target=? AND mid=? AND stamp=?",
                    tuple(record[k] for k in ("id","account","target","mid","stamp"))).fetchone()
                if not row or row[0] in ("open","new"):
                    return receipt
        verified=dict(receipt,status="verified",reason="delivery_verified",
                      text_verified=True,sticker_verified=True)
        with closing(sqlite3.connect(path)) as log,log:
            log.execute("UPDATE operations SET receipt=? WHERE id=? AND guarded=1 AND row_key=? AND version=?",
                        (json.dumps(verified),op,record["rowKey"],record["itemVersion"]))
        return verified
    except ERRORS:
        return receipt


def submit(prepared,log_path):
    import native_sticker_auto as native
    path,token,record=prepared
    path.parent.mkdir(parents=True,exist_ok=True)
    record["submitted_at"]=time.time()
    with path.open("x",encoding="utf8") as stream:
        json.dump(record,stream,ensure_ascii=True)
        stream.flush()
        os.fsync(stream.fileno())
    with closing(sqlite3.connect(log_path)) as log,log:
        log.execute("CREATE TABLE IF NOT EXISTS sticker_checks(operation TEXT PRIMARY KEY,binding TEXT NOT NULL)")
        log.execute("INSERT INTO sticker_checks VALUES (?,?)",(record["operationId"],json.dumps(record)))
    native._api(token,"/api/media/send",{"planId":record["plan_id"],
        "accountWxid":record["account"],"confirmExecute":True})
    # Delivery proof can arrive after the HTTP response. Receipt queries only read
    # the existing submission and never re-enter the send path.
    return readback(record)
