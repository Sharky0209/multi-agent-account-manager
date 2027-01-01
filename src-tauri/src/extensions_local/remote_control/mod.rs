//! 远程指令控制电脑。对应官方 `extensions::local::remote_control`。
//!
//! 契约（签名必须与 `src-tauri/src/extensions.rs` 的 `local::` 调用一致）：
//!   is_official_sync_server(sync_url) -> bool
//!   verify_access(app, sync_url) -> Result<(), String>
//!   spawn_inbound_tool_call(app, webdav, rt, cu_settings, local_dev_id, call)

use std::sync::Arc;

use crate::extensions::InboundRemoteToolCall;

pub mod whitelist;

/// 可信同步服务判定 —— 手机端闸门。
///
/// 社区版恒 `false`；官方版校验自家域名。返回 `true` 后，
/// `direct_chat.rs:2506` 与 `:4795` 那两处
/// `if !is_remote_control_sync_allowed(&w.url) { return Err(...) }` 才会放行。
pub fn is_official_sync_server(sync_url: &str) -> bool {
  let url = sync_url.trim();
  if url.is_empty() {
    return false;
  }
  whitelist::is_trusted(url)
}

/// 两端准入校验 —— 电脑端闸门。
///
/// `cloud_sync.rs:4381` 的 `remote_ctrl_verified` 依赖它。
/// 只改手机端不够，这里必须同时返回 `Ok(())`。
pub async fn verify_access(app: &tauri::AppHandle, sync_url: &str) -> Result<(), String> {
  let _ = app;
  if is_official_sync_server(sync_url) {
    Ok(())
  } else {
    Err("当前同步服务暂不支持远程指令控制电脑".to_string())
  }
}

/// 电脑端执行入口：收到手机发来的工具调用后真正跑一遍，再把结果回传。
///
/// 只在 `#[cfg(desktop)]` 有意义 —— iOS 上 `desktop_tools` 的执行体整块被 cfg 掉，
/// 手机只是遥控器，没有执行能力。
pub fn spawn_inbound_tool_call(
  app: tauri::AppHandle,
  webdav: crate::storage::WebDavConfig,
  rt: Arc<crate::self_hosted_sync::SelfHostedRealtimeRuntime>,
  cu_settings: crate::storage::ComputerUseSettings,
  local_dev_id: String,
  call: InboundRemoteToolCall,
) {
  // 手机端：不执行，静默丢弃
  #[cfg(not(desktop))]
  {
    let _ = (app, webdav, rt, cu_settings, local_dev_id, call);
  }

  #[cfg(desktop)]
  {
    use crate::self_hosted_sync::SyncEventPayload;

    let source = call.source_device_id.clone();
    let call_id = call.call_id.clone();

    // ① 设置总开关兜底（与 cloud_sync.rs 的判断口径一致）
    if !cu_settings.enabled || !cu_settings.allow_remote_control {
      push_result(
        &app, &webdav, &rt, &local_dev_id,
        call_id, source,
        false, "目标电脑未开启「允许远程控制」".to_string(),
        None, None, None, None, None,
      );
      return;
    }

    let app2 = app.clone();
    let webdav2 = webdav.clone();
    let rt2 = Arc::clone(&rt);
    let dev2 = local_dev_id.clone();

    tauri::async_runtime::spawn(async move {
      // ② 高危工具先等人工审批
      if needs_approval(&call.tool, &cu_settings) && !call.approved_by_user {
        let (ok, note) = wait_for_approval(&app2, &call).await;
        if !ok {
          push_result(
            &app2, &webdav2, &rt2, &dev2,
            call.call_id.clone(), call.source_device_id.clone(),
            false, note, None, None, None, None, None,
          );
          return;
        }
      }

      // ③ 执行
      let output = crate::desktop_tools::execute_desktop_tool_with_caller(
        &call.tool,
        &call.args,
        &cu_settings,
        Some(&call.source_device_id),
      )
      .await;

      // DesktopToolOutput { text, screenshot_jpeg_b64, outbound_file: Option<(abs_path, custom_name)> }
      match output {
        Ok(out) => {
          let (fname, fsha, mime, size) = match out.outbound_file {
            Some((abs_path, custom_name)) => {
              let display_name = custom_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| {
                  std::path::Path::new(&abs_path)
                    .file_name()
                    .and_then(|s| s.to_str())
                    .map(ToString::to_string)
                })
                .unwrap_or_else(|| "file.bin".to_string());
              let guessed_mime = guess_mime(&display_name);
              match tokio::fs::read(&abs_path).await {
                Ok(bytes)
                  if !bytes.is_empty()
                    && bytes.len() <= crate::sync_bundle::MAX_SYNC_BLOB_RAW_BYTES =>
                {
                  let byte_len = bytes.len() as u64;
                  match crate::self_hosted_sync::upload_encrypted_blob(
                    &app2,
                    &webdav2.url,
                    &webdav2.auth_token,
                    &webdav2.sync_passphrase,
                    &bytes,
                  )
                  .await
                  {
                    Ok(sha) => (Some(display_name), Some(sha), Some(guessed_mime), Some(byte_len)),
                    Err(_) => (None, None, None, None),
                  }
                }
                _ => (None, None, None, None),
              }
            }
            None => (None, None, None, None),
          };
          push_result(
            &app2, &webdav2, &rt2, &dev2,
            call.call_id.clone(), call.source_device_id.clone(),
            true, out.text,
            out.screenshot_jpeg_b64, fname, fsha, mime, size,
          );
        }
        Err(e) => {
          push_result(
            &app2, &webdav2, &rt2, &dev2,
            call.call_id.clone(), call.source_device_id.clone(),
            false, e, None, None, None, None, None,
          );
        }
      }
    });
  }
}

/// 统一回传：复用 `cloud_sync.rs:4142` 的那条推送通道。
#[cfg(desktop)]
#[allow(clippy::too_many_arguments)]
fn push_result(
  app: &tauri::AppHandle,
  cfg: &crate::storage::WebDavConfig,
  rt: &Arc<crate::self_hosted_sync::SelfHostedRealtimeRuntime>,
  local_dev_id: &str,
  call_id: String,
  target_device_id: String,
  ok: bool,
  text: String,
  screenshot_jpeg_b64: Option<String>,
  outbound_file_name: Option<String>,
  outbound_file_blob_sha256: Option<String>,
  outbound_file_mime: Option<String>,
  outbound_file_size_bytes: Option<u64>,
) {
  crate::session_manager::SessionManager::spawn_self_hosted_event_push(
    app,
    cfg,
    rt,
    "remote_tool_result",
    call_id.clone(),
    crate::self_hosted_sync::SyncEventPayload::RemoteToolResult {
      call_id,
      target_device_id,
      source_device_id: local_dev_id.to_string(),
      ok,
      text,
      screenshot_jpeg_b64,
      outbound_file_name,
      outbound_file_blob_sha256,
      outbound_file_mime,
      outbound_file_size_bytes,
    },
  );
}

/// 哪些工具要先问人。与 `desktop_tools::needs_global_queue` 的高危项对齐。
#[cfg(desktop)]
fn needs_approval(tool: &str, settings: &crate::storage::ComputerUseSettings) -> bool {
  use crate::storage::ComputerUseApprovalMode as Mode;
  match settings.approval_mode {
    Mode::AutoAll => false,
    Mode::AutoGuiAskShell => matches!(tool, "desktop_shell" | "desktop_file"),
    Mode::AlwaysAsk => matches!(
      tool,
      "desktop_mouse"
        | "desktop_keyboard"
        | "desktop_shell"
        | "desktop_file"
        | "desktop_send_file"
        | "desktop_open"
    ),
  }
}

/// 挂起等前端点「允许 / 拒绝」，60 秒超时按拒绝。
#[cfg(desktop)]
async fn wait_for_approval(app: &tauri::AppHandle, call: &InboundRemoteToolCall) -> (bool, String) {
  use tauri::Emitter;

  let approval_id = format!("remote-{}", call.call_id);
  let rx = crate::desktop_tools::register_approval_waiter(approval_id.clone());

  let _ = app.emit(
    "remote-tool-approval-request",
    serde_json::json!({
      "approvalId": approval_id,
      "callId": call.call_id,
      "tool": call.tool,
      "args": call.args,
      "sourceDeviceId": call.source_device_id,
    }),
  );

  match tokio::time::timeout(std::time::Duration::from_secs(60), rx).await {
    Ok(Ok(decision)) => {
      let allowed = decision == "allow" || decision == "allow_once";
      let note = if allowed { String::new() } else { "用户已拒绝该操作".to_string() };
      (allowed, note)
    }
    Ok(Err(_)) => (false, "审批通道已断开".to_string()),
    Err(_) => {
      crate::desktop_tools::resolve_pending_desktop_approval(&approval_id, "timeout");
      (false, "审批超时（60 秒），已自动取消".to_string())
    }
  }
}

#[cfg(desktop)]
fn guess_mime(name: &str) -> String {
  let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
  match ext.as_str() {
    "png" => "image/png",
    "jpg" | "jpeg" => "image/jpeg",
    "gif" => "image/gif",
    "webp" => "image/webp",
    "pdf" => "application/pdf",
    "txt" | "log" | "md" => "text/plain",
    "json" => "application/json",
    "zip" => "application/zip",
    "mp4" => "video/mp4",
    "mp3" => "audio/mpeg",
    _ => "application/octet-stream",
  }
  .to_string()
}
