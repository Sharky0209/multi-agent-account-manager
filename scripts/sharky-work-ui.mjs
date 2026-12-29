// Only the built app and anonymous fixture are loaded. No real IPC, network or account access.
import {chromium} from 'playwright-core';
import {fixture} from './sharky-fixture.mjs';
import {preview} from 'vite';
import assert from 'node:assert/strict';
const browser=await chromium.launch({executablePath:process.env.SHARKY_CHROMIUM,headless:true});
const server=await preview({build:{outDir:process.env.SHARKY_DIST||"dist"},preview:{host:"127.0.0.1",port:0},logLevel:'error'});
const url=server.resolvedUrls.local[0];
const ids=['aaaaaaaa-1111-4444-aaaa-000000000001','bbbbbbbb-1111-4444-aaaa-000000000002'];
async function test(width,missing=false,imported=false){
  const page=await browser.newPage({viewport:{width,height:width===320?668:844},hasTouch:true,isMobile:true,locale:'zh-CN',colorScheme:'dark'});
  page.setDefaultTimeout(3600);
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
  await page.addInitScript(fixture,{platform:'ios',group:false,review:true,version:'0.9.30'});
  await page.addInitScript(({ids,missing,imported})=>{
    const ipc=window.__TAURI_INTERNALS__,invoke=ipc.invoke;
    const jobs={},cards={};
    const reqs=window.__desk=[];
    const targets=ids.map((id,i)=>({id,name:i?'海盐':'Sharky',provider:'Muse',sharky:!i,ready:true}));
    const task={id:'computer-card',source:'工作台',title:'电脑待办示例',owner:'测试',status:'needs_attention',updatedAtMs:1,canDelegate:true};
    if(imported){Object.assign(task,{id:"thread",reviewId:"review-thread",canDelegate:false,status:"failed",title:"昨日工作记录",source:"Codex",updatedAtMs:Date.now()-86400000});targets[0].reviewReady=true;}
    const external=Array.from({length:4},(_,i)=>({...task,id:'timeline-'+i,source:'微信',status:'awaiting_result',
      sourceState:'部分已核对',updatedAtMs:Date.now()+i+.125,canDelegate:false}));
    ipc.invoke=async(cmd,args)=>{
      if(cmd==='desk_request'){
        if(args.action==='identity')return {device:"fake-001",registered:true};
        if(args.action==='sync')return {device:"fake-001",online:true,protocol:1,ms:5,
          capabilities:missing?['tasks']:['work_handoff','work_status','work_snapshot'],
          summary:{at:Date.now(),count:2,jobs:[],targets,board:missing?null:{
            observedAt:Date.now(),partial:false,protocol:1,targets,tasks:[{...task},...external],operations:Object.values(jobs)}}};
        if(args.action==='handoff'){
          const p=args.payload;reqs.push(p);
          if(p.source_kind==='desktop'&&!imported)throw '模拟交接响应丢失';
          return jobs[p.operation_id]={...p,service:'sharkydesk-mobile',protocol:1,server_task_id:'job-'+reqs.length,status:'queued',updated_at:10};
        }
        if(args.action==='work-status'){
          const prior=jobs[args.payload.operation_id];
          if(!prior)throw '未核实';
          return {...prior,status:'done',result_summary:'已核实交付',evidence:'fixture proof',updated_at:11};
        }
        throw '未开放';
      }
      if(cmd==='update_group_task_card_handoff')cards[args.cardId]=args.handoff;
      const result=await invoke(cmd,args);
      if(result?.groupChats){
        const card=result.groupChats[0].taskCards.find(c=>c.status==='blocked');
        if(card){card.currentOwner={providerId:'dot',uuid:'sample-7'};card.handoff=cards[card.id];}
      }
      return result;
    };
  },{ids,missing,imported});
  await page.goto(url);await page.waitForSelector('.mobile-im-body');
  await page.locator('.mobile-bottom-nav [data-mobile-tab=work]').tap();
  await page.locator('.work-stack').waitFor();await page.evaluate(()=>document.fonts.ready);
  await page.waitForTimeout(360);
  const group=page.locator('.work-chooser[data-work-origin="coast"]').first();
  if(imported){
    const list=page.locator('[data-desk-list]');
    assert.match(await page.locator('[data-work-sources]').innerText(),/Codex 1/);
    const old=list.locator('[data-earlier-work] summary');
    await old.tap();
    const give=list.locator('.give-sharky').first();
    assert.equal(await give.innerText(),"交给 Sharky");
    await give.tap();
    const draft=page.locator('dialog.work-review');
    await draft.waitFor();
    assert.match(await draft.innerText(),/昨日工作记录/);
    assert.match(await draft.locator('textarea').inputValue(),/失败/);
    await draft.locator('[value=cancel]').tap();
    assert.equal(await page.evaluate(()=>window.__desk.length),0);
    await give.tap();
    await draft.locator('textarea').fill('仅核对状态');
    await draft.locator('[data-submit-review]').tap();
    await page.waitForFunction(()=>window.__desk.length===1);
    const op=await page.evaluate(()=>window.__desk[0]);
    assert.equal(op.task_card_id,'review-thread');assert.equal(op.target_account_id,ids[0]);
    assert.equal(op.source_kind,'desktop');assert.equal(op.instruction,'仅核对状态');
    await page.locator('[data-refresh-work]').tap();
    assert.equal(await page.evaluate(()=>window.__desk.length),1);
  }else if(missing){
    assert.match(await page.locator('.desk-state').first().innerText(),/尚未开放/);
    assert.ok(await group.locator('button').isDisabled());
    assert.ok(await group.locator("select").isDisabled());
    assert.equal(await page.locator('[data-desk-list] article').count(),0);
  }else{
    const phone=page.locator('.work-chooser[data-work-origin=""]').first();
    // The existing fixture has a blocked card and a separate deliverable for review.
    assert.equal(await page.locator('[data-work-tab="0"] b').innerText(),"3");
    assert.equal(await phone.locator('button').innerText(),"交给 Sharky");
    assert.equal(await group.locator('button').innerText(),"交给 Sharky");
    for(const target of [phone.locator('button'),group.locator('button'),group.locator('select')]){
      await target.scrollIntoViewIfNeeded();
      const rect=await target.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return {left:r.left,right:r.right,w:r.width,h:r.height,hit:el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};
      });
      assert.ok(rect.w>=43.5&&rect.h>=43.5&&rect.left>=0&&rect.right<=width+.5&&rect.hit,JSON.stringify(rect));
    }
    await phone.locator('button').tap();
    await page.locator('[data-query-desktop]').tap();
    assert.equal(await page.evaluate(()=>window.__desk.length),1);
    await group.locator('select').selectOption(ids[1]);
    assert.equal(await group.locator('button').innerText(),"交给 海盐");
    await group.locator('button').tap();
    await page.waitForFunction(()=>window.__desk.length===2);
    const dispatch=await page.evaluate(()=>window.__desk);
    assert.equal(dispatch[0].target_account_id,ids[0]);
    assert.equal(dispatch[1].target_account_id,ids[1]);
    assert.notEqual(dispatch[0].operation_id,dispatch[1].operation_id);
    await page.waitForFunction(()=>window.__sharkyCalls.some(c=>c.cmd==='update_group_task_card_handoff'&&c.args.handoff.status==='done'));
    await page.locator('[data-work-tab="3"]').tap();
    const list=page.locator('[data-desk-list]');
    assert.equal(await list.locator('article:visible').count(),2);
    assert.match(await list.locator('article').first().innerText(),/部分已核对/);
    await list.locator('[data-more-work] summary').tap();
    assert.equal(await list.locator('article:visible').count(),4);
    await page.locator('[data-work-tab="4"]').tap();
    await page.locator('.work-stack summary').first().tap();
    assert.match(await page.locator('.work-stack').innerText(),/已核实交付/);
    assert.equal(await page.evaluate(()=>window.__desk.length),2);
  }
  assert.deepEqual(errors,[]);
  await page.close();
}
try{
  await test(320);await test(390);await test(390,true);await test(320,false,true);
  console.log("WORK touch, live mock board, target selection, receipt readback, lost response and unavailable capabilities passed, real requests 0");
}finally{await browser.close();server.httpServer.close()}
