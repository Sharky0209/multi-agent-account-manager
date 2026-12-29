// Offline presentation data and IPC stubs shared by Chromium and the iOS test host.
// This function is serialized into a document-start script. Keep it self-contained.
export function fixture({ platform, group, review, version }) {
  const start = Date.now() - 14 * 60000;
  const providers = ["muse", "hark", "dot"].map((id, i) => {
    const name = ["Muse", "Hark", "Dot"][i];
    return { id, name, shortName: name, enabled: true, statusText: "", entryUrl: "", homepageUrl: "",
      callbackOrigins: [], verifiedMethods: [] };
  });
  // Distinct synthetic profile photos exercise the actual data-URL path.
  function picture(index) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 48;
    const context = canvas.getContext("2d");
    const tones = ["#f79380", "#33bebe", "#5e79d2", "#8e6cbb", "#4dab89", "#4e70b1", "#d78649", "#61b8df", "#695ab8", "#144981"];
    function fill(x, y, w, h, color) {
      context.fillStyle = color;
      context.fillRect(x, y, w, h);
    }
    fill(0, 0, 48, 48, tones[index % tones.length]);
    const hair = ["#40272a","#142b37","#132545","#392751"][index%4];
    fill(10,10,28,27,hair);
    fill(14,7,20,33,hair);
    fill(12,18,24,15,"#ffdfc4");
    fill(16,33,16,4,"#ffdfc4");
    fill(12+index%4*4,14,9,8,hair);
    fill(15,24,4,5,hair); fill(29,24,4,5,hair);
    fill(21,32,6,2,"#c67c69");
    fill(11,40,26,8,hair);
    fill(19,39,10,4,"#fff");
    if(index%2)fill(30,9,8,5,"#ffe07b");
    return canvas.toDataURL("image/png");
  }
  const accounts = ["珊瑚", "海盐", "灯塔", "Dee", "涟漪", "F · Everest", "群岛", "北极星", "鲸歌", "帆影"].map((alias, i) => {
    const p = [82, 65, 96, 47, 29, 72, 58, 0, 82, 63][i];
    return {
      providerId: i < 6 ? "muse" : i === 6 ? "hark" : "dot",
      uuid: "sample-" + i, alias, createdAtMs: start, autoAlias: false, proxyUrl: null,
      timezone: i === 5 ? "America/Denver" : "Asia/Shanghai", dedicatedProxyRequired: i === 5,
      avatarUrl: picture(i), quotaText: "剩余 " + p + "%", quotaPercent: p,
      quotaDetail: i === 7 ? null : { planLabel: "今日额度", planValue: "剩余 " + p + "%",
        planSubtext: "明日 08:00 重置", planUsedPercent: 100 - p, extraLabel: "本周额度",
        extraValue: (p - 8) + "%", extraSubtext: "周一重置", extraUsedPercent: 108 - p },
      authState: i === 7 ? "logged_out" : "authenticated", cookieExpiresAtMs: null,
      cookieSessionOnly: true, lightweightChat: i === 0 || i >= 7,
    };
  });
  const keys = accounts.map(({ providerId, uuid }) => ({ providerId, uuid }));
  function message(i, a, content) {
    return { id: "m-" + i, role: a < 0 ? "user" : "assistant",
      sender: keys[a] ?? null, senderName: accounts[a]?.alias ?? "我", content,
      createdAtMs: start + i * 60000, status: "done", targets: [], error: null };
  }
  const messages = [
    message(0, -1, "今天把海岸观察手册的第一版定下来。重点看潮汐、安全和路线。"),
    message(1, 0, "整理了三段路线，北岸礁石区只在退潮时开放。@海盐 请核对时间。"),
    message(2, 1, "时间表已核对，建议把北岸观察安排在上午，下午走栈道。@鲸歌 请更新清单。"),
    message(3, 8, "清单已更新。出发前还要再核对一次天气，我把这一项放进了任务卡。"),
  ];
  for (const i of [2, 3]) {
    messages[i].stageLabel = "A2A · 第 " + (i - 1) + " 跳";
    messages[i].hopDepth = i - 1;
    messages[i].task = { userMsgId: "m-0", kind: "a2a_relay", relayHopLimit: 3 };
  }
  const cards = ["核对潮汐时刻表", "整理海岸步行路线", "确认出发日的天气", "排版观察手册"].map((title, i) => ({
    id: "card-" + i, title, status: ["done", "in_progress", "blocked", "todo"][i],
    currentOwner: keys[i % 3], currentOwnerName: accounts[i % 3].alias, stepLabel: "", hopCount: 0,
    createdAtMs: start, updatedAtMs: start + 60000 * i, deliverables: i===3?[{kind:"file",label:"观察手册",pathOrUrl:"manual.pdf"}]:[],
  }));
  const groupChats = [
    { id: "coast", name: "海岸观察小组", members: [keys[0], keys[1], keys[8], keys[9], keys[2]], createdAtMs: start, messages,
      sharedContext: "", sharedSkills: [], memberRoles: [], workflowMode: "a2a_relay",
      maxRelayHops: 3, taskCards: cards, relayTemplates: [] },
    { id: "studio", name: "编辑室", members: keys.slice(2, 5), createdAtMs: start,
      messages: [message(0, 3, "剪辑清单和配图都整理好了。")], sharedContext: "", sharedSkills: [],
      memberRoles: [], workflowMode: "parallel", maxRelayHops: 1, taskCards: [] },
  ];
  const state = {
    platform, providers, accounts, selectedProviderId: "muse", activeAccount: null, switchingAccount: null,
    warmAccounts: keys.slice(0, 3), lastCommitted: null, pendingCleanup: [], conflicts: [], notice: null,
    modalActive: false, settings: { minimizeToTray: false, globalShortcut: "", autoApprove: false,
      isolateSameProxyKeepAlive: false, maxWarmMobileViews: 6, maxWarmDesktopViews: 10,
      silentSyncIntervalMins: 15, enableProtocolTransport: true, uiZoomPercent: 100,
      localGateway: { enabled: false, port: 19735, pools: [] } },
    globalShortcutActive: false, globalShortcutError: null, groupChats, activeGroupId: group ? "coast" : null,
    externalAgents: [], cueDirectChats: [{ providerId: "muse", accountUuid: keys[0].uuid,
      messages: [message(4, -1, "明天带什么设备？"), message(5, 0, "防水相机、备用电池和纸质地图。")] }],
    proxyPools: [], accountErrors: [{ ...keys[5], message: "未绑定专用节点，已阻止直连" }], quotaErrors: [{ ...keys[1], message: "请求超时，请检查网络" }],
    refreshingAccounts: [], promptTemplates: [{ id: "report", shortcut: "汇报", title: "只说结论与影响", content: "说人话，只报结论。" }],
    customProviders: [], notes: [],
  };
  if (review) {
    const names = ["Muse A · 珊瑚", "Muse B · 海盐", "Muse C · 灯塔", "Muse D · Dee", "Muse E · 涟漪",
      "Muse F · Everest", "Hark · 群岛", "GPT · 北极星", "GPT · 鲸歌", "GPT · 帆影"];
    accounts.forEach((a,i) => { a.alias = names[i]; a.lightweightChat = i >= 7; });
    groupChats.splice(1);
    groupChats[0].members = [keys[0], keys[7], keys[8], keys[9]];
    messages.splice(0, messages.length,
      message(0, -1, "明天的观测，几点集合？"),
      message(1, 0, "建议七点在灯塔下集合。退潮时走北岸，午后风大，改走栈道。"),
      { ...message(2, 7, ""), status: "needs_auth", error: "Dot 授权已过期，请重新登录。" },
      message(3, 9, "相机、电池和离线地图已经备好。"),
      { ...message(4, -1, "再看一眼潮汐表。"), targets: [keys[8]] },
      { ...message(5, 8, ""), status: "error", error: "暂未收到本轮回复，正在同步。", task: {
          userMsgId: "m-4", kind: "parallel", submissionUnconfirmed: true, dotReceipt: { roomId: "sample" },
        } },
    );
    state.cueDirectChats = [{providerId:"dot",accountUuid:keys[8].uuid,messages:[message(1,8,"风浪预报已更新。")]}];
    state.groupChats[0].workflowMode = "commander";
    if (!group) messages[5] = message(5, 8, "七点潮位最低，路线可行。");
    // Only public rendering data is passed to the local drawer in the test.
    window.__reviewRows = accounts.map((a,i) => ({ id:a.uuid, title:a.alias, avatar:a.avatarUrl, used:a.quotaDetail?.planUsedPercent ?? (a.quotaPercent == null ? null : 100-a.quotaPercent),
      providerId:a.providerId, detail:providers.find(p=>p.id===a.providerId).name,label:i===7 ? "需重新登录" : i===5 ? "需绑定节点" : "在线",
      state:i===7 ? "auth" : i===5 ? "error" : "online", current:i===0, warm:i<3, pinned:i<3 }));
  }
  let sequence = 0;
  const callbacks = new Map();
  window.__sharkyCalls = [];
  let publish, stream;
  window.__testSnapshot = (event) => {
    if (event === "shortcuts") state.promptTemplates = [
      ["汇报", "只说结论与影响", "说人话，只报结论。"],
      ["计划", "按截止日期拆分", "列出时间、负责人、依赖关系和每一步的验收条件。"],
      ["派单", "写清范围与交付", "写明目标、路径、参数和验收数量，附原文。"],
      ["验收", "逐项复核结果", "逐条列出验收条件、实测结果、证据与缺口。"],
      ["对比", "用同一组指标评估", "先给结论，再列成本、收益和不确定性。"],
      ["根治", "定位故障根因", "列出复现步骤、根因证据和能阻止问题再现的测试。"],
      ["复盘", "回顾行动与结果", "对照目标与结果，说明偏差和下次行动。"],
    ].map(([shortcut,title,content],i)=>({id:"note-"+i,shortcut,title,content}));
    if (event === "batchChecked") {
      state.refreshingAccounts = [];
      state.quotaErrors = [{ ...keys[1], message: "Muse 额度接口返回 HTTP 503" }];
    }
    if (event === "roster") {
      providers.push({ ...providers[0], id:"cue", name:"Cue", shortName:"Cue" });
      accounts.push({ ...accounts[0], providerId:"cue", uuid:"study", alias:"Cue · 观测组",
        cueAgents:[{agentUid:"viewer", name:"观测员", description:"观察海岸"}] });
      state.externalAgents = Array.from({length:31}, (_,i)=>({
        id:"desk-"+i, kind:i===30?"local_cli":"openai_api", model:"local-test", command:"demo", baseUrl:"", args:[],
        name:i===0?"Research desk with a long name for a handheld screen":"Test "+i,
      }));
    }
    if (event === "emptyRoster") state.accounts = [];
    if (event === "longDashboard") {
      Object.assign(accounts[0], { authState:"unknown",alias:"珊瑚 · A very long display name for a mobile research account" });
      Object.assign(accounts[4], { cookieSessionOnly:false,cookieExpiresAtMs:Date.now()-180000 });
    }
    if (event === "quotaTones") {
      Object.assign(accounts[1].quotaDetail,{planUsedPercent:92,planValue:"剩余 8%"});
      Object.assign(accounts[2].quotaDetail,{planUsedPercent:100,planValue:"已用尽"});
      Object.assign(accounts[3].quotaDetail,{planUsedPercent:100,planValue:"已用尽",
        extraLabel:"额外额度",extraValue:"剩余 50%",extraUsedPercent:50,extraSubtext:"明日 08:00 重置"});
    }
    if (event === "avatar") accounts[8].avatarUrl = picture(6);
    if (event === "standalone") accounts[0].proxyUrl = location.origin + "/?hidden=sample";
    if (event === "quote") messages.push({ ...message(8, -1, "请复查潮汐时刻表。"),
      targets: [keys[1]], replyToId: messages[1].id });
    if (event === "template") groupChats[0].relayTemplates = [{
      id: "verify", name: "复核清单", description: "", createdAtMs: start, updatedAtMs: start,
      steps: [8, 0, 1].map(i => ({ member: keys[i], stagePrompt: "核对", expectedDeliverable: "清单" })),
    }];
    if (event === "expired") accounts[8].authState = "logged_out";
    if (event === "pending") messages[3].status = "streaming";
    if (event === "done") messages[3].status = "done";
    if (event === "switch") state.activeGroupId = "studio";
    publish({ payload: structuredClone(state) });
    if (event === "pending") stream({ payload: ["group:coast", "m-3", "本轮正在汇总"] });
  };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "manager" } },
    transformCallback(callback) { callbacks.set(++sequence, callback); return sequence; },
    unregisterCallback(id) { callbacks.delete(id); },
    convertFileSrc: () => "",
    invoke: async (cmd, args) => {
      window.__sharkyCalls.push({ cmd, args });
      if (cmd === "plugin:event|listen") {
        if (args.event === "manager-state-changed") publish = callbacks.get(args.handler);
        if (args.event === "manager-stream-text") stream = callbacks.get(args.handler);
        return ++sequence;
      }
      if (cmd === "stop_group_relay") messages[3].status = "error";
      if (cmd === "select_group_chat") state.activeGroupId = args.groupId;
      if (cmd.includes("pro_license") || cmd.startsWith("plugin:pro")) throw new Error("No overlay");
      if (cmd === "get_manager_state" || cmd === "configure_mobile_pool") return structuredClone(state);
      if (cmd === "update_app_settings") {
        if (args.clearUserAvatar) delete state.settings.userAvatarDataUrl;
        else if (typeof args.userAvatarDataUrl === "string" && args.userAvatarDataUrl.startsWith("data:image/")) state.settings.userAvatarDataUrl = args.userAvatarDataUrl;
        return structuredClone(state);
      }
      if (cmd === "switch_account") {
        state.activeGroupId = null;
        state.activeAccount = keys.find(k => k.uuid === args.uuid);
      }
      if (cmd === "update_group_workflow") {
        const chat = groupChats.find(c => c.id === args.groupId);
        if (args.workflowMode === "commander") chat.commanderRounds = args.maxRelayHops;
        else chat.maxRelayHops = args.maxRelayHops;
        chat.workflowMode = args.workflowMode;
      }
      if (cmd === "update_group_task_card_status") {
        const card = cards.find(c => c.id === args.cardId);
        card.status = args.status;
        if (args.owner) card.currentOwner = args.owner;
      }
      if (cmd === "upsert_group_task_card") {
        cards.push({ ...cards[3], id: "new", title: args.title, currentOwner: args.owner });
      }
      if (cmd === "get_local_gateway_status" || cmd === "get_local_mcp_status") {
        return { supported: true, enabled: false, running: false, port: 19735,
          baseUrl: "http://127.0.0.1:19735/v1", apiKey: "", lanUrls: [], activePools: 0, totalRequests: 0 };
      }
      if (cmd === "check_desktop_control_permissions") throw new Error("Not a native test");
      if (cmd === "batch_import_accounts") {
        state.refreshingAccounts = keys.slice(0, 2);
        return { snapshot: structuredClone(state), total:args.items.length, succeeded:args.items.length - Number(args.items.length>2), failed:Number(args.items.length>2),
          results: args.items.map((item, index) => index === 2
            ? { index, alias: item.alias, ok: false, error: "重复项" }
            : { index, alias: item.alias, ok: true, uuid:keys[index]?.uuid ?? "local-fixture-"+index }) };
      }
      if (cmd === "trigger_quota_sync") {
        // Background quota probes preserve the stale marker until a real
        // user-visible refresh readback. This keeps the fixture aligned with
        // the production contract and prevents a race in the dashboard test.
        if (!args?.automatic) state.quotaErrors = [];
        return structuredClone(state);
      }
      if (cmd.includes("group") || cmd.includes("account") || cmd.includes("modal")) return structuredClone(state);
      if (cmd === "get_app_version") return version;
      if (cmd === "check_for_updates") return { hasUpdate: false };
      return null;
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
}
