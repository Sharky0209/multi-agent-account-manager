// Built-manager touch regression, no live accounts or external transport.
import { chromium } from "playwright-core";
import { preview } from "vite";
import assert from "node:assert/strict";
import { fixture } from "./sharky-fixture.mjs";
import { readFile } from "node:fs/promises";
const version=JSON.parse(await readFile("package.json","utf8")).version;
const browser=await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
const server=await preview({preview:{host:"127.0.0.1",port:0},logLevel:"error"});
const base=server.resolvedUrls.local[0];
try {
  for(const platform of ["ios","android"]){
    const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block"});
    p.setDefaultTimeout(6500);
    await p.route("**/*",r=>r.request().url().startsWith(base)?r.continue():r.abort());
    await p.addInitScript(fixture,{platform,version,group:false});
    await p.addInitScript(()=>{
      const api=window.__TAURI_INTERNALS__,stub=api.invoke;
      api.invoke=async(cmd,args)=>{
        if(cmd==="wechat_todo_local"&&args.action==="activity")return {authorized:true,enabled:true};
        if(cmd==="wechat_todo_local"&&args.action==="brain-status")return {available:true,name:"Demo",provider:"muse",
          targets:[{id:"muse:sample-0",provider:"muse",name:"Demo"}]};
        if(cmd==="desk_request"&&args.action==="wechat-auto")return {ok:true,enabled:false,epoch:3,listener:true,overrideCount:2};
        if(cmd==="desk_request"&&args.action==="wechat-auto-set")throw Error("unexpected auto switch");
        const s=await stub(cmd,args);
        if(s?.cueDirectChats?.length){
          const row=s.cueDirectChats[0];
          row.archivedTopics=[{id:"archive-1",title:"本账号的存档",messages:[],updatedAtMs:Date.now()}];
        }
        return s;
      };
    });
    await p.goto(base);
    await p.locator('[data-mobile-tab="me"]').first().tap();
    await p.locator('#open-wechat-settings').tap();
    const settings=p.locator("dialog.wx-reply-settings");
    await settings.locator("[data-model]").filter({hasText:"Demo"}).waitFor();
    await settings.locator("[data-toggle]").tap();
    await settings.locator("[data-cancel]").tap();
    await settings.locator("[data-route]").selectOption("brain");
    await settings.locator("[data-save]").tap();
    assert.equal(await p.evaluate(()=>localStorage.getItem("sharky.wechat.route")),"brain");
    await p.locator('[data-mobile-tab="messages"]').first().tap();
    await p.locator('[data-switch-uuid="sample-0"]').first().tap();
    const area=p.locator("[data-muse-side] .group-messages");
    await area.waitFor();await p.evaluate(()=>document.fonts.ready);
    const cdp=await p.context().newCDPSession(p);
    const topics=p.locator(".direct-topics-popover");
    async function swipe(dx,dy,abort=false,origin=area) {
      const box=await origin.boundingBox();
      const x=box.x+box.width*.4,y=box.y+box.height*.53;
      const fire=(type,t)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:t===undefined?[]:[{x:x+t*dx,y:y+t*dy}]});
      await fire("touchStart",0);
      for(const t of [.25,.5,.75,1])await fire("touchMove",t);
      await fire(abort?"touchCancel":"touchEnd");
    }
    await swipe(12,-105);await swipe(-82,12);await swipe(94,5,true);await swipe(24,3);
    assert.equal(await topics.count(),0);
    await swipe(120,102);await topics.waitFor();
    assert.match(await topics.innerText(),/本账号的存档/);
    const archive=topics.locator(".direct-topic-pick");
    await swipe(-9,72,false,archive);await swipe(-88,10,true,archive);
    assert.equal(await topics.count(),1);
    await swipe(-84,58,false,archive);
    await topics.waitFor({state:"detached"});
    await swipe(100,8);await topics.waitFor();
    await swipe(-96,37);
    await topics.waitFor({state:"detached"});
    for(const [selector,dx,dy] of [
      [".cue-direct-name",-67,51],[".direct-topics-head",-86,-23],
      [".direct-topic-item.active",-94,56],["[data-delete-topic-id]",-80,-38],
      ["#cue-direct-new-topic-btn",-85,37],["#direct-template-btn",-42,-19],
    ]){
      await swipe(100,8);await topics.waitFor();
      await swipe(dx,dy,false,p.locator("[data-muse-side] "+selector).first());
      await topics.waitFor({state:"detached",timeout:1100}).catch(()=>assert.fail("Cannot close from "+selector));
    }
    await swipe(100,8);await topics.waitFor();
    await p.locator("#direct-topics-close-btn").tap();
    await topics.waitFor({state:"detached"});
    await swipe(94,-55);await topics.waitFor();
    assert.equal(await p.locator("[data-muse-side]").getAttribute("data-cue-uuid"),"sample-0");
    assert.equal(await p.evaluate(()=>window.__sharkyCalls.filter(x=>/send|switch_direct_topic|delete_direct_chat_topic|reset_direct_chat/.test(x.cmd)).length),0);
    console.log(platform,"preferences, Muse open, full-screen close, header, archive, controls and chat, reopen, vertical/short/cancel passed");
    await p.close();
  }
}finally{await browser.close();server.httpServer.close()}
