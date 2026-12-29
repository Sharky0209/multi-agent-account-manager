// No logged-in profiles. Exercise the exact probe installed by the iOS plugin.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { chromium } from "playwright-core";
import { preview } from "vite";
import { fixture } from "./sharky-fixture.mjs";

const controller = readFileSync("src-tauri/plugins/account-session/ios/Sources/AccountWebViewController.swift","utf8");
const probe = controller.split('private static let identityProbeJs = #"""')[1].split('"""#')[0];
const old = { planLabel: "测试", planValue: "剩余 70%", planUsedPercent: 30 };
const sandbox = {
  location: { hostname: "muse.ai", pathname: "/" },
  window: { __maamAuthCheck: { status: "ok" } },
  document: { readyState: "complete", body: { innerText: "" }, querySelectorAll: () => [] },
  sessionStorage: { getItem: () => null }, localStorage: { getItem: () => JSON.stringify(old) },
};
const read = () => JSON.parse(runInNewContext(probe,sandbox));
assert.equal(read().auth, true);
assert.equal(read().quotaDetail, null);
sandbox.window.__maamQuotaDetail = { ...old, planValue: "剩余 10%", planUsedPercent: 90 };
sandbox.window.__maamQuota = { text: "剩余 10%", pct: 10 };
assert.equal(read().quotaPct, 10);
assert.equal(read().quotaPct, null);
assert.equal(read().quotaDetail, null);
sandbox.location.hostname = "app.hark.com";
assert.equal(read().quotaPct, 70);

const version = JSON.parse(readFileSync("package.json","utf8")).version;
const server = await preview({build:{outDir:process.env.SHARKY_DIST || "dist"},preview:{host:"127.0.0.1",port:0},logLevel:"error"});
const base = server.resolvedUrls.local[0];
const browser = await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
try {
  const page=await browser.newPage({viewport:{width:390,height:844},locale:"zh-CN",isMobile:true,hasTouch:true});
  page.setDefaultTimeout(6000);
  await page.route("**/*",r=>r.request().url().startsWith(base)?r.continue():r.abort());
  await page.addInitScript(fixture,{platform:"ios",version,group:false});
  await page.addInitScript(()=>{
    const api=window.__TAURI_INTERNALS__, original=api.invoke;
    api.invoke=async (cmd,args)=>{
      const s=await original(cmd,args);
      if (s?.accounts?.length) {
        const [side,web,waiting,plain]=s.accounts;
        for (const a of [web,waiting,plain]) {
          a.quotaText=null;a.quotaPercent=null;a.quotaDetail=null;
        }
        s.refreshingAccounts=[{providerId:waiting.providerId,uuid:waiting.uuid}];
        s.quotaErrors=[{providerId:web.providerId,uuid:web.uuid,message:"请求超时"}];
      }
      return s;
    };
  });
  await page.goto(base);
  const row=i=>page.locator('[data-switch-uuid="sample-'+i+'"]').first();
  await row(3).waitFor();
  assert.match(await row(1).innerText(),/额度未更新/);
  assert.match(await row(2).innerText(),/额度刷新中/);
  assert.match(await row(3).innerText(),/正在自动同步额度/);
  for(const i of [3,0])await row(i).tap();
  await page.locator("[data-muse-side]").waitFor();
  const calls=await page.evaluate(()=>window.__sharkyCalls.filter(c=>["switch_account","trigger_quota_sync"].includes(c.cmd)));
  assert.deepEqual(calls.filter(c=>c.cmd==="switch_account").map(c=>c.args.uuid),["sample-3","sample-0"]);
  assert.equal(calls.some(c=>c.cmd==="trigger_quota_sync"&&c.args?.account),true);
  const quotaStarts=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("sharky:quota:started:muse:")&&localStorage.getItem(k)));
  assert.ok(quotaStarts.length>=1);
  console.log("iOS Muse quota: stale cache blocked, live reading consumed once, web/native account labels and open routing passed");
} finally {
  await browser.close();
  server.httpServer.close();
}
