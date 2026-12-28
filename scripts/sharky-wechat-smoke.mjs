// Offline manager UI. No OS input, network provider, real WeChat or production state.
import { chromium } from "playwright-core";
import { preview } from "vite";
import assert from "node:assert/strict";
import { fixture } from "./sharky-fixture.mjs";
import { readFile } from "node:fs/promises";
import path from "node:path";
const version=JSON.parse(await readFile("package.json","utf8")).version;
const browser=await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
const server=await preview({preview:{host:"127.0.0.1",port:0},logLevel:"error"});
const base=server.resolvedUrls.local[0],errors=[];
function setup(){
 const ipc=window.__TAURI_INTERNALS__,stub=ipc.invoke;
 const picture="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
 const options=[{key:"A",bubbles:["下午先看方案","再一起过一下细节"]},{key:"B",bubbles:["我想听听你的取舍"]},{key:"C",bubbles:["好呀，先挑重点"],sticker:{id:"safe",preview:picture}}];
 const accounts=["primary","secondary"].map((accountRole,i)=>({accountRole,nameComplete:true,displayName:["小舟","青岸"][i],avatar:picture}));
 const items=accounts.map(({accountRole},i)=>({accountRole,rowKey:accountRole+":P2",itemVersion:"rev-"+i,displayName:"小河",avatar:i?"https://invalid.example/":picture,
   topic:i?"出发清单":"交流方案",state:"open",priority:{label:"重要",code:1},messagesComplete:true,bindingComplete:true,waitingSinceMs:Date.now()-10000,
   messages:[{text:i?"另一份清单":"第一版完成了\n一起过一下吗",direction:"in",kind:"text",atMs:Date.now()-5000000},
             {text:"语音转写内容",kind:"voice",direction:"in",atMs:Date.now()-60000,gapBefore:true},
             {text:"现场图片",kind:"image",direction:"in",preview:picture,atMs:Date.now()}],
   contextComplete:true,context:Array.from({length:12},(_,j)=>({text:(i?"路线":"上次的方案")+j,kind:"text",direction:j%2?"out":"in",atMs:Date.now()-6000000+j*30000})),
   promotion:i===1,optionsVersion:i?null:"V1",options:i?[]:options,suggestionSource:i?"none":"rules",profile:{style:"自然",intimacy:"朋友",memory:["讨论路线"],evidence:["多轮交流"],version:1,stickerFrequency:"less"}}));
 items.push({...items[0],rowKey:"primary:P3",displayName:"小海",topic:"已推迟的计划",state:"deferred",wakeAtMs:Date.now()+3600000});
 let local={},cached;
 window.calls=[];
 window.mode="online";
 window.s={items,accounts,contract:"wechat-todo/v3",sourceAtMs:Date.now(),expiresAtMs:Date.now()+4500000,
   counts:{total:3,by_role:{primary:2,secondary:1}},completeness:"complete",countsComplete:true,isCurrent:true,
   enabledActions:["ignore","defer","resume","profile","regenerate","send"]};
 window.SpeechRecognition=class{processLocally=false;start(){setTimeout(()=>{this.onresult({results:[[{transcript:"本机听写"}]]});this.onend()},10)}abort(){}};
 ipc.invoke=async(cmd,args={})=>{
  const {action,payload}=args;
  if(cmd==="wechat_todo_local"){
   if(action==="read")return structuredClone({local,snapshot:cached,source:"desk"});
   if(action==="cache"){cached=structuredClone(payload);return structuredClone(cached)}
   if(action==="save"){local=structuredClone(payload);return true}
  }
  if(cmd==="desk_request"&&action?.startsWith("wechat-")){
   if(window.mode==="offline")throw Error("offline");
   if(action==="wechat-snapshot")return structuredClone(window.s);
   if(action==="wechat-receipt"){
    if(window.mode==="slow") {
      window.queries.push(payload.operationId);
      return structuredClone(window.result);
    }
    return {...window.calls.at(-1),status:"verified"};
   }
   if(action!=="wechat-command")throw Error("unexpected");
   window.calls.push(structuredClone(payload));
   if(window.mode==="timeout")throw Error("timeout");
   const r=items.find(i=>i.rowKey===payload.rowKey);
   if(window.mode==="mismatch")return {...payload,status:"verified",itemVersion:"wrong"};
   if(payload.action==="regenerate"){
    r.options=options.map(o=>({...o,bubbles:["新版"+o.key]}));r.optionsVersion="V2";
    r.suggestionSource=window.mode==="slow"?"api":"dot";
    window.result=structuredClone({...payload,options:r.options,optionsVersion:"V2",suggestionSource:r.suggestionSource,status:"verified"});
    if(window.mode==="slow")throw Error("timeout");
    return window.result;
   }
   if(payload.action==="profile"){r.profile={...r.profile,version:2,style:payload.style};return {...payload,status:"verified",profile:r.profile}}
   if(payload.action==="resume")Object.assign(r,{state:"open",itemVersion:"next"});
   else if(payload.action==="defer")Object.assign(r,{state:"deferred",itemVersion:"deferred"});
   else {items.splice(items.indexOf(r),1);window.s.counts.total--;window.s.counts.by_role[r.accountRole]--}
   window.s.sourceAtMs=Date.now();
   return {...payload,status:"verified"};
  }
  return stub(cmd,args);
 };
}
async function gestures(p,d,summary,tap,ctl,width){
 const cdp=await p.context().newCDPSession(p);
 async function drag(target,dx,dy=0,cancel=false){
  const box=await target.first().boundingBox();
  const x=box.x+Math.min(box.width*.25,50), y=box.y+box.height*.5;
  const send=(type,t)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:t==null?[]:[{x:x+t*dx,y:y+t*dy,id:1}]});
  await send("touchStart",0);
  for(const sample of [.19,.33,.72,1])await send("touchMove",sample);
  await send(cancel?"touchCancel":"touchEnd");
  await d.evaluateAll(nodes=>Promise.all(nodes.flatMap(n=>n.getAnimations().map(a=>a.finished.catch(()=>{})))));
 }
 const right=width*.45;
 await drag(ctl("item"),right,8,true);
 await drag(ctl("item"),34);
 assert.equal(await ctl("item").count(),2);
 await tap("item");
 const chat=d.locator(".wx-messages");
 assert.equal(await d.locator(".wx-out").count(),6);
 assert.match(await d.innerText(),/前文 12 条/);
 assert.match(await ctl("settings").innerText(),/本地规则/);
 assert.match(await ctl("model").innerText(),/用模型生成/);
 assert.ok(await chat.evaluate(el=>el.scrollTop>0));
 await drag(chat,3,72);
 await chat.waitFor();
 await chat.evaluate(el=>el.scrollTop=0);
 await tap("profile");
 await drag(d.locator(".wx-form h3"),right,6);
 await chat.waitFor();
 assert.equal(await chat.evaluate(el=>el.scrollTop),0);
 await drag(chat,right,12);
 await d.locator(".wx-items").waitFor();
 await tap("log");await tap("back");await d.locator(".wx-items").waitFor();
 await drag(ctl("item"),right,12);
 await d.waitFor({state:"detached"});
 assert.equal(await p.evaluate(()=>window.calls.length),0);
 await summary.locator(".wx-account").first().tap();
}
async function test(width,platform){
 const p=await browser.newPage({viewport:{width,height:width===320?668:844},hasTouch:true,isMobile:true,locale:"zh-CN",deviceScaleFactor:1,serviceWorkers:"block"});
 p.setDefaultTimeout(4500);
 p.on("pageerror",e=>{errors.push(e.message);console.log(e.message)});
 await p.route("**/*",r=>r.request().url().startsWith(base)?r.continue():r.abort());
 await p.addInitScript(fixture,{platform,version,group:false,review:true});
 await p.addInitScript(setup);
 await p.goto(base);
 const d=p.locator("dialog.wx-todo"),summary=p.locator(".wechat-todo-section");
 const ctl=k=>d.locator('[data-todo="'+k+'"]'), tap=async k=>ctl(k).first().tap();
 const shot=async name=>{if(process.env.SHARKY_SHOTS)await p.screenshot({path:path.join(process.env.SHARKY_SHOTS,name+"-"+width+".png"),animations:"disabled"})};
 await p.locator('[data-mobile-tab="work"]').tap();
 await summary.locator(".wx-account").first().waitFor();
 await p.evaluate(()=>document.fonts.ready);
 await p.waitForTimeout(300);
 assert.equal(await summary.locator(".wx-account").count(),2);
 assert.equal(await summary.locator(".wx-account img").count(),2);
 assert.ok(await summary.locator(".wx-account img").evaluateAll(imgs=>imgs.every(img=>img.complete&&img.naturalWidth)));
 await summary.locator('[data-todo="settings"]').waitFor();
 assert.doesNotMatch(await summary.innerText(),/小河|主号|副号|primary|secondary|第一版/);
 await shot("work");
 await summary.locator(".wx-account").first().tap();
 assert.equal(await d.locator(".wx-open img").count(),2);
 await shot("list");
 await gestures(p,d,summary,tap,ctl,width);
 await tap("item");
 assert.equal(await d.locator(".wx-title img").count(),1);
 await shot("detail");
 assert.match(await d.innerText(),/语音转写内容/);
 assert.doesNotMatch(await d.innerText(),/另一份/);
 assert.equal(await d.locator(".wx-gap").count(),1);
 assert.equal(await d.locator(".wx-msg img").count(),1);
 const metrics=await d.evaluate(el=>{
   const box=q=>el.querySelector(q).getBoundingClientRect();
   const btn=el.querySelector("footer button:last-child"), r=btn.getBoundingClientRect();
   return {hit:btn.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),height:r.height,width:el.scrollWidth,
     visible:box(".wx-messages").height,gap:box(".wx-replies").top-box(".wx-messages").bottom};
 });
 assert.ok(metrics.hit&&metrics.height>=44&&metrics.width<=width&&metrics.visible>=100&&metrics.gap>=-0.5,JSON.stringify(metrics));
 await tap("zoom");await tap("cancel");
 await tap("custom");await tap("voice");await p.waitForFunction(()=>document.querySelector('[data-field=reply]')?.value==="本机听写");
 await d.locator("textarea").fill("私人草稿\n第二句");
 await tap("back");await ctl("account").last().tap();await tap("item");
 assert.equal(await d.locator(".wx-title img").count(),0);
 assert.doesNotMatch(await d.innerText(),/私人草稿|第一版|上次的方案|暂无可用推荐/);
 assert.match(await d.innerText(),/疑似活动推广/);
 assert.equal(await ctl("choose").count(),0);
 assert.match(await ctl("model").innerText(),/生成建议/);
 if(width===320){
   await p.evaluate(()=>{window.mode="slow";window.queries=[]});
   await tap("model");
   await d.getByText("新版A",{exact:true}).waitFor({timeout:7000});
   assert.match(await ctl("settings").innerText(),/API/);
   const check=await p.evaluate(()=>({calls:window.calls,queries:window.queries}));
   assert.equal(check.calls.length,1);assert.equal(check.calls[0].action,"regenerate");
   assert.deepEqual(check.queries,[check.calls[0].operationId]);
   await p.evaluate(()=>{window.mode="online";window.calls=[]});
 }
 await tap("custom");assert.equal(await d.locator("textarea").inputValue(),"");
 await tap("back");await ctl("account").first().tap();await tap("item");
 assert.equal(await d.locator("textarea").inputValue(),"私人草稿\n第二句");
 await tap("send");assert.match(await d.innerText(),/小舟/);assert.match(await d.innerText(),/小河/);
 await tap("cancel");assert.equal(await p.evaluate(()=>window.calls.length),0);
 await tap("again");await tap("direction");await ctl("direction").nth(3).tap();await tap("voice");
 await p.waitForFunction(()=>document.querySelector('[data-field=instruction]')?.value==="本机听写");
 await tap("generate");await d.getByText("新版A",{exact:true}).waitFor();
 assert.match(await ctl("settings").innerText(),/Dot/);
 assert.equal((await p.evaluate(()=>window.calls[0].directions)).length,2);
 await tap("previous");await tap("choose");assert.ok(await ctl("send").isDisabled());
 await tap("edit");assert.match(await d.locator("textarea").inputValue(),/下午先看方案/);
 await tap("profile");await d.locator("[data-field=style]").fill("轻松");await tap("save-profile");
 await d.getByText("档案已保存").waitFor();
 await tap("follow");await tap("follow-save");await tap("log");assert.match(await d.innerText(),/交流方案/);
 await tap("back");await tap("defer");await tap("delay");await tap("cancel");
 await tap("ignore");await tap("cancel");assert.equal(await p.evaluate(()=>window.calls.length),2);
 await tap("fold");await tap("next");await ctl("choose").nth(2).tap();await tap("send");
 await p.evaluate(()=>{window.mode="timeout"});await tap("confirm");
 await d.getByText(/结果未知/).first().waitFor();
 assert.ok(await ctl("send").isDisabled());await tap("log");await tap("lookup");
 const calls=await p.evaluate(()=>window.calls);
 assert.equal(calls.length,3);assert.equal(calls[2].action,"send");assert.equal(calls[2].choice,"C");
 assert.equal(calls[2].stickerId,"safe");assert.deepEqual(calls[2].bubbles,["新版C"]);assert.equal(calls[2].optionsVersion,"V2");
 await tap("close");await d.waitFor({state:"detached"});
 await p.evaluate(()=>{window.mode="offline"});await summary.locator("[data-todo=refresh]").tap();
 await summary.getByText(/离线缓存/).first().waitFor();
 await p.evaluate(()=>{window.mode="online";Object.assign(window.s,{completeness:"read_failed",counts:null,items:[],sourceAtMs:Date.now()})});
 await summary.locator("[data-todo=refresh]").tap();
 await summary.getByText(/读取失败/).waitFor();
 assert.doesNotMatch(await summary.innerText(),/处理完毕|0 条|全部完成/);
 await p.close();
 console.log(JSON.stringify({platform,width,metrics,commands:calls.map(c=>c.action),realSends:0}));
}
try{await test(320,"ios");await test(390,"ios");await test(390,"android");assert.deepEqual(errors,[])}
finally{await browser.close();await server.close()}
