// Test the built app with isolated account fixtures and real Chromium touch arbitration.
import { chromium } from "playwright-core";
import { readFile } from "node:fs/promises";
import { preview } from "vite";
import assert from "node:assert/strict";
import { fixture } from "./sharky-fixture.mjs";
const version = JSON.parse(await readFile("package.json", "utf8")).version;
const browser = await chromium.launch({ headless:true, executablePath:process.env.SHARKY_CHROMIUM });
const server = await preview({build:{outDir:process.env.SHARKY_TEST_DIR || "dist"}, preview:{host:"127.0.0.1",port:0},logLevel:"error"});
const base = server.resolvedUrls.local[0];
const errors = [];

async function open(platform,width,group,lang="zh",serial=false) {
  const p = await browser.newPage({viewport:{width,height:width===320?668:844},hasTouch:true,isMobile:true,deviceScaleFactor:1,locale:"zh-CN",serviceWorkers:"block"});
  p.setDefaultTimeout(3500);
  p.on("pageerror",e=>errors.push(e.message));
  await p.route("**/*",r=>r.request().url().startsWith(base)?r.continue():r.abort());
  await p.addInitScript(fixture,{platform,group,version,review:true});
  await p.addInitScript(({lang,serial})=>{
    if (lang==="en") localStorage.setItem("maam_language","en");
    if (!serial) return;
    const api = window.__TAURI_INTERNALS__,stub=api.invoke;
    api.invoke=async(cmd,args)=>{
      const s=await stub(cmd,args);
      if(s?.groupChats){
        const g=s.groupChats[0];
        g.workflowMode="serial";
        Object.assign(g.messages.at(-1),{
          status:"queued",content:"",error:null,stageLabel:"串行 2/2",
          task:{kind:"serial",userMsgId:"m-4",serialResumeRequired:true}
        });
      }
      return s;
    };
  },{lang,serial});
  await p.goto(base);
  await p.waitForSelector(group?".group-messages":".mobile-im-body");
  await p.evaluate(()=>document.fonts.ready);
  return p;
}

async function controls(platform,lang,width) {
  const p=await open(platform,width,true,lang);
  const summary=p.locator(".sharky-flow-options summary");
  const opened=p.locator(".sharky-flow-options[open]");
  await p.evaluate(()=>window.__testSnapshot("template"));
  await summary.tap();
  await p.locator("#group-relay-template-select").selectOption("verify");
  await p.locator('[data-workflow-mode="a2a_relay"][aria-pressed="true"]').waitFor();
  if (!await opened.count()) await summary.tap();
  await p.locator('[data-relay-hops="0"]').tap();
  await p.locator('[data-relay-hops="0"][aria-pressed="true"]').waitFor({state:"attached"});
  if (await opened.count()) await summary.tap();
  const rects=await p.locator(".workflow-mode-group [data-workflow-mode],.sharky-flow-options summary").evaluateAll(nodes=>nodes.map(n=>{
    const r=n.getBoundingClientRect();
    return [r.left,r.right,r.height,n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),n.scrollWidth<=n.clientWidth+1];
  }));
  assert.equal(rects.length,6);
  const min=platform==="ios"?44:48;
  rects.forEach(([left,right,height,hit,fit],i)=>{
    assert.ok(left>=(rects[i-1]?.[1]??0)-0.5 && right<=width && height>=min-.5 && right-left>=min-.5 && hit && fit,
      JSON.stringify({lang,width,platform,rects}));
  });
  await summary.tap();
  assert.equal(await opened.count(),1);
  await summary.tap();
  assert.equal(await opened.count(),0);
  await summary.tap();
  await p.locator(".wx-mob-group-title").tap();
  assert.equal(await opened.count(),0);
  await p.locator('[data-workflow-mode="serial"]').tap();
  await p.locator('[data-workflow-mode="serial"][aria-pressed="true"]').waitFor();
  await summary.tap();
  assert.equal(await opened.count(),1);
  await p.keyboard.press('Escape');
  assert.equal(await opened.count(),0);
  await p.close();
}

async function serialControls(){
  const p=await open("ios",390,true,"zh",true);
  await p.locator("[data-skip-serial-msg-id]").tap();
  await p.locator("[data-resume-serial-msg-id]").tap();
  const calls=await p.evaluate(()=>window.__sharkyCalls.filter(c=>["skip_group_serial_member","retry_group_message"].includes(c.cmd)));
  assert.deepEqual(calls.map(c=>[c.cmd,c.args.groupId,c.args.msgId,c.args.resumeSerial===true]),[
    ["skip_group_serial_member","coast","m-5",false],["retry_group_message","coast","m-5",true]
  ]);
  await p.close();
}

async function gestures(platform) {
  const p=await open(platform,390,false);
  const cdp=await p.context().newCDPSession(p);
  const drag=async(x,y,dx,dy=0,cancel=false)=>{
    const touch=(k,type)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:k===null?[]:[{id:1,x:x+dx*k,y:y+dy*k}]});
    await touch(0,"touchStart");
    for(const k of [.18,.4,.7,1]) await touch(k,"touchMove");
    await touch(null,cancel?"touchCancel":"touchEnd");
  };
  for(const work of [false,true]){
    if (work) {
      await p.locator('[data-mobile-tab="work"]').tap();
      await p.locator(".work-tabs").waitFor();
      await p.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect.getTiming().iterations===1).map(a=>a.finished.catch(()=>{}))));
    }
    const rail=p.locator(work?".work-tabs":".wx-chat-filter-bar.is-mobile");
    const rect=await rail.boundingBox();
    const barY=rect.y+rect.height/2, bodyY=rect.y+rect.height+110;
    const active=()=>rail.evaluate(r=>[...r.querySelectorAll("button[data-chat-filter],button[data-work-tab]")].findIndex(b=>b.matches('[aria-selected="true"],[aria-pressed="true"]')));
    assert.equal(await active(),0);
    await drag(85,barY,110);
    await drag(270,barY,-90,1,true);
    await drag(278,barY,-22);
    await drag(275,bodyY,-24,-85);
    assert.equal(await active(),0,platform+" edge / cancel");
    await drag(285,barY,-96,-84);
    assert.equal(await active(),1,platform+" diagonal rail swipe "+work);
    await drag(100,barY,96,84);
    assert.equal(await active(),0,platform+" reverse diagonal rail "+work);
    await drag(285,bodyY,-96,-84);
    assert.equal(await active(),1,platform+" diagonal list swipe "+work);
    await drag(100,bodyY,96,84);
    assert.equal(await active(),0,platform+" reverse diagonal list "+work);
    await drag(285,barY,-145);
    assert.equal(await active(),1,platform+" tab swipe "+work);
    await drag(285,bodyY,-139,-24);
    assert.equal(await active(),2,platform+" list swipe "+work);
    await drag(110,bodyY,125,3);
    assert.equal(await active(),1,platform+" reverse list "+work);
    await drag(108,barY,140);
    assert.equal(await active(),0,platform+" reverse bar "+work);
    const n=await rail.locator("button[data-chat-filter],button[data-work-tab]").count();
    for (let i=0;i<n;i++) await drag(280,barY,-150);
    assert.equal(await active(),n-1,platform+" last tab");
    assert.equal(await rail.evaluate(r=>{
      const current=r.querySelector('[aria-selected="true"],[aria-pressed="true"]').getBoundingClientRect();
      const viewport=r.getBoundingClientRect();
      return current.left>=viewport.left-.5 && current.right<=viewport.right+.5;
    }),true,platform+" selected tab visible");
  }
  assert.equal(await p.evaluate(()=>window.__sharkyCalls.filter(c=>c.cmd==="switch_account" || c.cmd.startsWith("send_")).length),0);
  await p.close();
}

try {
  for (const platform of ["ios","android"]){
    for(const lang of ["zh","en"])for(const width of [320,390]) await controls(platform,lang,width);
    console.log(platform,"six controls, touch targets and options passed");
    await gestures(platform);
    console.log(platform,"list and rail swipes passed");
  }
  await serialControls();
  assert.deepEqual(errors,[]);
  console.log("serial controls routed to mock IPC only");
} finally { await browser.close(); await server.close(); }
