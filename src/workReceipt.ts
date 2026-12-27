import type {GroupTaskCard,SharkyWorkStatus} from "./types";
type Handoff=NonNullable<GroupTaskCard["handoff"]>;
const phases=new Map<string,SharkyWorkStatus>(Object.entries({
 needs_attention:"needs_attention",pending:"queued",in_progress:"running",completed:"done",success:"done",cancelled:"expired",
 queued:"queued",assigned:"assigned",running:"running",awaiting_result:"awaiting_result",
 done:"done",failed:"failed",expired:"expired",unknown:"unknown"
} as const));
export function readWorkReceipt(r:Record<string,unknown>,cardId:string,prior:Handoff):Handoff {
 const status=phases.get(String(r.status));
 const summary=typeof r.result_summary==="string"?r.result_summary.trim():null;
 if(r.service!=="sharkydesk-mobile"||r.protocol!==1||r.operation_id!==prior.operationId||
    r.task_card_id!==cardId||!prior.targetAccountId||r.target_account_id!==prior.targetAccountId||
    typeof r.server_task_id!=="string"||!r.server_task_id.trim()||
    (prior.serverTaskId&&prior.serverTaskId!==r.server_task_id)||!status||
    (["done","failed","expired"].includes(prior.status)&&status!==prior.status)||
    (["assigned","running","awaiting_result"].includes(prior.status)&&status==="queued")||
    (["running","awaiting_result"].includes(prior.status)&&status==="assigned")||
    (prior.status==="awaiting_result"&&status==="running")||
    typeof r.updated_at!=="number"||!Number.isSafeInteger(r.updated_at)||r.updated_at<=0||
    r.updated_at<prior.updatedAtMs||(r.updated_at===prior.updatedAtMs&&status!==prior.status)||
    (["done","failed","expired"].includes(status)&&!summary)||
    (status==="done"&&(typeof r.evidence!=="string"||r.evidence.trim().length<8)))
   throw Error("交接回执无法核验");
 return {operationId:prior.operationId,targetAccountId:prior.targetAccountId,serverTaskId:r.server_task_id,
   status,updatedAtMs:r.updated_at,resultSummary:summary};
}
