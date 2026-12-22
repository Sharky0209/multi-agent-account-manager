> 历史设计草案，未部署的接口不作为验收依据。当前实现请看 [SharkyLink 免扫码认领](sharkylink-auto.md)。

# SharkyDesk 与 Sharky 移动端同步契约 v1

交接对象为 SharkyDesk 本机 Codex。0.9.18 移动端实现本机账号、头像和任务操作。以下是双端约定草案，尚未接入真实电脑。未配对时必须显示未连接，不能将本机状态标为电脑已同步。

## 传输和配对

- SharkyDesk 提供 HTTPS 服务，根路径为 `/sharky/v1`。手机主动连接用户指定的局域网或私有网络地址，无需公网入口或中继。必须校验系统信任链与主机名，或在本机配对二维码中带入并校验服务器证书指纹。不接受重定向。
- 电脑显式开启配对，显示含 endpoint、deskId、一次性随机码和 expiresAtMs 的二维码，码至少 128 位、120 秒有效、用后作废。手机 POST /pair 提交 `{code,deviceId,deviceName}`，电脑确认后返回 `{deskId,deviceId,accessToken,expiresAtMs,scopes}`。令牌随机 256 位，按设备撤销，存系统安全存储。过期重新配对。DELETE /devices/{deviceId} 解绑并立即失效。
- 后续请求使用 Authorization Bearer 和 X-Device-Id。权限为 fleet.read、avatar.sync、messages.read、messages.send、relay.execute、tasks.read、tasks.review，电脑按设备授予。禁止将原始 Cookie、登录令牌、账号凭据、代理配置、私聊内容或本地文件路径同步出去。认证材料不得进入 URL、日志、备份、截图。
- UTF-8 JSON，时间均为 Unix 毫秒，ID 为不透明字符串。所有写请求需要 Idempotency-Key（每次用户意图一个 UUID，重试沿用）。同设备同 key 同载荷至少 7 天内返回同一结果，异载荷报 409。POST 异步操作返回 HTTP 202 和 `{operationId,state:"queued"}`。GET /operations/{operationId} 返回 `{operationId,state,result,error,updatedAtMs}`，state 为 queued、running、succeeded、failed 或 cancelled。断线先查原操作，不自动重发、重复派单或重复验收。
- 错误统一 `{"error":{"code":"revision_conflict","message":"任务已变更","retryable":false,"requestId":"..."}}`。400 参数错误，401 令牌无效，403 越权，404 无记录，409 冲突，410 游标失效，422 账号不可用，429 限流，503 电脑暂不可用。429、503 遵循 Retry-After 和 1 至 60 秒退避。不得返回原始异常正文。

## 快照和增量

GET /status 返回 `{deskId,serverTimeMs,protocolVersion:1,deskOnline,devSpaceOnline,lastSyncAtMs,capabilities}`。电脑和 DevSpace 状态独立，连续两次 15 秒心跳超时标为离线。GET /snapshot 返回一致性快照 `{deskId,cursor,accounts,groups,tasks,relayRuns,updatedAtMs}`。GET /events?after={cursor}&limit=100&waitSec=25 长轮询，返回 `{events,nextCursor,hasMore}`。按顺序应用并持久化游标，空页保持游标。410 才重新取全量，删除也必须发事件。

事件包含 eventId、kind、entityId、revision、occurredAtMs、originDeviceId、data。kind 枚举 account.upsert、avatar.changed、group.upsert、message.upsert、relay.upsert、task.upsert、operation.upsert、entity.deleted。data 为完整对象，删除时为 `{entityType,id}`。按 deskId + eventId 去重，按对象 revision 单调递增合并，旧事件不能覆盖新记录。更换电脑隔离缓存。任务和群消息在两端产生都必须入事件流。

## 账号和头像

GET /accounts 返回 `{accounts,updatedAtMs}`。一次取全舰队，验收目标 12 个，协议不硬编码数量。账号示例

```json
{"accountId":"acct-dee","providerId":"muse","alias":"Muse D · Dee","officialName":"Dee","login":"authenticated","presence":"online","quota":[{"kind":"plan","usedPercent":38,"resetAtMs":1800000000000},{"kind":"extra","usedPercent":null,"resetAtMs":null}],"avatarRevision":4,"avatarSyncedAtMs":1799990000000,"updatedAtMs":1799999999000,"revision":17}
```

login 为 authenticated、logged_out、unknown。presence 为 online、offline、limited、connecting、unknown。quota 为日、周或套餐等独立窗口，kind 为 plan、extra、day 或 week。百分比始终指已用，范围 0 至 100，缺失值为 null。设备时间按当地时区展示。POST /accounts/refresh 提交 `{accountIds:[...]}`，结果包含逐号状态及失败原因。电脑端 ID 与手机 providerId + uuid 显式绑定，不按别名或列表位置认领。电脑登录成功不改变手机 Cookie 登录态。

POST /avatars/sync 提交 `{accountIds:["acct-dee"]}`，全部同步显式传递全部 ID。结果为 `{items:[{accountId,state,avatarRevision,syncedAtMs,reason}]}`，state 为 updated、unchanged、failed。电脑使用 officialAvatar 探针校验账号和登录态，只取静态图。GET /accounts/{accountId}/avatar 按 If-None-Match 返回 304 或 200、ETag 和 112×112 WebP/PNG 二进制，编码成 data URL 后不超过 90000 字符。手机校验 MIME、解码和像素尺寸，重提身份色后原子替换头像、颜色和同步时间。失败保留旧值，显示上次成功时间。事件只带版本和时间，不推送原图。

## 传话、群聊和双 Muse 剧场

- GET /groups 返回 `{groups:[{groupId,name,memberAccountIds,revision}]}`。GET /groups/{groupId}/messages?before={messageId}&limit=50 返回 `{messages,hasMore}`，按 seq 升序展示。消息包含 messageId、clientMessageId、groupId、seq、senderAccountId、targetAccountIds、text、replyTo、runId、hop、status、createdAtMs、revision。未读游标 PUT /groups/{groupId}/read 提交 `{throughSeq}`，按设备记录并取最大值。
- POST /messages 提交 `{clientMessageId,groupId,targetAccountIds,text,replyTo}`。单人传话只填一个目标，必须是已授权群成员。返回操作的 result 含 messageId。状态 queued、sent、replied、needs_auth、failed。电脑为每对 groupId + accountId 维护独立对话，会话不跨群，不进入主聊。回复需绑定本轮 ID，不采集历史主聊。离线保留草稿，用户确认才发送。
- POST /relay-runs 提交 `{groupId,memberAccountIds:[a,b],firstAccountId:a,prompt,maxHops:3,taskId}`。剧场要求两个不同且已登录的 Muse 成员。maxHops 为 1 至 5 或 0（无限），0 不得用默认值覆盖。按上一跳回复 @下一人串行执行，保留重复回环熔断。返回 result 含 runId。GET /relay-runs/{runId} 返回 `{runId,groupId,taskId,state,maxHops,hops,revision}`，hops 各含 hop、accountId、messageId、state、error。POST /relay-runs/{runId}/stop 提交空对象，POST /relay-runs/{runId}/retry 提交 `{hop,expectedRevision}`。停止后禁止调度新跳，重试前认领已有回复。

## WORK 和验收

- GET /tasks?groupId={groupId} 返回 `{tasks}`。每项含 taskId、groupId、title、ownerAccountId、status、reviewState、deliverables、updatedAtMs、revision。status 为 todo、in_progress、blocked、done。reviewState 为 none、pending、accepted、changes_requested。交付物仅传 artifactId、label、mime、size、sha256。GET /artifacts/{artifactId} 按任务授权下载并核对长度与摘要，禁止任意路径读取。
- POST /tasks 提交 `{groupId,title,ownerAccountId}`。PATCH /tasks/{taskId} 提交 `{expectedRevision,status,ownerAccountId}`，未传字段不修改。电脑交付后置 pending 并发送 task.upsert。手机待验收优先显示 pending，不能仅凭附件个数推断远端状态。
- POST /tasks/{taskId}/reviews 提交 `{expectedRevision,decision:"accepted",comment,artifactIds}`。电脑在同一事务核对版本、交付物及权限，通过后保存验收记录、更新为 accepted + done 并发事件。退回使用 changes_requested，必须有说明，回到 in_progress。返回 `{reviewId,task,reviewerDeviceId,reviewedAtMs}`。409 拉取最新版本、重新确认，不覆盖另一端结果。

## 双端联调验收

1. 配对、撤销、过期、断线恢复。核对两端 12 个稳定 ID、登录、额度、重置时间及最后同步时间。
2. 单号与全量头像，覆盖更换、304、错名、断线和登录过期。失败后原头像和颜色不变。
3. 从手机发送唯一测试串，电脑只收一次。两群共用同一成员，回复只回原群。测试双 Muse 三跳、无限跳、停止、失败重试，核对每跳消息与 taskId。
4. 电脑提交两份交付物，手机先退回再验收，核对双端状态、摘要、事件去重、同时验收冲突与重启恢复。
5. 验收证据仅记录脱敏 ID、时间、状态、数量和结果，不记录真实内容。离线样例或 HTTP mock 不作为双端实连证明。
