use session_manager::group_tasks::BoardChange;

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn upsert_group_task_card(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  card_id: Option<String>,
  title: String,
  owner: Option<AccountKey>,
  step_label: Option<String>,
  deliverable_path: Option<String>,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr
    .change_board(
      &app,
      group_id,
      BoardChange::Upsert {
        id: card_id,
        title,
        owner,
        step: step_label,
        path: deliverable_path,
      },
    )
    .await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn update_group_task_card_status(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  card_id: String,
  status: storage::GroupTaskCardStatus,
  owner: Option<AccountKey>,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr
    .change_board(
      &app,
      group_id,
      BoardChange::Status {
        id: card_id,
        status,
        owner,
      },
    )
    .await
}

#[tauri::command]
async fn update_group_task_card_handoff(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  card_id: String,
  handoff: storage::SharkyWorkHandoff,
  expected_revision: Option<u64>,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" { return Err("仅管理页可操作群任务".into()); }
  mgr.change_board(&app, group_id, BoardChange::Handoff { id: card_id, handoff, expected_revision }).await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn delete_group_task_card(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  card_id: String,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr
    .change_board(&app, group_id, BoardChange::Delete(card_id))
    .await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn save_task_as_relay_template(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  card_id: String,
  template_name: Option<String>,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr
    .change_board(
      &app,
      group_id,
      BoardChange::FromChain {
        id: card_id,
        name: template_name,
      },
    )
    .await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn save_group_relay_template(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  template: storage::GroupRelayTemplate,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr
    .change_board(&app, group_id, BoardChange::Template(template))
    .await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn delete_group_relay_template(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  template_id: String,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr
    .change_board(&app, group_id, BoardChange::DeleteTemplate(template_id))
    .await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn update_group_automation(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
  automation: storage::GroupAutomationConfig,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr
    .change_board(&app, group_id, BoardChange::Configure(automation))
    .await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
async fn trigger_group_daily_report(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  group_id: String,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作群任务".into());
  }
  mgr.change_board(&app, group_id, BoardChange::Report).await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn batch_import_accounts(
  app: AppHandle,
  mgr: State<'_, Arc<SessionManager>>,
  webview: tauri::Webview,
  provider_id: String,
  items: Vec<storage::BatchAccountCookieItem>,
  proxy_url: Option<String>,
  timezone: Option<String>,
  proxy_pool_id: Option<String>,
  proxy_pool_node_id: Option<String>,
  proxy_via_relay: Option<bool>,
) -> Result<storage::BatchImportAccountsResult, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可导入账号".into());
  }
  mgr
    .batch_import(
      &app,
      &provider_id,
      items,
      proxy_url.as_deref(),
      timezone.as_deref(),
      proxy_pool_id.as_deref(),
      proxy_pool_node_id.as_deref(),
      proxy_via_relay,
    )
    .await
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
#[cfg_attr(mobile, allow(unused_variables))]
async fn get_local_gateway_status(
  webview: tauri::Webview,
  mgr: State<'_, Arc<SessionManager>>,
) -> Result<storage::LocalGatewayStatus, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作本机网关".into());
  }
  #[cfg(desktop)]
  {
    Ok(mgr.gateway_status().await)
  }
  #[cfg(mobile)]
  {
    Err("本机 API 网关仅适用于桌面端".into())
  }
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
#[cfg_attr(mobile, allow(unused_variables))]
async fn update_local_gateway_config(
  webview: tauri::Webview,
  mgr: State<'_, Arc<SessionManager>>,
  app: AppHandle,
  config: storage::LocalGatewayConfig,
  regenerate_key: bool,
) -> Result<storage::LocalGatewayStatus, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作本机网关".into());
  }
  #[cfg(desktop)]
  {
    mgr.configure_gateway(&app, config, regenerate_key).await
  }
  #[cfg(mobile)]
  {
    Err("本机 API 网关仅适用于桌面端".into())
  }
}

#[cfg(not(has_local_extensions))]
#[tauri::command]
#[cfg_attr(mobile, allow(unused_variables))]
async fn test_local_gateway_pool(
  webview: tauri::Webview,
  mgr: State<'_, Arc<SessionManager>>,
  app: AppHandle,
  pool_id: String,
) -> Result<storage::LocalGatewayPoolTestResult, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可操作本机网关".into());
  }
  #[cfg(desktop)]
  {
    mgr.probe_pool(&app, &pool_id).await
  }
  #[cfg(mobile)]
  {
    Err("本机 API 网关仅适用于桌面端".into())
  }
}

#[tauri::command]
#[cfg_attr(desktop, allow(unused_variables))]
async fn configure_mobile_pool(
  app: AppHandle,
  webview: tauri::Webview,
  mgr: State<'_, Arc<SessionManager>>,
  limit: Option<u8>,
  pins: Vec<String>,
) -> Result<ManagerSnapshot, String> {
  if webview.label() != "manager" {
    return Err("仅管理页可调整预热池".into());
  }
  #[cfg(mobile)]
  {
    mgr.configure_mobile_pool(&app, limit, pins).await
  }
  #[cfg(desktop)]
  {
    Ok(mgr.get_snapshot().await)
  }
}
