// Headless Chromium only. Requests are fulfilled with synthetic official-origin DOM.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {chromium} from "playwright-core";

const source=await readFile("src-tauri/src/session_manager/muse_sidebar.js","utf8");
const prior=process.env.SHARKY_R4_BASE_JS ? await readFile(process.env.SHARKY_R4_BASE_JS,"utf8") : null;
const browser=await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true,
  args:["--disable-background-networking","--disable-dev-shm-usage"]});
const url="https://muse.ai/thread/reload-fixture";
const markup='<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<button id="toggle" aria-label="Open sidebar" aria-controls="official" aria-expanded="false">Menu</button>'+
  '<aside id="official" data-testid="conversation-sidebar" style="display:none;position:fixed;top:48px;bottom:0;width:286px">'+
  '<a href="/thread/another-fixture" style="display:block;height:60px">Synthetic conversation</a></aside>';
const fixture=()=>document.addEventListener("click",e=>{
  if(e.target.id!=="toggle")return;
  window.count=(window.count??0)+1;
  document.getElementById("toggle").setAttribute("aria-expanded","true");
  document.getElementById("official").style.display="block";
});
const canary = [];
try {
  for(const [name,viewport] of Object.entries({ios:{width:393,height:852},android:{width:412,height:915}})){
    for(const [mode,js] of [["R4",prior],["R4.1",source]]){
      if(!js)continue;
      const context=await browser.newContext({viewport,isMobile:true,hasTouch:true,serviceWorkers:"block"});
      await context.addInitScript({content:js});
      await context.addInitScript(fixture);
      const page=await context.newPage();
      try {
        await page.route("**/*",r=>r.request().isNavigationRequest()
          ?r.fulfill({contentType:"text/html",body:markup}):r.abort());
        await page.goto(url);
        const nonce=()=>page.evaluate(()=>window.__sharkySidebarDocumentNonce??null);
        const execute=(action,progress,token)=>page.evaluate(([a,p,t])=>window.__sharkySidebar(a,p,t),[action,progress,token]);
        const count=()=>page.evaluate(()=>window.count??0);
        const issued=await nonce();
        // Represent one evaluation already handed to the native queue: it
        // carries the values captured in the source document, not live values.
        const queued=(a,p=0)=>()=>execute(a,p,issued);
        const oldOpen=queued("open"),oldCancel=queued("cancel");
        await page.reload();
        assert.equal(page.url(),url);
        const current=await nonce();
        if (mode==="R4"){
          assert.equal(await oldOpen(),2);
          assert.equal(await count(),1);
          canary.push({name,mode,sameURL:true,staleOpen:2,staleClicks:1});
          continue;
        }
        assert.match(issued,/^[0-9a-f]{32}$/);
        assert.match(current,/^[0-9a-f]{32}$/);
        assert.notEqual(issued,current);
        const stale={};
        for(const action of ["request","open","finish","visible","start","move","cancel"]){
          stale[action]=await queued(action,.52)();
          assert.equal(stale[action],-4);
        }
        assert.equal(await count(),0);
        assert.equal(await execute("request",0,null),-4);
        assert.equal(await execute("start",.2,current),1);
        assert.equal(await execute("move",.6,current),1);
        assert.equal(await oldCancel(),-4);
        assert.equal(await count(),0);
        assert.equal(await execute("finish",1,current),2);
        assert.equal(await execute("visible",0,current),1);
        assert.equal(await execute("request",0,current),1);
        assert.equal(await count(),1);
        const redacted=await page.evaluate(()=>window.__sharkySidebarReport());
        assert.equal(redacted.includes(current),false);
        assert.equal(redacted.includes(issued),false);
        // Exercise our pagehide/pageshow handlers, without claiming WebKit
        // or Chromium BFCache native restoration timing from this simulation.
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pagehide",{persisted:true})));
        assert.equal(await execute("open",0,current),-4);
        await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent("pageshow",{persisted:true})));
        const resumed=await nonce();
        assert.match(resumed,/^[0-9a-f]{32}$/);
        assert.notEqual(resumed,current);
        assert.equal(await execute("open",0,current),-4);
        assert.equal(await execute("visible",0,resumed),1);
        assert.equal(await count(),1);
        canary.push({name,mode,sameURL:true,nonceRotated:true,stale,staleClicks:0,currentClicks:1,bfcacheHandlerSimulation:true});
      } finally {await context.close();}
    }
  }
  console.log(JSON.stringify({status:"pass",chromium:browser.version(),synthetic:true,nativeQueueTimingProved:false,realMuseNetwork:0,cases:canary},null,2));
} finally {await browser.close();}
