"""Local protected reply-model settings and explicit auto-reply toggle."""
from __future__ import annotations
import base64, json, os, subprocess, sys
from pathlib import Path

ROOT=Path(os.environ.get("SHARKY_TODO_DATA", "D:/SharkyLocalData-20261228"))
FILE=ROOT/"reply-settings.json"
ASSISTANT=Path(os.environ.get("SHARKY_ASSISTANT_RUNTIME", "C:/Users/shark/.devspace/runtime/wechat-unanswered-assistant"))

def _protect(value:str)->str:
    if not value:return ""
    try:
        import win32crypt
        return base64.b64encode(win32crypt.CryptProtectData(value.encode(), "Sharky reply API key", None, None, None, 0)[1]).decode()
    except Exception as exc:
        raise RuntimeError("local_protection_unavailable") from exc

def _unprotect(value:str)->str:
    if not value:return ""
    try:
        import win32crypt
        return win32crypt.CryptUnprotectData(base64.b64decode(value), None, None, None, 0)[1].decode()
    except Exception:
        return ""

def _read()->dict:
    try:return json.loads(FILE.read_text("utf8"))
    except Exception:return {"version":1,"provider":"dot","apiUrl":"https://api.openai.com/v1/chat/completions","model":"","keyProtected":"","dot":True}

def _auto_status()->bool:
    script=ASSISTANT/"muse_fast_control.py"
    if not script.is_file():return False
    try:
        out=subprocess.run([sys.executable,"-B",str(script),"status"],capture_output=True,text=True,encoding="utf8",timeout=8,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        obj=json.loads(out.stdout)
        state=obj.get("auto_reply_state") if isinstance(obj.get("auto_reply_state"),dict) else obj
        return bool(state.get("enabled") or state.get("global_enabled") or state.get("auto_reply_enabled"))
    except Exception:return False

def _auto_set(enabled:bool)->None:
    script=ASSISTANT/"muse_fast_control.py"
    if not script.is_file():raise RuntimeError("auto_reply_control_unavailable")
    out=subprocess.run([sys.executable,"-B",str(script),"global-on" if enabled else "global-off"],capture_output=True,text=True,encoding="utf8",timeout=20,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
    if out.returncode:raise RuntimeError("auto_reply_control_failed")

def main():
    req=json.loads(sys.stdin.read() or "{}")
    s=_read(); action=req.get("action","read")
    if action=="read":
        print(json.dumps({"ok":True,"version":int(s.get("version",1)),"provider":s.get("provider","dot"),"apiUrl":s.get("apiUrl",""),"model":s.get("model",""),"hasKey":bool(s.get("keyProtected")),"dotAvailable":(ASSISTANT/"dot_bridge_runner.py").is_file(),"autoReply":_auto_status()},ensure_ascii=False));return
    if action!="update":raise ValueError("unsupported_settings_action")
    provider=req.get("provider","dot");
    if provider not in {"dot","api","local"}:raise ValueError("invalid_provider")
    url=str(req.get("apiUrl",s.get("apiUrl",""))).strip(); model=str(req.get("model",s.get("model",""))).strip()
    if len(url)>500 or len(model)>200:raise ValueError("settings_too_long")
    if req.get("apiKey"):s["keyProtected"]=_protect(str(req["apiKey"]))
    if req.get("clearKey") is True:s["keyProtected"]=""
    s.update(version=1,provider=provider,apiUrl=url,model=model)
    FILE.parent.mkdir(parents=True,exist_ok=True); FILE.write_text(json.dumps(s,ensure_ascii=False),"utf8")
    if "autoReply" in req:_auto_set(bool(req["autoReply"]))
    print(json.dumps({"ok":True,"version":1,"provider":provider,"apiUrl":url,"model":model,"hasKey":bool(s.get("keyProtected")),"dotAvailable":(ASSISTANT/"dot_bridge_runner.py").is_file(),"autoReply":_auto_status()},ensure_ascii=False))

if __name__=="__main__":
    try:main()
    except Exception as exc: print(json.dumps({"ok":False,"error":str(exc)}));sys.exit(1)
