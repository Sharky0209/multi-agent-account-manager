import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {build} from "esbuild";
const result=await build({entryPoints:["src/workReceipt.ts"],write:false,format:"esm"});
const {readWorkReceipt:read}=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const prior={operationId:"a",targetAccountId:"b",updatedAtMs:0,status:"unknown"};
const r={operation_id:"a",task_card_id:"card",target_account_id:"b",protocol:1,service:"sharkydesk-mobile",server_task_id:"job",updated_at:1,status:"pending"};
const queued=read(r,"card",prior);
assert.equal(queued.status,"queued");
const done={...r,updated_at:3,status:"completed",result_summary:"ok",evidence:"readback ok"};
assert.equal(read(done,"card",queued).status,"done");
for(const bad of [{operation_id:"x"},{target_account_id:"x"},{task_card_id:"x"},{server_task_id:"x"},{updated_at:0},{status:"bogus"},{result_summary:null},{evidence:""}])
 assert.throws(()=>read({...done,...bad},"card",queued));
const rust=await readFile("src-tauri/src/sharky_link.rs","utf8");
assert.ok(!rust.includes("/complete"));
console.log("Receipt binding and terminal evidence passed");
