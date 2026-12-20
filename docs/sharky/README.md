# Sharky 自用版验收记录

基于 [ldjx7 / Multi-Agent Account Manager v0.9.1](https://github.com/ldjx7/multi-agent-account-manager/tree/v0.9.1) 的 [043804d](https://github.com/Sharky0209/multi-agent-account-manager/commit/043804d2d1235a5f65f535e463ae4d7f8b5ff2aa)，保留上游作者、贡献者署名及 [Apache-2.0](../../LICENSE)。字体另见 [Zpix 授权说明](../../public/fonts/NOTICE.txt)。

[改动文件清单](changed-files.md) · [测试名称和尺寸数据](verification.md) · [相较上游的完整改动](https://github.com/Sharky0209/multi-agent-account-manager/compare/043804d...main) · [GitHub Actions 构建和下载](https://github.com/Sharky0209/multi-agent-account-manager/actions/workflows/sharky.yml)

## 0.9.17 手机看板、账号与群聊

[渲染截图与回归记录](v0917.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.17-sharky)

手机看板按账号排列，刷新失败可以单独重试。添加和导入账号、选择群成员、窄屏接力栏适配了触屏和安全区。

## 0.9.16 会话与快捷菜单

[渲染截图与回归记录](v0916.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.16-sharky)

单聊顶栏补全账号信息，群聊点名按账号显示头像，修复失焦后新菜单意外关闭。

## 0.9.15 联系人与个人页

[模拟器截图与测量](v0915.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.15-sharky)

群名与授权提示分行，额度和路线状态更容易辨识。个人页保留原操作分组。iOS 左滑根据手指实际移动距离跟随。

## 0.9.14 全屏切号

[切号动效帧和回归范围](v0914.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.14-sharky)

像素鱼只在手指拖动时跟随水花出现。切号列表搜索框保持可见，当前账号、在线状态和预热标签分层显示。

## 0.9.13 设置与系统外观

[模拟器截图与实测数据](v0913.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.13-sharky)

移动外观设置增大色块、开关和滑杆的点按范围。管理页系统栏跟随主题。慢启动及空搜索使用一处鲨鳍与水面点缀。

## 0.9.12 群聊与任务进度

[模拟器截图与实测数据](v0912.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.12-sharky)

群聊保留三行控制区和折叠的任务抽屉。成员条提示可滑方向，接力选项适配窄屏。任务抽屉的状态与成员仍可直接调用系统选择器。

## 0.9.11 像素底栏与额度状态

[模拟器截图与实测数据](v0911.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.11-sharky)

底栏使用三枚分层像素图标，近岸珊瑚固定，远处海浪缓慢移动。四种额度状态同时用文字和颜色区分。分类下划线只响应点击，刷新数据时保持原位。

## 0.9.10 潮汐相簿 B

[iOS 模拟器截图、交互回归和真机待验](v0910.md) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.10-sharky)

本轮保留原有页面结构和手势。首页的图钉与拖动柄分开响应，群聊输入区只预留一次 Home 手势区，切号的浪沿与粒子跟随手指进度。首次安装默认使用潮汐相簿，已有经典外观偏好继续生效。

## 0.9.9 全屏切号与 Muse 官方入口

[相对 0.9.8 的改动](https://github.com/Sharky0209/multi-agent-account-manager/compare/fb93db7...v0.9.9-sharky) · [安装包与校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.9-sharky)

### 手机操作

- **向左滑切号**。从账号网页的左侧、中间、右侧或右边缘起手。切号列表从右侧铺满网页区域，顶栏「切号」也能打开。手指往回拉时，像素浪沿和青蓝、薄荷、橙色粒子一起倒退。靠左起手时按手指还能滑动的距离计算进度。常速拖动过半后松手展开，未过半回弹。iOS 保留快速左甩和右缘原生手势。系统开启减少动态效果时停用粒子。
- **左缘向右滑看会话**。只在 Muse 当前网页查找官方入口。侧栏尚未挂载时只显示进度线。每次操作至多激活一次菜单，确认有能点到的官方会话行才算打开。网页的置顶、未读和会话跳转仍由 Muse 处理。
- **如果官方改了入口**。在 iPhone 的失败提示里选「识别官方入口」，5 秒内点网页左上角菜单。只有亲自点过且出现可点会话，当前页才会记住对应控件。控件被替换或网址变化后不能沿用。诊断仅包含有限的结构、尺寸、命中与状态信息，需手动复制。没有账号、链接、聊天内容或页面截图。

### 依据与限制

0.9.8 的真机诊断显示桥接就绪、页面已提交，菜单候选数始终为零，唯一识别到的 402 × 86 区域也没有会话行。该记录无法确定线上按钮的具体标签。[复现页](../../scripts/ios-swipe-tests/portal.html)用等宽导航条、普通容器、带蓝点的双横线图标和延迟出现的「主聊天」「旁聊」复现相同症状。旧逻辑把触发器的折叠状态当成隐藏，且手动诊断只看部分点击目标。在该样例中，0.9.8 没有点到按钮，手点后仍处于等待状态。新版只点一次并且能选中会话。

[网页侧栏](../../src-tauri/src/session_manager/muse_sidebar.js)兼容折叠触发器、无文字图标、独立 SVG 与无语义标记的浮层。iOS 在没有找到唯一入口时，才用[图标识别](../../src-tauri/plugins/account-session/ios/Sources/SharkyMenuIcon.swift)在内存检查网页左上角 96 × 132 点内的短横线。页面会重新核对命中控件、当前文档、登录和可见性。多个候选不会盲点。图像不落盘、不上传。弹层、禁用行、被遮挡的行、标题或加载占位都不能单独确认打开。

iOS 在隔离的网页环境中监听会话行挂载和过渡结束，检查命中点后才把结果传回应用。若主线程忙导致检查迟到，只能读取同一文档和网址上的可见行，不能再发起点击。切换账号、离开页面或取消操作都会阻止旧结果生效。Chromium 另有 14 秒延迟读取、撤销和换页用例。

[原生切号手势](../../src-tauri/plugins/account-session/ios/Sources/SharkyRightSwipe.swift)在起手处检查输入框、选区、按钮、链接和横向滚动区域。动效使用 [iOS](../../src-tauri/plugins/account-session/ios/Sources/SharkyTide.swift) 和 [Android](../../src-tauri/plugins/account-session/android/src/main/java/com/ldjx/accountmanager/SharkyTide.kt) 原生绘制，停稳后撤掉遮罩和粒子层。

### 测试记录

[原生手势日志](https://github.com/Sharky0209/multi-agent-account-manager/actions/runs/50507299593/job/155843600559)来自 iPhone 17e 模拟器，系统版本为 iOS 26.5。9 个 XCUITest 通过，包括从屏幕宽度 23% 处向左滑、右缘、右上角按钮、控件避让、两个脚本注入场景、普通容器、画布图标、独立 SVG 和手点识别。两次独立 WKWebView 检查均确认菜单已展开，且会话行可以选中。Rust 230 项通过，前端构建、图标、两个移动平台的前端交互检查和 Android 原生插件 Kotlin 编译通过。

| 原生切号拖动中 | 全宽切号列表 |
| --- | --- |
| [![iOS 模拟器的像素浪沿与粒子](screenshots/v099-moving.png)](screenshots/v099-moving.png) | [![浏览器渲染的全宽列表](screenshots/v099-accounts.png)](screenshots/v099-accounts.png) |

左图来自 iOS 模拟器，展示账号网页区域，使用本地测试网页和 4 个测试账号。右图由 Chromium 渲染同一个切号页面，视口为 390 × 740，使用测试头像和本地账号数据。两张图都未使用真实账号。

### 回归方法

下列命令在仓库根目录运行。模拟器用例需要 Xcode、iPhone 模拟器和 XcodeGen。页面内容与账号均为离线样例，使用发布代码处理手势、菜单和切号。模拟器结果无法代替实体手机上已登录的 Muse 页面验收。

```sh
baseline=$(mktemp)
git show fb93db7:src-tauri/src/session_manager/muse_sidebar.js > "$baseline"
SHARKY_BASELINE=1 SHARKY_SIDEBAR="$baseline" node scripts/sharky-v99-official.mjs
node scripts/sharky-v99-official.mjs
node scripts/sharky-v98-bridge.mjs
node scripts/sharky-v94-document-race.mjs
node scripts/sharky-v93-official-race.mjs
npm run build
npm run test:assets
npm run test:ui
SHARKY_MOBILE=android npm run test:ui
cargo test --locked --manifest-path src-tauri/Cargo.toml
bash scripts/ios-swipe-tests/run.sh
```

## 0.9.8 侧栏、切号与潮汐相簿

[手机首页实渲图](screenshots/v098-messages.png)使用 Chromium、390 × 844 的手机视口、模拟的顶部 52 和底部 34 像素安全区及本地测试数据。没有传入皮肤预览参数。安装包仍需在实际手机上验收。

- **左缘右滑**。0.9.7 将时区与侧栏拼接在一起。读取 `Intl.DateTimeFormat.prototype.format` 会在未初始化的接收者上抛出异常，后面的侧栏、诊断与头像脚本都无法执行。Chromium 和 WebKitGTK 都复现了这一点。现已删除错误读取，iOS 的主框架单独安装侧栏脚本。初始化、命令与诊断使用同一个隔离环境，重新绑定时只补装缺失的桥接。页面内手势也会记录阶段。优先识别官方菜单，兼容左上角无文字的汉堡图标，蓝点可有可无。只点击一次，等待官方页面上能点到的会话行。不会生成替代对话列表。
- **右侧左滑**。0.9.7 删除了原生右缘识别，只在网页上完整收到触摸序列且回传校验成功时才打开。现在右缘用 `UIScreenEdgePanGestureRecognizer`，右半屏用普通原生平移手势。起手点检查排除编辑区、按钮、链接与横向滚动区。常规拖动过半或明确快速左甩时打开，取消时收回。右上方「切号」也打开同一抽屉。
- **手机首页**。旧设置保存其他选项时也会写入「经典」，无法判断是否手选。未配置和旧版偏好统一以 B 街机鲨鳍潮汐相簿启动，保留配色、密度和减少动画设置。可在「我 → 应用设置 → 外观 → 界面风格」选择经典，之后按新选择启动。按钮区在 iOS 竖屏高 46 像素，横屏最少 44 像素，Android 最少 48 像素。安全区只留一次，浪花不接收触摸。

### 回归测试

在仓库根目录运行以下命令。Chromium 可执行文件可通过 `SHARKY_CHROMIUM` 指定。

```sh
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run test:assets
npm run build
npm run test:ui
SHARKY_MOBILE=android npm run test:ui
node scripts/sharky-v98-bridge.mjs
node scripts/sharky-v94-document-race.mjs
node scripts/sharky-v93-official-race.mjs
```

[桥接用例](../../scripts/sharky-v98-bridge.mjs)隔离模拟站点脚本与侧栏脚本，检查时区、取消与重复点击、空面板、失效行、菜单误点和控件避让。[界面检查](../../scripts/sharky-views.mjs)覆盖新装、旧配置、切回经典后重启，以及消息、联系人、我三页的底栏和手势区边界。

在具备 Xcode、iPhone 模拟器和 XcodeGen 的 macOS 上可运行 `bash scripts/ios-swipe-tests/run.sh`。[模拟器工程](../../scripts/ios-swipe-tests/)直接使用仓库的两个 Swift 手势文件、会话脚本与切号抽屉页面。WKWebView 接收本地 HTML，XCUITest 驱动滑动和点选。未连接真实账号，也不会向 Muse 发送消息。真机复核时应确认官方菜单的主聊天与旁聊可点、切号后预热页未重载，且三页底栏均避开 Home 手势区。

## v0.9.2-sharky 修复轮（历史记录）

[安装包和校验值](https://github.com/Sharky0209/multi-agent-account-manager/releases/tag/v0.9.2-sharky) · [从 6270524 起的改动](https://github.com/Sharky0209/multi-agent-account-manager/compare/6270524...v0.9.2-sharky) · [双亲合并提交](https://github.com/Sharky0209/multi-agent-account-manager/commit/00ed16d72cddb3a8e2fcb6afa25a3574130aed8a)

合并上游 68 个变更路径。保留 Gemini 协议及浏览器登录、消息和备份适配。修复了 Gemini 登录成功后仍无法单聊、重试或加入网关账号池的问题，详见[桌面进程测试](verification.md#gemini-单聊群聊和桌面网关)。上游 Muse 和 Dot 的新协议路径也接回了 Sharky 的身份、会话和任务状态。更新检查指向此 fork。移除的社群、赞助入口未重新引入。发布应用标签不会触发上游同步服务器镜像发布。

| 现象 | 原因与改动 | 核验位置 |
| --- | --- | --- |
| 导入后显示字母或统一默认图 | 旧导入队列只处理成功写入凭据的部分账号。身份响应有多种嵌套结构，Dot 的通用头像即使下载成功也可能是占位图。按账号重新核验，优先匹配房间中对应成员的快照。Muse 与 Hark 缺图时经所属网页补取。阻止旧请求改写新导入的账号。 | [刷新队列](../../src-tauri/src/session_manager/account_refresh.rs)、[身份图片](../../src-tauri/src/portrait.rs)、[从备份恢复](../../src-tauri/src/session_manager/cloud_sync.rs) |
| 底栏悬空 | 旧底栏浮在滚动内容上，底部安全区和容器没有共用一个边界。改为屏幕高度内的独立底行，底色延伸至安全区，只有上方列表滚动。 | [布局](../../src/ocean.css)、[三页触底测试](../../scripts/sharky-views.mjs) |
| 左抽屉一直等待 | 原逻辑直接打开自建面板，未验证网页侧栏能否展开，异步链缺少最终超时。现在先驱动 Muse 网页侧栏，验证它确已显示。失败后才读会话，按请求号交付结果，过时回调丢弃。会话获取限时 17 秒，原生端 20 秒兜底，可重试。 | [网页手势](../../src-tauri/src/session_manager/muse_sidebar.js)、[切换与取数](../../src-tauri/src/session_manager/mobile_pool.rs)、[原生共用面板](../../src-tauri/plugins/account-session/src/drawer.html) |
| Denver 没有固定节点 | 旧绑定依赖原始池和节点 ID。订阅重建、分开导入或仅提供节点名称会丢失对应关系。启动、导入、编辑代理池时重新匹配唯一、启用的蓝快美国 15Z，保留已指定的有效固定节点。重名或缺失时点「配置节点」，禁用时不自动换线。 | [匹配规则](../../src-tauri/src/storage/dedicated.rs)、[账号和代理](../../src-tauri/src/session_manager/accounts_proxy.rs) |
| Dot 长时间待确认 | 服务可能改写回执，使用嵌套、倒序、缺角色或分片消息。旧判定漏掉这些回复，也会把已接收、还没生成回复的正常等待报成查询失败。保留发送前边界，核对回执、用户消息和下一轮边界，去重，后台仅查原请求。明确显示 POST、查询与登录错误。 | [消息归一化](../../src-tauri/src/protocol_dot/room.rs)、[回复核对](../../src-tauri/src/protocol_dot/followup.rs)、[后台补取](../../src-tauri/src/session_manager/group_chat.rs) |

## 新界面

[下载离线对照页](https://github.com/Sharky0209/multi-agent-account-manager/releases/download/v0.9.2-sharky/Sharky-views.html)后在浏览器中打开，可查看九张截图，也可选择原始 `sharky-mockups.zip` 进行并排比较。方向稿在本机解压，页面不向网络发送数据。

下图来自生产前端及原生插件内置的抽屉页面。使用虚构的本地账号、头像、额度和会话。抽屉图保留了未覆盖区域，未模拟手机系统、第三方网页或真实登录状态。官方会话侧栏本身由 Muse 提供。

| 消息首页 | 群聊 | 联系人 |
| --- | --- | --- |
| [![消息](screenshots/review-messages.png)](screenshots/review-messages.png) | [![群聊](screenshots/review-group.png)](screenshots/review-group.png) | [![联系人](screenshots/review-contacts.png)](screenshots/review-contacts.png) |

| 左侧加载兜底 | 左侧会话兜底 | 右侧切号 |
| --- | --- | --- |
| [![加载](screenshots/review-loading.png)](screenshots/review-loading.png) | [![会话](screenshots/review-sessions.png)](screenshots/review-sessions.png) | [![切号](screenshots/review-accounts.png)](screenshots/review-accounts.png) |

| 群聊默认状态 | 右滑露出消息列表 | 任务卡抽屉 |
| --- | --- | --- |
| [![群聊](screenshots/mobile-group.png)](screenshots/mobile-group.png) | [![退出手势](screenshots/mobile-swipe.png)](screenshots/mobile-swipe.png) | [![任务卡](screenshots/mobile-tasks.png)](screenshots/mobile-tasks.png) |

- 手机端另有 [消息](screenshots/mobile-messages.png)、[联系人和额度重试](screenshots/mobile-contacts.png)、[Denver 未绑定节点](screenshots/mobile-denver.png)、[无限跳](screenshots/mobile-unlimited.png)、[小屏群聊](screenshots/small-group.png)、[单聊](screenshots/mobile-direct.png)、[批量核验](screenshots/mobile-batch.png) 和 [我](screenshots/mobile-profile.png)。
- 使用模拟的可视视口高度变化检查 [群聊输入](screenshots/mobile-group-keyboard.png) 和 [单聊输入](screenshots/mobile-direct-keyboard.png)。原生键盘工具条需要在 iPhone 上检查。
- 桌面端查看 [群聊](screenshots/desktop-group.png)、[联系人](screenshots/desktop-contacts.png)、[扩展页签](screenshots/desktop-tools.png)、[定向消息和引用](screenshots/desktop-quote.png) 和 [本地网关](screenshots/desktop-gateway.png)。

### Dot 迟到回复与头像变化

[提交待确认](screenshots/local-dot-pending.png) · [三条回复全部到齐](screenshots/local-dot-recovered.png)

两张截图来自临时 Linux 测试程序。三个 Dot 连接本机模拟服务，第三位晚 50 秒回复，程序自动补回。第二位头像随后从红底改成蓝底，已有消息、成员行和左侧列表同时变化。图中六份额度、九个账号及头像都是测试数据。测试环境与实际服务的区别见[协议验证记录](verification.md#本地模拟服务)。

### 桌面程序重启后的 A2A 实测

[上限 3 跳](screenshots/native-3-hops.png) · [无限跳交接 10 次](screenshots/native-unlimited.png) · [无限跳交接 260 次](screenshots/native-260-hops.png) · [本机测试脚本](../../scripts/sharky-desktop-e2e.py)

这三张截图来自重启后的 Linux Tauri 程序，前端通过正式命令读取 SQLite。三个 API 成员只调用本机模拟服务。1 到 5 跳逐档核对通过。无限跳组由最后一位停止点名，长链组共 262 条消息，包括用户原文、起步回复和 260 次交接。重启后逐页检查了全部消息的唯一 ID 和跳数。真实 Dot 和 Muse 的服务响应仍需账号验收。

## 需求与代码

下表中 Rust 文件以 [src-tauri/src](../../src-tauri/src/) 为根，`sm/` 指 [session_manager](../../src-tauri/src/session_manager/)。原生文件分别在 [iOS Sources](../../src-tauri/plugins/account-session/ios/Sources) 和 [Android 插件](../../src-tauri/plugins/account-session/android/src/main/java/com/ldjx/accountmanager)。前端交互入口在 [src/main.ts](../../src/main.ts)，样式在 [src/ocean.css](../../src/ocean.css)。

| 项 | 使用和验证要点 | 实现位置 |
| --- | --- | --- |
| 1 额度 | 手机启动和定时扫描纳入所有未退出的 Muse、Hark 账号，覆盖未开轻量模式的账号。默认间隔 15 分钟，设 0 可关定时检查。导入已保存登录态的网页账号后也会核验。启动、定时和批量核验共享 4 个后台名额，单号超时 75 秒。失败显示原因，联系人行可按账号重试。Hark 支持中文套餐名，只有用量而没有上限时显示已用数。 | `sm/account_refresh.rs` 的 `schedule_account_refresh` 和 `refresh_lightweight_account_status`、`sm/mod.rs`、`protocol_muse.rs`、`protocol_hark.rs`、`src/main.ts` |
| 2 Dot 自动同步 | 保留 POST 的 HTTP 或传输错误。未确认时后台按回执查找，最长 10 分钟，超时保留原因。在启动、导入或重新登录时恢复待查请求。超过常规时限的旧回执也会做一次有时限的补查。先核对轮次及 ID，再按发送前边界、本轮用户消息和下一个用户消息截断。已认领片段去重。鉴权过期关掉在线点。 | [followup.rs](../../src-tauri/src/protocol_dot/followup.rs)、`protocol_dot.rs`、`sm/group_chat.rs` 的 `watch_pending_dot` 和 `recover_unconfirmed_group_reply`、`sm/account_refresh.rs` |
| 3 网页保活 | 打开后按账号保留原生网页，设置中可调 1–24，默认 6。超过上限先淘汰最久未用的非置顶后台页，保留当前和置顶页。代理失效、注销或系统回收可使页面失效。 | `sm/mobile_pool.rs`、`sm/webview_lifecycle.rs`、`SharkyPages.swift`、`RecentAccountPages.kt`、两端 `AccountSessionPlugin` |
| 4 任务卡 | 群顶栏点「任务卡」，建卡、指派或更换成员，切换待办、进行中、卡住、完成。抽屉显示进度与交付物。A2A 自动建卡并跟随接力。 | [group_tasks.rs](../../src-tauri/src/session_manager/group_tasks.rs)、`sm/group_chat.rs`、`sm/group_execution.rs`、`sharky_commands.rs`、`src/main.ts` |
| 5 接力模板 | 从群设置编排、保存多步流程，也能由卡片保存。选择模板后按步骤开始，成员有效性和当前群权限仍需通过检查。 | `sm/group_tasks.rs` 的 `save_template`、`sm/group_execution.rs`、`storage.rs`、`src/main.ts` |
| 6 群自动化 | 应用运行期间按设备本地时间轮询，停滞提醒、升级、跨午夜免打扰、每日完成和卡住及明日待办汇总。事件写入群，系统通知受权限和设置控制。 | `sm/group_tasks.rs` 的 `start_board_timer`、`tick`、`quiet` 和 `report` |
| 7 本地 API | 桌面「扩展 → 本地 API 网关」可配置端口、密钥和账号池、测速。只绑定 `127.0.0.1`，默认端口 19735。支持 `GET /v1/models` 和 `POST /v1/chat/completions` 的文本与 SSE，支持密钥轮换。测速查状态，无聊天投递。[测试记录](verification.md#dot-单聊和本地网关)包含双账号轮换和流式响应。 | [gateway.rs](../../src-tauri/src/session_manager/gateway.rs)、`sm/account_refresh.rs`、`sharky_commands.rs`、`src/main.ts` |
| 8 批量导入 | 添加账号时一次选 1–100 份本人的 Cookie 导出。逐份离线检查格式、域名、有效期、批内重复及写入结果。对支持协议刷新的账号，写入成功后立即排队核验，结果行更新登录状态或错误。 | `sm/batch.rs`、`sharky_commands.rs`、`src/main.ts` |
| 9 桌面扩展 | 复用原有页签和搜索框，内置注册表提供本地网关入口。 | [扩展注册表](../../src/extensions/builtin/sharky/index.ts)、`src/extensions/index.ts`、`extensions.rs` |
| 10 海洋皮肤 | 沿用 v0.9.1 的气泡、行高和缩放，手机列表按新需求收紧，覆盖深海底色、青蓝和橙色、硬阴影及鲨鱼鳍。Zpix 仅用于标志、标题、按钮、标签等。聊天正文与输入沿用易读字体。 | `src/styles.css`、`src/ocean.css`、`public/logos/reef.svg`、`scripts/fetch-zpix.mjs` |
| 11 品牌 | 窗口、应用、浏览器扩展、安装程序和原生页改为 Sharky。保留原存储目录、账号 ID、备份格式及许可证。 | `index.html`、`src/main.ts`、`src-tauri/tauri.conf.json`、`src-tauri/nsis/installer.nsi`、`browser-extension/` |
| 12 图标 | 使用用户 ZIP 中的 1024 母图、各尺寸 PNG 和 ICO。同尺寸直接用原文件，其他平台所需尺寸从母图生成。16 个提供文件的 SHA-256 与全部 18 个 iOS 图标槽位在打包前校验。 | [图标校验脚本](../../scripts/check-sharky-assets.mjs)、`src-tauri/icons/`、`public/logos/`、`scripts/build-ios-ipa.sh` |
| 13 Muse 对话抽屉 | 仅从左边缘右滑跟手展开官方对话侧栏。网页未能展开时读取 `/api/session/list`，显示置顶和未读。优先同站深链，无深链时按会话定位页内入口。 | `protocol_muse/drawer.rs`、`sm/session_jump.js`、`SharkyDrawer.swift`、`SharkyDrawer.kt` |
| 14 切号和刷新 | 原生账号网页顶栏右侧提供独立按钮。右缘左滑和右上角按钮共用右抽屉，滑过半宽打开。点选向管理器发切号事件，复用预热页面。 | `AccountWebViewController.swift`、`AccountWebActivity.kt`、`AccountSessionCoordinator.kt`、`sm/webview_lifecycle.rs`、`src/main.ts` |
| 15 快捷模板 | 保留 `/sum`、`/tr`、`/code`、`/polish`，新增派单、验收、根治、汇报、文案、查表、开奖、复盘、计划、风险、对比、标题。支持编辑和删除，迁移只补一次。 | `storage.rs`、`src/main.ts`、测试 `sharky_prompt_migration_respects_edited_and_deleted_commands` |
| 16 各号官方头像 | Muse 读账号资料，额度失败仍可更新头像。Dot 按当前成员身份匹配头像。移动和桌面网页身份探针补充协议数据。按账号更新缓存，定时及手动刷新后同步消息、联系人、群消息、成员按钮、独立代理行和切号列表。缺图时才使用回退。 | `sm/account_refresh.rs`、`protocol_client.rs`、`protocol_dot.rs`、`sm/avatar.js`、`sm/webview_scripts.rs`、原生插件、`src/main.ts` |
| 17 F · Everest | 对应 Muse 账号锁定 `America/Denver`，显示 Denver。其他账号缺省 `Asia/Shanghai`，已有手动时区保留。从本地配置或加密备份中匹配美国 15Z，若无对应配置需通过「配置节点」指定专用出口。缺配置时禁止直连、换线和中继，改名保留专用约束。 | `storage.rs` 的 `apply_sharky_defaults`、`validate_dedicated_route`，`sm/accounts_proxy.rs`、`proxy_bridge.rs`、`sm/mod.rs` |
| 18 移除入口 | 移除「我」页原社群和赞助入口、关联调用、权限、二维码和站点链接。 | `src/main.ts`、`src/locales/en.ts`、`lib.rs`、`src-tauri/capabilities/manager.json`、`website/`、`public/` |
| 19 消息列表 | 手机和桌面的消息列表都只给明确退出登录的账号显示移除按钮。在线、低额度或临时线路异常时不显示。 | `src/main.ts`、`scripts/sharky-smoke.mjs` 的 `data-remove-uuid` 断言 |
| 20 键盘 | iOS 对应用内 WKWebView 的输入附件做局部处理，移除 Done 工具条。单聊、群聊跟踪可视视口和高度变化，最新消息随输入区保持可见。 | `SharkyPages.swift`、`AccountSessionPlugin.swift`、`AccountWebViewController.swift`、[chatViewport.ts](../../src/chatViewport.ts)、`src/ocean.css` |
| 21 Muse 群隔离 | 每组「群 ID + 账号」绑定独立旁聊。发送前记录会话和本轮用户节点。流式、历史恢复、审批和重试核验轮次。旧主聊链接或其他成员的绑定拒绝复用。流结束后独立轮询[本轮历史记录](verification.md#muse-群隔离和历史补取)。 | [sharky_sessions.rs](../../src-tauri/src/protocol_muse/sharky_sessions.rs)、`protocol_muse.rs`、`sm/group_chat.rs` 的 `store_muse_group_turn`、`sm/group_execution.rs` |
| 22 链式 A2A | 先选起步成员，一人回复后按 @ 逐跳交接。显示每跳状态，失败可重试，指定成员离线时明确失败。按群持久化跳数，指挥官轮数独立。 | `sm/group_execution.rs` 的 `select_a2a_relay_targets`、`sm/group_chat.rs` 的 `check_group_recipient`、`storage/database.rs`、`src/main.ts` |
| 23 无限跳 | 点模式行右侧按钮，选 1、2、3、4、5 或无限跳。0 专指无限，继续沿用防空转熔断，运行中可停止。每次发送记录本轮上限，切群或重启保留选择。快速交接时，同一帧只重绘最新状态，逐跳记录仍然保留。 | `storage.rs` 的 `relay_can_continue`、`sm/group_execution.rs` 的 `should_circuit_break_a2a_pingpong` 和 `stop_group_relay`、`src/main.ts` 的 `workflowLimit` 和 `queuedRelayPaint` |
| 24 原版布局 | 任务抽屉默认关闭。底部保留模式行、横向滚动成员行和输入行。用上游相同消息在 WebKit 测量气泡、行距和头像。 | `src/main.ts` 的 `group-open-tasks-drawer-btn`、`group-workflow-bar`、`group-target-chips`、`src/ocean.css` |
| 25 群聊右滑 | 非交互的聊天区域向右拖动，露出下方真实消息列表。松手严格超过一半才退出，半程以内或取消时复位。成员横滑、表单、抽屉各自处理手势。 | [groupSwipe.ts](../../src/groupSwipe.ts)、`src/main.ts`、`src/ocean.css`、`scripts/sharky-smoke.mjs` |

## 构建与设备验收

在 [Sharky 工作流](../../.github/workflows/sharky.yml) 选 `main`、`both` 即可手动构建。也可在已登录的 GitHub CLI 中执行以下命令。

```sh
gh workflow run sharky.yml --ref main -f target=both -f mac=macos-15-intel
```

- iOS 构建机可选 Intel 或 Apple 芯片。遇到队列超时，可单独用 `target=ios` 选择其他构建机。两种构建机都校验同一份 XcodeGen 2.49.1 压缩包。打包时用[独立工程](../../scripts/ios-unsigned.yml)链接 Cargo 生成的静态库，保留原应用标识，不改动本地调试工程。
- iOS 包含 arm64 可执行文件，任务拆包核对名称、字体、图标、架构和未签名状态。安装前需要自行签名。
- Windows x64 任务验证 MZ 头、NSIS 格式、内置程序和压缩包完整性。两项任务都将**包内安装文件**的 SHA-256 写入任务摘要及上传步骤名称。GitHub 的 artifact digest 对应外层 ZIP。
- 新功能不依赖私有叠加层、官方中继或官方账号云服务。第三方服务本身仍需可用的登录状态和网络。定时任务只在应用能运行时执行。移动系统后台挂起和内存回收仍由系统控制。

本机还验证了旧版备份、批量导入及专属代理失败的情况，详见[验证记录](verification.md)及[导入测试脚本](../../scripts/sharky_import_checks.py)。

### 需要真实设备和账号的检查

- [ ] 恢复原加密 `.maam`，核对 UUID 与账号总数，六个 Muse 的额度启动后出现。让一个账号刷新失败，核实提示与单独重试。
- [ ] 查看 Muse 和 Dot 各号的真实头像，修改其中一个官方头像，刷新后确认群内历史消息、成员行、消息列表、联系人及切号列表只更新该账号。
- [ ] 向三个 Dot 发 Hi，核对晚到回复自动出现且无重复。两个群使用同一个 Muse，验证各群和主聊没有互相带入上下文。
- [ ] 开六个账号并保留网页位置，切回原页。加第七个账号时检查置顶和最久未使用页。验证原生边缘抽屉、切号、刷新与键盘工具条。
- [ ] 建卡、派发、变更四种状态，切群重启后检查 3 跳与无限跳。试用手动停止、失败重试、免打扰和日报。
- [ ] 导入 F 的专属代理后，由本人在设备上确认 Denver 及预期住宅出口。断开该节点后应提示失败，不能退到普通线路。
- [ ] Sharky / 君迁确认新截图和实际设备上的排版。
