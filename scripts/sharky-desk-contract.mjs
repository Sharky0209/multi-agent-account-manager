import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({entryPoints:["src/deskContract.ts"],write:false,format:"esm"});
const {getDeskAvailability:check,handoffStatusLabel,validBoard,normalizeBoard}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const at=Date.now();
const target={id:"aaaaaaaa-1111-4444-aaaa-000000000001",name:"Sharky",provider:"Muse",sharky:true,ready:true};
const board={protocol:1,observedAt:at,partial:false,targets:[target],tasks:[],operations:[]};
const valid={online:true,protocol:1,summary:{board},capabilities:["work_handoff","work_status","work_snapshot"]};
assert.equal(check(undefined).ready,false);
assert.equal(check({...valid,capabilities:["tasks"]}).ready,false);
assert.deepEqual(check({...valid,capabilities:["tasks"]}).missing,["work_handoff","work_status","work_snapshot"]);
assert.equal(check(valid).ready,true);
for(const change of [{online:false},{protocol:undefined},{protocol:2},{summary:{}},{workError:"WORK_LOCKED"},{capabilities:["work_snapshot","work_status"]}]){
 assert.equal(check({...valid,...change}).ready,false);
}
assert.equal(check(valid,"",at+120001).ready,false);
assert.equal(check({...valid,summary:{board:{...board,partial:true}}}).reason,"仅同步部分来源");
assert.equal(validBoard({...board,targets:[target,target]}),false);
assert.equal(validBoard({...board,tasks:[{id:"x",status:"maybe"}]}),false);
const task={id:"task",title:"测试",source:"工作台",owner:"本机",status:"needs_attention",updatedAtMs:at,canDelegate:true};
const ext={...task,id:"external",source:"微信",status:"unknown",updatedAtMs:at+.125,canDelegate:false};
const live={...board,tasks:[task,ext]};
assert.equal(validBoard(live),false);
const recovered=normalizeBoard(live);
assert.equal(check({...valid,summary:{board:recovered}}).ready,true);
assert.equal(recovered.tasks.length,2);
assert.equal(recovered.tasks[1].updatedAtMs,at);
assert.equal(recovered.partial,false);
assert.equal(ext.updatedAtMs,at+.125);
for(const invalid of [[{...task,updatedAtMs:at+.5}],[{...ext,operationId:"op"}],[{...ext,canDelegate:true}],
                       [{...ext,updatedAtMs:NaN}],[{...task,status:"unsupported"}],[task,task]]){
  const clean=normalizeBoard({...board,tasks:[...invalid,{...task,id:"keep"}]});
  assert.deepEqual(clean.tasks.map(t=>t.id),["keep"]);
  assert.ok(clean.partial);
  assert.equal(normalizeBoard({...board,tasks:invalid}),null);
}
assert.equal(normalizeBoard({...live,targets:[target,target]}),null);
assert.equal(normalizeBoard({...live,protocol:2}),null);
assert.match(check({...valid,workError:"INVALID_SNAPSHOT"}).reason,/格式异常/);
assert.equal(handoffStatusLabel("unknown"),"结果待核对");
console.log("Desk protocol, identity, snapshot and freshness gates passed");
