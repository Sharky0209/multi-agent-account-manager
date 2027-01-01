import assert from 'node:assert/strict';
import {build} from 'esbuild';

const result = await build({
  entryPoints: ['src/ui/fleetModel.ts'],
  write: false,
  format: 'esm',
  logLevel: 'silent',
});
const {fleetMerge} = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));

const now = Date.parse('2027-01-01T09:00:00+08:00');
const groups = [
  {key:'needs_action', title:'待处理', items:[]},
  {key:'in_progress', title:'进行中', items:[]},
  {key:'waiting', title:'等待', items:[]},
  {key:'watching', title:'观察', items:[]},
  {key:'done', title:'完成', items:[]},
];
function board(overrides = {}) {
  return {
    updatedAt:'2027-01-01 07:00',
    basics:{calendar:'日历',gmail:'邮件',weather:'天气'},
    agenda:[{time:'2027-01-01 09:00',label:'测试日程'}],
    serverVersion:106,
    blockers:[],
    resolvedRecent:[
      {id:3,title:'登录闲鱼导出登录态，闲鱼监控才能试跑',detail:'',accountCode:'D',resolvedAt:'2026-12-29T02:55:06.000Z'},
      {id:48,title:'[测试] X transport 回写测试 20270101',detail:'',accountCode:'X',resolvedAt:'2027-01-01T01:10:06.737Z'},
    ],
    groups: groups.map(g => ({...g, items:[]})),
    ...overrides,
  };
}
function item(title, owner='D', detail='') {
  return {title, owner, detail};
}
function firstGroupWith(items) {
  return groups.map((g,i) => i === 0 ? {...g, items} : {...g, items:[]});
}

let b = board({groups:firstGroupWith([item('登录闲鱼导出登录态，闲鱼监控才能试跑')])});
let merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 0, 'unique old Dash item should be suppressed by resolvedRecent');

b = board({
  groups:firstGroupWith([item('Dee 五项未满：同步密码超时，需君迁本人输密码', 'D')]),
  blockers:[{id:11,version:64,status:'open',accountCode:'D',title:'Dee 五项未满：同步密码超时，需君迁本人输密码'}],
});
merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 1, 'same-key open blocker must prevent suppression');

b = board({
  updatedAt:'2027-01-01 07:00',
  resolvedRecent:[
    {id:48,title:'[测试] X transport 回写测试 20270101',detail:'',accountCode:'X',resolvedAt:'2026-12-31T17:10:06.737Z'},
  ],
  groups:firstGroupWith([item('[测试] X transport 回写测试 20270101', 'X', 'last_verified_at 2027-01-01 07:00')]),
});
merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 1, 'reverified after resolve must remain');

b = board({groups:firstGroupWith([
  item('同名旧卡', 'D'),
  item('同名旧卡', 'D'),
])});
merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 2, 'ambiguous duplicate items must not be suppressed');

b = board({
  groups:firstGroupWith([item('登录闲鱼导出登录态，闲鱼监控才能试跑')]),
  resolvedRecent:[{id:3,title:'登录闲鱼导出登录态，闲鱼监控才能试跑',accountCode:'',resolvedAt:'2026-12-01T02:55:06.000Z'}],
});
merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 1, 'resolvedRecent outside 14 days must not suppress');

b = board({groups:firstGroupWith([item('登录闲鱼导出登录态，闲鱼监控才能试跑', 'A')])});
merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 1, 'owner mismatch must not suppress');

b = board({
  groups:firstGroupWith([item('登录闲鱼导出登录态，闲鱼监控才能试跑', '')]),
  resolvedRecent:[{id:3,title:'登录闲鱼导出登录态，闲鱼监控才能试跑',accountCode:'',resolvedAt:'2026-12-29T02:55:06.000Z'}],
});
merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 1, 'missing owner must not be treated as unique owner match');

b = board({
  updatedAt:'2027-01-01 07:00',
  groups:firstGroupWith([item('登录闲鱼导出登录态，闲鱼监控才能试跑')]),
  serverVersion:107,
  blockers:[{id:3,version:2,status:'open',accountCode:'D',title:'登录闲鱼导出登录态，闲鱼监控才能试跑'}],
});
merged = fleetMerge(undefined, b, now);
assert.equal(merged.groups[0].items.length, 1, 'new reportBlocker/open same key must restore card');

console.log('fleetModel Dash tombstone tests passed');
