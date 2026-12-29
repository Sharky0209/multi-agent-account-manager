import type {SharkyWorkStatus} from "./types";

export type WorkTarget = {
  id: string;
  name: string;
  provider: string;
  sharky: boolean;
  ready: boolean;
  reason?: string;
  reviewReady?: boolean;
};
export type DeskTask = {
  id: string;
  title: string;
  source: string;
  sourceState?: string;
  owner: string;
  status: SharkyWorkStatus;
  updatedAtMs: number;
  canDelegate: boolean;
  reviewId?: string;
  reviewState?: string;
  operationId?: string;
  resultSummary?: string;
};

export type DeskBoard = {
  protocol: 1;
  observedAt: number;
  partial: boolean;
  targets: WorkTarget[];
  tasks: DeskTask[];
  operations: Record<string,unknown>[];
};

export type DeskStatus = {
  online: boolean;
  device: string;
  ms: number;
  pending?: boolean;
  http?: number;
  protocol?: number;
  capabilities?: string[];
  workError?: string;
  summary?: {
    at: number;
    count: number;
    targets: {id:string;name:string}[];
    jobs: {id:string;status:string;account:string}[];
    board?: DeskBoard | null;
  };
};

const requiredCapabilities = ["work_handoff","work_status","work_snapshot"] as const;
const key = /^[a-zA-Z0-9_-]{1,100}$/;
const account = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const phases = new Set(["needs_attention","queued","assigned","running","awaiting_result","done","failed","expired","unknown"]);

function validTask(task: DeskTask) {
  return !!task && typeof task.id==="string" && key.test(task.id) && phases.has(task.status) &&
    typeof task.title==="string" && !!task.title.trim() && typeof task.source==="string" && typeof task.owner==="string" &&
    Number.isSafeInteger(task.updatedAtMs) && task.updatedAtMs>0 && typeof task.canDelegate==="boolean" &&
    (task.reviewId==null || typeof task.reviewId==="string" && task.reviewId==="review-"+task.id && key.test(task.reviewId)) &&
    (task.operationId==null || typeof task.operationId==="string" && key.test(task.operationId)) &&
    (task.resultSummary==null || typeof task.resultSummary==="string");
}

// Older desks multiply fractional SQLite seconds by 1000. Only external
// timeline entries may lose sub-millisecond precision. Never alter a revision
// used for handoff or receipt matching, or choose between duplicate IDs.
export function normalizeBoard(board: DeskBoard): DeskBoard | null {
  if (!Array.isArray(board.tasks)) return null;
  const seen=new Set<string>(), ambiguous=new Set<string>();
  for (const row of board.tasks) {
    if (seen.has(row?.id)) ambiguous.add(row?.id);
    seen.add(row?.id);
  }
  const tasks: DeskTask[]=[];
  for (const row of board.tasks) {
    if (!row || ambiguous.has(row.id)) continue;
    const task=row.source==="微信" && row.canDelegate===false && row.operationId==null && Number.isFinite(row.updatedAtMs)
      ? {...row,updatedAtMs:Math.trunc(row.updatedAtMs)} : row;
    if (validTask(task)) tasks.push(task);
  }
  if (board.tasks.length && !tasks.length) return null;
  if (typeof board.partial!=="boolean") return null;
  const next={...board,tasks,partial:board.partial || tasks.length!==board.tasks.length};
  return validBoard(next)?next:null;
}

export function validBoard(board: DeskBoard | null | undefined): board is DeskBoard {
  if (!board || board.protocol!==1 || !Number.isSafeInteger(board.observedAt) || board.observedAt<=0 ||
      typeof board.partial!=="boolean" || !Array.isArray(board.targets) || !Array.isArray(board.tasks) ||
      !Array.isArray(board.operations)) return false;
  const targets=new Set<string>(), tasks=new Set<string>();
  for(const target of board.targets) {
    if(!target || typeof target.id!=="string" || !account.test(target.id) || targets.has(target.id) ||
      typeof target.name!=="string" || !target.name.trim() || typeof target.provider!=="string" ||
      (target.reviewReady!=null && typeof target.reviewReady!=="boolean") ||
      typeof target.ready!=="boolean" || typeof target.sharky!=="boolean" ||
      (target.reason!=null && typeof target.reason!=="string"))return false;
    targets.add(target.id);
  }
  for(const task of board.tasks) {
    if(!validTask(task) || tasks.has(task.id))return false;
    tasks.add(task.id);
  }
  return board.targets.filter(t=>t.sharky).length<=1 && board.operations.every(op=>op&&typeof op==="object");
}

export function getDeskAvailability(status: DeskStatus | undefined,error="",now=Date.now()) {
  const missing=requiredCapabilities.filter(k=>!status?.capabilities?.includes(k));
  function result(ready:boolean,reason:string){return {ready,reason,missing}}
  if(!status || !status.online)return result(false,error || (status?"电脑服务离线":"电脑服务未连接"));
  if(status.workError==="WORK_LOCKED")return result(false,"请在电脑解锁 SharkyDesk");
  if(status.workError==="STALE")return result(false,"快照已过期，请刷新并核对时钟");
  if(status.workError==="INVALID_SNAPSHOT")return result(false,"任务数据格式异常，请刷新");
  if(status.workError)return result(false,"已连接电脑，工作台读取失败，请重试");
  if(!status.capabilities?.includes("work_snapshot"))return result(false,"电脑已连接，尚未开放工作台同步");
  if(status.protocol!==1)return result(false,"工作台协议不匹配，请检查两端版本");
  const board=status.summary?.board;
  if(!validBoard(board))return result(false,"工作台数据不完整，请刷新");
  if(now-board.observedAt>120000 || board.observedAt-now>60000)return result(false,"快照已过期，请刷新并核对时钟");
  if(missing.length)return result(false,"已取得任务，电脑尚未开放交接");
  if(!board.targets.some(t=>t.ready))return result(false,"请在电脑核验可用的处理账号");
  return result(true,board.partial?"仅同步部分来源":"电脑工作台已同步");
}

export function handoffStatusLabel(status: SharkyWorkStatus) {
  return ({
    needs_attention:"待处理",queued:"已排队",assigned:"已分配",running:"执行中",
    awaiting_result:"等待结果",done:"已完成",failed:"执行失败",expired:"已过期",unknown:"结果待核对",
  })[status];
}
export function workBucket(status:SharkyWorkStatus) {
  return ({needs_attention:0,failed:0,expired:4,unknown:3,queued:2,assigned:1,running:1,awaiting_result:3,done:4})[status];
}
