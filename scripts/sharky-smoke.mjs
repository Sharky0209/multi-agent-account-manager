// Browser-only layout tests. Every account, message, event and quota is fictitious.
// Run after npm run build with SHARKY_CHROMIUM pointing at a local Chromium binary.
import { chromium } from "playwright-core";
import { preview } from "vite";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";

import { fixture } from "./sharky-fixture.mjs";
import { verifyMobileViews } from "./sharky-views.mjs";
import { verifySidebar, verifyDrawers } from "./sharky-drawers.mjs";
import { verifyV93HomeGestures } from "./sharky-v93-gesture-smoke.mjs";

const version = JSON.parse(await readFile("package.json","utf8")).version;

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
    assert.equal(padding, mobile ? "11px 17px" : "9px 13px");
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
  const swipe = async (dx, cancel = false, capture = false, release = dx) => {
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
    if (release !== dx) await move(53 + release, 425);
    await end(cancel);
    await page.waitForSelector(".sharky-swipe-list", { state: "detached" });
  };
  await swipe(40, false, true);
  assert.equal(await page.locator(".sharky-group-screen").count(), 1);
  await page.setViewportSize({ width: 392, height: 852 });
  await swipe(46);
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
  await swipe(196, false, false, 50);
  assert.equal((await page.locator(".sharky-group-screen").boundingBox()).x, 0);
  await swipe(196, false, true, 166);
  await page.waitForSelector(".mobile-nav-item.active[data-mobile-tab=messages]");
  await page.locator('[data-select-group-id="coast"]').first().click();
  await page.waitForSelector("#group-chat-input");
  await swipe(110);
  await page.waitForSelector(".mobile-nav-item.active[data-mobile-tab=messages]");
  assert.equal(await page.locator(".sharky-group-screen").count(), 0);
  await page.locator('[data-select-group-id="coast"]').first().click();
  await page.waitForSelector("#group-chat-input");
  // A thumb that starts slightly diagonal must still pull the screen instead of being dropped.
  await start(53, 425);
  await move(59, 433);
  await move(90, 436);
  await page.waitForSelector(".sharky-swipe-list .wx-mob-chat-row");
  await page.waitForFunction(() => Math.abs(document.querySelector(".sharky-group-screen").getBoundingClientRect().x - 37) < 2);
  await end();
  await page.waitForSelector(".sharky-swipe-list", { state: "detached" });
  assert.equal(await page.locator(".sharky-group-screen").count(), 1);
  await start(53, 425);
  await move(59, 433);
  await move(150, 436);
  await page.waitForSelector(".sharky-swipe-list .wx-mob-chat-row");
  await move(230, 438);
  await end();
  await page.waitForSelector(".sharky-swipe-list", { state: "detached" });
  await page.waitForSelector(".mobile-nav-item.active[data-mobile-tab=messages]");
  assert.equal(await page.locator(".sharky-group-screen").count(), 0);
  await page.locator('[data-select-group-id="coast"]').first().click();
  await page.waitForSelector("#group-chat-input");
  // A vertical drag with horizontal drift must not trigger back.
  await start(145, 425);
  await move(149, 405);
  await move(185, 265);
  await end();
  assert.equal(await page.locator(".sharky-swipe-list").count(), 0);
  assert.equal((await page.locator(".sharky-group-screen").boundingBox()).x,0);
  // Diagonal across the middle, then reverse while still touching.
  await start(145, 425);
  await move(176, 394);
  await move(280, 319);
  await page.waitForSelector(".sharky-swipe-list");
  await move(169, 321);
  await end();
  await page.waitForSelector(".sharky-swipe-list", {state:"detached"});
  assert.equal((await page.locator(".sharky-group-screen").boundingBox()).x,0);
  // A steep initial sample can settle into a diagonal return.
  await start(53, 425);
  await move(61, 439);
  await move(112, 493);
  await move(146, 527);
  await page.waitForSelector(".sharky-swipe-list .wx-mob-chat-row");
  await end();
  await page.waitForSelector(".sharky-swipe-list", { state: "detached" });
  assert.equal(await page.locator(".sharky-group-screen").count(), 0);
  await page.locator('[data-select-group-id="coast"]').first().click();
  await page.waitForSelector("#group-chat-input");
  await protocol.detach();
}

async function checkUserAvatar(page) {
  const openAppearance = async () => {
    await page.locator('[data-mobile-tab="me"]').click();
    await page.waitForSelector("#settings-btn");
    await page.locator("#settings-btn").click();
    await page.waitForSelector('[data-settings-tab="appearance"]');
    await page.locator('[data-settings-tab="appearance"]').click();
    await page.waitForSelector("#modal-pick-avatar-btn");
  };
  const backToGroup = async () => {
    await page.locator("#modal-cancel-btn").click();
    await page.waitForSelector("#modal-cancel-btn", { state: "detached" });
    await page.locator('[data-mobile-tab="messages"]').click();
    await page.waitForSelector('[data-select-group-id="coast"]');
    await page.locator('[data-select-group-id="coast"]').first().click();
    await page.waitForSelector("#group-chat-input");
  };
  await page.locator("#mobile-group-back-btn").click();
  await page.waitForSelector('[data-mobile-tab="me"]');
  await openAppearance();
  assert.equal(await page.locator(".my-avatar-preview.has-photo").count(), 0);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAQAAAACCAIAAADwyuo0AAAAFElEQVR4nGP4z8DAAMb//0MZUA4Aep8J984HxOcAAAAASUVORK5CYII=", "base64");
  await page.locator("#modal-user-avatar-file").setInputFiles({ name: "avatar.png", mimeType: "image/png", buffer: png });
  await page.waitForSelector(".my-avatar-preview.has-photo img");
  const previewSrc = await page.locator(".my-avatar-preview img").getAttribute("src");
  assert.ok(previewSrc.startsWith("data:image/"), previewSrc.slice(0, 32));
  await page.waitForFunction(() => window.__sharkyCalls.some(c => c.cmd === "update_app_settings" && typeof c.args?.userAvatarDataUrl === "string" && c.args.userAvatarDataUrl.startsWith("data:image/")));
  const saved = await page.evaluate(() => window.__sharkyCalls.filter(c => c.cmd === "update_app_settings").pop());
  assert.equal(saved.args.userAvatarDataUrl, previewSrc);
  assert.equal(saved.args.clearUserAvatar, false);
  assert.ok(saved.args.userAvatarDataUrl.length < 60000, "avatar payload " + saved.args.userAvatarDataUrl.length);
  await backToGroup();
  const mine = page.locator(".group-msg.user .chat-user-avatar.has-photo img");
  assert.equal(await mine.count(), 1);
  assert.equal(await mine.first().getAttribute("src"), previewSrc);
  assert.equal(await page.locator(".group-msg.user .chat-user-avatar svg").count(), 0);
  await shot(page, "mobile-group-avatar");
  await page.locator("#mobile-group-back-btn").click();
  await page.waitForSelector('[data-mobile-tab="me"]');
  await openAppearance();
  await page.locator("#modal-clear-avatar-btn").click();
  await page.waitForFunction(() => window.__sharkyCalls.filter(c => c.cmd === "update_app_settings").some(c => c.args?.clearUserAvatar === true));
  await page.waitForFunction(() => !document.querySelector(".my-avatar-preview.has-photo"));
  await backToGroup();
  assert.equal(await page.locator(".chat-user-avatar.has-photo").count(), 0);
  assert.equal(await page.locator(".group-msg.user .chat-user-avatar svg").count(), 1);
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
  assert.deepEqual(await mobile.evaluate(() => window.__sharkyCalls.find(c => c.cmd === "trigger_quota_sync" && c.args?.account?.uuid === "sample-1").args),
    { account: { providerId: "muse", uuid: "sample-1" }, automatic: true });
  const f = mobile.locator('[data-switch-uuid="sample-5"]');
  await f.scrollIntoViewIfNeeded();
  assert.equal(await f.locator(".tz-pill").innerText(), "Denver");
  assert.equal(await f.locator(".route-source").count(),0);
  assert.match(await mobile.locator(".contact-notes").innerText(),/未绑节点/);
  assert.equal(await mobile.locator(".qq-section .tz-pill").filter({hasText:"Shanghai"}).count(), 0);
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
  await mobile.locator(".tide-device").click();
  assert.ok(await mobile.locator("#link-sheet[open]").isVisible());
  await mobile.locator("#link-sheet form button").click();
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
  await checkUserAvatar(group);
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
