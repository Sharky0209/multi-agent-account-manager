# SharkyLink 自动直连 · 手机与本机 Codex 交接

手机只访问 https://aaa.tail324d03.ts.net/sharkydesk-mobile/v1 ，不跟随重定向。用户无需扫码、输入配对码或传送凭证。现有服务已定义 health、accounts，以下首连认领需要本机端新增。未批准时不得返回移动授权。

## 两种预置方式

- 已安全配置的设备使用 JSON 结构 `{"id":"<device UUID>","token":"<mobile token>"}`。iOS 存在应用钥匙串 generic password，service 为 SharkyLink.mobile，account 为 device，仅限本机解锁后访问。Android 由应用内 linkVault 以 AndroidKeyStore 密钥加密后写入私有 SharedPreferences。普通电脑文件无法直接写入手机钥匙串。新手机建议用下一种方式。
- 首次启动时手机自行生成 UUID 和随机认领密钥并放入安全存储。电脑端实现下述路由后，Sharky 在可信电脑上批准指定设备。不要仅凭名称、来源 IP 或先到顺序放行。

## 首连认领（新增约定）

POST /devices/claim 携带 X-Device-Id 和 JSON `{"deviceId":"<UUID>","claimSecret":"<32 hex>","deviceName":"Sharky Mobile"}`。这是唯一的未携带 Bearer 的申请请求，独立限流，只在电脑开放认领期间登记。未批准返回 202，拒绝返回 403。绑定 deviceId 与密钥摘要，拒绝不同密钥接管。不得记录正文、授权头或返回的令牌。电脑只授权可撤销的 mobile 权限，绝不下发 reviewer。必要时通过可信本地渠道核对设备 ID，不能自动批准任意申请。

批准后返回 HTTP 200 和 `{"approved":true,"deviceId":"<原 UUID>","accessToken":"<mobile token>"}`。仅允许同一申请短期幂等重试，首次认证成功后结束认领。客户端校验设备 ID 及 /health 成功后在安全存储以令牌替换认领密钥。既有服务未提供此接口时，手机显示待认领。

## 已授权状态

手机在潮汐界面启动、返回前台、前台每 60 秒和手动重连时检查。GET /health 和 GET /accounts 都携带 Authorization: Bearer 与 X-Device-Id。health 的 ok、service=sharkydesk-mobile 和 relay_ok 决定在线状态，延迟为 health 请求耗时。仅 accounts 成功且 accounts 为数组时记录本次账号摘要拉取时间和数量。最近同步为本次应用运行内的摘要时间，不代表头像、会话或任务已同步，不写回本机账号。连接失败保留上次成功时间。
