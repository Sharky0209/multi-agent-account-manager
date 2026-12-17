# 大宝候选交接

保持两层证据独立。5e95ffb 是第一版原始源提交，后面一提交只增加本交付目录，不合入潮汐相簿源代码；三张潮汐原图来自第二版 ee90505，不能当第一版或真机证据。

第一版源基线：6270524db677f2616586ec3c1273d324a1f0ab0d。在这个精确 SHA 的干净副本中执行 git -c user.name='Dot Candidate' -c user.email='candidate@users.noreply.github.com' am --committer-date-is-author-date Sharky-v0.9.2-dabao.patch。预期提交 5e95ffbb30c8a8edd95e822cad4ac96e7aa283a6，Git tree ad03886ecce4a7ff70900d82a9ea0a5cf9e0ae4b。合入主线由 Sharky 独立做，先核上游合并，不拿历史 tree 代替当前合并 tree。

左缘路径：iOS/Android 让官方网页先处理手势，松手达到 24pt/dp 再检查官方面板；候选只提供官方控件单击兜底、实际可见性验证，没有证明左侧官方抽屉跟手。真机验收须有登录态同页录制，对比慢拖、半拖取消与完整打开，确认同一官方 WebView、可见官方存在项和非自建 DOM，不记录任何名称或会话正文。自建“Sharky 会话列表（备用）”不能算通过。右侧切号抽屉独立有位移实现，真机未验。

原始日志和图片保持字节不变。三张 393×852 图由单独的真实浏览器运行获得，账号、会话、头像背景、额度样例及 A2A 环节为合成数据；没有正式账号、真实发送或外部请求。隔离官方可见度夹具 16/16、两平台浏览器回归以及源码语法解析，不是原生 SDK 构建或实机。
