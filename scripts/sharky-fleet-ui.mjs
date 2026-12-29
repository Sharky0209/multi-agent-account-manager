// Only the built app and anonymous fixture are loaded. No real IPC, network or account access.
import {chromium} from 'playwright-core';
import {fixture} from './sharky-fixture.mjs';
import {preview} from 'vite';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
const result=await build({entryPoints:['src/ui/fleetModel.ts'],write:false,format:'esm'});
const {fleetMerge,agendaDays}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString('base64'));
const groups=["needs_action","in_progress","waiting","watching","done"].map((key,i)=>({key,title:"测试组"+i,items:Array.from({length:i+1},(_,j)=>({title:"测试事项"+i+"-"+j,detail:"测试说明",owner:"测试"}))}));
const board={updatedAt:"2026-12-31 23:00",basics:{calendar:"日历",gmail:"邮件",weather:"天气"},groups,agenda:["12-31 23:59","2027-01-01","2026-01-01"].map(time=>({time,label:"日程测试"})),serverVersion:3,blockers:[{id:8,version:3,status:"open",accountCode:"A",title:"卡点示例",detail:"卡点说明"}]};
assert.deepEqual(agendaDays(board,Date.parse("2026-12-31T15:00:00Z")).map(d=>d.items.length),[1,1]);
const removed=fleetMerge(board,{...board,serverVersion:4,blockers:[{id:8,status:"resolved",version:4},...board.blockers]});
assert.equal(removed.blockers.length,0);
assert.equal(fleetMerge(removed,{...board,serverVersion:5}).blockers.length,0);
assert.throws(()=>fleetMerge(removed,board));
assert.throws(()=>fleetMerge(undefined,{...board,groups:groups.slice(1)}));
const browser=await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
const server=await preview({build:{outDir:process.env.SHARKY_DIST||"dist"},preview:{host:"127.0.0.1",port:0},logLevel:'error'});
const url=server.resolvedUrls.local[0];
try{
for(const width of [320,390]){
 const page=await browser.newPage({viewport:{width,height:844},hasTouch:true,isMobile:true,locale:'zh-CN',colorScheme:width===320?'light':'dark'});
 page.setDefaultTimeout(6000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
 await page.addInitScript(fixture,{platform:'ios',group:false,review:true,version:'0.9.39'});
 await page.addInitScript(board=>{
   const ipc=window.__TAURI_INTERNALS__,invoke=ipc.invoke;
   window.fleet=[];
   ipc.invoke=async(cmd,args)=>{
      if(cmd==="muse_fleet"){
        window.fleet.push(args);
        if(args.action==="board"){
          if(window.failed)throw Error("HTTP 503");
          if(args.payload.sinceVersion===3)return {...board,serverVersion:4,blockers:[{id:8,status:"resolved",version:4}]};
          return board;
        }
        if(args.action==="spaces")return [{slug:"demo",name:"测试空间",shared:true}];
        if(args.action==="open")return null;
        if(args.action==="handoff")return {operationId:args.payload.operationId,thread:"test",reply:"已核查示例"};
        if(args.action==="observe")return new Promise(()=>{});
      }
      return invoke(cmd,args);
   };
 },board);
 await page.goto(url);await page.waitForSelector('.mobile-im-body');
 await page.locator('.mobile-bottom-nav [data-mobile-tab=work]').tap();
 const root=page.locator('[data-fleet-board]');
 await root.getByText("测试组0",{exact:true}).waitFor();
 assert.deepEqual(await root.locator(".work-tabs b").allTextContents(),["1","2","3","4","5"]);
 assert.equal(await root.evaluate(x=>x.scrollWidth<=x.clientWidth+1),true);
 await root.locator('details[data-item="0"] summary').tap();
 await root.locator(".fleet-give").first().tap();
 await page.locator('dialog.fleet-picker [value=ok]').tap();
 await root.getByText("已核查示例").waitFor();
 await root.locator('[data-read]').tap();
 assert.equal(await root.getByText("卡点示例").count(),0);
 for(let i=1;i<5;i++){
   await root.locator('[data-board-tab="'+i+'"]').tap();
   assert.equal(await root.locator("details").count(),i+1);
 }
 await page.locator('[data-spaces]').tap();
 await page.locator("dialog.fleet-picker section button").tap();
 await page.evaluate(()=>window.failed=true);
 await root.locator("[data-read]").tap();
 await root.getByText(/拉取失败/).waitFor();
 assert.equal(await root.locator("details").count(),0);
 assert.deepEqual(await root.locator(".work-tabs b").allTextContents(),Array(5).fill("—"));
 assert.equal(await page.evaluate(()=>window.fleet.filter(x=>x.action==="handoff").length),1);
 assert.equal(await page.evaluate(()=>window.fleet.some(x=>x.action==="open"&&x.payload.slug==="demo")),true);
 assert.deepEqual(errors,[]);
 await page.close();console.log("WORK fleet tabs, handoff, spaces, tombstones, failure and no stale data passed",width);
}
}finally{await browser.close();await server.close()}
