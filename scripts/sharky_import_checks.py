"""Optional desktop tests for v0.9.0 backups, an offline route, and cookie imports.

All data is generated in memory. The only listener binds to loopback and rejects
every CONNECT. The test never forwards requests, imports a login or uses a node
from the environment. Run via sharky-desktop-e2e.py --imports.
"""

import base64
import hashlib
import http.server
import json
import os
import secrets
import threading
import time
import uuid

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def legacy_bundle(accounts, passphrase):
    # Independent encoder following v0.9.0 sync_bundle.rs, no new Sharky fields.
    def b64(data):
        return base64.b64encode(data).decode("ascii")

    stamp = 1700000000009
    payload = {"schemaVersion": 1, "exportedAtMs": stamp, "sourcePlatform": "ios",
               "accounts": accounts, "accountCookies": {}, "groupChats": [], "cueDirectChats": [],
               "externalAgents": [], "notes": [], "customProviders": [], "promptTemplates": []}
    salt, nonce = os.urandom(16), os.urandom(12)
    key = hashlib.pbkdf2_hmac("sha256", passphrase.encode(), salt, 120000, dklen=32)
    data = AESGCM(key).encrypt(nonce, json.dumps(payload, ensure_ascii=False).encode(), None)
    return json.dumps({"magic": "MAAM_SYNC", "version": 1, "kdf": "pbkdf2-sha256",
                       "iterations": 120000, "cipher": "aes-256-gcm", "saltB64": b64(salt),
                       "nonceB64": b64(nonce), "ciphertextB64": b64(data), "createdAtMs": stamp,
                       "sourcePlatform": "ios", "accountCount": len(accounts)})


def invoke(ui, command, **args):
    # Return only the projections needed for assertions, excluding route and cookie contents.
    return ui.request(ui.session + "/execute/async", {
        "script": """
          const [cmd,params,done] = arguments;
          window.__TAURI_INTERNALS__.invoke(cmd,params).then(r=>{
            if (cmd === "check_accounts_proxy_health")
              return done(r.map(a=>[a.uuid, a.configured, a.ok, Boolean(a.message)]));
            if (cmd === "batch_import_accounts")
              return done({total:r.total,count:r.snapshot.accounts.length,ok:r.succeeded,failed:r.failed,
                rows:r.results.map(i=>[i.index,i.ok,i.uuid,i.error])});
            const s = r.snapshot || r;
            done({accounts:s.accounts.map(a=>[a.providerId,a.uuid,a.alias,a.timezone,
                     !!a.dedicatedProxyRequired, a.lightweightChat]),
                  blocked:s.accountErrors.filter(e=>e.message.includes("已阻止直连")).map(e=>e.uuid),
                  added:r.summary?.addedAccounts});
          }, e=>done({error:String(e)}));
        """,
        "args": [command, args],
    }, timeout=210)


class OfflineProxy(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_CONNECT(self):
        self.server.probed.set()
        self.send_error(503)


def check_backup(ui):
    names = ["Muse " + letter for letter in "ABCDE"] + ["Muse F · Everest"]
    rows = [{"providerId": "muse", "uuid": str(uuid.uuid4()), "alias": name,
             "createdAtMs": 1700000000000 + i, "authState": "unknown", "lightweightChat": bool(i % 2)}
            for i, name in enumerate(names)]
    expected = [["muse", r["uuid"], r["alias"], "America/Denver" if i == 5 else "Asia/Shanghai",
                 i == 5, r["lightweightChat"]] for i, r in enumerate(rows)]
    everest = rows[-1]["uuid"]
    password = secrets.token_hex(16)
    bundle = legacy_bundle(rows, password)

    def load(data, include=True, secret=password):
        return invoke(ui, "import_sync_bundle", bundleJson=data, passphrase=secret, includeProxy=include)

    def check_blocked(state):
        assert state["accounts"] == expected and state["blocked"] == [everest]

    def check_offline():
        status = invoke(ui, "check_accounts_proxy_health", providerId="muse")
        assert [entry for entry in status if entry[1]] == [[everest, True, False, True]]

    assert "error" in load(bundle, secret=secrets.token_hex(16))
    assert ui.call()["accounts"] == 0
    for added in (6, 0):
        result = load(bundle)
        assert result["added"] == added
        check_blocked(result)
    ui.close()
    ui.start(expected_accounts=6)
    check_blocked(invoke(ui, "get_manager_state"))
    print("Legacy restore, wrong password, reimport, 6 UUIDs and Denver block passed", flush=True)

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), OfflineProxy) as server:
        server.probed = threading.Event()
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            rows[-1].update(proxyUrl=f"http://127.0.0.1:{server.server_port}", timezone="Asia/Shanghai")
            routed = legacy_bundle(rows, password)
            check_blocked(load(routed, include=False))
            assert not server.probed.is_set()
            restored = load(routed)
            assert restored["accounts"] == expected and not restored["blocked"]
            check_offline()
            assert server.probed.is_set()
        finally:
            server.shutdown()
    ui.close()
    ui.start(expected_accounts=6)
    assert invoke(ui, "get_manager_state")["accounts"] == expected
    check_offline()
    print("Only Everest had a route. The failed probe remained visible after restart", flush=True)


def check_batch(ui):
    # A display preference exercises the profile store without a login.
    rows = [{"alias": f"本地显示测试{i}", "rawCookies": f"display_pref=dark{i}"} for i in range(101)]
    ui.request(ui.session + "/timeouts", {"script": 200000})

    def batch(items):
        return invoke(ui, "batch_import_accounts", providerId="muse", items=items)

    for invalid in ([], rows):
        assert "100" in batch(invalid)["error"] and ui.call()["accounts"] == 0
    mixed = batch([rows[-1], rows[-1], {"rawCookies": ""},
                   {"rawCookies": '[{"domain":"unrelated.invalid","name":"display","value":"dark"}]'},
                   {"rawCookies": '[{"name":"display","value":"dark","expirationDate":1}]'}])
    assert (mixed["ok"], mixed["failed"], mixed["count"]) == (1, 4, 1)
    assert "重复" in mixed["rows"][1][3] and all(r[3] for r in mixed["rows"][1:])
    full = batch(rows[:100])
    assert full["total"] == full["ok"] == 100 and full["failed"] == 0
    assert [r[0] for r in full["rows"]] == list(range(100))
    assert len({uuid.UUID(r[2]) for r in full["rows"]}) == 100
    assert full["count"] == ui.call()["accounts"] == 101
    # Linux has no protocol cookie reader. Each write must still leave the
    # queue and expose the per-account platform error instead of staying busy.
    expected = {row[2] for row in mixed["rows"] + full["rows"] if row[1]}
    deadline = time.monotonic() + 35
    while True:
        state = ui.request(ui.session + "/execute/async", {
            "script": """
                const done = arguments[0];
                window.__TAURI_INTERNALS__.invoke('get_manager_state').then(r => done({
                    pending:r.refreshingAccounts.length,
                    errors:r.quotaErrors.filter(e=>e.message.includes("不支持协议 Cookie 读取")).map(e=>e.uuid)
                }));
            """, "args": []})
        assert state["pending"] <= 4
        if not state["pending"] and set(state["errors"]) == expected:
            break
        assert time.monotonic() < deadline, "Imported web profiles were not all checked"
        time.sleep(0.1)
    print("Batch sizes 0/100/101, five mixed results and 101 automatic Linux status checks passed", flush=True)
