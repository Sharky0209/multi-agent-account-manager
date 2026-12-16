import type { DesktopExtension, DesktopExtensionContext } from "../../index";
import { getDesktopExtensionTabs } from "../../index";

function tools(ctx: DesktopExtensionContext) {
  const available = [
    { id: "gateway", name: ctx.t("本地 API 网关"), hint: ctx.t("协议账号池 · OpenAI /v1") },
    ...getDesktopExtensionTabs()
      .filter((tab) => tab.id !== "sharky-tools")
      .map((tab) => ({ id: tab.id, name: tab.label(ctx), hint: ctx.t("桌面扩展") })),
  ];
  const q = ctx.searchQuery.trim().toLowerCase();
  return available.filter((item) => (item.name + item.hint).toLowerCase().includes(q));
}

const sharky: DesktopExtension = {
  id: "sharky",
  desktopTabs: [{
    id: "sharky-tools",
    hidesNativeWebview: true,
    label: ctx => ctx.t("扩展"),
    searchPlaceholder: ctx => ctx.t("搜索桌面扩展"),
    plusTitle: ctx => ctx.t("配置 API 网关"),
    onPlusClick: (ctx) => void ctx.openGateway(),
    renderList(ctx) {
      return `<section class="sharky-tools-list">${tools(ctx).map((item) => `
        <button type="button" data-sharky-tool="${ctx.escapeHtml(item.id)}">
          <strong>${ctx.escapeHtml(item.name)}</strong><span>${ctx.escapeHtml(item.hint)}</span>
        </button>`).join("") || `<p>${ctx.tHtml("没有匹配的扩展")}</p>`}</section>`;
    },
    renderStage(ctx) {
      const cfg = ctx.snapshot.settings.localGateway;
      const pools = cfg?.pools.filter((pool) => pool.enabled) ?? [];
      return `<section class="sharky-tools-stage">
        <img src="/logos/sharky.png" alt="" width="72" height="72"/>
        <h2>${ctx.tHtml("本地 API 网关")}</h2>
        <p>${ctx.tHtml("把已登录的协议账号编为模型池，用本机客户端调用。")}</p>
        <code>http://127.0.0.1:${cfg?.port || 19735}/v1</code>
        <p>${ctx.tHtml(cfg?.enabled ? "已启用" : "未启用")} · ${ctx.tHtml("{0} 个启用的账号池", pools.length)}</p>
        <button class="btn primary" type="button" data-sharky-tool="gateway">${ctx.tHtml("配置与测速")}</button>
      </section>`;
    },
  }],
  bindEvents(ctx) {
    if (ctx.activeTab !== "sharky-tools") return;
    document.querySelectorAll<HTMLButtonElement>("[data-sharky-tool]").forEach((el) => {
      el.onclick = () => {
        const id = el.dataset.sharkyTool;
        if (id === "gateway") void ctx.openGateway();
        else if (id) ctx.setActiveTab(id);
      };
    });
  },
};

export default sharky;
