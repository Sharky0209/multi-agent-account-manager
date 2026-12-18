// Browser-only layout tests. Every account, message, event and quota is fictitious.
// Run after npm run build with SHARKY_CHROMIUM pointing at a local Chromium binary.
import { chromium } from "playwright-core";
import { preview } from "vite";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

import { verifyMobileViews } from "./sharky-views.mjs";
import { verifySidebar, verifyDrawers } from "./sharky-drawers.mjs";
import { verifyV93HomeGestures } from "./sharky-v93-gesture-smoke.mjs";

const version = JSON.parse(await readFile("package.json","utf8")).version;

function fixture({ platform, group, review, version }) {
  const start = Date.now() - 14 * 60000;
  const providers = ["muse", "hark", "dot"].map((id, i) => {
    const name = ["Muse", "Hark", "Dot"][i];
    return { id, name, shortName: name, enabled: true, statusText: "", entryUrl: "", homepageUrl: "",
      callbackOrigins: [], verifiedMethods: [] };
  });
  // Distinct synthetic profile photos exercise the actual data-URL path.
  function picture(index) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const context = canvas.getContext("2d");
    const tones = ["#f79380", "#33bebe", "#5e79d2", "#8e6cbb", "#4dab89", "#4e70b1", "#d78649", "#61b8df", "#695ab8", "#144981"];
    function fill(x, y, w, h, color) {
      context.fillStyle = color;
      context.fillRect(x, y, w, h);
    }
    fill(0, 0, 48, 48, tones[index % tones.length]);
    context.fillStyle = "#ffdf89";
    context.beginPath();
    context.arc(12 + 12 * (index % 3), 13 + (index * 5) % 10, 8, 0, Math.PI * 2);
    context.fill();
    for (let x = 0; x < 48; x += 2) {
      const y = 16 + Math.abs(x - 12 - (index * 15) % 30) * .8;
      const top = 22 + Math.abs(x - 33 + (index * 5) % 29) * .8;
      fill(x, Math.floor(y), 2, 32, "#455f83");
      if (y < 21) fill(x, Math.floor(y), 2, 4, "#eafff2");
      fill(x, Math.floor(top), 2, 32, "#143558");
    }
    fill(0, 36, 48, 12, "#2e97b3");
    for (let x = 0; x < 4; x++) fill((x * 19 + index * 9) % 42, 36 + x * 3, 7, 2, "#82efea");
    return canvas.toDataURL("image/png");
  }
  const accounts = ["珊瑚", "海盐", "灯塔", "岸线", "涟漪", "F · Everest", "群岛", "北极星", "鲸歌", "帆影"].map((alias, i) => {
    const p = [82, 65, 96, 47, 29, 72, 58, 0, 82, 63][i];
    return {
      providerId: i < 6 ? "muse" : i === 6 ? "hark" : "dot",
      uuid: "sample-" + i, alias, createdAtMs: start, autoAlias: false, proxyUrl: null,
      timezone: i === 5 ? "America/Denver" : "Asia/Shanghai", dedicatedProxyRequired: i === 5,
      avatarUrl: picture(i), quotaText: "剩余 " + p + "%", quotaPercent: p,
      quotaDetail: i === 7 ? null : { planLabel: "今日额度", planValue: "剩余 " + p + "%",
        planSubtext: "明日 08:00 重置", planUsedPercent: 100 - p, extraLabel: "本周额度",
        extraValue: (p - 8) + "%", extraSubtext: "周一重置", extraUsedPercent: 108 - p },
      authState: i === 7 ? "logged_out" : "authenticated", cookieExpiresAtMs: null,
      cookieSessionOnly: true, lightweightChat: i === 0 || i >= 7,
    };
  });
  const keys = accounts.map(({ providerId, uuid }) => ({ providerId, uuid }));
  function message(i, a, content) {
    return { id: "m-" + i, role: a < 0 ? "user" : "assistant",
      sender: keys[a] ?? null, senderName: accounts[a]?.alias ?? "我", content,
      createdAtMs: start + i * 60000, status: "done", targets: [], error: null };
  }
  const messages = [
    message(0, -1, "今天把海岸观察手册的第一版定下来。重点看潮汐、安全和路线。"),
    message(1, 0, "整理了三段路线，北岸礁石区只在退潮时开放。@海盐 请核对时间。"),
    message(2, 1, "时间表已核对，建议把北岸观察安排在上午，下午走栈道。@鲸歌 请更新清单。"),
    message(3, 8, "清单已更新。出发前还要再核对一次天气，我把这一项放进了任务卡。"),
  ];
  for (const i of [2, 3]) {
    messages[i].stageLabel = "A2A · 第 " + (i - 1) + " 跳";
    messages[i].hopDepth = i - 1;
    messages[i].task = { userMsgId: "m-0", kind: "a2a_relay", relayHopLimit: 3 };
  }
  const cards = ["核对潮汐时刻表", "整理海岸步行路线", "确认出发日的天气", "排版观察手册"].map((title, i) => ({
    id: "card-" + i, title, status: ["done", "in_progress", "blocked", "todo"][i],
    currentOwner: keys[i % 3], currentOwnerName: accounts[i % 3].alias, stepLabel: "", hopCount: 0,
    createdAtMs: start, updatedAtMs: start + 60000 * i, deliverables: [],
  }));
  const groupChats = [
    { id: "coast", name: "海岸观察小组", members: [keys[0], keys[1], keys[8], keys[9], keys[2]], createdAtMs: start, messages,
      sharedContext: "", sharedSkills: [], memberRoles: [], workflowMode: "a2a_relay",
      maxRelayHops: 3, taskCards: cards, relayTemplates: [] },
    { id: "studio", name: "编辑室", members: keys.slice(2, 5), createdAtMs: start,
      messages: [message(0, 3, "剪辑清单和配图都整理好了。")], sharedContext: "", sharedSkills: [],
      memberRoles: [], workflowMode: "parallel", maxRelayHops: 1, taskCards: [] },
  ];
  const state = {
    platform, providers, accounts, selectedProviderId: "muse", activeAccount: null, switchingAccount: null,
    warmAccounts: keys.slice(0, 3), lastCommitted: null, pendingCleanup: [], conflicts: [], notice: null,
    modalActive: false, settings: { minimizeToTray: false, globalShortcut: "", autoApprove: false,
      isolateSameProxyKeepAlive: false, maxWarmMobileViews: 6, maxWarmDesktopViews: 10,
      silentSyncIntervalMins: 15, enableProtocolTransport: true, uiZoomPercent: 100,
      localGateway: { enabled: false, port: 19735, pools: [] } },
    globalShortcutActive: false, globalShortcutError: null, groupChats, activeGroupId: group ? "coast" : null,
    externalAgents: [], cueDirectChats: [{ providerId: "muse", accountUuid: keys[0].uuid,
      messages: [message(4, -1, "明天带什么设备？"), message(5, 0, "防水相机、备用电池和纸质地图。")] }],
    proxyPools: [], accountErrors: [{ ...keys[5], message: "未绑定专用节点，已阻止直连" }], quotaErrors: [{ ...keys[1], message: "请求超时，请检查网络" }],
    refreshingAccounts: [], promptTemplates: [{ id: "report", shortcut: "汇报", title: "只说结论与影响", content: "说人话，只报结论。" }],
    customProviders: [], notes: [],
  };
  if (review) {
    const names = ["Muse A · 珊瑚", "Muse B · 海盐", "Muse C · 灯塔", "Muse D · 岸线", "Muse E · 涟漪",
      "Muse F · Everest", "Hark · 群岛", "GPT · 北极星", "GPT · 鲸歌", "GPT · 帆影"];
    accounts.forEach((a,i) => { a.alias = names[i]; a.lightweightChat = i >= 7; });
    groupChats.splice(1);
    groupChats[0].members = [keys[0], keys[7], keys[8], keys[9]];
    messages.splice(0, messages.length,
      message(0, -1, "明天的观测，几点集合？"),
      message(1, 0, "建议七点在灯塔下集合。退潮时走北岸，午后风大，改走栈道。"),
      { ...message(2, 7, ""), status: "needs_auth", error: "Dot 授权已过期，请重新登录。" },
      message(3, 9, "相机、电池和离线地图已经备好。"),
      { ...message(4, -1, "再看一眼潮汐表。"), targets: [keys[8]] },
      { ...message(5, 8, ""), status: "error", error: "暂未收到本轮回复，正在同步。", task: {
          userMsgId: "m-4", kind: "parallel", submissionUnconfirmed: true, dotReceipt: { roomId: "sample" },
        } },
    );
    state.cueDirectChats = [{providerId:"dot",accountUuid:keys[8].uuid,messages:[message(1,8,"风浪预报已更新。")]}];
    state.groupChats[0].workflowMode = "commander";
    if (!group) messages[5] = message(5, 8, "七点潮位最低，路线可行。");
    // Only public rendering data is passed to the local drawer in the test.
    window.__reviewRows = accounts.map((a,i) => ({ id:a.uuid, title:a.alias, avatar:a.avatarUrl,
      providerId:a.providerId, detail:providers.find(p=>p.id===a.providerId).name,label:i===7 ? "需重新登录" : i===5 ? "需绑定节点" : "在线",
      state:i===7 ? "auth" : i===5 ? "error" : "online", current:i===0, warm:i<3, pinned:i<3 }));
  }
  let sequence = 0;
  const callbacks = new Map();
  window.__sharkyCalls = [];
  let publish, stream;
  window.__testSnapshot = (event) => {
    if (event === "batchChecked") {
      state.refreshingAccounts = [];
      state.quotaErrors = [{ ...keys[1], message: "Muse 额度接口返回 HTTP 503" }];
    }
    if (event === "avatar") accounts[8].avatarUrl = picture(6);
    if (event === "standalone") accounts[0].proxyUrl = location.origin + "/?hidden=sample";
    if (event === "quote") messages.push({ ...message(8, -1, "请复查潮汐时刻表。"),
      targets: [keys[1]], replyToId: messages[1].id });
    if (event === "template") groupChats[0].relayTemplates = [{
      id: "verify", name: "复核清单", description: "", createdAtMs: start, updatedAtMs: start,
      steps: [8, 0, 1].map(i => ({ member: keys[i], stagePrompt: "核对", expectedDeliverable: "清单" })),
    }];
    if (event === "expired") accounts[8].authState = "logged_out";
    if (event === "pending") messages[3].status = "streaming";
    if (event === "done") messages[3].status = "done";
    if (event === "switch") state.activeGroupId = "studio";
    publish({ payload: structuredClone(state) });
    if (event === "pending") stream({ payload: ["group:coast", "m-3", "本轮正在汇总"] });
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "manager" } },
    transformCallback(callback) { callbacks.set(++sequence, callback); return sequence; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc: () => "",
    invoke: async (cmd, args) => {
      window.__sharkyCalls.push({ cmd, args });
      if (cmd === "plugin:event|listen") {
        if (args.event === "manager-state-changed") publish = callbacks.get(args.handler);
        if (args.event === "manager-stream-text") stream = callbacks.get(args.handler);
        return ++sequence;
      }
      if (cmd === "stop_group_relay") messages[3].status = "error";
      if (cmd === "select_group_chat") state.activeGroupId = args.groupId;
      if (cmd.includes("pro_license") || cmd.startsWith("plugin:pro")) throw new Error("No overlay");
      if (cmd === "get_manager_state" || cmd === "configure_mobile_pool") return structuredClone(state);
      if (cmd === "switch_account") {
        state.activeGroupId = null;
        state.activeAccount = keys.find(k => k.uuid === args.uuid);
      }
      if (cmd === "update_group_workflow") {
        const chat = groupChats.find(c => c.id === args.groupId);
        if (args.workflowMode === "commander") chat.commanderRounds = args.maxRelayHops;
        else chat.maxRelayHops = args.maxRelayHops;
        chat.workflowMode = args.workflowMode;
      }
      if (cmd === "update_group_task_card_status") {
        const card = cards.find(c => c.id === args.cardId);
        card.status = args.status;
        if (args.owner) card.currentOwner = args.owner;
      }
      if (cmd === "upsert_group_task_card") {
        cards.push({ ...cards[3], id: "new", title: args.title, currentOwner: args.owner });
      }
      if (cmd === "get_local_gateway_status" || cmd === "get_local_mcp_status") {
        return { supported: true, enabled: false, running: false, port: 19735,
          baseUrl: "http://127.0.0.1:19735/v1", apiKey: "", lanUrls: [], activePools: 0, totalRequests: 0 };
      }
      if (cmd === "check_desktop_control_permissions") throw new Error("Not a native test");
      if (cmd === "batch_import_accounts") {
        state.refreshingAccounts = keys.slice(0, 2);
        return { snapshot: structuredClone(state), total: 3, succeeded: 2, failed: 1,
          results: args.items.map((item, index) => index === 2
            ? { index, alias: item.alias, ok: false, error: "重复项" }
            : { index, alias: item.alias, ok: true, uuid: keys[index].uuid }) };
      }
      if (cmd === "trigger_quota_sync") {
        state.quotaErrors = [];
        return structuredClone(state);
      }
      if (cmd.includes("group") || cmd.includes("account") || cmd.includes("modal")) return structuredClone(state);
      if (cmd === "get_app_version") return version;
      if (cmd === "check_for_updates") return { hasUpdate: false };
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}

const output = process.env.SHARKY_SHOTS;
const mobilePlatform = process.env.SHARKY_MOBILE === "android" ? "android" : "ios";
if (output) await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.SHARKY_CHROMIUM, headless: true });
const server = await preview({ preview: { host: "127.0.0.1", port: 0 }, logLevel: "error" });
const base = server.resolvedUrls.local[0];
const errors = [];
async function open(platform, group, width, height, review = false) {
  const page = await browser.newPage({ viewport: { width, height }, locale: "zh-CN", colorScheme: "dark",
    isMobile: platform !== "windows", deviceScaleFactor: review && width===390 ? 3 : 1, hasTouch: platform !== "windows" });
  page.setDefaultTimeout(3500);
  await page.route("**/*", r => r.request().url().startsWith(base) ? r.continue() : r.abort());
  page.on("pageerror", error => { console.error(error.message); errors.push(error); });
  await page.addInitScript(fixture, { platform, group, review, version });
  await page.goto(base);
  await page.waitForSelector(group ? "#group-chat-input" : ".mobile-im-body");
  await page.evaluate(() => document.fonts.ready);
  return page;
}
async function shot(page, file) {
  if (!output) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(output, file + ".png"), animations: "disabled" });
}

async function checkNativeScripts() {
  // Test the very same probe and fallback jump embedded by Rust. Every URL
  // is intercepted locally, including the simulated cross-origin photo.
  const p = await browser.newPage();
  const photo = await p.evaluate(() => {
    const c = document.createElement("canvas");
    c.height = c.width = 32;
    const ctx = c.getContext("2d");
    return ["#84aacc", "#cc6484"].map(fill => {
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, 32, 32);
      return c.toDataURL();
    });
  });
  await p.route("**/*", route => {
    if (route.request().url() === "https://muse.ai/") {
      return route.fulfill({ contentType: "text/html; charset=utf-8",
        body: `<article><img alt="avatar" src="${photo[1]}"></article><nav></nav>` });
    }
    if (route.request().url() === "https://scontent.fbcdn.net/new.png") {
      return route.fulfill({ contentType: "image/png", body: Buffer.from(photo[0].split(",")[1], "base64") });
    }
    return route.abort();
  });
  await p.goto("https://muse.ai/");
  const probe = await readFile("src-tauri/src/session_manager/avatar.js", "utf8");
  await p.addScriptTag({ content: probe + "\nwindow.readPortrait = extractAvatar;" });
  assert.equal(await p.evaluate(() => window.readPortrait()), "");
  const load = url => p.evaluate(async url => {
    const nav = document.querySelector("nav");
    nav.innerHTML = '<button aria-label="Profile"><img></button>';
    const el = nav.querySelector("img");
    el.src = url;
    await el.decode();
    return window.readPortrait();
  }, url);
  const first = await load(photo[0]);
  assert.match(first, /^data:image\//);
  const next = await load(photo[1]);
  assert.match(next, /^data:image\//);
  assert.notEqual(next, first);
  const cdn = "https://scontent.fbcdn.net/new.png";
  assert.equal(await load(cdn), cdn);
  assert.equal(await p.evaluate(() => window.readPortrait()), "");
  const drawn = await p.evaluate(() => {
    const nav = document.querySelector("nav");
    nav.innerHTML = '<div data-hatch-avatar-host><canvas width="72" height="72"></canvas></div>';
    const ctx = nav.querySelector("canvas").getContext("2d");
    ctx.fillStyle = "#29e3c7"; ctx.fillRect(0, 0, 72, 72);
    const a = window.readPortrait(true);
    ctx.fillStyle = "#cf85e2"; ctx.fillRect(0, 0, 72, 72);
    return [a, window.readPortrait(true)];
  });
  assert.match(drawn[0], /^data:image\//);
  assert.notEqual(drawn[0], drawn[1]);
  const background = await p.evaluate(() => {
    document.querySelector("nav").innerHTML = '<div data-hatch-media-owner="avatar-layer" style="background-image:url(/portrait.png)"></div>';
    return window.readPortrait(true);
  });
  assert.equal(background, "https://muse.ai/portrait.png");
  const jump = await readFile("src-tauri/src/session_manager/session_jump.js", "utf8");
  const openSession = args => p.evaluate(jump.replace("__SHARKY_SESSION__", () => JSON.stringify(args)));
  await p.evaluate(() => {
    document.body.innerHTML = '<nav><button data-session-id="a">同名</button><button data-session-id="b">同名</button><button data-session-id="c">主聊</button></nav>';
    window.tapped = [];
    document.addEventListener("click", ev => window.tapped.push(ev.target.dataset.sessionId));
  });
  assert.equal(await openSession({ id: "none", title: "同名", main: false }), false);
  assert.equal(await openSession({ id: "b", title: "同名", main: false }), true);
  assert.equal(await openSession({ id: "root", title: "Main chat", main: true }), true);
  assert.deepEqual(await p.evaluate(() => window.tapped), ["b", "c"]);
  await verifySidebar(p,openSession);
  await p.close();
}

async function checkProse(page, mobile) {
  const sizes = await page.locator(".group-msg .group-bubble").evaluateAll(list => list.map(node => {
    const style = getComputedStyle(node);
    return [style.fontFamily, style.fontSize, style.padding, getComputedStyle(node.closest(".group-msg")).marginBottom,
      getComputedStyle(node.closest(".group-messages")).rowGap];
  }));
  assert.ok(sizes.length);
  for (const [family, size, padding, bottom, gap] of sizes) {
    assert.doesNotMatch(family, /zpix/i);
    assert.ok(mobile ? ["14px","15px"].includes(size) : size === "13.5px", size); // tidal skin prose 15px
    assert.equal(padding, "9px 13px");
    assert.equal(bottom, "0px");
    assert.equal(gap, mobile ? "10px" : "14px");
  }
}

async function checkRelayPaint(page) {
  // A fast local model can emit many complete snapshots before the next paint.
  const draws = await page.evaluate(async () => {
    let count = 0;
    const observer = new MutationObserver(changes => { count += changes.length; });
    observer.observe(document.querySelector("#app"), { childList: true });
    for (let i = 0; i < 40; ++i) window.__testSnapshot(i % 2 ? "pending" : "done");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    observer.disconnect();
    return count;
  });
  assert.equal(draws, 1);
  assert.match(await page.locator('[data-msg-id="m-3"] .group-msg-text').innerText(), /本轮正在汇总/);
  await page.waitForSelector("#group-stop-relay-btn");
  await page.evaluate(async () => {
    window.__testSnapshot("done");
    window.__testSnapshot("switch");
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  assert.match(await page.locator(".group-messages").innerText(), /剪辑清单/);
  assert.equal(await page.locator("#group-stop-relay-btn").count(), 0);
}

async function checkSwipe(page) {
  const protocol = await page.context().newCDPSession(page);
  const start = (x, y) => protocol.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  const move = (x, y) => protocol.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
  const end = (cancel = false) => protocol.send("Input.dispatchTouchEvent", { type: cancel ? "touchCancel" : "touchEnd", touchPoints: [] });
  await start(53, 425);
  for (const y of [407, 388, 343, 299]) await move(55, y);
  await end();
  assert.equal(await page.locator(".sharky-swipe-list").count(), 0);
  const swipe = async (dx, cancel = false, capture = false) => {
    const original = await page.locator(".sharky-group-screen").boundingBox();
    const input = await page.locator("#group-chat-input").boundingBox();
    await start(53, 425);
    for (const fraction of [.2, .45, .7, .95, 1]) await move(53 + dx * fraction, 425);
    await page.waitForSelector(".sharky-swipe-list .wx-mob-chat-row");
    await page.waitForFunction(dx => Math.abs(document.querySelector(".sharky-group-screen").getBoundingClientRect().x - dx) < 2, dx);
    const rect = await page.locator(".sharky-group-screen").boundingBox();
    assert.ok(Math.abs(rect.x - dx) < 2, "finger offset " + rect.x + " expected " + dx);
    assert.equal(rect.height, original.height);
    assert.equal((await page.locator("#group-chat-input").boundingBox()).y, input.y);
    if (capture) await shot(page, "mobile-swipe");
    await end(cancel);
    await page.waitForSelector(".sharky-swipe-list", { state: "detached" });
  };
  await swipe(166, false, true);
  assert.equal((await page.locator(".sharky-group-screen").boundingBox()).x, 0);
  await page.setViewportSize({ width: 392, height: 852 });
  await swipe(196);
  assert.equal((await page.locator(".sharky-group-screen").boundingBox()).x, 0);
  await page.setViewportSize({ width: 393, height: 852 });
  await swipe(232, true);
  assert.equal((await page.locator(".sharky-group-screen").boundingBox()).x, 0);
  const strip = page.locator(".group-target-chips");
  const row = await strip.boundingBox();
  assert.ok(await strip.evaluate(el => el.scrollWidth > el.clientWidth));
  await start(310, row.y + 13);
  for (const x of [282, 240, 180, 120]) await move(x, row.y + 13);
  await end();
  await page.waitForFunction(() => document.querySelector(".group-target-chips").scrollLeft > 0);
  assert.equal(await page.locator(".sharky-swipe-list").count(), 0);
  await swipe(230);
  await page.waitForSelector(".mobile-nav-item.active[data-mobile-tab=messages]");
  assert.equal(await page.locator(".sharky-group-screen").count(), 0);
  await page.locator('[data-select-group-id="coast"]').first().click();
  await page.waitForSelector("#group-chat-input");
  await protocol.detach();
}

async function checkRelayTargets(page) {
  const chip = i => page.locator(`[data-group-target-uuid="sample-${i}"]`);
  const mode = async name => {
    await page.locator(`[data-workflow-mode="${name}"]`).click();
    await page.waitForSelector(`[data-workflow-mode="${name}"][aria-pressed="true"]`);
  };
  const send = async text => {
    await page.locator("#group-chat-input").fill(text);
    await page.locator("#group-send-btn").click();
    await page.waitForFunction(t => window.__sharkyCalls.some(c => c.cmd === "send_group_message" && c.args.content === t), text);
    return page.evaluate(() => window.__sharkyCalls.filter(c => c.cmd === "send_group_message").at(-1).args);
  };
  assert.match(await page.locator("[data-group-target=all]").innerText(), /默认首位/);
  await chip(1).click();
  await chip(8).click();
  assert.equal(await chip(1).getAttribute("aria-pressed"), "false");
  assert.equal(await chip(8).getAttribute("aria-pressed"), "true");
  const single = await send("独立起步");
  assert.deepEqual(single.targetMembers.map(m => m.uuid), ["sample-8"]);
  await mode("parallel");
  assert.match(await page.locator("[data-group-target=all]").innerText(), /全体成员/);
  await page.locator("[data-group-target=all]").click();
  await chip(0).click();
  await chip(1).click();
  const multi = await send("并行发送");
  assert.deepEqual(multi.targetMembers.map(m => m.uuid), ["sample-0", "sample-1"]);
  await page.evaluate(() => window.__testSnapshot("template"));
  await page.locator(".sharky-flow-options summary").click();
  await page.locator("#group-relay-template-select").selectOption("verify");
  await page.waitForSelector('[data-workflow-mode="a2a_relay"][aria-pressed="true"]');
  assert.equal(await chip(8).getAttribute("aria-pressed"), "true");
  const templated = await send("模板起步");
  assert.equal(templated.templateId, "verify");
  assert.equal(templated.targetMembers, null);
  await mode("parallel");
  await page.locator("[data-group-target=all]").click();
  const all = await send("所有人");
  assert.equal(all.templateId, null);
  assert.equal(all.targetMembers, null);
  assert.equal(all.autoChannels, null);
  await mode("commander");
  await page.locator(".sharky-flow-options summary").click();
  await page.locator('[data-relay-hops="1"]').click();
  await mode("a2a_relay");
  assert.match(await page.locator(".sharky-flow-options summary").innerText(), /无限跳/);
}

async function checkKeyboard(page, selector, file) {
  await page.locator(selector).fill("收到，继续。");
  await page.evaluate(() => {
    const list = document.querySelector(".group-messages");
    const first = list.querySelector(".group-msg");
    for (let i = 0; i < 7; i++) list.prepend(first.cloneNode(true));
    list.scrollTop = list.scrollHeight;
    Object.defineProperty(visualViewport, "height", { value: 414, configurable: true });
    Object.defineProperty(visualViewport, "offsetTop", { value: 12, configurable: true });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForSelector("html.sharky-typing");
  await shot(page, file);
  const rect = await page.locator(selector).boundingBox();
  assert.ok(rect.y + rect.height <= 426, "composer below visible area " + JSON.stringify(rect));
  const distance = await page.locator(".group-messages").evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
  assert.ok(distance < 3, "latest message hidden by " + distance + "px");
  await page.evaluate(() => {
    document.activeElement.blur();
    delete visualViewport.height;
    delete visualViewport.offsetTop;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await page.waitForSelector("html:not(.ios-kb-open)");
  assert.equal(await page.evaluate(() => window.scrollY), 0);
}
if (process.env.SHARKY_GESTURE_ONLY === "1") {
  try {
    if (process.env.SHARKY_BASELINE_54FBEB7 !== "1") await checkNativeScripts();
    await verifyV93HomeGestures(open, mobilePlatform);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await server.close();
  }
  process.exit(0);
}
try {
  await checkNativeScripts();
  await verifyMobileViews(open, shot, mobilePlatform);
  await verifyDrawers(open, shot, mobilePlatform);
  const desktop = await open("windows", true, 1344, 864);
  assert.ok(await desktop.evaluate(() => document.fonts.check("24px Zpix", "Sharky")));
  await shot(desktop, "desktop-group");
  for (const index of [0, 5, 8]) {
    assert.equal(await desktop.locator(`.wx-chat-row[data-switch-uuid="sample-${index}"] [data-remove-uuid]`).count(), 0);
  }
  const quota = desktop.locator('.wx-chat-row[data-switch-uuid="sample-0"] .wx-quota-text-wide');
  assert.equal(await quota.evaluate(n => n.scrollWidth <= n.clientWidth + 1), true);
  assert.match(await quota.innerText(), /日18% 周26%/);
  await checkProse(desktop, false);
  await desktop.evaluate(() => window.__testSnapshot("quote"));
  const bubble = desktop.locator('.group-msg.user[data-msg-id="m-8"] .group-bubble');
  await bubble.waitFor();
  for (const label of [".group-msg-targets", ".group-msg-quote-ref"]) {
    const style = await bubble.locator(label).evaluate(n => {
      const s = getComputedStyle(n);
      return [s.color, s.opacity];
    });
    assert.deepEqual(style, ["rgb(11, 57, 78)", "1"]);
  }
  await shot(desktop, "desktop-quote");
  await desktop.reload();
  await desktop.waitForSelector("#group-chat-input");
  await desktop.locator('[data-desktop-tab="contacts"]').first().click();
  await shot(desktop, "desktop-contacts");
  const portrait = await desktop.locator('[data-switch-uuid="sample-0"] .wx-avatar-img').first().getAttribute("src");
  await desktop.evaluate(() => window.__testSnapshot("standalone"));
  await desktop.locator('[data-desktop-tab="pools"]').first().click();
  const standalone = desktop.locator('.wx-pool-standalone [data-switch-uuid="sample-0"]');
  assert.equal(await standalone.locator(".wx-avatar-img").getAttribute("src"), portrait);
  assert.equal(await standalone.locator(".wx-contact-sub").innerText(), new URL(base).host);
  await desktop.locator('[data-desktop-tab="sharky-tools"]').first().click();
  await shot(desktop, "desktop-tools");
  await desktop.locator('.sharky-tools-stage [data-sharky-tool="gateway"]').click();
  await desktop.waitForSelector("#gw-port-input");
  await shot(desktop, "desktop-gateway");

  const batch = await open(mobilePlatform, false, 430, 932);
  await batch.locator('[data-mobile-tab="contacts"]').click();
  await batch.locator('[data-quick-add-provider="muse"]').first().click();
  await batch.locator('[data-add-mode="batch"]').click();
  await batch.locator("#modal-batch-cookie-input").fill("海面----theme=dark\n潮汐----theme=light\n重复----theme=light");
  await batch.locator("#modal-confirm-btn").click();
  const rows = batch.locator(".sharky-batch-row");
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);
  assert.match(await rows.first().innerText(), /核验中/);
  assert.match(await rows.nth(2).innerText(), /重复项/);
  await batch.locator("#modal-batch-cookie-input").focus();
  await batch.evaluate(() => window.__testSnapshot("batchChecked"));
  assert.match(await rows.first().innerText(), /已登录/);
  assert.match(await rows.nth(1).innerText(), /HTTP 503/);
  assert.equal(await batch.evaluate(() => document.activeElement.id), "modal-batch-cookie-input");
  assert.doesNotMatch(await batch.locator("#batch-results").innerText(), /theme=/);
  await batch.locator("#modal-batch-cookie-input").blur();
  await batch.locator("#modal-confirm-btn").scrollIntoViewIfNeeded();
  await shot(batch, "mobile-batch");
  await batch.close();

  await verifyV93HomeGestures(open, mobilePlatform);
  const mobile = await open(mobilePlatform, false, 393, 852);
  await shot(mobile, "mobile-messages");
  for (const index of [0, 5, 8]) {
    assert.equal(await mobile.locator(`.wx-mob-chat-row[data-switch-uuid="sample-${index}"] [data-remove-uuid]`).count(), 0);
  }
  const listAvatar = i => mobile.locator(`.wx-mob-chat-row[data-switch-uuid="sample-${i}"] .wx-avatar-img`);
  const savedPhotos = await Promise.all([0, 1, 8, 9].map(i => listAvatar(i).getAttribute("src")));
  assert.equal(new Set(savedPhotos).size, 4);
  assert.equal(await mobile.locator('.wx-mob-chat-row[data-switch-uuid="sample-5"] .wx-presence-dot.online').count(), 0);
  const dotRow = mobile.locator('.wx-mob-chat-row[data-switch-uuid="sample-8"]');
  await dotRow.locator(".wx-presence-dot.online").waitFor();
  await mobile.evaluate(() => window.__testSnapshot("expired"));
  await dotRow.locator(".wx-presence-dot.offline").waitFor();
  assert.equal(await dotRow.locator(".wx-presence-dot.online").count(), 0);
  await mobile.locator('[data-mobile-tab="contacts"]').click();
  await shot(mobile, "mobile-contacts");
  const contactPhoto = i => mobile.locator(`[data-switch-uuid="sample-${i}"] .avatar-photo`).getAttribute("src");
  assert.deepEqual(await Promise.all([0, 1, 8, 9].map(contactPhoto)), savedPhotos);
  const retry = mobile.locator('[data-refresh-status="sample-1"]');
  assert.match(await retry.innerText(), /重试/);
  await retry.click();
  await mobile.waitForFunction(() => document.querySelector('[data-refresh-status="sample-1"]')?.innerText === "刷新");
  assert.deepEqual(await mobile.evaluate(() => window.__sharkyCalls.find(c => c.cmd === "trigger_quota_sync").args),
    { account: { providerId: "muse", uuid: "sample-1" } });
  const f = mobile.locator('[data-switch-uuid="sample-5"]');
  await f.scrollIntoViewIfNeeded();
  assert.equal(await f.locator(".tz-pill").innerText(), "Denver");
  assert.match(await f.innerText(), /已阻止直连/);
  await shot(mobile, "mobile-denver");
  await f.locator(".dedicated-route").click();
  await mobile.waitForSelector(".dedicated-hint");
  assert.match(await mobile.locator(".dedicated-hint").innerText(), /Denver/);
  assert.equal(await mobile.locator("#modal-timezone-input").count(), 0);
  await mobile.locator("#proxy-test-btn").click();
  assert.equal(await mobile.evaluate(() => window.__sharkyCalls.some(c => c.cmd === "test_account_proxy")), false);
  await mobile.locator("#modal-cancel-btn").click();
  await mobile.locator('[data-mobile-tab="me"]').click();
  await shot(mobile, "mobile-profile");
  assert.equal(await mobile.locator(".me-login-cta").evaluate(n => getComputedStyle(n).color), "rgb(4, 20, 33)");
  await mobile.locator('[data-mobile-tab="messages"]').click();
  await mobile.locator('[data-switch-uuid="sample-0"]').click();
  await mobile.waitForSelector("#cue-direct-input");
  await shot(mobile, "mobile-direct");
  await checkProse(mobile, true);
  await checkKeyboard(mobile, "#cue-direct-input", "mobile-direct-keyboard");

  const group = await open(mobilePlatform, true, 393, 852);
  await checkRelayPaint(group);
  await group.reload();
  await group.waitForSelector("#group-chat-input");
  await group.evaluate(() => document.fonts.ready);
  await shot(group, "mobile-group");
  await checkProse(group, true);
  assert.equal(await group.locator(".group-composer #group-live-status-slot,.wx-detail-drawer").count(), 0);
  const avatars = () => group.locator(".group-msg.assistant .avatar-photo").evaluateAll(imgs => imgs.map(i => i.src));
  const before = await avatars();
  assert.equal(new Set(before).size, 3);
  assert.deepEqual(before, savedPhotos.slice(0, 3));
  await group.evaluate(() => window.__testSnapshot("avatar"));
  await group.waitForFunction(old => document.querySelectorAll(".group-msg.assistant .avatar-photo")[2]?.src !== old, before[2]);
  assert.deepEqual((await avatars()).slice(0, 2), before.slice(0, 2));
  assert.equal(await group.locator("[data-group-target-uuid=sample-8] img").getAttribute("src"), (await avatars())[2]);
  await checkSwipe(group);
  for (const width of [320, 375, 393]) {
    await group.setViewportSize({ width, height: width === 320 ? 640 : 852 });
    if (width === 320) await shot(group, "small-group");
    const rowHeights = await group.locator(".group-composer > :is(.group-workflow-bar,.group-target-chips,.group-input-wrap)").evaluateAll(nodes => nodes.map(n => n.offsetHeight));
    assert.equal(rowHeights.length, 3);
    assert.ok(rowHeights[0] <= 48 && rowHeights[1] <= 48, JSON.stringify(rowHeights));
    await group.locator(".sharky-flow-options summary").click();
    const bounds = await group.locator("[data-relay-hops]").evaluateAll(buttons =>
      buttons.map(b => { const r = b.getBoundingClientRect(); return [r.left, r.right, r.width]; }));
    assert.equal(bounds.length, 6);
    assert.ok(bounds.every(([a, b, w]) => a >= 0 && b <= width && w > 20), JSON.stringify(bounds));
    await group.locator(".sharky-flow-options summary").click();
  }
  for (const n of [1, 2, 4, 5, 3, 0]) {
    await group.locator(".sharky-flow-options summary").click();
    await group.locator('[data-relay-hops="' + n + '"]').click();
    await group.waitForSelector('[data-relay-hops="' + n + '"][aria-pressed="true"]', { state: "attached" });
    assert.match(await group.locator(".sharky-flow-options summary").innerText(), new RegExp(n || "无限跳"));
  }
  await group.locator(".sharky-flow-options summary").click();
  await shot(group, "mobile-unlimited");
  await group.keyboard.press("Escape");
  await group.evaluate(() => window.__testSnapshot("pending"));
  await group.waitForSelector("#group-stop-relay-btn");
  await group.locator("#group-stop-relay-btn").click();
  await group.waitForFunction(() => window.__sharkyCalls.some(c => c.cmd === "stop_group_relay"));
  await group.evaluate(() => window.__testSnapshot("done"));
  await checkKeyboard(group, "#group-chat-input", "mobile-group-keyboard");
  await checkRelayTargets(group);
  await group.reload();
  await group.waitForSelector("#group-open-tasks-drawer-btn");
  await group.locator("#group-open-tasks-drawer-btn").click();
  await shot(group, "mobile-tasks");
  assert.equal(await group.locator(".sharky-board-progress").getAttribute("value"), "1");
  assert.match(await group.locator(".wx-detail-drawer").innerText(), /已完成任务\s*1\s*\/\s*4/);
  const board = group.locator(".sharky-board-overlay [data-task-board]");
  assert.equal(await board.evaluate(el => el.scrollTop), 0);
  await board.evaluate(el => { el.scrollTop = 265; });
  await group.locator('[data-task-card-status-id="card-3"]').selectOption("in_progress");
  await group.waitForSelector(".status-in_progress [data-task-owner=card-3]");
  assert.equal(await board.evaluate(el => el.scrollTop), 265);
  assert.equal(await group.locator(".sharky-board-overlay .board-entering").count(), 0);
  await group.locator('[data-task-owner="card-3"]').selectOption("muse::sample-2");
  await group.locator("#drawer-task-new-toggle-btn").click();
  await group.locator("#drawer-task-title-input").fill("校对手册");
  await group.locator("#drawer-task-owner-select").selectOption("muse::sample-1");
  await group.locator("#drawer-task-create-submit-btn").click();
  await group.waitForSelector('[data-task-owner="new"]');
  assert.equal(await group.locator('[data-task-owner="new"]').inputValue(), "muse::sample-1");
  assert.equal(await group.locator('[data-task-owner="card-3"]').inputValue(), "muse::sample-2");
  assert.deepEqual(errors, []);
  console.log("Sharky UI smoke passed");
} finally {
  await browser.close();
  await server.close();
}
