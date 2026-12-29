"""Read-only source media enrichment outside the foreground delivery path."""
from contextlib import closing
from pathlib import Path
import sys, subprocess, json, sqlite3, time, os
import desktop_snapshot as ds

def key(m):
    return (m["account"],m["target"],int(m["local_id"]),int(m["create_time"]),m["type"])

def bound(index,k):
    a,t,mid,when,kind=k
    rows=index.execute("""SELECT server_id,message_text,create_time,sender_wxid FROM messages
        INDEXED BY ix_messages_account_chat_head WHERE account_wxid=? AND chat_wxid=?
        AND local_id=? AND (local_type & 4294967295)=? LIMIT 2""",(a,t,mid,int(kind))).fetchall()
    if len(rows)!=1 or rows[0]["create_time"]!=when or rows[0]["sender_wxid"] not in (a,t):
        return None
    return dict(rows[0])

def hydrate(index,db,conversations,focus,run):
    db.execute("""CREATE TABLE IF NOT EXISTS phone_media(
        scope TEXT,mid INTEGER,stamp INTEGER,kind TEXT,server TEXT,checked INTEGER,transcript TEXT,
        PRIMARY KEY(scope,mid,stamp,kind,server))""")
    db.execute("""CREATE TABLE IF NOT EXISTS phone_thumbnails(scope TEXT,mid INTEGER,stamp INTEGER,server TEXT,checked INTEGER,preview TEXT,PRIMARY KEY(scope,mid,stamp,server))""")
    jobs=[]
    for chat in conversations.values():
        if not chat:continue
        a,t=chat["account"],chat["target"]
        scope=ds.version_of(a,t)
        for section in ("messages","context"):
            for msg in chat[section]:
                if (msg["type"] not in ("3","34","47") or msg.get("preview")
                    or a!=msg["account"] or t!=msg["target"] or not msg.get("local_id")):continue
                k=key(msg)
                r=bound(index,k)
                if not r:continue
                server=str(r["server_id"] or "")
                msg["server_id"]=server
                if msg["type"]=="34":
                    if msg.get("transcript"):continue
                    if not server.isdigit() or int(server)<=0:continue
                if msg["type"]=="3":
                    thumb=db.execute("SELECT preview FROM phone_thumbnails WHERE scope=? AND mid=? AND stamp=? AND server=?",(scope,k[2],k[3],server)).fetchone()
                    if thumb:
                        msg["preview"]=thumb[0]
                        continue
                ident=(scope,*k[2:],server)
                row=db.execute("SELECT checked,transcript FROM phone_media WHERE scope=? AND mid=? AND stamp=? AND kind=? AND server=?",ident).fetchone()
                if row and row[1]:
                    msg["transcript"]=row[1]
                elif run and (not row or row[0]+600<time.time()):
                    jobs.append((scope!=focus,section!="messages",-k[3],k,ident))
    return sorted(jobs)

def start(jobs):
    if not jobs:return
    proc=subprocess.Popen([sys.executable,"-B","-X","utf8",str(Path(__file__).resolve()),"--worker"],
        stdin=subprocess.PIPE,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,close_fds=True,
        creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    proc.stdin.write(json.dumps([j[3] for j in jobs[:16]]).encode())
    proc.stdin.close()

def run(jobs):
    import msvcrt
    with (ds.HOME/"phone-media.lock").open("a+b") as lock:
        lock.seek(0)
        try:msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        except OSError:return
        allowed=set(ds.bindings()[1].values())
        with closing(ds.profiles.connect(ds.STORE)) as db:
            for k in jobs:
                a,t,mid,when,kind=k
                if (a not in allowed or t==a or t.startswith("gh_") or t.endswith("@chatroom")
                    or kind not in ("3","34","47") or not ds.re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}",t)):continue
                try:
                    with closing(ds.canonical()) as index:
                        r=bound(index,k)
                except sqlite3.OperationalError as error:
                    if "disk I/O" not in str(error) and "locked" not in str(error):raise
                    print("media index temporarily unavailable",file=sys.stderr)
                    continue
                if not r:continue
                server=str(r["server_id"] or "")
                msg=dict(account=a,target=t,local_id=mid,create_time=when,type=kind,
                         content=r["message_text"] or "",is_self=r["sender_wxid"]==a,server_id=server)
                text=preview=None
                try:
                    if kind=="34":
                        from voice_transcription import transcribe_voice_message
                        text=transcribe_voice_message(a,t,{**msg,"type":"语音","msg_type":"voice"})
                    else:
                        source=ds._request_preview(ds.directory_for(a),msg)
                        if kind=="3" and source:
                            import wechat_vision
                            path=Path(source).resolve()
                            if path.is_file() and path.is_relative_to(Path(wechat_vision.VISION_CACHE).resolve()):
                                preview=ds._image(path,edge=440)
                except (ImportError,OSError,RuntimeError,TypeError,ValueError,sqlite3.Error):
                    continue
                with db:
                    if preview:
                        db.execute("INSERT OR REPLACE INTO phone_thumbnails VALUES(?,?,?,?,?,?)",
                            (ds.version_of(a,t),mid,when,server,int(time.time()),preview))
                        db.execute("DELETE FROM phone_thumbnails WHERE checked<?",(int(time.time())-604800,))
                    db.execute("INSERT OR REPLACE INTO phone_media VALUES(?,?,?,?,?,?,?)",
                        (ds.version_of(a,t),mid,when,kind,server,int(time.time()),text))
                    db.execute("DELETE FROM phone_media WHERE checked<?",(int(time.time())-2592000,))
                if text or kind!="34":
                    (ds.HOME/"media-ready").touch()

if __name__=="__main__" and sys.argv[1:]==["--worker"]:
    run(json.loads(sys.stdin.buffer.read(32768)))
