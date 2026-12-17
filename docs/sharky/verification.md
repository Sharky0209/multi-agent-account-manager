# 本地验证记录

[返回 25 项实现清单](README.md) · [前端自动化脚本](../../scripts/sharky-smoke.mjs) · [工作流](../../.github/workflows/sharky.yml)

## 复现与结果

使用 Linux、Rust 1.93.0、Node.js 24.22.3、Chromium 156.0.8078.79 和 WebKitGTK 2.52.6。测试用例使用合成的本地数据。真实设备验收清单见 [README](README.md)。

| 命令 | 结果 |
| --- | --- |
| `cargo test --locked --manifest-path src-tauri/Cargo.toml` | 230 个通过，0 失败，0 忽略。下方列出实际运行的测试。 |
| `npm run build` | TypeScript 与 Vite 成功。Vite 提示 PDF 和主程序分块超过 500 kB。 |
| `npm run test:assets` | 16 个原图文件逐份比对通过，覆盖全部 18 个 iOS 图标槽位。 |
| `SHARKY_CHROMIUM=/usr/bin/chromium npm run test:ui` | 通过。可用 `SHARKY_SHOTS` 设置 PNG 输出目录。加上 `SHARKY_MOBILE=android` 后重跑通过。 |
| `cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol` | Linux 桌面调试程序构建并从 `tauri://localhost` 加载内嵌资源成功。 |
| `cargo check --locked --manifest-path src-tauri/Cargo.toml --target aarch64-linux-android` | Android Rust 交叉检查通过，有未使用代码警告。 |
| `./gradlew --no-daemon --max-workers=3 :tauri-plugin-account-session:compileDebugKotlin` | 已生成的 Android 工程下原生插件编译通过。未在 Android 设备安装。 |
| `npm run tauri -- android build --debug --apk --ci --target aarch64` | 完成一份 Android arm64 调试 APK，作为本地编译检查。 |

前端需先执行 `npm ci`，构建脚本会获取并校验个人版字体。Android 检查还需要 JDK、Android SDK/NDK、对应的 Rust 目标、`npm run tauri -- android init` 和 `node scripts/fetch-zpix.mjs --native`。

### 本轮补测

- iOS 与 Android 模式各测 390 × 844、360 × 760、768 × 1024，消息、联系人、我三页检查底栏底边、列表下边界、滚动到底后的最后一项以及屏幕末行左中右三点归属。安全区模拟值为 34、0、20 px。
- 运行实际侧栏脚本，验证半程位移、取消复位、完成后恢复原始样式、菜单不可用时不点击无关按钮。对实际插件页面验证超时重试、未读点、置顶、搜索与右侧位置。
- Tauri 导入测试使用本地隔离服务，普通账号、预置节点和干扰节点分开监听。排除代理字段后 F 被拦截。导入带有 15Z 与 115Z 的加密备份后只选 15Z。重启后绑定保持，停掉 15Z 后没有 F 请求进入其他两个监听器。真实 IP 仍留给设备验收。
- 测试覆盖旧请求迟到、旧版回执、角色缺失、消息 ID 改写、嵌套头像、空身份结果、Gemini 消息解析、更新包识别。真实设备和第三方账号没有包含在这批数据中。

### 交互与边界

- Chromium 触屏事件验证在 393 px 宽页面拖动 166 px 会回弹，拖动 230 px 会退出，拖动 232 px 后取消会复位。392 px 宽时恰好拖动 196 px 也回弹。竖向滚动与横向成员选择不会退出群聊。
- 验证群聊底部只有模式、成员和输入三行，任务抽屉初始折叠。检查六种跳数按钮在 320、375 和 393 px 宽度内可操作，以及建卡、换人、状态和进度读数。
- [任务抽屉](screenshots/mobile-tasks.png)曾被移动容器的通用定位规则改为相对定位。四张卡时实测高度超过 1,367 px，底部操作不可点。现让抽屉跟随可视容器，标题固定、内容独立滚动。用[触点和尺寸测试](../../scripts/sharky-views.mjs)检查 320、360、390、768 px 宽度的最后一个操作、模板编辑器层级和聊天区前后尺寸。WebKitGTK 另测 390 × 844 时，抽屉可滚动 532 px，最后一项下边缘为 829 px。更新状态前后 265 px 的滚动位置保持不变，重开后回到顶部。
- [批量导入](screenshots/mobile-batch.png)使用成功、HTTP 503 和重复三种结果。后台事件到达时原位置更新，保留输入焦点，检查结果区不会显示原始 Cookie。
- 检查不同账号的头像在消息列表、联系人和群消息中对应一致。替换单个头像后检查其他账号不变，过期 Dot 与缺少专属线路的 F 账号无在线绿点。检查额度重试传递正确账号。
- 模拟可视视口缩小和偏移，确认单聊、群聊输入区和最后一条消息仍在可视范围内。使用本地网页验证会话深链与点击回退，测试不登录外部账号。
- Rust 测试实际打开回环 HTTP 端口并使用测试上游，验证网关鉴权、模型、回复和流式行为。加密旧格式备份往返检查六个 UUID。数据库重开检查各群的有限、无限跳数和长链状态。
- 连续派发 40 次同一群的状态变化，检查只执行一次整页绘制，最新流式文本及停止按钮可见。绘制前切群时检查旧群不会覆盖新群。

### 实际桌面进程与回环测试

[可复现的桌面测试](../../scripts/sharky-desktop-e2e.py) 使用临时用户目录和独立的 D-Bus，运行期间创建三个只连接到本机模拟服务的 API 成员。需要 Linux 上 Tauri 的构建依赖、Python 3.9 以上、Xvfb、xauth、dbus-run-session 和 WebKitWebDriver。执行前先完成 `npm ci` 及 `npm run build`。

```sh
cargo build --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol
xvfb-run -a -s "-screen 0 1440x920x24 -nolisten tcp" python3 scripts/sharky-desktop-e2e.py --timers --stress --shots /tmp/sharky-qa
```

| 操作 | 实际观察 |
| --- | --- |
| 启动 | 读到 16 个快捷模板。经扩展页开启回环网关，未鉴权返回 401，有效密钥返回 200，重置后旧密钥失效，关闭后原端口拒绝连接。 |
| 任务 | 建卡、更换负责人、依次切换四种状态、从卡片保存模板、在群里生成手动日报。另编排三步模板，服务按指定次序 0 → 2 → 1 被调用。 |
| 接力 | 3 跳上限执行起步和 3 次交接。无限跳连续交接 10 次后，由最后一位停止点名。只回复「收到」的两方在往返一次后熔断。人为延迟回复时点击顶栏停止，后续交接数为 0。 |
| 快速接力 | 启用 `--stress`，上限 1 至 5 跳分别收到 2 至 6 次调用。无限跳组收到 261 次调用。重启后读取最近消息与历史分页，确认 262 条消息 ID 唯一，助手消息覆盖 0 至 260 跳。[查看最后 6 跳](screenshots/native-260-hops.png) |
| 重试 | 第二位成员返回模拟 HTTP 503，群里显示原因。重试后实际调用次序为 0 → 1 → 1。切回并行模式发送 Hi，三个本地模拟成员各回复一次。 |
| 重启 | 关闭并重新启动桌面程序，检查群、卡片、模板和跳数。切换[有限跳群](screenshots/native-3-hops.png)与[无限跳群](screenshots/native-unlimited.png)后，按钮选择和持久化记录相符。 |
| 计时 | 把停滞阈值和升级间隔分别设为 1 分钟。启用 `--timers` 时还验证一次进度提醒、一次升级提醒和一次按时补发的日报。 |

单独测量本机回环服务连续交接 260 次，从发送到读取完成状态，合并同帧绘制前为 174.06 秒，合并后为 14.95 秒。本次完整桌面测试中这一项为 24.88 秒。计时会受机器负载和视图内容影响，未计入外部服务响应。

测试机没有可用的音频设备，验证覆盖群内提醒记录，未核验系统通知音。测试服务未连接真实 Muse 或 Dot。浏览器验证了 [收件人和引用文字](screenshots/desktop-quote.png) 在用户气泡中为深色，独立代理列表使用同一账号头像并省略查询参数，在线账号和未配线路的账号都没有消息行删除按钮。

<details>
<summary>桌面进程测试的实际断言结果</summary>

~~~text
Gateway UI passed: 401 / 200, key rotation, port closed
Card creation, reassignment, four states, template and report passed
Relay passed: start + 3 hops, unlimited start + 10 hops
Template order, ping-pong breaker and mid-request stop passed
Single-hop 503 retry and parallel Hi to three loopback models passed
Limit 1: 2 calls, 1 handoffs in 1.16s
Limit 2: 3 calls, 2 handoffs in 1.27s
Limit 4: 5 calls, 4 handoffs in 1.17s
Limit 5: 6 calls, 5 handoffs in 1.14s
Limit unlimited: 261 calls, 260 handoffs in 24.88s
Six settings and 262 distinct messages verified after restart
Process restart, disk state and group switch labels passed
One reminder, one escalation and one scheduled report passed
~~~

</details>

### 备份、专属代理和批量导入

[导入实测](../../scripts/sharky_import_checks.py) 在两个独立临时目录中运行，需 Python 的 `cryptography` 包。该测试按上游 v0.9.0 的格式独立生成加密数据。账号名、ID、显示偏好 Cookie 和回环代理均为测试数据。

```sh
xvfb-run -a -s "-screen 0 1440x920x24 -nolisten tcp" python3 scripts/sharky-desktop-e2e.py --imports
```

- 密码错误时拒绝导入。首次恢复 6 个账号，重复导入新增 0 个。重启后逐一核对账号顺序、UUID、别名、轻量模式和时区。
- F 号在导入代理前阻止直连。导入勾选代理的备份后仅 F 使用本机测试端口，端口收到 CONNECT 并拒绝。关闭端口再重启，F 仍单独配置且测速明确失败。该检查不涉及真实住宅出口。
- 一批 100 份显示偏好写入 100 个独立 ID。0 份、101 份均拒绝整批写入。另一次混合 5 份中通过 1 份，其余 4 份分别为重复、空、错误域名、过期。Linux 缺少平台协议 Cookie 读取器，检查 101 个写入成功的档案都收到对应平台错误，队列回到空闲。

~~~text
Legacy restore, wrong password, reimport, 6 UUIDs and Denver block passed
Only Everest had a route. The failed probe remained visible after restart
Batch sizes 0/100/101, five mixed results and 101 automatic Linux status checks passed
~~~

### 本地模拟服务

另用隔离的临时源码副本构建 Linux Tauri。测试副本把 Muse、Hark、Gemini 和 Dot 的服务地址指向回环接口，并用随机档案 ID 模拟平台登录态读取。使用真实的应用命令、数据库、额度解析、群调度、轮询和视图。测试适配没有进入发布包，未接入官方服务，也不能据此判断个人账号的实际登录状态或代理出口。

- 导入含显示偏好数据的旧版加密备份，六个 Muse 分别返回已用 12%、18%、24%、30%、36%、42%，其中三个关闭轻量模式。重启前修改一项额度和两个头像，冷启动后九个账号均刷新。把测试间隔设为 1 分钟，全部六个 Muse 再次请求，变更的额度和头像生效。单号额度返回 HTTP 503 时保留上次读数，新头像仍能生效，重试取得新额度。
- 四个 Hark 账号中有两个网页模式、两个轻量模式。导入、冷启动和一分钟定时刷新均取得全部读数。测试分别让三个账号返回无法解析的额度、HTTP 503、鉴权过期，核对每次只有一个错误、无残留加载状态，前两种保留上次读数，过期账号离线。恢复服务并逐个重试后，四个读数和头像正确。中文套餐名“专业版”曾在截取英文前缀时造成刷新崩溃，已加回归测试。
- 三个 Dot 各接收一次 Hi。第二、三位的模拟服务改写回执 ID 和请求 ID，游标请求返回 HTTP 400。普通分页返回倒序消息，包括旧回复、重复记录和下一轮用户及助手消息。查询成功且只返回用户消息时，保留待确认状态。游标单独返回没有时间或关联标识的片段时，需要再读普通分页确认发送边界。第三位在 45 秒后显示[提交待确认](screenshots/local-dot-pending.png)，第 50 秒开始提供回复，随后[自动补回](screenshots/local-dot-recovered.png)。最终只有 1 条用户消息和 3 条回复。另一次在待确认时重启，也自动补回，三个账号仍各发送一次。
- 九个账号有九张不同的模拟头像。测试中把其他成员放在房间名单首位，按 ID 匹配第二位 Dot。换图后核对已有气泡、成员栏和账号列表。额外一次发送模拟 HTTP 503，错误行保留 POST 和状态码，单号鉴权过期只影响对应账号。

#### Gemini 单聊、群聊和桌面网关

第一次运行时两个账号都能通过本机模拟登录，调用 `send_direct_message` 却在发送前被拒绝。原来单聊发送、重试和网关各有一份旧的服务列表。改为共用 [协议服务判断](../../src-tauri/src/providers.rs)，为[单聊和重试](../../src-tauri/src/session_manager/direct_chat.rs)及[网关](../../src-tauri/src/session_manager/gateway.rs)补上回归测试。保活时若代理解析失败则跳过这一轮。

用两份随机账号分别模拟获取会话参数和分帧应答。单聊连续两轮使用相同会话，随后两名成员在群里各用新会话回复一次，重启后消息仍在。另一次让第二轮返回 HTTP 503，核对报错和原消息重试。网关从两名成员各取一次回复，检查普通 JSON、SSE 和终止标记。以下三组请求数按两名账号的顺序排列。未用真实 Google 登录、附件或图像生成服务。

~~~text
Gemini both imported accounts checked. [1, 1]
Two direct Gemini turns used exactly one backend thread.
Fresh group sessions, zero duplicate sends and distinct replies for both Gemini members.
Two direct turns and group messages persisted through restart.
POSTs [3, 1] app fetches [4, 2]
HTTP 503 surfaced, one retry reused the same thread, no duplicate messages.
POSTs [3, 0] app fetches [3, 1]
Latency: 2/2 个可用 Local 1 · 82 ms · 正常 / Local 2 · 58 ms · 正常 POSTs during tests: 0
Unknown model rejected and normal completion from first account passed.
SSE and round-robin passed, two accounts with one POST each, no duplicate delta.
Gateway configuration and key persisted across restart.
POSTs [1, 1] app fetches [3, 3]
~~~

#### Dot 单聊和本地网关

用两个模拟 Dot 账号创建轮询池。首次测试发现，当接口返回倒序消息和相邻轮次时，网关会把下一轮回复也交给客户端。修改后，单聊、群聊、网关与补取共用同一套轮次核验。重复原始数据，普通回复只包含 `Hi from Dot 1`，流式回复只包含 `Hi from Dot 2`，最后收到一次 `[DONE]`。两次请求各发给一个账号。测速没有发送聊天。以下延迟是回环测试数据。

单聊另测了四次，覆盖回执 ID 正常、ID 被改写、订阅缺少轮次编号时按客户端消息 ID 补取，以及正常流式订阅。故意插入的无标识事件、旧消息和邻近轮次均未出现在单聊里。自动化测试对应 [followup.rs](../../src-tauri/src/protocol_dot/followup.rs) 和 [gateway.rs](../../src-tauri/src/session_manager/gateway.rs)。

~~~text
Running loopback-only endpoint; one model; LAN setting refused.
Latency: 2/2 个可用 Local 1 · 115 ms · 正常 / Local 2 · 102 ms · 正常 POSTs during tests: 0
Unknown model rejected and normal completion from first account passed.
SSE and round-robin passed, two accounts with one POST each, no duplicate delta.
One expired session left one eligible account on the second probe.
Gateway configuration and key persisted across restart.
POST counts {6: 1, 7: 1} unexpected paths: []
Direct messages passed for exact receipt, rewritten receipt, ASB client ID and ASB stream.
~~~

#### Muse 群隔离和历史补取

两个群共用两个 Muse 账号，一个网页模式、一个轻量模式。临时测试副本用本机回环接口替代 Muse Noise 传输，交替模拟流式回复和历史补取。起初连续静默时，审批轮询会重置历史探测的计时，28 秒内没有补回。分开两个计时器后，日志显示约 2 秒就补到了本轮回复。

- 两群共创建四个旁聊，重启后四个标识逐一保持不变。八次投递使用八个不同用户节点。主聊、其他会话、旧节点、无标识广播和下一轮的文字都没有进群。
- 第三个群的创建请求返回 `main`，两个账号都显示独立会话错误。订阅次数和提交次数维持在八次。
- 另有[本机加密连接回归测试](../../src-tauri/src/protocol_muse/quiet_socket.rs)，让 Rust 客户端与本机 WebSocket 对端使用临时生成的 Noise 密钥。对端结束流后只响应请求，检查查询带有正确的旁聊 ID，断言只收到本轮文字。该测试直接运行发布代码中的消息解密、审批轮询和历史解析，不连接官方主机。

~~~text
Two accounts, two groups, four durable sessions, eight distinct nodes and no main, replay or adjacent text. Invalid IDs blocked before transmission.
Counts 4 8 12 violations []
~~~

### 与原版的布局对照

同一台 Linux 主机分别构建上游 v0.9.1（043804d）和 Sharky 0.9.2。WebKitGTK 2.52.6 载入相同测试会话，以 100% 缩放等待字体加载完成后读取页面尺寸和样式。单聊及群聊共 19 组，11 种宽度。正文、气泡、头像和消息间距逐项相同，无横向页面溢出。根据新的紧凑列表要求调整了手机首页行与顶栏，未改变聊天气泡。

| 场景 | 项目 | 上游 | Sharky |
| --- | --- | --- | --- |
| 393 × 852 | 成员气泡 | 312.61 × 62 | 312.61 × 62 |
| 393 × 852 | 我的气泡 | 290.23 × 62 | 290.23 × 62 |
| 393 × 852 | 首页会话行 | 369 × 73 | 367 × 66 |
| 393 × 852 | 首页顶栏 | 393 × 46 | 393 × 54 |
| 1344 × 864 | 成员气泡 | 448 × 41 | 448 × 41 |
| 1344 × 864 | 我的气泡 | 410 × 39 | 410 × 39 |

[气泡对照 CSV](webkit-chat.csv) · [按视图与选择器保存的原始数据](webkit-metrics.json)

### 定版图标

| 文件 | SHA-256 |
| --- | --- |
| [1024 PNG](../../src-tauri/icons/sharky-icon-1024.png) | `f7fc5baa8212a33a0161614fc9ab20915dda05f77e80d63ec902230942775c5e` |
| [Windows ICO](../../src-tauri/icons/icon.ico) | `df4a281d8b148a955e5a2b697448cce4ab3a02c66ae41f276aab01c4202bcf25` |

各个尺寸的基准值在 [图标验证脚本](../../scripts/check-sharky-assets.mjs)。云构建结果以对应提交的 GitHub Actions 记录及产物为准。

<details>
<summary>Rust 实测输出，仅保留测试名称与统计</summary>

~~~text
test browser_bridge::tests::constant_time_eq_works ... ok
test browser_bridge::tests::origin_validation_allows_only_extensions ... ok
test desktop_tools::tests::app_guard_enforces_blocklist_and_allowlist ... ok
test desktop_tools::tests::classify_risk_matches_safety_policy ... ok
test browser_bridge::tests::parse_browser_action_supports_fenced_and_raw_json ... ok
test desktop_tools::tests::coordinate_normalization_maps_edges_and_origins ... ok
test browser_bridge::tests::risk_assessment_catches_password_payment_and_bad_schemes ... ok
test desktop_tools::tests::desktop_schemas_cover_all_eight_tools ... ok
test desktop_tools::tests::chat_desktop_step_caps_at_max_steps ... ok
test desktop_tools::tests::parse_desktop_action_blocks_supports_single_array_and_aliases ... ok
test doc_extract::tests::extracts_docx_paragraphs_and_tables ... ok
test doc_extract::tests::extracts_xlsx_sheet_and_cells ... ok
test group_orchestrator::tests::hark_commander_prompt_avoids_wrapper_jargon_and_emails ... ok
test group_orchestrator::tests::non_hark_commander_prompt_uses_display_tags_instead_of_slot_letters ... ok
test group_orchestrator::tests::parse_commander_plan_matches_disambiguated_display_tags_and_fullwidth_parens ... ok
test group_orchestrator::tests::parse_inline_at_lines_fallback_works ... ok
test group_orchestrator::tests::parse_json_dispatch_block_extracts_tasks_dedups_and_excludes_commander ... ok
test group_orchestrator::tests::plain_reply_with_bare_letter_colon_returns_final_answer ... ok
test group_orchestrator::tests::replace_slot_mentions_rewrites_hark_slots_safely ... ok
test group_transport::tests::cli_args_placeholder_or_stdin_fallback ... ok
test group_transport::tests::normalize_external_agent_validates_api_and_cli ... ok
test group_transport::tests::openai_endpoint_and_sse_delta_parse_cleanly ... ok
test group_transport::tests::prune_old_screenshots_preserves_initial_user_prompt_with_image ... ok
test im_channel::tests::parse_qq_dispatch_handles_c2c_and_group_at ... ok
test im_channel::tests::parse_wechat_inbound_handles_item_list_and_filters_bot_echo ... ok
test im_channel::tests::whitelist_chunking_command_and_note_strip_work ... ok
test mcp_bridge::tests::desktop_tools_convert_to_mcp_schema_cleanly ... ok
test mcp_bridge::tests::mcp_tool_namespacing_sanitizes_and_deduplicates ... ok
test mcp_bridge::tests::parse_sse_or_json_rpc_handles_both_formats ... ok
test mcp_bridge::tests::sanitize_mcp_input_schema_strips_dollar_schema_and_ensures_object ... ok
test doc_extract::tests::prefers_pre_extracted_text_and_clips_long_docs ... ok
test note_agent::tests::build_index_empty_and_non_empty ... ok
test note_agent::tests::parse_single_array_envelope_and_limit ... ok
test note_agent::tests::resolve_note_by_exact_prefix_and_title ... ok
test platform::tests::classify_proxy_probe_status_rejects_blocked_and_gateway_errors ... ok
test platform::tests::extract_identity_hint_from_cookies_handles_urlencoded_jwt_and_filters_noise ... ok
test desktop_tools::tests::webview_desktop_bridge_contains_rerender_and_history_dedup_guards ... ok
test group_orchestrator::tests::parse_slot_directives_disambiguates_same_alias_workers_and_multiline_bullets ... ok
test platform::tests::parse_hark_callback_request_supports_get_post_and_options ... ok
test platform::tests::parse_and_format_account_proxy_rules ... ok
test platform::tests::set_cookie_rfc1123_expires_and_domain_scope_match_rfc6265 ... ok
test portrait::tests::dot_placeholder_needs_eyes_and_silhouette ... ok
test portrait::tests::portrait_prefers_identified_agent_without_scraping_messages ... ok
test platform::tests::parse_imported_cookies_supports_json_header_netscape_and_filters_domains ... ok
test protocol_client::tests::extract_markdown_media_deduplicates_and_classifies ... ok
test protocol_client::tests::muse_first_party_media_url_includes_metaaivm ... ok
test protocol_client::tests::classify_transport_hint_identifies_proxy_tunnel_and_timeout ... ok
test protocol_client::tests::profile_avatar_ignores_other_members_and_follows_changes ... ok
test platform::tests::summarize_cookie_expiry_prioritizes_auth_cookies_and_ignores_noise ... ok
test protocol_client::tests::web_probe_cannot_request_an_arbitrary_origin_or_port ... ok
test protocol_cue::tests::extracts_session_id_cookie_and_uid_from_url ... ok
test protocol_cue::tests::formats_ws_handshake_409_error_with_body ... ok
test protocol_cue::tests::cue_cookie_origin_and_attachment_kind_classification ... ok
test protocol_cue::tests::ignores_replayed_history_before_user_msg_ack ... ok
test protocol_cue::tests::parses_list_agents_v2_profiles ... ok
test protocol_cue::tests::parses_session_view_events_and_turns_deduped_sorted ... ok
test protocol_cue::tests::parses_socketio_message_and_accumulates_deltas ... ok
test protocol_dot::followup::tests::accepted_echo_without_a_reply_is_pending_not_a_failed_read ... ok
test protocol_dot::followup::tests::accepts_legacy_receipt_and_handles_timezone_offsets ... ok
test protocol_dot::followup::tests::asb_claims_exact_turn_only ... ok
test protocol_dot::followup::tests::asb_missing_turn_id_requires_the_client_id_and_never_takes_the_last_reply ... ok
test protocol_cue::tests::extracts_cue_token_from_login_success_url_and_intent_uri ... ok
test protocol_cue::tests::ignores_waiting_snapshot_and_stale_status_updates ... ok
test protocol_dot::followup::tests::baseline_handles_both_rewritten_ids_without_stealing_neighbours ... ok
test protocol_dot::followup::tests::cursor_alone_cannot_claim_an_undated_reply_without_a_boundary ... ok
test protocol_dot::followup::tests::gateway_and_direct_replies_stop_at_the_next_user_even_on_an_exact_echo ... ok
test protocol_dot::followup::tests::redirected_ack_and_visible_reply_with_matching_id_are_not_consumed_as_echo ... ok
test protocol_dot::followup::tests::no_timestamps_reversed_rewritten_ids_and_attachment_only ... ok
test protocol_dot::followup::tests::roleless_matching_request_empty_raw_and_split_parts_are_not_silenced ... ok
test protocol_dot::followup::tests::unanchored_and_adjacent_foreign_turns_are_not_adopted ... ok
test protocol_dot::tests::builds_desktop_headers_for_backend_api_and_asb ... ok
test protocol_dot::tests::confirmed_room_reply_does_not_skip_dot_item_with_generation_when_uid_differs ... ok
test protocol_dot::tests::dot_403_distinguishes_expired_credentials_from_plan_permissions ... ok
test protocol_dot::tests::dot_asb_auth_and_transport_errors_are_distinct ... ok
test protocol_dot::tests::dot_avatar_is_scoped_to_exact_profile_even_in_a_shared_room ... ok
test protocol_dot::tests::confirmed_room_reply_handles_empty_dot_uids_missing_sent_id_and_baseline_fallback ... ok
test protocol_dot::followup::tests::ignored_cursor_cannot_adopt_an_undated_fragment_before_another_user ... ok
test protocol_dot::tests::extracts_dot_avatar_candidates_and_encodes_data_url ... ok
test protocol_dot::tests::generates_pkce_authorize_url_and_parses_callback_inputs ... ok
test protocol_dot::tests::extracts_media_from_second_room_message_and_ignores_avatar ... ok
test protocol_dot::tests::nested_live_dot_portrait_beats_generic_tbo_sprite ... ok
test protocol_dot::tests::parses_attach_ndjson_camel_and_snake_envelopes ... ok
test protocol_dot::tests::extracts_room_dot_reply_and_filters_hidden_analysis_or_self ... ok
test protocol_dot::tests::parses_jwt_chatgpt_claims_and_thread_urls ... ok
test protocol_dot::tests::parses_read_thread_history_messages ... ok
test protocol_dot::tests::parses_wham_usage_windows_credits_and_dot_bucket ... ok
test protocol_dot::tests::prefers_download_url_and_extracts_file_id_and_json_url ... ok
test protocol_gemini::tests::cookie_detection_and_rotation_merge_work ... ok
test protocol_gemini::tests::html_session_token_and_email_extraction_work ... ok
test protocol_gemini::tests::persisted_rotated_cookie_matches_psid_and_backoff_works ... ok
test protocol_gemini::tests::thread_state_roundtrip_and_stream_frame_parsing_work ... ok
test protocol_dot::tests::selects_aeon_dot_profile_and_rejects_codex_fallback ... ok
test protocol_hark::tests::apply_hark_snapshot_and_patch_extracts_text_and_artifacts ... ok
test protocol_hark::tests::billing_keeps_localized_plan_names_and_counts_without_limits ... ok
test protocol_hark::tests::hark_approval_frame_triggers_error_state ... ok
test protocol_hark::tests::hark_desktop_oauth_pkce_and_cookie_serialization ... ok
test protocol_hark::tests::parse_hark_billing_summary_extracts_daily_and_monthly_meters ... ok
test protocol_hark::tests::hark_snapshot_and_patch_extracts_attachments_with_s3_key ... ok
test protocol_muse::drawer::tests::split_sidebar_envelopes_preserve_markers_and_ids ... ok
test protocol_muse::drawer::tests::native_muse_rows_filter_archives_sort_pins_and_reject_foreign_links ... ok
test protocol_muse::sharky_sessions::tests::broadcast_and_history_do_not_leak_main_or_neighbouring_turns ... ok
test protocol_muse::sharky_sessions::tests::member_scoped_binding_rejects_old_main_and_copied_sessions ... ok
test protocol_muse::tests::build_muse_approval_request_ignores_deny_always_scope ... ok
test protocol_muse::portrait::tests::muse_page_uses_own_profile_without_contact_or_history_images ... ok
test protocol_muse::tests::extract_current_turn_history_reply_text_matches_sent_node_only ... ok
test protocol_muse::tests::detect_mime_and_collect_multi_bubble_transcript_media ... ok
test protocol_muse::tests::extract_variants_bracket_tags_subagent_and_history_turn_scoping ... ok
test protocol_muse::tests::filters_user_uploaded_png_and_extracts_muse_video_outputs ... ok
test protocol_muse::tests::muse_user_matches_checks_all_identifier_fields ... ok
test protocol_muse::tests::muse_quota_never_succeeds_on_unusable_input ... ok
test protocol_muse::tests::parse_muse_subscription_rsc_extracts_usage_and_topup ... ok
test protocol_muse::tests::pb_codec_roundtrip_and_noise_pattern_valid ... ok
test protocol_muse::tests::normalize_daemon_path_and_extract_resources_and_tool_call_metadata ... ok
test protocol_muse::tests::stale_subagent_state_resets_on_new_root_bubble_and_terminal_tool_keeps_settle ... ok
test protocol_muse::tests::studio_history_captures_followup_async_video_across_execution_id ... ok
test protocol_muse::tests::studio_history_extraction_and_isolated_session_payload_work ... ok
test protocol_muse::tests::waiting_for_subagents_and_multi_bubble_accumulation ... ok
test protocol_xiaodou::tests::extract_session_picks_valid_cookie ... ok
test protocol_muse::tests::studio_history_handles_desc_seq_and_missing_node_id_fallback ... ok
test protocol_xiaodou::tests::parse_quota_summary_handles_blance_and_incentive ... ok
test protocol_xiaodou::tests::parse_quota_summary_marks_exhausted ... ok
test protocol_xiaodou::tests::parse_set_cookie_and_qr_status_mapping ... ok
test protocol_xiaodou::tests::sse_accumulator_captures_auth_error ... ok
test protocol_xiaodou::tests::sse_accumulator_ignores_user_echo_and_merges_assistant_chunks ... ok
test protocol_xiaodou::tests::sse_accumulator_merges_streamed_code_block_chunks ... ok
test protocol_xiaodou::tests::sse_accumulator_preserves_first_chunk_on_patch_type_2 ... ok
test protocol_xiaodou::tests::xiaodou_extracts_image_video_and_document_blocks ... ok
test protocol_xiaodou::tests::xiaodou_root_cookie_normalization_mirrors_subdomains_without_duplicates ... ok
test protocol_xiaodou::tests::xor_mix_and_mobile_normalization ... ok
test proxy_bridge::tests::pool_router_respects_preferred_index_pinning_and_dynamic_rotation ... ok
test proxy_bridge::tests::socks5_bridge_supports_no_auth_and_user_pass_auth ... ok
test proxy_bridge::tests::pool_router_fails_over_and_blocks_direct_when_all_dead ... ok
test self_hosted_sync::tests::device_name_has_no_diehao_prefix_and_hw_id_is_stable ... ok
test self_hosted_sync::tests::normalize_self_hosted_url_and_ws_conversion ... ok
test proxy_bridge::tests::system_proxy_matcher_resolves_http_and_ipv6_connect_target ... ok
test mcp_bridge::tests::stdio_mcp_session_persists_state_across_multiple_tool_calls ... ok
test self_hosted_sync::tests::remote_control_sync_event_variants_roundtrip ... ok
test session_manager::account_refresh::tests::all_six_mobile_web_accounts_are_eligible_on_startup_and_timer ... ok
test session_manager::account_refresh::tests::imported_profiles_are_checked_before_webview_login_and_skip_explicit_logout ... ok
test session_manager::account_refresh::tests::old_refresh_cannot_clear_a_newer_import_or_route_check ... ok
test session_manager::batch::tests::local_import_bounds_expiry_domain_and_duplicate_order ... ok
test session_manager::direct_chat::send_and_retry_share_the_protocol_provider_gate ... ok
test session_manager::gateway::tests::gateway_accepts_gemini_but_never_external_or_web_only_accounts ... ok
test session_manager::gateway::tests::local_only_round_robin_failover_and_model_validation ... ok
test session_manager::gateway::tests::real_loopback_models_auth_completions_and_stream ... ok
test session_manager::group_tasks::tests::overnight_quiet_hours_and_persistent_once_only_reminders ... ok
test session_manager::group_tasks::tests::task_moves_owners_saves_template_and_rolls_into_report ... ok
test session_manager::mobile_pool::tests::six_webviews_lru_pins_and_current_survive_resize ... ok
test session_manager::mobile_pool::tests::switcher_never_marks_logged_out_or_unbound_online ... ok
test session_manager::tests::a2a_bracketed_mentions_and_pingpong_circuit_breaker ... ok
test session_manager::tests::a2a_template_return_rewind_and_deliverable_forwarding ... ok
test session_manager::tests::a2a_unlimited_keeps_single_handoff_without_revisit_or_byte_ceiling ... ok
test session_manager::tests::ai_note_actions_create_append_confirm_and_undo ... ok
test session_manager::tests::auth_updated_timestamp_prevents_stale_overwrite ... ok
test session_manager::tests::auto_approve_protocol_handles_multilingual_upload_and_blocks_danger ... ok
test session_manager::tests::auto_channel_routing_sticky_quota_switch_cooldown_and_failover ... ok
test session_manager::tests::builtin_provider_navigation_policy ... ok
test session_manager::tests::cache_user_upload_attachments_caps_text_preview_at_1500_chars ... ok
test session_manager::tests::clean_reply_text_and_hark_prompt_adaptation ... ok
test session_manager::tests::cue_multi_roles_in_group_and_commander_default_dispatch ... ok
test session_manager::tests::dot_group_claims_all_parts_across_groups_but_not_other_accounts ... ok
test session_manager::tests::dot_watch_reports_read_failures_without_repeating_or_erasing_post_reason ... ok
test session_manager::tests::dot_watch_timeout_preserves_request_and_original_transport_error ... ok
test session_manager::tests::evaluate_account_quota_handles_muse_extra_hark_caps_and_remaining_fallback ... ok
test session_manager::tests::everest_never_selects_an_ambiguous_disabled_or_unavailable_route ... ok
test session_manager::tests::everest_recovers_new_subscription_ids_and_honors_explicit_pins ... ok
test session_manager::tests::everest_route_survives_rename_and_never_uses_an_unpinned_pool ... ok
test session_manager::tests::extract_and_cache_local_markdown_media_handles_common_formats ... ok
test session_manager::tests::format_notification_preview_truncates_and_handles_media ... ok
test session_manager::tests::group_chat_eligibility_and_member_validation ... ok
test session_manager::tests::group_parallel_cross_member_context_mention_full_and_quote ... ok
test session_manager::tests::group_turn_prompt_differential_sync_relay_and_rename ... ok
test session_manager::tests::hybrid_external_agents_a2a_anti_loop_and_thread_bindings ... ok
test protocol_muse::quiet_socket::approval_polling_cannot_starve_group_history_on_a_quiet_socket ... ok
test session_manager::tests::media_cookie_origin_guard_and_cache_prune ... ok
test session_manager::tests::page_error_state_tracks_excludes_group_members_and_clears_on_recovery_or_logout ... ok
test session_manager::tests::parse_at_mentions_resolves_order_longest_match_and_all ... ok
test session_manager::tests::popup_url_helpers_unwrap_shims_titles_and_downloads ... ok
test session_manager::tests::protocol_auto_approve_excludes_negative_always_and_matches_chinese_single ... ok
test session_manager::tests::reorder_accounts_updates_only_target_provider_and_validates ... ok
test session_manager::tests::resolve_group_dispatch_targets_enforces_same_channel_mutual_exclusion ... ok
test session_manager::tests::soft_identity_upgrades_to_strong_email_and_reverts_placeholder_on_logout ... ok
test session_manager::tests::synced_cookie_recovery_suppresses_pingpong_push ... ok
test session_manager::tests::webview_scripts_throttle_and_lazy_watchers_are_guarded ... ok
test singbox_sidecar::tests::build_singbox_config_supports_two_hop_detour_chain ... ok
test singbox_sidecar::tests::build_singbox_test_config_injects_bypass_interface_dns_and_clash_api ... ok
test singbox_sidecar::tests::collect_active_pool_nodes_for_accounts_prioritizes_pinned_beyond_limit ... ok
test singbox_sidecar::tests::parse_base64_uri_list_supports_ss_vless_vmess_hy2 ... ok
test singbox_sidecar::tests::parse_clash_yaml_supports_all_major_protocols ... ok
test singbox_sidecar::tests::parse_macos_bypass_interface_detects_physical_after_tun ... ok
test singbox_sidecar::tests::parse_windows_bypass_interface_detects_physical_after_wintun ... ok
test site_adapters::tests::host_matching_resolves_builtin_and_generic_fallback ... ok
test site_adapters::tests::overrides_hot_reload_validate_and_reset ... ok
test site_adapters::tests::remote_signed_adapters_verify_and_three_layer_merge ... ok
test storage::database::tests::corrupt_database_stops_writes_and_reports_error ... ok
test storage::database::tests::filter_history_deduplicates_already_archived_messages_on_sync ... ok
test storage::database::tests::find_sync_blob_sha256_locates_media_in_cold_history ... ok
test storage::database::tests::interrupted_streaming_task_recovers_and_pins_cache_window ... ok
test storage::database::tests::legacy_json_migrates_to_sqlite_and_creates_backup ... ok
test storage::database::tests::relay_limits_are_per_group_and_survive_database_reopen ... ok
test storage::database::tests::sliding_window_history_pagination_and_include_history ... ok
test storage::dedicated::tests::preset_label_uses_complete_region_and_node_number ... ok
test storage::sharky_prompt_migration_respects_edited_and_deleted_commands ... ok
test storage::tests::computer_use_local_brain_agent_keys_normalization_and_roundtrip ... ok
test storage::tests::external_agent_local_only_endpoint_detection ... ok
test storage::tests::group_chat_message_media_and_remote_id_roundtrip ... ok
test storage::tests::migrate_cookie_expiry_supports_camel_snake_and_clears_logged_out ... ok
test storage::tests::migrate_custom_providers_settings_and_drops_orphans ... ok
test storage::tests::migrate_external_agents_workflow_and_thread_bindings_roundtrip ... ok
test storage::tests::migrate_group_chats_keeps_valid_cards_and_templates_when_one_is_corrupt ... ok
test storage::tests::migrate_group_chats_prunes_orphans_and_recovers_inflight_messages ... ok
test storage::tests::migrate_keep_alive_settings_defaults_and_clamps ... ok
test storage::tests::migrate_lightweight_chat_and_multi_provider_direct_chats ... ok
test storage::tests::migrate_local_gateway_and_pools_roundtrip ... ok
test storage::tests::migrate_notification_settings_defaults_and_preserves_overrides ... ok
test storage::tests::migrate_proxy_url_accepts_camel_snake_and_malformed_types ... ok
test storage::tests::migrate_topics_templates_and_webdav_auto_sync ... ok
test storage::tests::migrate_webdav_extra_fields_and_corrupt_note_resilience ... ok
test storage::tests::parse_cue_role_uuid_commander_and_notes_roundtrip ... ok
test self_hosted_sync::tests::sync_event_payload_encrypt_decrypt_roundtrip_and_wrong_passphrase ... ok
test self_hosted_sync::tests::sync_blob_envelope_deterministic_roundtrip_and_wrong_passphrase ... ok
test sync_bundle::tests::extract_github_gist_handles_inline_and_truncated ... ok
test sync_bundle::tests::github_gist_raw_url_whitelist_rejects_untrusted_hosts ... ok
test sync_bundle::tests::normalize_http_and_cloudflare_and_gist_validation ... ok
test sync_bundle::tests::parse_lan_target_supports_sync_uri_and_rejects_public_ip ... ok
test updater::tests::sharky_release_selects_raw_installers_and_validates_their_digests ... ok
test updater::tests::sharky_tag_upgrades_older_installs_without_looping_on_the_same_version ... ok
test sync_bundle::tests::cloud_sync_config_uri_roundtrip ... ok
test session_manager::tests::legacy_maam_restores_six_uuids_before_dedicated_proxy_is_supplied ... ok
test sync_bundle::tests::encrypt_decrypt_roundtrip_and_wrong_passphrase ... ok
test result: ok. 230 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 10.19s
test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
~~~

</details>
