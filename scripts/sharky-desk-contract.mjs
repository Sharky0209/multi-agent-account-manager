import assert from "node:assert/strict";
import {build} from "esbuild";
const result=await build({entryPoints:["src/deskContract.ts"],write:false,format:"esm"});
const {getDeskAvailability:check,handoffStatusLabel,validBoard}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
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
assert.equal(handoffStatusLabel("unknown"),"结果待核对");
console.log("Desk protocol, identity, snapshot and freshness gates passed");
