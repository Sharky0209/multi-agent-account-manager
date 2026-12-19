// Actual Chromium + synthetic, intercepted official DOM. No real endpoint.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const js=await readFile("src-tauri/src/session_manager/muse_sidebar.js","utf8");
const browser=await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
const done=[];
const markup='<button id="toggle" aria-controls="official" aria-label="Open sidebar" aria-expanded="false">Chat sidebar</button>'+
  '<aside id="official" hidden style="position:fixed;left:0;top:55px;width:290px;bottom:0;">'+
  '<a id="thread" href="/thread/fixture-2" style="display:block;padding:8px">Test thread</a></aside>';
async function fixture(delay=0, {mounted=true,origin="https://muse.ai",afterClick=true}={}) {
  const p=await browser.newPage({viewport:{width:393,height:852}});
  await p.route("**/*", r => r.request().isNavigationRequest()
    ? r.fulfill({contentType:"text/html",body:"<!doctype html>"+markup}) : r.abort());
  await p.goto(origin+"/thread/fixture-1");
  await p.addScriptTag({content:js});
  await p.evaluate(({delay,mounted,afterClick})=>{
    const toggle=document.querySelector("#toggle");
    const panel=document.querySelector("#official");
    if (!mounted) panel.remove();
    window.clicks=0;
    toggle.addEventListener("click",()=>{
      window.clicks++;
      if(!afterClick) return;
      if (toggle.getAttribute("aria-expanded") === "true") throw Error("Repeated open must not turn into a close");
      setTimeout(()=>{
        if (!panel.isConnected) document.body.append(panel);
        panel.hidden=false;
        toggle.setAttribute("aria-expanded","true");
      },delay);
    });
  },{delay,mounted,afterClick});
  return p;
}
const run=(p,a,f=0)=>p.evaluate(([a,f])=>window.__sharkySidebar?.(a,f,window.__sharkySidebarDocumentNonce)??null,[a,f]);
const clicks=p=>p.evaluate(()=>window.clicks);
const style=p=>p.locator("#official").evaluate(el=>[el.hidden,el.style.transform,el.style.transition,el.style.pointerEvents]);
const waitVisible = p => p.waitForFunction(() => window.__sharkySidebar("visible",0,window.__sharkySidebarDocumentNonce) === 1);
const pause=(p,ms)=>p.waitForTimeout(ms);

try {
  // Same formerly-red condition: slow official expand; a cancelled user
  // gesture must be inert even after that delay, and the next swipe must work.
  let p=await fixture(160);
  assert.equal(await run(p,"start"),1);
  assert.equal(await run(p,"move",.48),1);
  assert.equal(await clicks(p),0);
  await run(p,"cancel");
  await pause(p,220);
  assert.deepEqual([await run(p,"visible"),await clicks(p)], [0,0]);
  assert.deepEqual(await style(p),[true,"","",""]);
  await run(p,"start");
  await run(p,"move",.7);
  assert.equal(await run(p,"finish",1),2);
  assert.equal(await run(p,"visible"),0);
  await waitVisible(p);
  assert.equal(await clicks(p),1);
  done.push("pre-hydration cancel never clicks; next gesture opens once");
  await p.close();

  p=await fixture();
  assert.equal(await run(p,"request"),2);
  await waitVisible(p);
  await run(p,"start");
  await run(p,"move",.5);
  await run(p,"cancel");
  assert.deepEqual([await run(p,"open"),await run(p,"visible"),await clicks(p)],[1,1,1]);
  assert.deepEqual(await style(p),[false,"","",""]);
  done.push("cancel never changes a previously opened official panel");
  await p.close();

  p=await fixture(100,{mounted:false});
  assert.equal(await run(p,"start"),0);
  assert.equal(await run(p,"move",.5),0);
  assert.equal(await clicks(p),0);
  assert.equal(await run(p,"finish",1),2);
  assert.equal(await run(p,"open"),2);
  await waitVisible(p);
  assert.equal(await clicks(p),1);
  await p.locator("#thread").evaluate(el=>el.addEventListener("click", e=>{
    e.preventDefault(); history.pushState(null,"",el.href);
  }));
  await p.locator("#thread").click();
  assert.equal(new URL(p.url()).pathname,"/thread/fixture-2");
  done.push("unmounted panel never previews or fabricates history; commit once; exact row route");
  await p.close();

  p=await fixture();
  await run(p,"start");
  await run(p,"move",.45);
  await p.evaluate(()=>history.pushState(null,"","/thread/changed"));
  await pause(p,150);
  assert.deepEqual(await style(p),[true,"","",""]);
  assert.deepEqual([await run(p,"finish",1),await clicks(p)],[-1,0]);
  done.push("route departure restores the preview and cannot commit the old gesture");
  await p.close();

  p=await fixture(120);
  assert.equal(await run(p,"request"),2);
  await p.evaluate(()=>history.pushState(null,"","/thread/changed"));
  await pause(p,190);
  assert.deepEqual([await run(p,"visible"),await run(p,"open"),await clicks(p)],[-1,-1,1]);
  // Any delayed state is the old committed operation; do not guess that it
  // belongs to the new native scope or toggle an already-opened official UI.
  await p.evaluate(()=>{
    document.querySelector("#official").hidden=true;
    document.querySelector("#toggle").setAttribute("aria-expanded","false");
  });
  assert.equal(await run(p,"request"),2);
  await waitVisible(p);
  assert.equal(await clicks(p),2);
  done.push("committed result is scoped to original route; new request works");
  await p.close();

  p=await fixture(0,{afterClick:false});
  await run(p,"start");
  await run(p,"move",.45);
  await pause(p,2230);
  assert.deepEqual(await style(p),[true,"","",""]);
  assert.deepEqual([await run(p,"finish",1),await clicks(p)],[-1,0]);
  await run(p,"request");
  assert.equal(await run(p,"open"),2);
  assert.equal(await clicks(p),1);
  await pause(p,2420);
  assert.deepEqual([await run(p,"visible"),await run(p,"open"),await clicks(p)],[0,2,1]);
  await pause(p,2500); // > 4700ms from the original click, not from a retry
  assert.deepEqual([await run(p,"visible"),await run(p,"open"),await clicks(p)],[-1,-1,1]);
  assert.equal(await run(p,"request"),2);
  assert.equal(await clicks(p),2);
  done.push("preview timeout removes all inline overrides; old request cannot retry; new request can");
  await p.close();

  p=await fixture();
  await run(p,"start");
  await run(p,"move",.45);
  await p.locator("#official").evaluate(el=>el.style.pointerEvents = "auto");
  await run(p,"cancel");
  assert.deepEqual(await style(p),[true,"","","auto"]);
  assert.equal(await clicks(p),0);
  done.push("preview cleanup does not overwrite a provider style written independently");
  await p.close();

  p=await fixture(0,{origin:"https://not-muse.invalid"});
  assert.equal(await run(p,"request"),null);
  done.push("off-origin control and sidebar are never accepted");
  await p.close();
  console.log(JSON.stringify({browser:browser.version(),passed:done.length,results:done,
    realRequests:0,realAccounts:0,realSends:0},null,2));
} finally {await browser.close();}
