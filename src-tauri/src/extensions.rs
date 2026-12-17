#[cfg(has_local_extensions)]
#[path = "extensions_local/mod.rs"]
mod local;

#[cfg_attr(not(has_local_extensions), allow(dead_code))]
pub struct InboundRemoteToolCall {
  pub call_id: String,
  pub source_device_id: String,
  pub tool: String,
  pub args: serde_json::Value,
  pub approved_by_user: bool,
}

pub fn is_remote_control_sync_allowed(sync_url: &str) -> bool {
  #[cfg(has_local_extensions)]
  {
    local::remote_control::is_official_sync_server(sync_url)
  }
  #[cfg(not(has_local_extensions))]
  {
    let _ = sync_url;
    false
  }
}

pub async fn verify_remote_control_sync_access(
  app: &tauri::AppHandle,
  sync_url: &str,
) -> Result<(), String> {
  #[cfg(has_local_extensions)]
  {
    local::remote_control::verify_access(app, sync_url).await
  }
  #[cfg(not(has_local_extensions))]
  {
    let _ = (app, sync_url);
    Err("开源版与自建同步服务不支持远程指令控制电脑，仅支持同步账号、Cookie、代理池与聊天记录".to_string())
  }
}

#[cfg_attr(not(has_local_extensions), allow(dead_code))]
pub fn spawn_inbound_remote_tool_call(
  app: tauri::AppHandle,
  webdav: crate::storage::WebDavConfig,
  rt: std::sync::Arc<crate::self_hosted_sync::SelfHostedRealtimeRuntime>,
  cu_settings: crate::storage::ComputerUseSettings,
  local_dev_id: String,
  call: InboundRemoteToolCall,
) {
  #[cfg(has_local_extensions)]
  {
    local::remote_control::spawn_inbound_tool_call(app, webdav, rt, cu_settings, local_dev_id, call);
  }
  #[cfg(not(has_local_extensions))]
  {
    let _ = (app, webdav, rt, cu_settings, local_dev_id, call);
  }
}

pub async fn start_pro_background_services(
  app: tauri::AppHandle,
  mgr: std::sync::Arc<crate::session_manager::SessionManager>,
) {
  #[cfg(has_local_extensions)]
  {
    local::start_background_services(app, mgr).await;
  }
  #[cfg(not(has_local_extensions))]
  {
    let _ = (app, mgr);
  }
}

pub fn is_studio_manual_approval(approval_id: &str, session_id: Option<&str>) -> bool {
  #[cfg(has_local_extensions)]
  {
    local::studio::is_manual_approval(approval_id, session_id)
  }
  #[cfg(not(has_local_extensions))]
  {
    let _ = (approval_id, session_id);
    false
  }
}

pub fn register_plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
  #[cfg(has_local_extensions)]
  {
    local::register_plugins(builder)
  }
  #[cfg(not(has_local_extensions))]
  {
    builder
  }
}

pub async fn sync_restored_local_gateway(
  app: tauri::AppHandle,
  mgr: std::sync::Arc<crate::session_manager::SessionManager>,
  enabled: bool,
) {
  #[cfg(all(has_local_extensions, desktop))]
  {
    if enabled {
      local::local_gateway::start_if_enabled(app, mgr).await;
    } else {
      local::local_gateway::stop_global();
    }
  }
  #[cfg(not(all(has_local_extensions, desktop)))]
  {
    let _ = (app, mgr, enabled);
  }
}

pub fn on_app_exit() {
  #[cfg(has_local_extensions)]
  local::on_app_exit();
}
