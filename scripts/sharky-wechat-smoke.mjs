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
function setup(brainTest){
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
 for(const item of items)item.contactKey="sample-"+item.rowKey;
 if(brainTest)items[0].messages=items[0].messages.filter(m=>m.kind==="text");
 let local={},cached;
 window.calls=[];
 window.snapshotCalls=[];
 window.brainCalls=[];
 window.activities=[];
 window.targets=[
   {id:"muse:muse-1",name:"Muse · Demo",provider:"muse"},
   {id:"dot:dot-1",name:"Dot · Demo",provider:"dot"},
   {id:"api:gpt-1",name:"gpt-4o",provider:"api",family:"gpt"},
   {id:"api:custom-1",name:"local-chat",provider:"api"},
   {id:"muse:muse-2",name:"Muse · Another",provider:"muse"},
 ];
 window.mode="online";
 window.s={items,accounts,contract:"wechat-todo/v3",sourceAtMs:Date.now(),expiresAtMs:Date.now()+4500000,
   counts:{total:3,by_role:{primary:2,secondary:1}},completeness:"complete",countsComplete:true,isCurrent:true,
   enabledActions:["ignore","defer","resume","profile","regenerate","send","pin","continuous","proactive"]};
 window.s.actionScope="row-v1";
 for(const item of items)item.enabledActions=[...window.s.enabledActions];
 window.SpeechRecognition=class{processLocally=false;start(){setTimeout(()=>{this.onresult({results:[[{transcript:"本机听写"}]]});this.onend()},10)}abort(){}};
 ipc.invoke=async(cmd,args={})=>{
  const {action,payload}=args;
  if(brainTest==="solo"&&cmd==="get_manager_state"){
    const state=await stub(cmd,args);
    state.settings.computerUse={...state.settings.computerUse,localBrainAgentKeys:["muse:muse-1"]};
    return state;
  }
  if(brainTest&&(cmd==="upsert_external_agent"||cmd==="update_computer_use_settings")){
    const state=await stub("get_manager_state",{});
    if(cmd==="upsert_external_agent")window.savedAgent=structuredClone(args);
    else{
      window.savedSettings=state.settings.computerUse=structuredClone(args.settings);
      const agent=window.savedAgent;
      if(agent&&agent.id===args.settings.localBrainAgentId)
        window.targets.push({id:"api:"+agent.id,name:agent.model,provider:"api"});
    }
    if(window.savedAgent)state.externalAgents.push(window.savedAgent);
    return state;
  }
  if(cmd==="wechat_todo_local"){
   if(action==="read")return structuredClone({local,snapshot:cached,source:"desk"});
   if(action==="cache"){cached=structuredClone(payload);return structuredClone(cached)}
   if(action==="save"){local=structuredClone(payload);return true}
   if(action==="activity"){
     window.activities.push(structuredClone(payload));
     return {authorized:true,enabled:payload.live};
   }
   if(action==="brain-status")return structuredClone({available:true,...window.targets[0],targets:window.targets});
   if(action==="brain"){
    window.brainCalls.push(structuredClone(payload));
    const target=window.targets.find(t=>t.id===payload.brainId);
    return {provider:window.mode==="wrong-provider"?"dot":target.provider,
     brainId:window.mode==="wrong-id"?window.targets[0].id:target.id,
     options:["答复","表态","推进"].map(action=>({action,scene:"none",bubbles:[target.name+" · "+action]}))};
   }
  }
  if(cmd==="desk_request"&&action?.startsWith("wechat-")){
   if(window.mode==="offline")throw Error("offline");
   if(action==="wechat-events")return new Promise(resolve=>{window.wakeEvent=resolve});
   if(action==="wechat-auto")return {ok:true,enabled:false,listener:false,epoch:1,overrideCount:0};
   if(action==="wechat-snapshot"){
     window.snapshotCalls.push(payload);
     if(payload?.live)window.s.sourceAtMs=Date.now();
     return structuredClone(window.s)
   }
   if(action==="wechat-receipt"){
    if(window.mode==="late-ignore"){window.queries.push(payload.operationId);return {...window.calls[0],status:"verified"}}
    if(window.mode==="late-sticker"){
      window.queries.push(payload.operationId);
      return {...window.calls.at(-1),status:"verified",reason:"delivery_verified"};
    }
    if(window.mode==="slow") {
      window.queries.push(payload.operationId);
      return structuredClone(window.result);
    }
    return {...window.calls.at(-1),status:"verified"};
   }
   if(action!=="wechat-command")throw Error("unexpected");
   window.calls.push(structuredClone(payload));
   if(window.mode==="late-sticker")return {...payload,status:"unknown",reason:"sticker_pending"};
   if(window.mode==="timeout"||window.mode==="late-ignore")throw Error("timeout");
   if(window.mode==="slow-ignore")await new Promise(resolve=>window.releaseIgnore=resolve);
   if(window.mode==="deny-ignore")throw Error("HTTP 409");
   const r=items.find(i=>i.rowKey===payload.rowKey);
   if(window.mode==="mismatch")return {...payload,status:"verified",itemVersion:"wrong"};
   if(payload.action==="pin"||payload.action==="continuous"){
    if(payload.contactKey!==r.contactKey||!payload.confirmed)throw Error("missing flag binding");
    if(window.mode==="flag-unchanged")return {...payload,status:"verified"};
    if(payload.action==="pin")r.pinned=payload.enabled;else r.continuousChat=payload.enabled;
    if(r.state==="continuous"&&!r.continuousChat){
      items.splice(items.indexOf(r),1);window.s.counts.total--;window.s.counts.by_role[r.accountRole]--;
    }

    window.s.sourceAtMs=Date.now();
    return {...payload,status:"verified"};
   }
   if(payload.action==="regenerate"){
    if(window.mode==="wrong-count")return {...payload,status:"unavailable",reason:"bubble_count_mismatch"};
    r.options=payload.brainOptions?.map(({bubbles},i)=>({key:"ABC"[i],bubbles}))??options.map(o=>({...o,bubbles:Array.from({length:payload.bubbleCount||1},(_,i)=>i?"补充"+i:"新版"+o.key)}));
    r.optionsVersion=payload.brainOptions?"brain-"+window.calls.length:r.state==="continuous"?"next-"+window.calls.length:"V2";
    r.suggestionSource=payload.brainOptions?"brain":window.mode==="slow"?"api":"dot";
    window.result=structuredClone({...payload,options:r.options,optionsVersion:r.optionsVersion,suggestionSource:r.suggestionSource,status:"verified"});
    if(window.mode==="slow")throw Error("timeout");
    return window.result;
   }
   if(payload.action==="profile"){r.profile={...r.profile,version:2,style:payload.style};return {...payload,status:"verified",profile:r.profile}}
   if(["send","proactive"].includes(payload.action)&&r.continuousChat){
     Object.assign(r,{state:"continuous",continuityOnly:true,liveOnly:false,rowKey:r.accountRole+":C4",
      itemVersion:"out-"+window.calls.length,options:[],optionsVersion:null,suggestionSource:"none",
      messages:payload.bubbles.map(text=>({text,direction:"out",kind:"text",atMs:Date.now()})),
      context:[...r.context,...r.messages].slice(-12),enabledActions:["pin","continuous","regenerate","proactive","profile"]});
   }
   else if(payload.action==="resume")Object.assign(r,{state:"open",itemVersion:"next"});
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
async function openWork(width,platform,brainTest=false){
 const p=await browser.newPage({viewport:{width,height:width===320?668:844},hasTouch:true,isMobile:true,locale:"zh-CN",deviceScaleFactor:1,serviceWorkers:"block"});
 p.setDefaultTimeout(4500);
 p.on("pageerror",e=>{errors.push(e.message);console.log(e.message)});
 await p.route("**/*",r=>r.request().url().startsWith(base)?r.continue():r.abort());
 await p.addInitScript(fixture,{platform,version,group:false,review:true});
 await p.addInitScript(setup,brainTest);
 if(brainTest)await p.addInitScript(()=>localStorage.setItem("sharky_theme_mode","light"));
 await p.goto(base);
 const d=p.locator("dialog.wx-todo"),summary=p.locator(".wechat-todo-section");
 const ctl=k=>d.locator('[data-todo="'+k+'"]'), tap=async k=>ctl(k).first().tap();
 const shot=async name=>{if(process.env.SHARKY_SHOTS)await p.screenshot({path:path.join(process.env.SHARKY_SHOTS,name+"-"+width+".png"),animations:"disabled"})};
 await p.locator('[data-mobile-tab="work"]').tap();
 if(brainTest)assert.equal(await p.evaluate(()=>document.documentElement.dataset.theme),"light");
 await summary.locator(".wx-account").first().waitFor();
 await p.evaluate(()=>document.fonts.ready);
 return {p,d,summary,ctl,tap,shot};
}
async function partialCoverage(){
 const {p,d,summary,ctl,tap}=await openWork(390,"ios","solo");
 await p.evaluate(()=>{
   const s=window.s;
   Object.assign(s,{completeness:"partial",actionScope:"row-v1",countsComplete:false,isCurrent:false});
   s.accounts[1].online=false;
   s.items[0].enabledActions=["ignore","regenerate"];
   s.items[0].options=[];s.items[0].optionsVersion=null;s.items[0].suggestionSource="none";
   s.items[0].messages=[{text:"[图片]",kind:"image",direction:"in",atMs:Date.now(),preview:s.accounts[0].avatar}];
   s.items[1].enabledActions=[];
   s.sourceAtMs=Date.now();
   if(localStorage.getItem("sharky.wechat.route"))throw Error("expected initial setup");
 });
 await summary.locator("[data-todo=refresh]").tap();
 await summary.getByText(/青岸 离线/).waitFor();
 await summary.locator(".wx-account").first().tap();
 await tap("quick");
 await ctl("copy-reply").waitFor();
 assert.equal(await ctl("choose").first().getAttribute("aria-pressed"),"true");
 assert.equal(await p.evaluate(()=>window.brainCalls[0].includeImages),true);
 assert.equal(await p.evaluate(()=>window.calls.length),0);
 await tap("back");await ctl("account").nth(1).tap();await tap("item");
 assert.equal(await ctl("model").isEnabled(),true);
 assert.equal(await p.evaluate(()=>window.calls.length),0);
 await p.close();
 console.log("Partial coverage: scoped draft, photo, first choice, no cross-account action passed");
}
async function lateReceipts(){
 const {p,d,summary,ctl,tap}=await openWork(390,"ios");
 await p.evaluate(()=>{
    window.queries=[];window.mode="late-sticker";
    const s=window.s,a=s.accounts[0];
    a.stickerStatus="ready";a.stickerChoices=[{id:"a".repeat(32),label:"好奇",preview:a.avatar}];
    s.items[0].options[0].stickerSuggestion=a.stickerChoices[0];s.sourceAtMs=Date.now();
 });
 await summary.locator('[data-todo="refresh"]').tap();
 await summary.locator(".wx-account").first().tap();
 await tap("quick");await tap("confirm");
 await d.getByText(/文字已发/).first().waitFor();
 await p.waitForFunction(()=>window.queries.length===1,null,{timeout:7500});
 await tap("log");
 await d.getByText(/发送 · 电脑已核验/).waitFor();
 assert.equal(await p.evaluate(()=>window.calls.length),1);
 assert.ok(await p.evaluate(()=>window.queries[0]===window.calls[0].operationId));
 await p.close();

 const more=await openWork(390,"ios");
 await more.p.evaluate(()=>{
   window.queries=[];window.mode="slow";
   window.s.items[0].options=[];window.s.items[0].optionsVersion=null;
   window.s.items[0].suggestionSource="none";window.s.sourceAtMs=Date.now();
 });
 await more.summary.locator('[data-todo="refresh"]').tap();
 await more.summary.locator(".wx-account").first().tap();
 await more.tap("quick");await more.d.getByText("新版A",{exact:true}).waitFor({timeout:7500});
 assert.equal(await more.ctl("choose").first().getAttribute("aria-pressed"),"true");
 assert.equal(await more.p.evaluate(()=>window.calls.length),1);
 await more.p.close();
 console.log("Late sticker, late quick draft A and one POST per operation passed");
}
async function stickerConfirmation(){
 const {p,d,summary,ctl,tap,shot}=await openWork(390,"ios");
 await p.evaluate(()=>{
  const s=window.s, a=s.accounts[0];
  a.stickerStatus="ready";a.stickerChoices=[{id:"a".repeat(32),label:"好奇",preview:a.avatar}];
  s.items[0].options[0].stickerSuggestion=a.stickerChoices[0];s.sourceAtMs=Date.now();
 });
 await summary.locator('[data-todo="refresh"]').tap();
 await summary.locator(".wx-account").first().tap();
 await tap("quick");
 assert.match(await d.innerText(),/并在文字确认后/);
 assert.equal(await ctl("sticker").nth(1).getAttribute("aria-pressed"),"true");
 await tap("sticker");
 assert.doesNotMatch(await d.innerText(),/并在文字确认后/);
 await tap("cancel");await tap("custom");
 await d.locator("textarea").fill("手动回复测试");
 await tap("send");await ctl("sticker").nth(1).tap();
 await shot("sticker-confirm");
 assert.equal(await p.evaluate(()=>window.calls.length),0);
 await p.evaluate(()=>{window.mode="timeout"});await tap("confirm");
 await d.getByText(/结果未知/).first().waitFor();
 const cmd=await p.evaluate(()=>window.calls[0]);
 assert.equal(cmd.stickerConfirmed,true);assert.equal(cmd.stickerId,"a".repeat(32));
 assert.equal(cmd.choice,"D");assert.deepEqual(cmd.bubbles,["手动回复测试"]);
 await p.close();
 console.log("Sticker confirmation, opt-out, custom reply and no replay passed");
}
async function assistantReplies(){
 const {p,d,summary,ctl,tap}=await openWork(390,"ios",true);
 await p.evaluate(()=>{
    const s=window.s;
    const row=s.items[0];
    row.options=row.options.slice(0,2);
    row.suggestionSource="assistant";row.optionsVersion="assistant-original";
    s.sourceAtMs=Date.now();
    localStorage.setItem("sharky.wechat.route","brain");
    localStorage.setItem("sharky.wechat.provider","muse");
    localStorage.setItem("sharky.wechat.brainId","muse:muse-1");
 });
 await summary.locator("[data-todo=refresh]").tap();
 await summary.locator(".wx-account").first().tap();
 await tap("item");
 assert.equal(await ctl("choose").count(),2);
 assert.match(await ctl("settings").innerText(),/电脑助手/);
 await tap("again");await ctl("source").first().tap();await tap("direction");
 await d.locator("[data-field=instruction]").fill("约定下一步");
 await tap("generate");await d.getByText("新版A",{exact:true}).waitFor();
 const req=await p.evaluate(()=>window.calls.at(-1));
 assert.equal(req.route,"assistant");assert.equal(req.instruction,"约定下一步");assert.equal(req.bubbleCount,undefined);
 assert.equal(req.directions.length,1);
 assert.equal(await p.evaluate(()=>localStorage.getItem("sharky.wechat.route")),"brain");
 await tap("previous");assert.ok(await ctl("next").isEnabled());await tap("next");
 assert.match(await ctl("settings").innerText(),/Dot/);
 await tap("previous");await tap("choose");await tap("send");
 assert.equal(await d.getAttribute("data-pane"),"confirm");
 await tap("cancel");await tap("again");await ctl("source").last().tap();
 await tap("generate");await d.getByText("Muse · Demo · 答复",{exact:true}).waitFor();
 assert.deepEqual(await p.evaluate(()=>window.calls.map(c=>c.route)),["assistant"]);
 await p.close();
 console.log("Existing A/B, per-turn assistant and brain, original confirmation, no actual send passed");
}
async function brainRoutes(){
 const {p,d,summary,ctl,tap,shot}=await openWork(390,"ios",true);
 await summary.locator(".wx-account").first().tap();
 await tap("item");
 const sheet=p.locator("dialog.wx-reply-settings[open]");
 const select=sheet.locator("[data-target]");
 const targets=await p.evaluate(()=>window.targets);
 for(const [index,target] of targets.entries()){
   await tap("settings");
   await sheet.locator("[data-route]").selectOption("brain");
   if(index)assert.equal(await select.inputValue(),targets[index-1].id);
   await select.selectOption(target.id);
   assert.ok((await sheet.locator("[data-model]").innerText()).includes(target.name));
   if(target.provider==="api")assert.match(await select.locator("option:checked").innerText(),
     target.family==="gpt"?/GPT API/:/自定义 API/);
   const dot=target.provider==="dot";
   assert.equal(await sheet.locator("[data-draft]").isDisabled(),dot);
   if(dot||target.family==="gpt")await shot("reply-"+(target.family??target.provider));
   await sheet.locator("[data-save]").tap();
   await sheet.waitFor({state:"hidden"});
   await p.evaluate(()=>{window.activities=[]});
   await tap("again");await tap("direction");
   await d.locator("[data-field=instruction]").fill("提议下午讨论");
   await tap("generate");
   if(dot){
     await sheet.getByText(/服务端可能保留记录/).waitFor();
     await shot("reply-dot-confirm");
     await sheet.locator("[value=cancel]").tap();
     await sheet.waitFor({state:"hidden"});
     assert.deepEqual(await p.evaluate(()=>[window.brainCalls.length,window.calls.length,
       window.activities.some(a=>a.drafting)]),[index,0,false]);
     await tap("generate");
     await sheet.locator("[value=yes]").tap();
   }
   await d.getByText(target.name+" · 答复",{exact:true}).waitFor();
   assert.equal(await ctl("choose").count(),3);
   const activities=await p.evaluate(()=>window.activities);
   assert.deepEqual(activities.filter(a=>a.drafting).map(a=>a.drafting),[target.family??target.provider]);
   assert.equal(activities.at(-1).drafting,"");
   assert.doesNotMatch(JSON.stringify(activities),/brainId|apiKey|第一版|下午讨论|小河|Demo/);
   const local=await p.evaluate(()=>window.brainCalls.at(-1));
   assert.equal(local.brainId,target.id);
   assert.equal(local.brainProvider,target.provider);
   assert.equal(!!local.dotConfirmed,dot);
   assert.equal(local.instruction,"提议下午讨论");assert.equal(local.bubbleCount,undefined);
   assert.equal(local.directions.length,1);
   assert.equal(local.action,"regenerate");assert.equal(local.manualDraft,true);
   assert.equal(local.route,"brain");assert.equal(local.rowKey,"primary:P2");
   assert.equal(await p.evaluate(()=>window.calls.length),0);
 }
 for(const mode of ["wrong-provider","wrong-id"]){
   await p.evaluate(mode=>{window.mode=mode;window.activities=[]},mode);
   await tap("again");await tap("generate");
   await d.getByText(/未取得内置大脑建议/).waitFor();
   assert.equal(await p.evaluate(()=>window.activities.at(-1)?.drafting),"");
   await tap("back");
 }
 await p.evaluate(()=>{window.mode="online";window.targets.pop()});
 await tap("again");await tap("generate");
 await d.getByText(/已选大脑不可用/).waitFor();
 assert.deepEqual(await p.evaluate(()=>[window.brainCalls.length,window.calls.length]),[targets.length+2,0]);
 await tap("back");await tap("settings");
 assert.equal(await select.inputValue(),"");
 await sheet.locator("[data-save]").tap();
 await sheet.getByText(/请先选择可用的账号/).waitFor();
 // Exercise the app's existing account picker and masked API editor, then return to WeChat.
 await sheet.locator("[data-brain]").tap();
 assert.ok(await p.locator("#brain-use-wechat").isChecked());
 await shot("brain-accounts");
 await p.locator('[data-brain-account-key="muse:sample-0"]').tap();
 await p.locator('[data-brain-account-key="dot:sample-8"]').tap();
 await p.locator("#brain-jump-api").tap();
 await shot("brain-api");
 await p.locator("#brain-url-input").fill("https://example.invalid/v1");
 assert.equal(await p.locator("#brain-key-input").getAttribute("type"),"password");
 await p.locator("#brain-key-input").fill("offline-fixture-only");
 await p.locator("#brain-model-input").fill("fixture-chat");
 await p.locator("#brain-save-btn").tap();
 await sheet.waitFor();
 assert.equal(await sheet.locator("[data-route]").inputValue(),"brain");
 const {agent,settings,leaked}=await p.evaluate(()=>({agent:window.savedAgent,settings:window.savedSettings,
   leaked:JSON.stringify([window.calls,localStorage]).includes("offline-fixture-only")}));
 assert.equal(leaked,false);
 assert.equal(agent.apiKey,"offline-fixture-only");
 assert.equal(agent.baseUrl,"https://example.invalid/v1");
 assert.equal(agent.kind,"openai_api");
 assert.equal(settings.localBrainAgentId,agent.id);
 assert.ok(["muse:sample-0","dot:sample-8"].every(id=>settings.localBrainAgentKeys.includes(id)));
 await select.selectOption("api:"+agent.id);
 assert.match(await sheet.locator("[data-model]").innerText(),/fixture-chat/);
 await sheet.locator("[data-save]").tap();
 await d.locator('[data-todo="again"]').waitFor();
 await tap("settings");await sheet.locator("[data-brain]").tap();
 await p.locator("#modal-cancel-btn").tap();
 await d.locator('[data-todo="again"]').waitFor();
 await p.close();
 console.log("iOS mock: Muse x2, Dot consent, GPT and custom API, island states, wrong provider/ID and removed account passed");
}
async function test(width,platform){
 const {p,d,summary,ctl,tap,shot}=await openWork(width,platform);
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
 assert.equal(await ctl("row-ignore").count(),1);
 assert.equal(await ctl("quick").count(),1);
 assert.equal(await ctl("row-resume").count(),1);
 await tap("quick");
 assert.equal(await d.getAttribute("data-pane"),"confirm");
 assert.match(await d.innerText(),/下午先看方案/);
 assert.match(await ctl("confirm").evaluate(el=>getComputedStyle(el).backgroundImage),/linear-gradient/);
 assert.equal(await p.evaluate(()=>window.calls.length),0);
 await tap("cancel");await tap("back");
 await gestures(p,d,summary,tap,ctl,width);
 await tap("item");
 assert.equal(await d.locator(".wx-title img").count(),1);
 assert.equal(await ctl("pin").count(),1);
 assert.equal(await ctl("continuous").count(),1);
 await ctl("pin").tap();
 await d.locator('[data-todo=pin][aria-pressed=true]').waitFor();
 await ctl("continuous").tap();
 await d.locator('[data-todo=continuous][aria-pressed=true]').waitFor();
 await p.evaluate(()=>{window.flagCalls=window.calls.splice(0);});
 assert.deepEqual(await p.evaluate(()=>window.flagCalls.map(c=>c.action)),["pin","continuous"]);
 await tap("again");
 assert.equal(await ctl("bubble-count").count(),6);
 assert.equal(await ctl("bubble-count").first().getAttribute("aria-pressed"),"true");
 await ctl("bubble-count").last().tap();
 assert.equal(await ctl("again").count(),1);
 await tap("again");
 assert.equal(await ctl("bubble-count").last().getAttribute("aria-pressed"),"true");
 await tap("back");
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
 assert.deepEqual(await p.evaluate(()=>[window.calls[0].bubbleCount,window.calls[0].instruction]),[5,"本机听写"]);
 await tap("previous");await tap("choose");assert.ok(await ctl("send").isDisabled());
 await tap("edit");assert.match(await d.locator("textarea").inputValue(),/下午先看方案/);
 await tap("profile");await d.locator("[data-field=style]").fill("轻松");await tap("save-profile");
 await d.getByText("档案已保存").waitFor();
 await tap("follow");await tap("follow-save");await tap("log");assert.match(await d.innerText(),/交流方案/);
 await tap("back");await tap("defer");await tap("delay");await tap("cancel");
 assert.ok(await ctl("ignore").isEnabled());assert.equal(await p.evaluate(()=>window.calls.length),2);
 await tap("fold");await tap("next");await ctl("choose").nth(2).tap();await tap("send");
 await p.evaluate(()=>{window.mode="timeout"});await tap("confirm");
 await d.getByText(/结果未知/).first().waitFor();
 assert.ok(await ctl("send").isDisabled());await tap("log");await tap("lookup");
 const calls=await p.evaluate(()=>window.calls.filter(c=>!["pin","continuous"].includes(c.action)));
 assert.equal(calls.length,3);assert.equal(calls[2].action,"send");assert.equal(calls[2].choice,"C");
 assert.equal(calls[2].confirmedAccount,"小舟");assert.equal(calls[2].confirmedRecipient,"小河");
 assert.equal(calls[2].stickerId,"safe");assert.deepEqual(calls[2].bubbles,["新版C","补充1","补充2","补充3","补充4"]);assert.equal(calls[2].optionsVersion,"V2");
 await tap("close");await d.waitFor({state:"detached"});
 await p.evaluate(()=>{window.mode="offline"});await summary.locator("[data-todo=refresh]").tap();
 await summary.getByText(/暂未更新|暂时无法同步|离线缓存/).first().waitFor();
 await p.evaluate(()=>{window.mode="online";Object.assign(window.s,{completeness:"read_failed",counts:null,items:[],sourceAtMs:Date.now()})});
 await summary.locator("[data-todo=refresh]").tap();
 await summary.getByText(/读取失败/).waitFor();
 assert.doesNotMatch(await summary.innerText(),/处理完毕|0 条|全部完成/);
 await p.close();
 console.log(JSON.stringify({platform,width,metrics,commands:calls.map(c=>c.action),realSends:0}));
}
async function keepChat(){
 const {p,d,summary,ctl,tap,shot}=await openWork(320,"ios",true);
 await p.evaluate(()=>{
   Object.assign(window.s.items[0],{messages:[{text:"明早顺路吗",direction:"in",kind:"text",atMs:Date.now()}]});
   Object.assign(window.s.items[2],{state:"open",priority:{code:0,label:"紧急"}});
   window.s.sourceAtMs=Date.now();
   Object.assign(window.s.accounts[0],{stickerStatus:"ready",stickerChoices:[{id:"a".repeat(32),label:"好奇",preview:window.s.accounts[0].avatar}]});
 });
 await summary.locator("[data-todo=refresh]").tap();
 await summary.locator(".wx-account").first().tap();
 assert.match(await ctl("item").first().innerText(),/小海/);
 await ctl("item").last().tap();
 await tap("custom");await d.locator("textarea").fill("还要带点什么吗");
 await p.evaluate(()=>{window.mode="flag-unchanged"});
 await tap("pin");
 await d.getByText(/暂未读到最新设置/).waitFor();
 assert.equal(await ctl("pin").getAttribute("aria-pressed"),"false");
 await p.evaluate(()=>{window.mode="online"});
 await tap("pin");await d.locator("[data-todo=pin][aria-pressed=true]").waitFor();
 await tap("continuous");await d.locator("[data-todo=continuous][aria-pressed=true]").waitFor();
 assert.equal(await d.locator("textarea").inputValue(),"还要带点什么吗");
 const hit=await d.locator(".wx-meta button").evaluateAll(btns=>btns.every(b=>{
   const r=b.getBoundingClientRect();return r.height>=44&&r.width>=44&&b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
 }));
 assert.ok(hit);
 await tap("back");assert.match(await ctl("item").first().innerText(),/小河/);
 await tap("item");
 await tap("send");await tap("confirm");
 await d.getByText(/已回复 · 持续聊/).waitFor();
 assert.equal(await d.getAttribute("data-pane"),"detail");
 assert.equal(await ctl("ignore").count(),0);
 assert.equal(await ctl("defer").count(),0);
 assert.deepEqual(await p.evaluate(()=>window.calls.map(c=>c.action)),["pin","pin","continuous","send"]);
 assert.equal(await p.evaluate(()=>window.calls.every(c=>c.contactKey==="sample-primary:P2"&&c.confirmed)),true);
 await p.evaluate(()=>{
    localStorage.setItem("sharky.wechat.route","assistant");
    localStorage.setItem("sharky.wechat.autoDraft","yes");
 });
 await tap("back");
 assert.match(await ctl("item").first().innerText(),/小海/);
 assert.equal(await ctl("account").first().innerText().then(t=>t.endsWith("1")),true);
 await d.locator('[data-todo=filter][data-value="continuous"]').tap();
 assert.equal(await ctl("item").count(),1);
 await tap("item");
 assert.equal(await p.evaluate(()=>window.calls.length),4);
 await shot("continuous");
 await ctl("intent").last().tap();
 await ctl("bubble-count").nth(2).tap();
 assert.equal(await ctl("intent").last().getAttribute("aria-pressed"),"true");
 await ctl("again").tap();
 await d.locator("[data-field=instruction]").fill("聊周末去哪里玩");
 await shot("bubble-settings");
 await tap("generate");await d.getByText("新版A",{exact:true}).waitFor();
 const start=await p.evaluate(()=>window.calls.at(-1));
 assert.deepEqual([start.action,start.route,start.chatIntent,start.bubbleCount,start.instruction],["regenerate","assistant","start",2,"聊周末去哪里玩"]);
 await tap("again");
 assert.equal(await ctl("bubble-count").nth(2).getAttribute("aria-pressed"),"true");
 await ctl("intent").first().tap();
 await p.evaluate(()=>{window.mode="wrong-count"});
 await tap("generate");await d.getByText(/气泡数量不符/).waitFor();
 assert.equal(await p.evaluate(()=>window.calls.at(-1).chatIntent),"followup");
 assert.equal(await ctl("choose").count(),3);
 await p.evaluate(()=>{window.mode="online"});
 await tap("again");await ctl("bubble-count").first().tap();await tap("again");await tap("generate");
 await d.getByText("新版A",{exact:true}).waitFor();
 assert.equal(await p.evaluate(()=>window.calls.at(-1).bubbleCount),undefined);
 await tap("choose");await tap("send");
 await d.getByText(/本次由你主动发送/).waitFor();
 assert.equal(await p.evaluate(()=>window.calls.some(c=>c.action==="proactive")),false);
 await ctl("sticker").nth(1).tap();await tap("confirm");
 await d.getByText(/已回复 · 持续聊/).waitFor();
 const sent=await p.evaluate(()=>window.calls.at(-1));
 assert.deepEqual([sent.action,sent.contactKey,sent.proactiveConfirmed,sent.stickerConfirmed,sent.stickerId,sent.confirmedRecipient],["proactive","sample-primary:P2",true,true,"a".repeat(32),"小河"]);
 await tap("continuous");
 await d.getByText("已结束持续聊").waitFor();
 assert.equal(await ctl("item").count(),0);
 assert.equal(await p.evaluate(()=>window.calls.at(-1).enabled),false);
 await p.close();
 console.log("Scoped flag readback, ordering, open -> retained, proactive sticker, count mismatch and unkeep passed");
}

async function liveInbox(){
 const {p,d,summary,ctl,tap}=await openWork(390,"ios");
 await summary.locator(".wx-account").first().tap();
 await p.evaluate(()=>{
   const row=window.s.items[0];
   window.wakeEvent({cursor:crypto.randomUUID(),changed:true});
   Object.assign(row,{state:"live",liveOnly:true,continuityOnly:false,itemVersion:"live-head",rowKey:"primary:C1",
     displayName:"即时会话",enabledActions:["pin","continuous","proactive","regenerate"]});
 });
 await d.getByText("即时会话",{exact:true}).waitFor({timeout:10500});
 assert.deepEqual(await p.evaluate(()=>window.snapshotCalls.at(-1)),{live:true,focus:""});
 await tap("item");
 const inbound="同一个联系人的新入站";
 await p.evaluate(inbound=>{
   const row=window.s.items[0];
   window.wakeEvent({cursor:crypto.randomUUID(),changed:true});
   row.itemVersion="live-head-2";
   row.messages=[{kind:"text",direction:"in",atMs:Date.now(),text:inbound}];
 },inbound);
 await d.getByText(inbound,{exact:true}).waitFor({timeout:6300});
 assert.deepEqual(await p.evaluate(()=>window.snapshotCalls.at(-1)),{live:true,focus:"sample-primary:P2"});
 await tap("custom");await d.locator("textarea").fill("刚刚拟的文字");
 const calls=await p.evaluate(()=>window.snapshotCalls.length);
 await p.evaluate(()=>window.wakeEvent({cursor:crypto.randomUUID(),changed:true}));
 await p.waitForTimeout(450);
 assert.equal(await p.evaluate(()=>window.snapshotCalls.length),calls);
 assert.equal(await d.locator("textarea").inputValue(),"刚刚拟的文字");
 await tap("send");
 await p.evaluate(()=>{
   window.s.items[0].itemVersion="live-head-3";
   window.s.items[0].messages[0].text="另一个入站";
   document.dispatchEvent(new Event("visibilitychange"));
 });
 await d.getByText("另一个入站",{exact:true}).waitFor();
 assert.equal(await ctl("confirm").count(),0);
 assert.equal(await d.locator("textarea").inputValue(),"刚刚拟的文字");
 assert.equal(await p.evaluate(()=>window.calls.length),0);
 await tap("send");await tap("confirm");
 await d.locator(".wx-items").waitFor();
 const sent=await p.evaluate(()=>window.calls.at(-1));
 assert.deepEqual([sent.action,sent.contactKey,sent.proactiveConfirmed,sent.itemVersion,sent.bubbles],["proactive","sample-primary:P2",true,"live-head-3",["刚刚拟的文字"]]);
 assert.equal(await ctl("item").count(),1);
 await p.close();
 console.log("Foreground live list/detail refresh, protected input, same-contact rollover, stale confirmation and manual live reply passed");
}
async function independentBrain(){
 const {p,d,summary,ctl,tap}=await openWork(390,"ios","solo");
 await p.evaluate(()=>{
    const r=window.s.items[0];
    Object.assign(r,{options:[],optionsVersion:null,suggestionSource:"none",state:"live",liveOnly:true,currentHead:true,
      messages:[{text:"[语音·未转写]",direction:"in",kind:"voice",atMs:Date.now()-3000},
                {text:"我们下午见面吗",direction:"in",kind:"text",atMs:Date.now()}]});
    window.s.sourceAtMs=Date.now();
 });
 await summary.locator("[data-todo=refresh]").tap();
 await summary.locator("[data-todo=refresh]:enabled").waitFor();
 await p.evaluate(()=>{window.mode="offline"});
 await summary.locator("[data-todo=refresh]").tap();
 await summary.locator("[data-todo=refresh]:enabled").waitFor();
 await summary.locator(".wx-account").first().tap();
 await tap("item");
 assert.doesNotMatch(await d.innerText(),/未连接电脑|连接电脑后可生成/);
 assert.ok(await ctl("model").isEnabled());
 await tap("model");await d.getByText("Muse · Demo · 答复",{exact:true}).waitFor();
 assert.equal(await ctl("choose").count(),3);
 assert.deepEqual(await p.evaluate(()=>[window.calls.length,window.brainCalls.length,window.brainCalls[0].manualDraft]),[0,1,true]);
 await tap("choose");await ctl("copy-reply").waitFor();
 await tap("back");await tap("item");assert.equal(await ctl("choose").count(),3);
 await p.evaluate(()=>{window.mode="online";window.s.sourceAtMs=Date.now()});
 await p.evaluate(()=>{window.s.sourceAtMs=Date.now()});
 await tap("back");await tap("back");await summary.locator("[data-todo=refresh]").tap();
 await summary.locator("[data-todo=refresh]:enabled").waitFor();
 await summary.locator(".wx-account").first().tap();await tap("item");await tap("choose");await tap("send");
 assert.equal(await d.getAttribute("data-pane"),"confirm");
 assert.equal(await p.evaluate(()=>window.calls.length),0);
 await tap("confirm");
 const sent=await p.evaluate(()=>window.calls[0]);
 assert.equal(sent.action,"proactive");assert.equal(sent.choice,"D");assert.equal(sent.draftOrigin,"brain");
 assert.deepEqual(sent.bubbles,["Muse · Demo · 答复"]);assert.ok(sent.proactiveConfirmed);
 assert.equal(sent.brainId,undefined);
 await p.close();
 console.log("Offline Muse + mixed voice/text, local candidate persistence, no draft POST and confirmed send passed");
}
async function oneTapIgnore(){
 for(const mode of ["slow-ignore","late-ignore","deny-ignore","detail-ignore"]){
  const {p,d,summary,ctl,tap}=await openWork(390,"ios");
  await summary.locator(".wx-account").first().tap();
  await p.evaluate(m=>{window.mode=m;window.queries=[]},mode);
  const targetCard=await ctl("row-ignore").first().getAttribute("data-card");
  const targetIgnore=()=>d.locator('[data-todo="row-ignore"]').first();
  const hasTarget=()=>p.evaluate(card=>[...document.querySelectorAll('[data-todo="row-ignore"]')].some(el=>el.getAttribute('data-card')===card),targetCard);
  if(mode==="detail-ignore"){await tap("item");await tap("ignore")}else await targetIgnore().tap();
  assert.equal(await d.getAttribute("data-pane"),"list");
  assert.equal(await ctl("confirm").count(),0);
  await p.waitForFunction(()=>window.calls.length===1);
  if(mode==="slow-ignore"){
    await p.evaluate(()=>window.releaseIgnore());
  }
  if(mode==="late-ignore")await p.waitForFunction(()=>window.queries.length===1);
  await p.waitForFunction(({card,visible})=>[...document.querySelectorAll('[data-todo="row-ignore"]')].some(el=>el.getAttribute("data-card")===card)===visible,{card:targetCard,visible:mode==="deny-ignore"});
  assert.equal(await hasTarget(),mode==="deny-ignore");
  const calls=await p.evaluate(()=>window.calls);
  assert.equal(calls.length,1);assert.equal(calls[0].action,"ignore");assert.ok(calls[0].confirmed);
  if(mode==="late-ignore")assert.deepEqual(await p.evaluate(()=>window.queries),[calls[0].operationId]);
  await p.close();
 }
 console.log("One tap ignore: stay in list, optimistic removal, reject restores and late lookup without replay passed");
}
try{await independentBrain();await oneTapIgnore();await keepChat();await liveInbox();await lateReceipts();await stickerConfirmation();await partialCoverage();await assistantReplies();await brainRoutes();await test(320,"ios");await test(390,"ios");await test(390,"android");assert.deepEqual(errors,[])}
finally{await browser.close();await server.close()}
