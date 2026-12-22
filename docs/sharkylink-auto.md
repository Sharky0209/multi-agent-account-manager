# SharkyLink 免扫码认领与联通验收

以 PC 端 src/relay/mobile/sharkydesk-mobile-v1.md 和 CONTRACT.md 为准。移动端固定访问 https://aaa.tail324d03.ts.net/sharkydesk-mobile/v1 ，不跟随重定向。

1. 目标手机首次进入潮汐 UI 后生成 UUID v4。点「我 → 设备与同步 → 本机设备 ID → 复制设备 ID」。仅通过可信渠道把完整 ID 交给本机操作人。测试截图里的 DEMO 不是设备 ID。
2. 手机保持前台。本机核对 UUID 后，从 PC 项目根目录执行 `node src/relay/mobile/device-claims.cjs arm DEVICE_ID 60`，将 DEVICE_ID 替换为目标 UUID。仅一台，窗口最多 120 秒，不自动重开。未开放时手机收到 403 属预期。
3. 未授权手机前台每次请求完成后等 6 秒再认领，429 等 60 秒，400 等 120 秒。POST /device-claims 使用 X-Device-Id 和 JSON 空对象，不带 Bearer。只接受 201、ok、匹配 device_id、Bearer 和有效 access_token。收到后立即保存到 iOS Keychain 或 Android Keystore 保护的存储。不记录响应、令牌或请求头。
4. 已授权手机用 Bearer 和同一 X-Device-Id 访问 GET /status 与 GET /snapshot。前台每 60 秒、回到前台和手动重连时刷新。延迟是状态请求耗时。最近同步是本次运行内最后一次成功读取账号及任务快照的时间，不表示已写回本地账号或同步了所有聊天。
5. 电脑任务与剧场在连接详情中。显式选择已完成任务及支持的另一目标 UUID，POST /theater/relay 提交一次接力，202 只表示受理。保存 operation_id，后续 GET /tasks/:operation_id 查原任务。任务列表来自 /snapshot 内最近 100 条 /tasks 持久快照。不自动重发，不申请 reviewer 权限。
6. 若机器已认领但响应丢失或授权失效，先在电脑端检查 status 和手机安全存储，再由本机操作人处理恢复。手机不自动撤销、清除授权或换 ID。不要把令牌发进聊天。
