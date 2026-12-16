"""Exercise the compiled Linux Tauri app, its SQLite store and actual loopback listeners.

Requires WebKitWebDriver and dbus-run-session. See docs/sharky/verification.md.
Uses a private bus and a fresh profile. No real accounts or external models.
"""
import argparse
import base64
import http.client
import http.server
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.request
from contextlib import closing, contextmanager


def eventually(read, satisfied=bool, seconds=10):
    end = time.monotonic() + seconds
    while True:
        value = read()
        if satisfied(value):
            return value
        if time.monotonic() > end:
            raise AssertionError(f"Timeout after {seconds}s waiting for {read}")
        time.sleep(0.12 if seconds < 60 else 1)


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class Desktop:
    def __init__(self, binary, shots, port):
        self.url = f"http://127.0.0.1:{port}"
        self.binary, self.shots = binary, shots
        self.session = None
        self.http = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def request(self, path, data=None, method=None, timeout=40):
        req = urllib.request.Request(
            self.url + path, method=method,
            data=json.dumps(data).encode() if data is not None else None,
            headers={"Content-Type": "application/json"},
        )
        try:
            with self.http.open(req, timeout=timeout) as res:
                return json.load(res)["value"]
        except urllib.error.HTTPError as err:
            message = json.load(err)["value"]["message"]
            raise RuntimeError(f"{path} {message[:200]}") from err

    def ready(self):
        try:
            return self.request("/status")["ready"]
        except urllib.error.URLError:
            return False

    def start(self, expected_accounts=0):
        eventually(self.ready)
        response = self.request("/session", {"capabilities": {"alwaysMatch": {
            "webkitgtk:browserOptions": {"binary": str(self.binary), "args": []}
        }}})
        self.session = "/session/" + response["sessionId"]
        eventually(lambda: self.js('return !!q("[data-desktop-tab=sharky-tools]")'))
        if self.js('return localStorage.getItem("maam_language")') != "zh-CN":
            self.js('localStorage.setItem("maam_language","zh-CN");location.reload()')
        eventually(lambda: self.js(
            'return document.title==="Sharky" && q("[data-desktop-tab=sharky-tools]")?.innerText==="扩展"'
            ' && document.fonts.status==="loaded" && document.fonts.check("24px Zpix","Sharky")'
        ))
        assert self.js("return location.protocol") == "tauri:"
        assert self.call()["accounts"] == expected_accounts

    def close(self):
        if self.session:
            self.request(self.session, method="DELETE")
            self.session = None

    def js(self, code, *args):
        return self.request(self.session + "/execute/sync", {
            "script": "const q=s=>document.querySelector(s);" + code, "args": args,
        })

    def call(self, command="get_manager_state", /, **args):
        # Return only the fields needed by this test. Never write a full snapshot to a log.
        result = self.request(self.session + "/execute/async", {
            "script": """
              const [cmd, params, done] = arguments;
              window.__TAURI_INTERNALS__.invoke(cmd, params).then(s => {
                if (cmd === "get_local_gateway_status" || cmd === "load_chat_history") return done(s);
                done({accounts:s.accounts.length, active:s.activeGroupId, groups:s.groupChats,
                      starts:s.historyStarts,
                      prompts:s.promptTemplates.map(p=>p.shortcut),
                      agents:s.externalAgents.map(a=>[a.id,a.name])});
              }, e=>done({failure:String(e)}));
            """, "args": [command, args],
        })
        if "failure" in result:
            raise AssertionError(command + " " + result["failure"][:160])
        return result

    def shot(self, name):
        if self.shots:
            self.shots.mkdir(parents=True, exist_ok=True)
            encoded = self.request(self.session + "/screenshot")
            (self.shots / (name + ".png")).write_bytes(base64.b64decode(encoded))

    def group(self, gid):
        return next(g for g in self.call()["groups"] if g["id"] == gid)

    def select(self, gid, label, filename):
        self.js('q("[data-select-group-id=\\""+arguments[0]+"\\"]").click()', gid)
        eventually(lambda: self.call()["active"] == gid)
        eventually(lambda: self.js(
            'return q(".sharky-flow-options summary")?.innerText.includes(arguments[0])', label))
        assert self.js('return q("[data-relay-hops][aria-pressed=true]").textContent') == label.replace(" ", "")
        self.shot(filename)


@contextmanager
def isolated_desktop(binary, shots):
    with tempfile.TemporaryDirectory(prefix="sharky-test-") as home:
        env = os.environ.copy()
        env.update(HOME=home, TAURI_WEBVIEW_AUTOMATION="true", NO_PROXY="127.0.0.1,localhost")
        for key in ("CONFIG", "DATA", "CACHE", "STATE"):
            folder = Path(home) / key.lower()
            folder.mkdir()
            env["XDG_" + key + "_HOME"] = str(folder)
        port = free_port()
        driver = subprocess.Popen(
            ["dbus-run-session", "--", "WebKitWebDriver", "--host=local", f"--port={port}"],
            env=env, start_new_session=True,
        )
        ui = Desktop(binary, shots, port)
        try:
            ui.start()
            yield ui
        finally:
            try:
                ui.close()
            finally:
                if driver.poll() is None:
                    os.killpg(driver.pid, signal.SIGTERM)
                driver.wait(timeout=15)


def check_gateway(ui):
    ui.js('q("[data-desktop-tab=sharky-tools]").click()')
    eventually(lambda: ui.js('return !!q(".sharky-tools-stage [data-sharky-tool=gateway]")'))
    ui.js('q(".sharky-tools-stage [data-sharky-tool=gateway]").click()')
    eventually(lambda: ui.js('return !!q("#gw-port-input")'))

    def status():
        return ui.call("get_local_gateway_status")

    def toggle(port):
        ui.js("""
            const el=q("#gw-port-input");
            el.value=arguments[0];
            el.dispatchEvent(new Event("input",{bubbles:true}));
            q("#gw-enabled-checkbox").click();
            q("#gw-save-btn").click();
        """, port)

    def models(key=None):
        with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=4)) as con:
            headers = {"Authorization": "Bearer " + key} if key else {}
            con.request("GET", "/v1/models", headers=headers)
            response = con.getresponse()
            return response.status, json.loads(response.read())

    initial = status()
    assert not initial["enabled"] and not initial["running"] and not initial["allowLan"]
    port = free_port()
    toggle(port)
    first = eventually(status, lambda s: s["running"] and s["port"] == port)
    assert first["baseUrl"] == f"http://127.0.0.1:{port}/v1"
    assert models()[0] == 401
    assert models(first["apiKey"]) == (200, {"object": "list", "data": []})
    ui.js('q("#gw-regen-key-btn").click()')
    rotated = eventually(status, lambda s: s["running"] and s["apiKey"] != first["apiKey"])
    assert models(first["apiKey"])[0] == 401 and models(rotated["apiKey"])[0] == 200
    eventually(lambda: ui.js('return q("#gw-save-btn")?.disabled===false'))
    toggle(initial["port"])
    eventually(status, lambda s: not s["running"] and not s["enabled"])
    with socket.socket() as sock:
        assert sock.connect_ex(("127.0.0.1", port)) != 0
    eventually(lambda: ui.js('return !!q("#modal-cancel-btn:not(:disabled)")'))
    ui.js('q("#modal-cancel-btn").click()')
    eventually(lambda: ui.js('return !q(".inline-modal")'))
    ui.js('q("[data-chat-filter=all]").click()')
    eventually(lambda: ui.js('return !!q(".wx-rail-btn.active[data-chat-filter=all]")'))
    print("Gateway UI passed: 401 / 200, key rotation, port closed", flush=True)


NAMES = ["北港", "南湾", "星屿"]


class Replies(http.server.BaseHTTPRequestHandler):
    """Deterministic OpenAI-format replies. Only localhost is ever involved."""

    def log_message(self, *args):
        pass

    def do_POST(self):
        assert self.path == "/v1/chat/completions" and "Authorization" not in self.headers
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        index = int(body["model"].split("-")[1])
        fixture = self.server
        fixture.trace.append(index)
        n = len(fixture.trace)
        mode = fixture.mode
        if mode == "pause":
            fixture.release.wait(8)
        if mode == "retry" and n == 2:
            status, obj = 503, {"error": {"message": "测试服务临时不可用"}}
        else:
            status = 200
            text = f"第{n}步的验收结果已记录。"
            if mode == "echo" and n < 8:
                text = "收到。@" + NAMES[1 - index]
            elif n < {"stress": 261, "long": 11, "limited": 9, "retry": 2, "pause": 4}.get(mode, 0):
                text += f" @{NAMES[(index + 1) % 3]} 请继续核对。"
            obj = {"choices": [{"message": {"role": "assistant", "content": text}, "finish_reason": "stop"}]}
        encoded = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except BrokenPipeError:
            pass  # The client cancelled a delayed reply.


def check_groups(ui, fixture, timers, stress):
    call = ui.call

    keys = []
    for i, name in enumerate(NAMES):
        state = call("upsert_external_agent", name=name, kind="openai_api", model=f"mock-{i}",
                     baseUrl=f"http://127.0.0.1:{fixture.server_port}/v1", apiKey="", command="",
                     args=[], enableComputerUse=False, supportsVision=False)
        uid = next(uid for uid, alias in state["agents"] if alias == name)
        keys.append({"providerId": "api", "uuid": uid})

    def group(title, limit):
        gid = call("create_group_chat", name=title, members=keys)["active"]
        call("update_group_workflow", groupId=gid, workflowMode="a2a_relay",
             maxRelayHops=limit, allowRelayReturn=True)
        assert ui.group(gid)["maxRelayHops"] == limit
        return gid

    def send(gid, mode, template=None):
        fixture.mode, fixture.trace = mode, []
        call("send_group_message", groupId=gid, content="请按交接顺序核对本次方案。",
             targetMembers=keys[:1], templateId=template)

    def finished(gid, status):
        return eventually(lambda: ui.group(gid), lambda g: (
            len(g["messages"]) >= 2 and all(m["status"] in ("done", "error") for m in g["messages"])
            and g.get("taskCards") and g["taskCards"][0]["status"] == status
        ), seconds=20)

    limited = group("海岸验收 3 跳", 3)
    board = group("海岸验收 任务", 0)
    for gid in (limited, board, limited):
        assert call("select_group_chat", groupId=gid)["active"] == gid
        assert [ui.group(k)["maxRelayHops"] for k in (limited, board)] == [3, 0]

    call("upsert_group_task_card", groupId=board, title="整理手册", owner=keys[0])
    card = ui.group(board)["taskCards"][0]
    assert card["status"] == "todo" and card["currentOwner"] == keys[0]
    for i, stage in enumerate(["in_progress", "blocked", "done", "todo"]):
        owner = keys[(i + 1) % len(keys)]
        call("update_group_task_card_status", groupId=board, cardId=card["id"], status=stage, owner=owner)
        current = ui.group(board)["taskCards"][0]
        assert current["status"] == stage and current["currentOwner"] == owner
    call("save_task_as_relay_template", groupId=board, cardId=card["id"], templateName="检查手册")
    call("trigger_group_daily_report", groupId=board)
    assert any("整理手册" in m["content"] for m in ui.group(board)["messages"])
    if timers:
        call("update_group_automation", groupId=board, automation={
            "stallRemindEnabled": True, "stallRemindMins": 1, "stallEscalateMins": 1,
            "dndEnabled": False, "dailyReportEnabled": True, "dailyReportTime": "00:00",
        })
    print("Card creation, reassignment, four states, template and report passed", flush=True)

    send(limited, "limited")
    g = finished(limited, "done")
    assert fixture.trace == [0, 1, 2, 0]
    assert [m.get("hopDepth", 0) for m in g["messages"] if m["role"] == "assistant"] == [0, 1, 2, 3]
    long = group("海岸验收 长链", 0)
    send(long, "long")
    assert finished(long, "done")["taskCards"][0]["hopCount"] == 10
    assert fixture.trace == [i % 3 for i in range(11)]
    print("Relay passed: start + 3 hops, unlimited start + 10 hops", flush=True)

    ordered = group("海岸验收 步骤", 3)
    steps = [{"member": keys[i], "stagePrompt": f"处理第{n + 1}项任务",
              "expectedDeliverable": "回复"} for n, i in enumerate([0, 2, 1])]
    call("save_group_relay_template", groupId=ordered, template={"id": "", "name": "执行和复查", "steps": steps})
    send(ordered, "template", ui.group(ordered)["relayTemplates"][0]["id"])
    finished(ordered, "done")
    assert fixture.trace == [0, 2, 1]

    pingpong = group("海岸验收 乒乓", 0)
    send(pingpong, "echo")
    assert "空转" in finished(pingpong, "blocked")["taskCards"][0]["lastError"]
    assert fixture.trace == [0, 1]

    paused = group("海岸验收 手动停止", 0)
    send(paused, "pause")
    eventually(lambda: fixture.trace)
    eventually(lambda: ui.js('return !!q("#group-stop-relay-btn:not(:disabled)")'))
    ui.js('q("#group-stop-relay-btn").click()')
    assert finished(paused, "blocked")["messages"][-1]["error"] == "已手动停止接力"
    fixture.release.set()
    time.sleep(0.25)
    assert finished(paused, "blocked")["messages"][-1]["error"] == "已手动停止接力"
    assert fixture.trace == [0]
    print("Template order, ping-pong breaker and mid-request stop passed", flush=True)

    retry = group("海岸验收 失败重试", 0)
    send(retry, "retry")
    failure = finished(retry, "blocked")["messages"][-1]
    assert "503" in failure["error"] and fixture.trace == [0, 1]
    call("retry_group_message", groupId=retry, msgId=failure["id"])
    finished(retry, "done")
    assert fixture.trace == [0, 1, 1]

    parallel = group("海岸验收 并行", 3)
    call("update_group_workflow", groupId=parallel, workflowMode="parallel", maxRelayHops=3)
    fixture.mode, fixture.trace = "parallel", []
    call("send_group_message", groupId=parallel, content="Hi")
    eventually(lambda: ui.group(parallel)["messages"],
               lambda messages: len(messages) == 4 and all(m["status"] == "done" for m in messages))
    assert sorted(fixture.trace) == [0, 1, 2]
    print("Single-hop 503 retry and parallel Hi to three loopback models passed", flush=True)

    limits = {3: limited}
    if stress:
        for limit in (1, 2, 4, 5, 0):
            gid = limits[limit] = group("海岸验收 " + (f"{limit} 跳" if limit else "无限跳"), limit)
            depth = limit or 260
            started = time.monotonic()
            send(gid, "limited" if limit else "stress")
            eventually(lambda: len(fixture.trace) >= depth + 1, seconds=120)
            current = finished(gid, "done")
            assert fixture.trace == [i % 3 for i in range(depth + 1)]
            assert current["messages"][-1]["hopDepth"] == current["taskCards"][0]["hopCount"] == depth
            print(f"Limit {limit or 'unlimited'}: {len(fixture.trace)} calls, {depth} handoffs "
                  f"in {time.monotonic() - started:.2f}s", flush=True)

    ui.close()
    ui.start()
    if stress:
        for limit, gid in limits.items():
            current = ui.group(gid)
            assert current["maxRelayHops"] == limit
            assert current["taskCards"][0]["hopCount"] == (limit or 260)
        # Read the older pages too. A correct final counter alone cannot prove
        # that every intermediate handoff was kept on disk.
        gid = limits[0]
        owner = "group:" + gid
        before = call()["starts"].get(owner, 0)
        messages = ui.group(gid)["messages"]
        while before > 0:
            page = call("load_chat_history", owner=owner, before=before)
            assert 0 < len(page) <= before
            messages = page + messages
            before -= len(page)
        assert len({m["id"] for m in messages}) == len(messages) == 262
        assert [m.get("hopDepth", 0) for m in messages if m["role"] == "assistant"] == list(range(261))
        ui.select(gid, "无限跳", "native-260-hops")
        print("Six settings and 262 distinct messages verified after restart", flush=True)
    assert ui.group(board)["relayTemplates"][0]["name"] == "检查手册"
    assert ui.group(long)["taskCards"][0]["hopCount"] == 10
    assert ui.group(limited)["taskCards"][0]["hopCount"] == 3
    assert [ui.group(k)["maxRelayHops"] for k in (limited, long)] == [3, 0]
    ui.select(limited, "3 跳", "native-3-hops")
    ui.select(long, "无限跳", "native-unlimited")
    ui.select(limited, "3 跳", "native-3-hops")
    print("Process restart, disk state and group switch labels passed", flush=True)
    if timers:
        events = eventually(
            lambda: [m["senderName"] for m in ui.group(board)["messages"]],
            lambda names: "Sharky · 升级提醒" in names, seconds=210,
        )
        assert events.count("Sharky · 进度提醒") == events.count("Sharky · 升级提醒") == 1
        assert events.count("Sharky · 日报") == 2  # One manual and one timed.
        print("One reminder, one escalation and one scheduled report passed", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path,
                        default=Path("src-tauri/target/debug/multi-agent-account-manager"))
    parser.add_argument("--shots", type=Path, help="Directory for synthetic local screenshots")
    parser.add_argument("--timers", action="store_true", help="Also wait for two real reminder intervals")
    parser.add_argument("--stress", action="store_true", help="Exercise all six limits and 260 local handoffs")
    parser.add_argument("--imports", action="store_true", help="Also test legacy backups and 100 local cookie files (requires cryptography)")
    options = parser.parse_args()
    if not __debug__ or not options.binary.is_file():
        parser.error("Use standard Python and build the Tauri binary first")
    if options.imports:
        from sharky_import_checks import check_backup, check_batch
        for check in (check_backup, check_batch):
            with isolated_desktop(options.binary.resolve(), None) as desktop:
                check(desktop)
    with isolated_desktop(options.binary.resolve(), options.shots) as desktop:
        assert desktop.call()["prompts"] == [
            "sum", "tr", "code", "polish", "派单", "验收", "根治", "汇报", "文案", "查表",
            "开奖", "复盘", "计划", "风险", "对比", "标题",
        ]
        check_gateway(desktop)
        with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Replies) as server:
            server.release = threading.Event()
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                check_groups(desktop, server, options.timers, options.stress)
            finally:
                server.release.set()
                server.shutdown()
