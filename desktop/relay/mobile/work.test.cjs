'use strict';
const {test}=require('node:test');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {createGateway,ApiError}=require('./server.cjs');
const {store}=require('./device-claims.cjs');
const {createWork,project,bindWorkbench}=require('../../workbench/mobile-work.cjs');
const {wireWorkbench,wireRelay}=require('../../workbench/wire-work.cjs');
function workspace(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sharky-work-fixture-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return dir;
}
const A=randomUUID(), B=randomUUID();
const actor={id:A,participantId:'muse-a',scope:'a',sharky:true,name:'Sharky',provider:'Muse',ready:true};
const alt={...actor,id:B,participantId:'muse-b',scope:'b',sharky:false,name:'B'};
const row={key:'desktop-1',source:'工作台',owner:'我的待办',at:1,state:'待办',title:'匿名任务'};
function makeBody(target=A){return {operation_id:randomUUID(),task_card_id:row.key,source_kind:'desktop',
  title:row.title,card_revision:1,instruction:'仅测试',source:'sharky-mobile',target_account_id:target}}
const proof={turn:'receipt.json',agent:'muse-a',contextVM:'a',submitted:true,thread:'test',status:'done',baseline:1,
  result:{ok:true,proof:{user:2,assistant:[3]},text:'完成状态：已完成\n验证依据：匿名本地检查通过'}};
const device='test-phone-1';
async function gateway(t,{work=true,wechatTodo,fixture}={}){
  const dir=workspace(t);
  const profileFile=path.join(dir,'fixture.json');
  fs.writeFileSync(profileFile,JSON.stringify({accounts:[]}));
  let started=0,locked=false,result=null,offline=false,runner;
  const options={dir,locked:()=>locked,targets:()=>[actor,alt],
    readBoard:async()=>({rows:fixture?.rows||[row,{...row,key:'account-health',route:'account'}]}),
    start:()=>{started++},inspect:()=>result};
  runner=createWork(options);
  const upstream=async(route,body)=>{
    if(route==='/health')return {ok:true};
    if(route==='/accounts')return {accounts:fixture?.accounts||[]};
    if(fixture&&route==='/relay/send')return fixture.send(body);
    if(fixture&&route==='/relay/jobs/job-review')return fixture.job();
    if(route.startsWith('/work/mobile/')){
      // Match the loopback transport's HTTP error translation.
      const res=await runner.request(route.split('/').at(-1),body).catch(e=>{throw new ApiError(e.status||503,e.code||'RELAY_ERROR')});
      if(offline&&route.endsWith('handoff'))throw Error('simulated lost response');
      return res;
    }
    throw Error('unexpected real dispatch');
  };
  const {server}=createGateway({stateDir:dir,profileFile,work,wechatTodo,upstream,tokens:{mobile:'fixture',reviewer:'review'}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const devices=store(dir); devices.arm(device);
  const token=devices.claim(device).access_token;
  const call=async(route,body,credential=token,id=device)=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/sharkydesk-mobile/v1/'+route,{
      method:body?'POST':'GET',headers:{Authorization:'Bearer '+credential,'X-Device-Id':id,'Content-Type':'application/json'},
      body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json()};
  };
  return {call,count:()=>started,setLock:b=>locked=b,loseResponse:()=>offline=true,
    setResult:r=>result=r,restart:()=>runner=createWork(options),desktop:()=>runner.desktopRows()};
}
test('device-scoped Work handoff deduplicates races, checks assignee and independently reads completion',async t=>{
  const api=await gateway(t),{call}=api;
  const body=makeBody();
  const status=(await call('status')).body;
  assert.equal(status.protocol,1);assert.equal(status.capabilities.work_handoff,true);
  assert.equal((await call('work/handoff',body,'fixture')).status,403);
  assert.equal((await call('work/handoff',body,'review')).status,403);
  assert.equal((await call('work/handoff',body,undefined,'wrong-device')).status,401);
  assert.equal((await call('snapshot',undefined,'fixture')).body.work_board,null);
  const board=(await call('snapshot')).body.work_board;
  assert.equal(board.tasks.length,1);assert.equal(board.targets.length,2);
  assert.equal(board.targets[0].id,A);assert.equal(board.targets[0].sharky,true);assert.equal(board.targets[0].scope,undefined);
  assert.equal((await call('work/handoff',{...body,card_revision:2})).status,409);
  assert.equal((await call('work/handoff',{...body,target_account_id:randomUUID()})).status,409);
  assert.equal(api.count(),0);
  const [first,second]=await Promise.all([call('work/handoff',body),call('work/handoff',body)]);
  assert.equal(first.status,202);assert.equal(first.body.server_task_id,second.body.server_task_id);
  assert.equal(first.body.target_account_id,A);assert.equal(first.body.operation_id,body.operation_id);
  assert.equal(api.count(),1);
  assert.equal((await call('work/handoff',{...body,target_account_id:B})).status,409);
  assert.equal((await call('work/handoff',makeBody())).status,409);
  api.setResult({...proof,status:'running'});
  const receipt=()=>call('work/'+body.operation_id);
  assert.equal((await receipt()).body.status,'awaiting_result');
  api.setResult({...proof,agent:'muse-b'});
  assert.equal((await receipt()).body.status,'unknown');
  api.setResult(proof);
  const completed=(await receipt()).body;
  assert.equal(completed.status,'done');assert.ok(completed.evidence);assert.equal(completed.server_task_id,first.body.server_task_id);
  assert.equal(api.desktop()[0].state,'已完成');assert.equal((await call('snapshot')).body.work_board.tasks[0].status,'done');
  api.restart();assert.equal((await receipt()).body.status,'done');assert.equal(api.count(),1);
  api.setLock(true);assert.equal((await call('snapshot')).body.work_board,null);
});
test('timeout, restart and unknown status never replay; reply alone is not done',async t=>{
  const api=await gateway(t),body={...makeBody(B),source_kind:'group'};
  api.loseResponse();
  assert.equal((await api.call('work/handoff',body)).status,503);
  api.restart();
  const get=async()=> (await api.call('work/'+body.operation_id)).body;
  assert.equal((await get()).status,'unknown');
  api.setResult({...proof,agent:'muse-b',contextVM:'b',result:{...proof.result,text:'已接收'}});
  assert.equal((await get()).status,'needs_attention');
  assert.equal(api.count(),1);
});
test('WeChat adapter is opt-in and device-only; never accepts a shared Bearer or leaked failure text',async t=>{
  const op=randomUUID();
  const disabled=await gateway(t,{work:false});
  assert.equal((await disabled.call('wechat-todo/snapshot')).status,503);
  assert.equal((await disabled.call('work/handoff',makeBody())).status,503);
  let calls=0;
  const api=await gateway(t,{wechatTodo:{
    snapshot:id=>({device:id}),receipt:(operationId,id)=>({operationId,device:id}),
    command:(c,id)=>{calls++;assert.equal(id,device);if(c.fail)throw Error('sensitive');return c}
  }});
  for(const entry of ['wechat-todo/snapshot','wechat-todo/receipts/'+op,'wechat-todo/command']){
    for(const token of ['fixture','review'])assert.equal((await api.call(entry,entry.endsWith('command')?{operationId:op}:null,token)).status,403);
  }
  assert.equal((await api.call('wechat-todo/command',{operationId:op},undefined,'wrong-device')).status,401);
  assert.equal(calls,0);
  assert.equal((await api.call('wechat-todo/snapshot')).body.device,device);
  assert.equal((await api.call('wechat-todo/receipts/'+op)).body.operationId,op);
  assert.equal((await api.call('wechat-todo/command',{operationId:op})).body.operationId,op);
  assert.equal((await api.call('wechat-todo/command',{operationId:'../escape'})).status,400);
  const failed=await api.call('wechat-todo/command',{operationId:op,fail:true});
  assert.equal(failed.status,503);assert.ok(!JSON.stringify(failed.body).includes('sensitive'));assert.equal(calls,2);
});
test('only the paired phone can reach auto control, model keys never belong to it',async t=>{
  let calls=0;
  const {call}=await gateway(t,{wechatTodo:{settings:body=>{calls++;return {enabled:body?.enabled??false}}}});
  const route='wechat-todo/auto-reply';
  const change={enabled:true,confirmed:true,expectedEpoch:5,createdAtMs:Date.now(),operationId:randomUUID()};
  assert.equal((await call(route,change,'fixture')).status,403);
  assert.equal((await call(route,change,'review')).status,403);
  assert.equal((await call(route,change,undefined,'other-id')).status,401);
  assert.equal((await call(route,{...change,apiKey:'invalid'})).status,400);
  assert.equal(calls,0);
  assert.equal((await call(route)).body.enabled,false);
  assert.equal((await call(route,change)).body.enabled,true);
  assert.equal(calls,2);
});

test('private confirmation requires paired identity, exact account, recipient and item with enabled row',async t=>{
  const dir=workspace(t), calls=[], now=Date.now();
  const row={rowKey:'primary:P1',itemVersion:'current',accountRole:'primary',displayName:'同名示例',enabledActions:['send']};
  const data={contract:'wechat-todo/v3',completeness:'partial',actionScope:'row-v1',sourceAtMs:now,expiresAtMs:now+120000,
    isCurrent:false,countsComplete:false,items:[row],accounts:[{accountRole:'primary',online:true,nameComplete:true,displayName:'示例号'}],enabledActions:['send']};
  const write=()=>fs.writeFileSync(path.join(dir,'sharky-wechat-todo-snapshot.json'),JSON.stringify(data));
  write();
  const wechatTodo=require('./wechat-todo.cjs').createAdapter({folder:dir,now:()=>now,execute:async(script,cmd)=>{
    assert.equal(script,'phone_command.py');calls.push(cmd);
    return {operationId:cmd.operationId,action:cmd.action,rowKey:cmd.rowKey,itemVersion:cmd.itemVersion,accountRole:cmd.accountRole,status:'verified'};
  }});
  const {call}=await gateway(t,{work:false,wechatTodo});
  const route='wechat-todo/command', request={operationId:randomUUID(),action:'send',choice:'D',bubbles:['模拟消息'],
    accountRole:'primary',rowKey:'primary:P1',itemVersion:'current',confirmedAccount:'示例号',confirmedRecipient:'同名示例',
    createdAtMs:now,confirmed:true,_confirmedDevice:'untrusted'};
  assert.equal((await call(route,request,'fixture')).status,403);
  assert.equal((await call(route,request,undefined,'different-device')).status,401);
  for(const edit of [{confirmed:false},{confirmedRecipient:'改名'},{confirmedAccount:'其他'},{itemVersion:'older'},{accountRole:'secondary'}])
    assert.ok([403,409].includes((await call(route,{...request,...edit})).status));
  assert.equal(calls.length,0);
  assert.equal((await call(route,request)).body.status,'verified');
  assert.equal(calls[0]._confirmedDevice,device);
  const stickerId='a'.repeat(32);
  assert.equal((await call(route,{...request,stickerId,stickerConfirmed:true})).status,409);
  Object.assign(data.accounts[0],{stickerStatus:'ready',stickerChoices:[{id:stickerId,preview:'fixture'}]});write();
  assert.equal((await call(route,{...request,stickerId})).status,409);
  assert.equal((await call(route,{...request,stickerId:'b'.repeat(32),stickerConfirmed:true})).status,409);
  assert.equal((await call(route,{...request,operationId:randomUUID(),stickerId,stickerConfirmed:true})).body.status,'verified');
  assert.equal(calls[1].stickerId,stickerId);
  row.enabledActions=[];write();
  assert.equal((await call(route,request)).status,403);
  assert.equal(calls.length,2);
});

test('async single-contact command accepts immediately and publishes source-device receipt',async t=>{
  const folder=workspace(t), calls=[];
  const sourceA=path.join(folder,'source-a'), sourceB=path.join(folder,'source-b');
  fs.mkdirSync(sourceA);fs.mkdirSync(sourceB);
  const result={operationId:'async-op-1',action:'send',accountRole:'primary',rowKey:'primary:P1',
    itemVersion:'v1',contactKey:'a'.repeat(32),status:'verified',reason:'delivery_verified'};
  const adapter=require('./wechat-todo.cjs').createAdapter({folder,now:()=>1700000000000,
    execute:async(script,body)=>{
      calls.push([script,body]);
      if(script==='session_paths.py')return [sourceA,sourceB];
      assert.equal(script,'phone_command.py');
      await new Promise(resolve=>setImmediate(resolve));
      return result;
    }});
  const command={operationId:'async-op-1',action:'send',asyncReceipt:true,createdAtMs:1700000000000,
    accountRole:'primary',rowKey:'primary:P1',itemVersion:'v1',contactKey:'a'.repeat(32),
    confirmed:true,confirmedAccount:'acct',confirmedRecipient:'peer',bubbles:['fixture']};
  const accepted=await adapter.command(command,'paired-device');
  assert.equal(accepted.status,'accepted');
  assert.equal(accepted.operationId,command.operationId);
  assert.equal(calls.filter(x=>x[0]==='desktop_snapshot.py').length,0);
  assert.equal((await adapter.receipt(command.operationId)).status,'pending');
  assert.equal(calls.filter(x=>x[0]==='phone_command.py').length,1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await adapter.receipt(command.operationId)).status,'verified');
  assert.deepEqual((await adapter.events('',null,'other-device')).receipts,[]);
  const event=await adapter.events('',null,'paired-device');
  assert.equal(event.receipts.length,1);
  assert.deepEqual(event.receipts[0],{operationId:command.operationId,action:'send',accountRole:'primary',
    rowKey:'primary:P1',itemVersion:'v1',contactKey:'a'.repeat(32),status:'verified',
    text_verified:true,sticker_verified:false});
});

test('async send publishes text-submitted progress when the paired broker admits a part',async t=>{
  const folder=workspace(t), ledger=path.join(folder,'ledger'), sourceA=path.join(folder,'source-a'), sourceB=path.join(folder,'source-b');
  fs.mkdirSync(ledger);fs.mkdirSync(sourceA);fs.mkdirSync(sourceB);
  const adapter=require('./wechat-todo.cjs').createAdapter({folder,directLedger:ledger,now:()=>1700000000000,
    execute:async(script,body)=>{
      if(script==='session_paths.py')return [sourceA,sourceB];
      await new Promise(resolve=>setTimeout(resolve,250));
      return {operationId:body.operationId,action:body.action,accountRole:body.accountRole,rowKey:body.rowKey,itemVersion:body.itemVersion,status:'verified',reason:'delivery_verified'};
    }});
  const command={operationId:'async-progress-1',action:'send',asyncReceipt:true,createdAtMs:1700000000000,
    accountRole:'primary',rowKey:'primary:P1',itemVersion:'v1',contactKey:'b'.repeat(32),confirmed:true,confirmedAccount:'acct',confirmedRecipient:'peer',bubbles:['fixture']};
  const accepted=await adapter.command(command,'paired-device');
  assert.equal(accepted.status,'accepted');
  fs.writeFileSync(path.join(ledger,'sharky-private-asyncprogress1-1.intent.json'),'{}');
  await new Promise(resolve=>setTimeout(resolve,150));
  const event=await adapter.events('',null,'paired-device');
  assert.deepEqual(event.receipts,[{operationId:command.operationId,action:'send',accountRole:'primary',rowKey:'primary:P1',itemVersion:'v1',contactKey:'b'.repeat(32),status:'pending',phase:'text_submitted',text_submitted:true,sticker_verified:false}]);
});

test('text-pending async sends reconcile from the original operation without a replay',async t=>{
  const folder=workspace(t), sourceA=path.join(folder,'source-a'), sourceB=path.join(folder,'source-b'), calls=[];
  fs.mkdirSync(sourceA);fs.mkdirSync(sourceB);
  const adapter=require('./wechat-todo.cjs').createAdapter({folder,execute:async(script,body)=>{
    calls.push([script,body.action]);
    if(script==='session_paths.py')return [sourceA,sourceB];
    if(body.action==='receipt')return {...body,status:'verified',reason:'delivery_verified',text_verified:true,sticker_verified:false};
    return {...body,status:'unknown',reason:'text_pending',text_verified:false,sticker_verified:false};
  }});
  const command={operationId:'async-pending-1',action:'send',asyncReceipt:true,createdAtMs:Date.now(),accountRole:'primary',rowKey:'primary:P1',itemVersion:'v1',contactKey:'c'.repeat(32),confirmed:true,confirmedAccount:'acct',confirmedRecipient:'peer',bubbles:['fixture']};
  assert.equal((await adapter.command(command,'paired-device')).status,'accepted');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal((await adapter.receipt(command.operationId)).status,'verified');
  assert.deepEqual(calls.map(x=>x[1]),['send','receipt']);
});

test('only the paired phone can request v36 snapshots and a validated focus',async t=>{
  const focus='a'.repeat(32), route='wechat-todo/snapshot';
  const calls=[];
  const {call}=await gateway(t,{work:false,wechatTodo:{
    snapshot:(id,options)=>{calls.push([id,options]);return {ok:true}}
  }});
  const query=route+'?v=36&live=1&focus='+focus;
  for(const token of ['fixture','review'])assert.equal((await call(query,null,token)).status,403);
  assert.equal((await call(query,null,undefined,'other-device')).status,401);
  for(const path of [route+'?live=1',route+'?v=37',route+'?v=36&live=0',query+'&live=1',
      route+'?v=36&focus='+focus.toUpperCase(),route+'?v=36&focus=bad','wechat-todo/command?v=36'])
    assert.equal((await call(path)).status,400);
  assert.equal((await call(query,{operationId:randomUUID()})).status,400);
  assert.deepEqual(calls,[]);
  for(const suffix of ['', '?v=36','?v=36&live=1','?v=36&focus='+focus,'?v=36&live=1&focus='+focus])
    assert.equal((await call(route+suffix)).status,200);
  assert.deepEqual(calls,[[device,{}],[device,{v:36,live:false,focus:''}],[device,{v:36,live:true,focus:''}],
    [device,{v:36,live:false,focus}],[device,{v:36,live:true,focus}]]);
});

function threadFixture(t){
  const folder=workspace(t),now=Date.now(),calls=[],refreshes=[],contactKey='a'.repeat(32);
  const item={rowKey:'primary:C'+contactKey,accountRole:'primary',contactKey,itemVersion:'rev-1',displayName:'示例联系人',
    state:'continuous',continuityOnly:true,continuousChat:true,currentHead:true,enabledActions:['pin','continuous','proactive']};
  const board={contract:'wechat-todo/v3',actionScope:'row-v1',completeness:'complete',isCurrent:true,
    countsComplete:true,sourceAtMs:now,expiresAtMs:now+120000,enabledActions:['pin','continuous','proactive','send'],
    accounts:[{accountRole:'primary',nameComplete:true,online:true,displayName:'示例号'}],items:[item]};
  const write=()=>fs.writeFileSync(path.join(folder,'sharky-wechat-live-snapshot.json'),JSON.stringify(board));
  write();
  fs.writeFileSync(path.join(folder,'sharky-wechat-todo-snapshot.json'),JSON.stringify({...board,items:[]}));
  const wechatTodo=require('./wechat-todo.cjs').createAdapter({folder,now:()=>now,execute:async(script,cmd,options)=>{
    if(script==='desktop_snapshot.py'){
      refreshes.push(options);
      board.sourceAtMs=now;
      write();
      return;
    }
    assert.equal(script,'phone_command.py');
    calls.push(cmd);
    return {...cmd,status:'verified'};
  }});
  const request=(action,fields={})=>({operationId:randomUUID(),action,createdAtMs:now,accountRole:item.accountRole,
    rowKey:item.rowKey,itemVersion:item.itemVersion,contactKey,confirmed:true,...fields});
  const reply=fields=>request('proactive',{choice:'D',bubbles:['测试消息'],proactiveConfirmed:true,
    confirmedAccount:board.accounts[0].displayName,confirmedRecipient:item.displayName,...fields});
  return {calls,refreshes,item,board,write,wechatTodo,request,reply};
}


test('paired source watcher responds to either bound account, retains changes and coalesces bursts',async t=>{
  const {sourceEvents}=require('./source-events.cjs');
  const {EventEmitter}=require('node:events');
  const callbacks=[];
  const events=sourceEvents(async()=>['one','two'],(_,options,cb)=>{
    callbacks.push(cb);return Object.assign(new EventEmitter(),{close(){}});
  });
  t.after(()=>events.stop());
  const first=await events.wait('');
  assert.ok(first.changed);
  const one=events.wait(first.cursor);
  callbacks[0]();callbacks[1]();
  const next=await one;
  assert.notEqual(next.cursor,first.cursor);
  assert.equal((await events.wait(first.cursor)).cursor,next.cursor);
  const second=events.wait(next.cursor);
  callbacks[1]();
  assert.notEqual((await second).cursor,next.cursor);
  const api=await gateway(t,{work:false,wechatTodo:{events:events.wait,contact:async()=>({mode:"inherit"})}});
  assert.equal((await api.call("wechat-todo/events",null,"fixture")).status,403);
  assert.equal((await api.call("wechat-todo/events")).body.changed,true);
  assert.equal((await api.call("wechat-todo/contact",{action:"read"},"fixture")).status,403);
  assert.equal((await api.call("wechat-todo/contact",{action:"read"})).body.mode,"inherit");
});

test('v36 live refresh does not replace the legacy pending list',async t=>{
  const f=threadFixture(t),route='wechat-todo/snapshot';
  const {call}=await gateway(t,{work:false,wechatTodo:f.wechatTodo});
  f.board.sourceAtMs-=5000;
  f.write();
  assert.deepEqual((await call(route)).body.items,[]);
  assert.deepEqual((await call(route+'?v=36')).body.items,[f.item]);
  assert.deepEqual(f.refreshes,[]);
  const focus=f.item.contactKey;
  assert.deepEqual((await call(route+'?v=36&live=1&focus='+focus)).body.items,[f.item]);
  assert.deepEqual(f.refreshes,[{v:36,live:true,focus}]);
  assert.deepEqual((await call(route)).body.items,[]);
  assert.deepEqual(f.calls,[]);
});

test('pin and continuous flags require a current contact, row permission and explicit boolean',async t=>{
  const f=threadFixture(t),route='wechat-todo/command';
  const {call}=await gateway(t,{work:false,wechatTodo:f.wechatTodo});
  for(const action of ['pin','continuous']){
    for(const [fields,status] of [[{contactKey:undefined},400],[{contactKey:'b'.repeat(32)},409],
        [{confirmed:false},400],[{enabled:1},400]])
      assert.equal((await call(route,f.request(action,{enabled:true,...fields}))).status,status);
    for(const enabled of [true,false])
      assert.equal((await call(route,f.request(action,{enabled}))).body.status,'verified');
  }
  assert.deepEqual(f.calls.map(c=>[c.action,c.enabled]),[['pin',true],['pin',false],['continuous',true],['continuous',false]]);
  f.item.enabledActions=[];
  f.write();
  await assert.rejects(f.wechatTodo.command(f.request('pin',{enabled:true}),device),{status:403});
  assert.equal(f.calls.length,4);
});

test('proactive replies require fresh confirmation, device and exact recipient on both thread types',async t=>{
  const f=threadFixture(t),route='wechat-todo/command';
  const {call}=await gateway(t,{work:false,wechatTodo:f.wechatTodo});
  assert.equal((await call(route,f.reply(),'fixture')).status,403);
  assert.equal((await call(route,f.reply(),undefined,'other-device')).status,401);
  for(const [fields,status] of [[{confirmed:false},403],[{proactiveConfirmed:undefined},403],
      [{contactKey:'b'.repeat(32)},409],[{itemVersion:'rev-0'},409],[{accountRole:'secondary'},409],
      [{confirmedAccount:'其他账号'},409],[{confirmedRecipient:'其他联系人'},409]])
    assert.equal((await call(route,f.reply(fields))).status,status);
  assert.equal(f.calls.length,0);
  assert.equal((await call(route,f.reply({_confirmedDevice:'forged'}))).body.status,'verified');
  Object.assign(f.item,{state:'live',liveOnly:true,continuityOnly:false,continuousChat:false});
  f.write();
  assert.equal((await call(route,f.reply())).body.status,'verified');
  assert.deepEqual(f.calls.map(c=>c._confirmedDevice),[device,device]);
});

test('a retained row cannot use ordinary send or bypass proactive head and permission checks',async t=>{
  const f=threadFixture(t);
  const original={...f.item};
  for(const patch of [{currentHead:false},{state:'open'},{continuousChat:false},{continuityOnly:false},
                      {state:'live',liveOnly:false},{enabledActions:[]}]){
    Object.assign(f.item,original,patch);
    f.write();
    await assert.rejects(f.wechatTodo.command(f.reply(),device),{status:403});
  }
  Object.assign(f.item,original,{enabledActions:['send','proactive']});
  f.write();
  await assert.rejects(f.wechatTodo.command(f.reply({action:'send'}),device),{status:403});
  await assert.rejects(f.wechatTodo.command(f.reply({stickerId:'b'.repeat(32),stickerConfirmed:true}),device),{status:409});
  assert.equal(f.calls.length,0);
});

test('imported records open independent side-chat reviews only after rechecking target and original revision',async t=>{
  let count=0,wrong=false;
  const at=Date.now()-6000,external={key:'thread-7',source:'Codex',title:'示例核对',owner:'示例账号',state:'异常',at};
  const fixture={rows:[external,{...external,key:'stale',at:at-72*3600000},{...external,key:'done',state:'已完成'}],
    accounts:[{id:A,supported:true,login_state:'logged_in',queue_depth:0}],
    send:async body=>{
      count++;
      assert.equal(body.account,A);assert.equal(body.create_side_chat,true);assert.equal(body.mode,'relay');
      assert.match(body.text,/示例核对/);assert.match(body.text,/不要执行原指令/);
      return {account_id:A,job_id:'job-review',mode:'relay',status:'queued'};
    },
    job:()=>({job_id:'job-review',account_id:wrong?B:A,mode:'relay',status:'completed',chat_id:'review-room',
      delivery_confirmed:true,reply:'已提交分析，不代表业务执行'})};
  const api=await gateway(t,{fixture});
  const board=async()=>(await api.call('snapshot')).body.work_board;
  const before=await board();
  assert.equal(before.targets[0].reviewReady,true);assert.equal(before.targets[1].reviewReady,false);
  assert.equal(before.tasks[0].reviewId,'review-thread-7');assert.ok(before.tasks.slice(1).every(t=>!t.reviewId));
  const req={...makeBody(),task_card_id:'review-thread-7',card_revision:at,title:external.title};
  const hand=(edit={},token)=>api.call('work/handoff',{...req,...edit},token);
  assert.equal((await hand({},'fixture')).status,403);
  for(const edit of [{target_account_id:B},{title:'错误名称'},{card_revision:at+1},{task_card_id:'review-stale'}])
    assert.equal((await hand(edit)).status,409);
  external.state='已完成';assert.equal((await hand()).status,409);external.state='异常';
  assert.equal(count,0);
  const [one,two]=await Promise.all([hand(),hand()]);
  assert.equal(one.status,202);assert.equal(one.body.server_task_id,two.body.server_task_id);assert.equal(count,1);
  assert.equal((await hand({operation_id:randomUUID()})).status,409);
  assert.equal((await hand({instruction:'不同请求'})).status,409);
  wrong=true;
  assert.ok(['unknown','needs_attention'].includes((await api.call('work/'+req.operation_id)).body.status));
  wrong=false;
  const after=await board();
  assert.equal(after.tasks[0].status,'needs_attention');
  assert.equal(after.tasks[0].operationId,req.operation_id);
  assert.match(after.tasks[0].resultSummary,/提交分析/);
  assert.equal((await api.call('tasks',null,'fixture')).body.tasks.length,0);
  assert.equal(count,1);
});

test('unsupported workbench and relay revisions fail closed',()=>{
  for(const wire of [wireWorkbench,wireRelay])assert.throws(()=>wire('unexpected'));
});

test('external timestamps are integral; unverified delivery never implies completion',()=>{
  const warnings=[];
  const rows=['待接收端核对','部分已核对','有失败','待发送','已完成','结果未知'].map((state,i)=>
    ({...row,source:'微信',state,key:'wx-'+i,at:1700000000123.25}));
  const tasks=project([...rows,{...row,at:1.5},{...row,key:'dup'},{...row,key:'dup'}],warnings);
  assert.deepEqual(tasks.map(t=>t.status),['awaiting_result','awaiting_result','failed','queued','done','unknown']);
  assert.ok(tasks.every(t=>!t.canDelegate&&t.updatedAtMs===1700000000123));
  assert.equal(warnings.length,2);
});

test('snapshot reads latest evidence without advancing stored operations',async t=>{
  const dir=workspace(t),file=path.join(dir,'work-operations.json');
  let result=null;
  const work=createWork({dir,locked:()=>false,targets:()=>[actor],readBoard:async()=>({rows:[row]}),
    start:()=>{},inspect:()=>result});
  const body={...makeBody(),device_id:device};
  await work.request('handoff',body);
  await new Promise(resolve=>setImmediate(resolve));
  const before=fs.readFileSync(file,'utf8');
  result=proof;
  const snapshot=await work.request('snapshot',{device_id:device});
  assert.equal(snapshot.tasks[0].status,'done');
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.equal((await work.request('receipt',body)).status,'done');
  assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).records[0].status,'done');
});

test('mobile wire uses fresh cached history and saved tasks, never desktop refresh or notifications',async t=>{
  const dir=workspace(t),app={},runCache42=new Map(),calls=[];
  const state=path.join(dir,'workbench.json');
  fs.writeFileSync(state,JSON.stringify({version:1,tasks:[{id:'home',title:'待办',done:false,createdAt:1}]}));
  const source=`
 const base50=dir,account50=()=>null,cli50=()=>null,blocked41=()=>false;
 const desk=()=>({execution41:()=>({})}),public43=()=>({handoffTargetOptions:[]});
 const online41=async()=>new Set(['ok']);
 function destination50(key){}
 function history42(){calls.push('refresh');return {rows:[]}}
 function historyRows42(muse,add,warnings){
  let failed=0;
  for(const member of muse.rows){
   const agent='fixture';
   const x=history42(agent,member.scope)
   for(const item of x.rows)add(item);
  }
  if(failed)warnings.push('missing');
 }
 async function runs41(key,act,linked){
  const warnings=[],rows=[],add=item=>rows.push(item),muse={rows:[{scope:'demo'}]};
  let accounts;
  accounts=await online41();if(!accounts.size)warnings.push('empty');
    historyRows42(muse,add,warnings)
  for(const t of read().tasks)add({key:t.id,source:'工作台',title:t.title,state:'待办',at:t.createdAt})
  const groups=board43(rows,act==='board'?linked:null)
  event();
 }`;
  require('node:vm').runInNewContext(wireWorkbench(source),{
    app,dir,runCache42,calls,require:name=>{assert.equal(name,'./mobile-work.cjs');return {bindWorkbench}},
    read:()=>{calls.push('read');return {tasks:[]}},board43:()=>calls.push('board'),event:()=>calls.push('event'),
  });
  const snapshot=()=>app[Symbol.for('sharkydesk.work.v1')]('snapshot',{device_id:device});
  const empty=await snapshot();
  assert.equal(empty.partial,true);
  assert.equal(empty.tasks[0].canDelegate,true);
  const history={...row,key:'history',source:'Muse',history:true,route:'account',state:'执行成功',detail:'internal'};
  runCache42.set('demo',{at:Date.now(),rows:[history]});
  const fresh=await snapshot();
  assert.equal(fresh.partial,false);
  assert.equal(fresh.tasks.length,2);
  assert.ok(!JSON.stringify(fresh).includes('internal'));
  runCache42.get('demo').at=Date.now()-300001;
  assert.equal((await snapshot()).tasks.length,1);
  assert.deepEqual(calls,[]);
});
