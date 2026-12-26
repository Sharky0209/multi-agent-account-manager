import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const rust = await readFile("src-tauri/src/sharky_link.rs", "utf8");
const types = await readFile("src/types.ts", "utf8");
const main = await readFile("src/main.ts", "utf8");
const docs = await readFile("docs/SHARKY_DESK_WORK_HANDOFF_CONTRACT.md", "utf8");

for (const path of ["/work/handoff", "/work/{operation_id}", "/work/{operation_id}/complete"]) {
  assert.ok(docs.includes(path), `missing documented endpoint ${path}`);
}
for (const action of ["handoff", "work-status"]) {
  assert.match(rust, new RegExp(`action == "${action}"`));
}
for (const field of ["operation_id", "task_card_id", "target_account_id", "instruction"]) {
  assert.match(rust, new RegExp(`p\\["${field}"\\]`));
}
for (const status of ["queued", "assigned", "running", "awaiting_result", "done", "failed", "expired", "unknown"]) {
  assert.match(types, new RegExp(`"${status}"`));
}
assert.match(types, /operationId: string/);
assert.match(types, /serverTaskId\?: string/);
for (const [from, to] of [["pending", "queued"], ["in_progress", "running"], ["completed", "done"], ["cancelled", "expired"]]) {
  assert.match(main, new RegExp(`${from}: "${to}"`));
}
assert.match(main, /work-status/);
assert.match(main, /setTimeout\(poll, 8000\)/);
console.log("Sharky handoff contract regression passed");

assert.ok(!rust.includes("/complete"), "only Desk can confirm completion");
