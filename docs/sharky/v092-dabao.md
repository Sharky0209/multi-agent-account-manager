# v0.9.2 候选：移动界面和双侧抽屉

本补丁以公开的 6270524db677f2616586ec3c1273d324a1f0ab0d 为接入基线。适用范围为首页/群聊移动皮肤、iOS/Android 原生抽屉、移动抽屉专用的备选行跳转及其测试。不含发布、更换账号数据、群聊调度、更新器或版本修改。

## 交互契约

- Mac/Windows 页面不启用移动皮肤。移动皮肤应用于程序自己的会话视图及群聊，不能进入服务商网页。
- 左缘向右滑先让 Muse 网页接收，再确认官方网页菜单。在同源主文档、唯一实际可点击的明确侧栏按钮上最多点一次。CSS 目录可见、在屏、含实际条目才返回 visible。点击只返回 pending；只读轮询约 1.1 秒还没看到时，询问是否用备用列表。身份验证、非官方来源或已切换文档不自动降级。
- 右缘向左滑切号。右侧面板和左侧备用面板的宽度/位移符号独立；Android 仅在约 180dp 的中央边带请求系统手势排除，顶部与底部仍由系统处理。头栏保留对话及切号按钮。原生读取加载 120ms 以上才显示骨架，32 秒无有效回包转显式超时。减少动态时不做普通开合动画。
- 不改变账号、登录态和路由存储。沿用 requestPanel 和 requestSwitch；活动会话的服务商、账号、切换代次、viewInstanceId 与唯一 requestId 必须同时匹配。切号、关闭和超时后丢旧回包。备用选择拒绝标题猜测、重复 ID 和隐藏行；原生收到 true 只代表精确目标被点击，不证明网页导航已完成。
- 原生颜色当前跟系统的深/浅模式，应用 Web 皮肤跟应用主题；如果用户手动指定了与系统相反的主题，仍需要集成时核对是否统一，不为此增加账号状态字段。

## Felix 集成

先把上游 v0.9.1 合并到候选，再用本轮的单提交补丁在新分支三方应用；任何共享文件冲突由 Felix 处理。src/main.ts 只有移动样式入口和数据属性；src-tauri/src/session_manager/session_jump.js 只有移动侧抽屉消费。不要放宽 ID、WebView、来源、可见度检查。如果要回退，在尚未集成时直接弃用补丁；已集成但未发布时单独撤销此提交/改动，不覆盖生产工作树或账号数据。

本地可执行（SHARKY_CHROMIUM 必须指向已有、受信任的 Chromium 可执行文件，示例变量不是实际部署路径）：

    npm ci --ignore-scripts
    npm run build
    npm run test:assets
    node scripts/sharky-sync-drawer-probe.mjs --check
    SHARKY_CHROMIUM=... node scripts/sharky-check-v92-drawer.mjs
    SHARKY_CHROMIUM=... SHARKY_MOBILE=ios SHARKY_SHOTS=/tmp/ios npm run test:ui
    SHARKY_CHROMIUM=... SHARKY_MOBILE=android SHARKY_SHOTS=/tmp/android npm run test:ui

验收前仍须从同一候选编译 iOS/Android 并在真机无剪辑录屏：左/右各 10 次、半滑取消、系统返回、竖滚、键盘、切号后迟到结果、弱网加载和错误。真实左侧必须由已授权的 Muse 网页本身绘制，复核官方控件的实际名称/结构。四图的前两张是应用首页/群聊，后两张必须是同一真正原生切号抽屉加载态/就绪态，不得用群聊任务抽屉代替。方向稿缺失时不判视觉超稿。已知未证项：UIKit/Android SDK 编译和实机手势、真实登录后的 Muse 控件、两个原生抽屉态截图。
