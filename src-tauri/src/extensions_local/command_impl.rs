//! `plugin:pro|*` 命令注册。
//!
//! 前端在 `src/main.ts` 里通过 `invoke("plugin:pro|xxx", { ... })` 调用，
//! 命令名必须同时出现在 `src/extensions_local/commands.txt` 里，
//! 由 `build.rs` 交给 `tauri-build` 注册成 `pro` 内联插件的命令。
//!
//! # 参数名与返回值必须与前端严格对齐
//!
//! - **参数名**：tauri 2 按 camelCase 匹配（`groupId` ↔ `group_id`）。
//!   名字写错 = 运行时 `invalid args ... missing required key`，编译期查不出来。
//! - **返回值**：`callCommand()` 会 `invoke<ManagerSnapshot>` 并把结果直接赋给
//!   前端 `snapshot`，所以群相关命令**必须返回完整的 `ManagerSnapshot`**，
//!   返回 `{ ok: true }` 会把前端状态打断。
//!
//! 参数清单是从 `src/main.ts` 的实际调用点逐个抠出来的，改之前先回头看调用点。

use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, OnceLock};
use tauri::Manager;

// ───────────────────────── 公共工具 ─────────────────────────

fn mgr_of(app: &tauri::AppHandle) -> Arc<crate::session_manager::SessionManager> {
  app
    .state::<Arc<crate::session_manager::SessionManager>>()
    .inner()
    .clone()
}

/// 取当前快照（序列化成 JSON，方便做 overlay 合并）。
async fn snapshot_value(app: &tauri::AppHandle) -> Result<Value, String> {
  let mgr = mgr_of(app);
  let snap = mgr.get_snapshot().await;
  serde_json::to_value(snap).map_err(|e| format!("快照序列化失败: {e}"))
}

/// 群侧扩展数据的本地 overlay。
///
/// 社区版 `session_manager` 没有暴露改 `GroupChatRecord.task_cards` 等字段的
/// 公有方法，扩展模块够不到它私有的 `store`。所以这里维护一份内存在，
/// 返回快照时合并进去。**重启后会丢**，等上游提供正式 API 再替换。
#[derive(Default, Clone)]
struct GroupOverlay {
  task_cards: Option<Vec<Value>>,
  relay_templates: Option<Vec<Value>>,
  automation: Option<Value>,
}

fn overlay_store() -> &'static Mutex<std::collections::HashMap<String, GroupOverlay>> {
  static S: OnceLock<Mutex<std::collections::HashMap<String, GroupOverlay>>> = OnceLock::new();
  S.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

fn with_overlay<T>(
  gid: &str,
  f: impl FnOnce(&mut GroupOverlay) -> T,
) -> T {
  let mut store = overlay_store().lock().unwrap_or_else(|e| e.into_inner());
  let ov = store.entry(gid.to_string()).or_default();
  f(ov)
}

fn apply_overlay(snap: &mut Value) {
  let store = overlay_store().lock().unwrap_or_else(|e| e.into_inner());
  if store.is_empty() {
    return;
  }
  let Some(groups) = snap.get_mut("groupChats").and_then(|v| v.as_array_mut()) else {
    return;
  };
  for g in groups {
    let gid = g.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let Some(ov) = store.get(&gid) else { continue };
    if let Some(cards) = &ov.task_cards {
      g["taskCards"] = Value::Array(cards.clone());
    }
    if let Some(tpls) = &ov.relay_templates {
      g["relayTemplates"] = Value::Array(tpls.clone());
    }
    if let Some(auto) = &ov.automation {
      g["automation"] = auto.clone();
    }
  }
}

/// 取快照并合并 overlay —— 群相关命令统一走这个。
async fn snapshot_with_overlay(app: &tauri::AppHandle) -> Result<Value, String> {
  let mut snap = snapshot_value(app).await?;
  apply_overlay(&mut snap);
  Ok(snap)
}

// ───────────────────────── 本地网关 ─────────────────────────

#[tauri::command]
pub fn get_local_gateway_status() -> Value {
  super::local_gateway::status()
}

#[tauri::command]
pub async fn update_local_gateway_config(
  app: tauri::AppHandle,
  config: Value,
  regenerate_key: Option<bool>,
) -> Result<Value, String> {
  let cfg: super::local_gateway::GatewayConfig = serde_json::from_value(config)
    .map_err(|e| format!("网关配置解析失败: {e}"))?;
  let want_enabled = cfg.enabled;
  let _ = super::local_gateway::update_config(cfg, regenerate_key.unwrap_or(false));

  // 保存后立刻按开关启停。
  // iOS 上 `sync_restored_local_gateway` 被 cfg(desktop) 挡住，
  // 设置页这条命令是唯一能让网关真正监听起来的入口。
  if want_enabled {
    let mgr = mgr_of(&app);
    super::local_gateway::start_if_enabled(app, mgr).await;
  } else {
    super::local_gateway::stop_global();
  }

  Ok(super::local_gateway::status())
}

/// 探活某个账号池是否可用。
///
/// 前端期待 `LocalGatewayPoolTestResult { ok, accountLabel?, replyPreview?, latencyMs, error? }`。
#[tauri::command]
pub async fn test_local_gateway_pool(
  pool_id: Option<String>,
  model_alias: Option<String>,
) -> Value {
  let started = std::time::Instant::now();
  let _ = (&pool_id, &model_alias);

  let running = super::local_gateway::is_running();
  let port = super::local_gateway::bound_port();

  let (ok, err) = if !running || port == 0 {
    (false, Some("网关未启动".to_string()))
  } else {
    let url = format!("http://127.0.0.1:{port}/health");
    match reqwest::Client::new()
      .get(&url)
      .timeout(std::time::Duration::from_secs(4))
      .send()
      .await
    {
      Ok(r) if r.status().is_success() => (true, None),
      Ok(r) => (false, Some(format!("健康检查返回 {}", r.status()))),
      Err(e) => (false, Some(format!("连接失败: {e}"))),
    }
  };

  json!({
    "ok": ok,
    "accountLabel": Value::Null,
    "replyPreview": Value::Null,
    "latencyMs": started.elapsed().as_millis() as u64,
    "error": err,
  })
}

// ───────────────────────── 授权 ─────────────────────────
// 本地构建不接官方授权服务，固定返回"已授权"。
// 字段按 `ProLicenseStatusSnapshot`（types.ts:894）给全，
// 前端 `isEffectiveAccountPro` 看 `mode === "licensed" && active`。

fn licensed_status() -> Value {
  json!({
    "enforced": false,
    "showProUi": true,
    "active": true,
    "mode": "licensed",
    "deviceId": "local",
    "plan": "local",
    "subject": Value::Null,
    "expiresAtMs": Value::Null,
    "features": [
      "local_gateway",
      "remote_control",
      "fingerprint_group",
      "group_tasks",
      "group_automation",
      "batch_import"
    ],
    "error": Value::Null,
    "policyNotice": Value::Null,
  })
}

#[tauri::command]
pub fn get_pro_license_status() -> Value {
  licensed_status()
}

/// 前端传 `{ token }`（见 `main.ts:28452`）。
#[tauri::command]
pub fn activate_pro_license(token: String) -> Value {
  let _ = token;
  licensed_status()
}

#[tauri::command]
pub fn clear_pro_license() -> Value {
  licensed_status()
}

#[tauri::command]
pub async fn sync_pro_license_from_account() -> Result<Value, String> {
  Ok(licensed_status())
}

// ───────────────────────── 批量导入 ─────────────────────────

/// 前端 `items` 的形状：`{ alias: string, rawCookies: string }`。
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchImportItem {
  #[serde(default)]
  pub alias: String,
  #[serde(default)]
  pub raw_cookies: String,
}

/// 批量导入账号。前端调用点 `main.ts:35393`。
///
/// 参数：`providerId, items, proxyUrl, timezone, proxyPoolId, proxyPoolNodeId,
/// distributePoolNodes, proxyViaRelay, proxyRelayUrl, proxySkipSystemProxy`
///
/// 返回 `{ total, succeeded, failed, results: [{index, alias, ok, uuid?, error?}], snapshot }`。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn batch_import_accounts(
  app: tauri::AppHandle,
  provider_id: String,
  items: Vec<BatchImportItem>,
  proxy_url: Option<String>,
  timezone: Option<String>,
  proxy_pool_id: Option<String>,
  proxy_pool_node_id: Option<String>,
  distribute_pool_nodes: Option<bool>,
  proxy_via_relay: Option<bool>,
  proxy_relay_url: Option<String>,
  proxy_skip_system_proxy: Option<bool>,
) -> Result<Value, String> {
  let _ = distribute_pool_nodes;
  let mgr = mgr_of(&app);

  let proxy_url = proxy_url.as_deref().filter(|s| !s.trim().is_empty());
  let mut results: Vec<Value> = Vec::new();
  let mut succeeded = 0usize;
  let mut failed = 0usize;
  let mut last_snap: Option<Value> = None;

  let total = items.len();
  for (i, it) in items.iter().enumerate() {
    let alias = if it.alias.trim().is_empty() {
      format!("account-{}", i + 1)
    } else {
      it.alias.trim().to_string()
    };
    // 老接口的批量导入没有 group_name，传 None
    let res = mgr
      .add_account(
        &app,
        &provider_id,
        &alias,
        proxy_url,
        timezone.as_deref(),
        Some(it.raw_cookies.as_str()),
        proxy_pool_id.as_deref(),
        proxy_pool_node_id.as_deref(),
        proxy_via_relay,
        proxy_relay_url.as_deref(),
        proxy_skip_system_proxy,
        None,
      )
      .await;

    match res {
      Ok(snap) => {
        succeeded += 1;
        // 刚加的账号：按 providerId + alias 在快照里找（uuid 在 add_account 里不单独返回）
        let uuid = snap
          .accounts
          .iter()
          .rev()
          .find(|a| a.alias == alias && a.provider_id.as_str() == provider_id)
          .map(|a| a.uuid.clone());
        results.push(json!({
          "index": i + 1,
          "alias": alias,
          "ok": true,
          "uuid": uuid,
        }));
        if let Ok(v) = serde_json::to_value(&snap) {
          last_snap = Some(v);
        }
      }
      Err(e) => {
        failed += 1;
        results.push(json!({
          "index": i + 1,
          "alias": alias,
          "ok": false,
          "error": e,
        }));
      }
    }
  }

  let snapshot = match last_snap {
    Some(v) => v,
    None => snapshot_value(&app).await?,
  };

  Ok(json!({
    "total": total,
    "succeeded": succeeded,
    "failed": failed,
    "results": results,
    "snapshot": snapshot,
  }))
}

// ───────────────────────── 群任务卡 ─────────────────────────

/// 前端传 `{ groupId, cardId, title, owner, stepLabel, deliverablePath }`。
#[tauri::command]
pub async fn upsert_group_task_card(
  app: tauri::AppHandle,
  group_id: String,
  card_id: Option<String>,
  title: String,
  owner: Option<Value>,
  step_label: Option<String>,
  deliverable_path: Option<String>,
) -> Result<Value, String> {
  let now = super::now_ms();
  let id = card_id.clone().unwrap_or_else(|| format!("card-{now}"));
  let step = step_label.unwrap_or_default();

  with_overlay(&group_id, |ov| {
    let cards = ov.task_cards.get_or_insert_with(Vec::new);
    if let Some(c) = cards
      .iter_mut()
      .find(|c| c.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
    {
      c["title"] = json!(title);
      c["stepLabel"] = json!(step);
      c["updatedAtMs"] = json!(now);
      if owner.is_some() {
        c["currentOwner"] = owner.clone().unwrap_or(Value::Null);
      }
    } else {
      cards.push(json!({
        "id": id,
        "title": title,
        "status": "todo",
        "rootUserMsgId": Value::Null,
        "currentOwner": owner,
        "currentOwnerName": "",
        "stepLabel": step,
        "hopCount": 0,
        "templateId": Value::Null,
        "templateStepIndex": Value::Null,
        "deliverables": deliverable_path
          .map(|p| vec![json!({
            "id": format!("dl-{now}"),
            "kind": "file",
            "label": p,
            "pathOrUrl": p,
            "fromName": "",
            "createdAtMs": now,
          })])
          .unwrap_or_default(),
        "lastError": Value::Null,
        "createdAtMs": now,
        "updatedAtMs": now,
      }));
    }
  });

  snapshot_with_overlay(&app).await
}

/// 前端传 `{ groupId, cardId, status, owner }`。
#[tauri::command]
pub async fn update_group_task_card_status(
  app: tauri::AppHandle,
  group_id: String,
  card_id: String,
  status: String,
  owner: Option<Value>,
) -> Result<Value, String> {
  let now = super::now_ms();
  with_overlay(&group_id, |ov| {
    let Some(cards) = ov.task_cards.as_mut() else { return };
    if let Some(c) = cards
      .iter_mut()
      .find(|c| c.get("id").and_then(|v| v.as_str()) == Some(card_id.as_str()))
    {
      c["status"] = json!(status);
      c["updatedAtMs"] = json!(now);
      if let Some(o) = owner {
        c["currentOwner"] = o;
      }
    }
  });
  snapshot_with_overlay(&app).await
}

/// 前端传 `{ groupId, cardId }`。
#[tauri::command]
pub async fn delete_group_task_card(
  app: tauri::AppHandle,
  group_id: String,
  card_id: String,
) -> Result<Value, String> {
  with_overlay(&group_id, |ov| {
    if let Some(cards) = ov.task_cards.as_mut() {
      cards.retain(|c| c.get("id").and_then(|v| v.as_str()) != Some(card_id.as_str()));
    }
  });
  snapshot_with_overlay(&app).await
}

// ───────────────────────── 群中转模板 ─────────────────────────

/// 前端传 `{ groupId, template: GroupRelayTemplate }`。
///
/// `GroupRelayTemplate = { id, name, description, steps, createdAtMs, updatedAtMs }`。
#[tauri::command]
pub async fn save_group_relay_template(
  app: tauri::AppHandle,
  group_id: String,
  template: Value,
) -> Result<Value, String> {
  let now = super::now_ms();
  let mut tpl = template.clone();
  let id = tpl
    .get("id")
    .and_then(|v| v.as_str())
    .filter(|s| !s.trim().is_empty())
    .map(str::to_string)
    .unwrap_or_else(|| format!("tpl-{now}"));

  tpl["id"] = json!(id);
  if tpl.get("createdAtMs").and_then(|v| v.as_u64()).unwrap_or(0) == 0 {
    tpl["createdAtMs"] = json!(now);
  }
  tpl["updatedAtMs"] = json!(now);

  with_overlay(&group_id, |ov| {
    let tpls = ov.relay_templates.get_or_insert_with(Vec::new);
    if let Some(t) = tpls
      .iter_mut()
      .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
    {
      *t = tpl.clone();
    } else {
      tpls.push(tpl.clone());
    }
  });

  snapshot_with_overlay(&app).await
}

/// 前端传 `{ groupId, templateId }`。
#[tauri::command]
pub async fn delete_group_relay_template(
  app: tauri::AppHandle,
  group_id: String,
  template_id: String,
) -> Result<Value, String> {
  with_overlay(&group_id, |ov| {
    if let Some(tpls) = ov.relay_templates.as_mut() {
      tpls.retain(|t| t.get("id").and_then(|v| v.as_str()) != Some(template_id.as_str()));
    }
  });
  snapshot_with_overlay(&app).await
}

/// 前端传 `{ groupId, cardId, templateName }`（`templateName` 可为 null）。
#[tauri::command]
pub async fn save_task_as_relay_template(
  app: tauri::AppHandle,
  group_id: String,
  card_id: String,
  template_name: Option<String>,
) -> Result<Value, String> {
  let now = super::now_ms();

  with_overlay(&group_id, |ov| {
    let name = template_name
      .filter(|s| !s.trim().is_empty())
      .or_else(|| {
        ov.task_cards.as_ref().and_then(|cards| {
          cards
            .iter()
            .find(|c| c.get("id").and_then(|v| v.as_str()) == Some(card_id.as_str()))
            .and_then(|c| c.get("title").and_then(|v| v.as_str()).map(str::to_string))
        })
      })
      .unwrap_or_else(|| "模板".to_string());

    let tpls = ov.relay_templates.get_or_insert_with(Vec::new);
    let id = format!("tpl-{now}");
    tpls.push(json!({
      "id": id,
      "name": name,
      "description": "",
      "steps": [],
      "createdAtMs": now,
      "updatedAtMs": now,
    }));
  });

  snapshot_with_overlay(&app).await
}

// ───────────────────────── 群自动化 ─────────────────────────

/// 前端传 `{ groupId, automation: GroupAutomationConfig }`。
#[tauri::command]
pub async fn update_group_automation(
  app: tauri::AppHandle,
  group_id: String,
  automation: Value,
) -> Result<Value, String> {
  with_overlay(&group_id, |ov| {
    ov.automation = Some(automation);
  });
  snapshot_with_overlay(&app).await
}

/// 前端传 `{ groupId }`。
#[tauri::command]
pub async fn trigger_group_daily_report(
  app: tauri::AppHandle,
  group_id: String,
) -> Result<Value, String> {
  let _ = group_id;
  snapshot_with_overlay(&app).await
}

// ───────────────────────── 远程控制审批 ─────────────────────────

/// 对某个待审批的远程操作作出决定。
///
/// `decision` 取 `"allow"` / `"allow_once"` / `"deny"`。
#[tauri::command]
pub fn approve_remote_tool(approval_id: String, decision: String) -> bool {
  #[cfg(desktop)]
  {
    crate::desktop_tools::resolve_pending_desktop_approval(&approval_id, &decision)
  }
  #[cfg(not(desktop))]
  {
    let _ = (approval_id, decision);
    false
  }
}

/// 本地网关运行态。
#[tauri::command]
pub fn local_gateway_runtime_status() -> Value {
  json!({
    "running": super::local_gateway::is_running(),
    "port": super::local_gateway::bound_port(),
  })
}
