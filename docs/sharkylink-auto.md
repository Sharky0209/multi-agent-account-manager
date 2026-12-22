# SharkyLink 免扫码认领与联通验收

以 PC 端 src/relay/mobile/sharkydesk-mobile-v1.md 和 CONTRACT.md 为准。移动端固定访问 https://aaa.tail324d03.ts.net/sharkydesk-mobile/v1 ，不跟随重定向。

1. Sharky 安排安装。手机进入前台后自动生成并持久保存随机 UUID v4。君迁只需保持应用在前台，无需扫码或输入任何信息。
2. 仅在目标手机就绪且确认没有其他待认领客户端时，Sharky 在电脑 D:/SharkyPet-Recover-20261220 执行 `node src/relay/mobile/device-claims.cjs arm-any 60`。首个合法请求绑定其 X-Device-Id，成功立即关窗。默认 60 秒，最长 120 秒，不周期重开。超时未认领由 Sharky 核实状态后重新开窗。只有真机显示「已连」后才确认联通。
3. 未授权手机在前台收到 403 CLAIM_WINDOW_CLOSED（未开窗、超时、已关或已有绑定）后等 6 秒重试，429 RATE_LIMITED 等 60 秒，400 等 120 秒。POST /device-claims 使用 X-Device-Id 和 JSON 空对象，不带 Bearer。只接受 201、ok、匹配 device_id、Bearer 和有效 access_token。收到后立即保存到 iOS Keychain 或 Android Keystore 保护的存储。不记录响应、令牌或请求头。
4. 已授权手机用 Bearer 和同一 X-Device-Id 访问 GET /status 与 GET /snapshot。前台每 60 秒、回到前台和手动重连时刷新。延迟是状态请求耗时。最近同步是本次运行内最后一次成功读取账号及任务快照的时间，不表示已写回本地账号或同步了所有聊天。
5. 电脑任务与剧场在连接详情中。显式选择已完成任务及支持的另一目标 UUID，POST /theater/relay 提交一次接力，202 只表示受理。保存 operation_id，后续 GET /tasks/:operation_id 查原任务。任务列表来自 /snapshot 内最近 100 条 /tasks 持久快照。不自动重发，不申请 reviewer 权限。
6. 若机器已认领但响应丢失或授权失效，先在电脑端检查 status 和手机安全存储，再由本机操作人处理恢复。手机不自动撤销、清除授权或换 ID。不要把令牌发进聊天。
