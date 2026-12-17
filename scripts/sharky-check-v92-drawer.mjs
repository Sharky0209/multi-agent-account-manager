// Test the identical UI probe embedded in both native candidates.
// Routes are intercepted before navigation; no Muse servers or logins are used.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
execFileSync(process.execPath, ["scripts/sharky-sync-drawer-probe.mjs", "--check"]);
const source = readFileSync(new URL("./sharky-muse-sidebar.js", import.meta.url), "utf8");
const browser = await chromium.launch({ executablePath: process.env.SHARKY_CHROMIUM, headless: true });
const spec = { total: 0 };
const control = '<button id="open" aria-label="打开侧边栏" aria-controls="chats" aria-expanded="false">对话</button>';
const list = '<aside id="chats" hidden><nav><a href="/thread/sample">会话示例</a></nav></aside>';
const instrument = '<script>window.clicked = 0; document.querySelectorAll("button").forEach(b=>b.onclick=()=>++window.clicked);</script>';
const showCode = 'document.querySelector("#chats").hidden=false; document.querySelector("#open").setAttribute("aria-expanded","true");';
const html = (body) => '<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>' +
  'body{margin:0;padding:16px}button{height:42px;padding:0 12px} aside{width:200px;padding:12px} a{display:block;height:24px}' +
  '</style>' + body;
async function fixture(body, fn, url = "https://muse.ai/thread/t") {
  const page = await browser.newPage({ viewport: {width:393, height:852}, isMobile:true, hasTouch:true });
  let reqs = 0;
  try {
    await page.route("**/*", async route => {
      if (route.request().isNavigationRequest() && route.request().url() === url) {
        reqs++;
        await route.fulfill({contentType:"text/html; charset=utf-8",body:html(body)});
      } else await route.abort();
    });
    await page.goto(url);
    const call = (action = "open") => page.evaluate(source.replace("__SHARKY_ACTION__", JSON.stringify(action)));
    await fn(page, call);
    assert.equal(reqs, 1, "fixture navigation only");
    spec.total++;
  } finally { await page.close(); }
}
try {
  await fixture(control + list + instrument, async (p, run) => {
    assert.equal(await run("read"), "unavailable");
    assert.equal(await run(), "pending");
    assert.equal(await p.evaluate(() => clicked), 1);
    assert.equal(await run("read"), "unavailable", "click alone is not success");
    await p.evaluate(showCode);
    assert.equal(await run("read"), "visible");
    assert.equal(await run(), "visible", "a visible provider panel is never toggled shut");
    assert.equal(await p.evaluate(() => clicked), 1);
  });
  await fixture(control + list + instrument + "<script>"+showCode+"</script>", async (p, run) => {
    assert.equal(await run(), "visible", "already opened by the official gesture");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture(control + control.replace('id="open"', 'id="other"') + list + instrument, async (p, run) => {
    assert.equal(await run(), "ambiguous");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture(control + list + instrument + '<div style="position:fixed;inset:0;background:#fff"></div>', async (p, run) => {
    assert.equal(await run(), "unavailable", "no click through a visible cover");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture(control + list + instrument + '<input type="password">', async (p, run) => {
    assert.equal(await run(), "blocked");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture(control + list + instrument + '<div aria-modal="true">验证</div>', async (p, run) => {
    assert.equal(await run(), "blocked");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  for (const url of ["https://muse.ai/sign-in", "https://elsewhere.example/thread", "http://muse.ai/thread"]) {
    await fixture(control + list + instrument, async (p, run) => {
      assert.equal(await run(), "blocked");
      assert.equal(await p.evaluate(() => clicked), 0);
    }, url);
  }
  await fixture(control + list + instrument + '<script>'+showCode+
    'document.querySelector("#chats").style.transform="translateX(-205px)";</script>', async (p, run) => {
    assert.equal(await run("read"), "unavailable", "off-canvas and partly exposed panels do not count");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture(control + list + instrument + '<script>'+showCode+
    'document.querySelector("#chats").style.opacity="0";</script>', async (p, run) => {
    assert.equal(await run("read"), "unavailable");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture('<button aria-label="关闭侧边栏">关闭</button>' + instrument, async (p, run) => {
    assert.equal(await run(), "unavailable");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture('<button aria-label="New conversation">新建对话</button>' + instrument, async (p, run) => {
    assert.equal(await run(), "unavailable");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture('<form>' + control + '</form>' + list + instrument, async (p, run) => {
    assert.equal(await run(), "unavailable", "a form submit button must never be clicked");
    assert.equal(await p.evaluate(() => clicked), 0);
  });
  await fixture('<nav><a href="/ordinary">普通导航</a></nav>', async (p, run) => {
    assert.equal(await run(), "unavailable");
  });
  await fixture('<aside data-testid="conversation-sidebar"><button>示例</button></aside>', async (p, run) => {
    assert.equal(await run(), "visible", "known official panel with visible content");
  }, "https://www.muse.ai/thread/t");
  console.log(JSON.stringify({ ...spec, passed: spec.total, embeddedNativeProbeParity: true, realRequests: 0, liveAccounts: 0 }));
} finally { await browser.close(); }
