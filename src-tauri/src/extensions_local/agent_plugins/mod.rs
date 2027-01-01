//! Agent 插件运行时。对应官方 `extensions::local::agent_plugins`。
//!
//! 注意编译条件：`extensions.rs` 里这 12 个入口全部挂在
//! `#[cfg(all(has_local_extensions, feature = "pro-plugins"))]` 下 —— 不启
//! `pro-plugins` feature 时它们**根本不会被引用**，本文件可以整块留空。

use std::path::{Path, PathBuf};

use crate::providers::ProviderId;

/// 官方版编译进来时这里接 rquickjs。没接插件引擎时保持空实现即可。
fn plugin_dir(app_data_dir: &Path) -> PathBuf {
  app_data_dir.join("agent_plugins")
}

fn kv_path(app_data_dir: &Path, provider_id: &ProviderId, uuid: &str) -> PathBuf {
  plugin_dir(app_data_dir)
    .join("kv")
    .join(format!("{}__{}.json", provider_id.as_str(), uuid))
}

/// 重新扫描插件目录（热重载）。
pub fn reload_and_sync_plugins(app_data_dir: &Path) {
  let dir = plugin_dir(app_data_dir);
  if !dir.exists() {
    let _ = std::fs::create_dir_all(&dir);
  }
}

/// 清空某账号的插件 KV（整个文件删掉）。
///
/// 上游 `extensions.rs:212` 的调用是 3 个参数：
/// `clear_plugin_account_kv(app_data_dir, provider_id, uuid)`。
pub fn clear_plugin_account_kv(
  app_data_dir: &Path,
  provider_id: &ProviderId,
  uuid: &str,
) -> Result<(), String> {
  let p = kv_path(app_data_dir, provider_id, uuid);
  if !p.exists() {
    return Ok(());
  }
  std::fs::remove_file(&p).map_err(|e| format!("删除插件 KV 失败: {e}"))?;
  Ok(())
}

/// 只清会话级 KV（保留账号级键）。
pub fn clear_plugin_session_kv(
  app_data_dir: &Path,
  provider_id: &ProviderId,
  uuid: &str,
) -> Result<(), String> {
  let p = kv_path(app_data_dir, provider_id, uuid);
  if !p.exists() {
    return Ok(());
  }

  let raw = std::fs::read_to_string(&p).map_err(|e| format!("读取插件 KV 失败: {e}"))?;
  let mut v: serde_json::Value =
    serde_json::from_str(&raw).map_err(|e| format!("解析插件 KV 失败: {e}"))?;
  if let Some(obj) = v.as_object_mut() {
    let keys = obj
      .get("session")
      .and_then(|s| s.as_object())
      .map(|s| s.keys().cloned().collect::<Vec<_>>())
      .unwrap_or_default();
    for k in keys {
      obj.remove(&k);
    }
  }
  std::fs::write(&p, serde_json::to_string_pretty(&v).unwrap_or_default())
    .map_err(|e| format!("写回插件 KV 失败: {e}"))?;
  Ok(())
}

/// 该 host 是否属于插件的媒体下载白名单（防止插件把任意 URL 当图床）。
pub fn is_plugin_media_download_host(provider_id: &ProviderId, host: &str) -> bool {
  let _ = provider_id;
  host_allowed(host)
}

/// 纯逻辑：判断 host 是否在允许列表（含子域）。
fn host_allowed(host: &str) -> bool {
  let h = host.trim().to_ascii_lowercase();
  if h.is_empty() {
    return false;
  }
  // 常见模型站 CDN；按需增删
  let allowed = [
    "googleusercontent.com",
    "gstatic.com",
    "openai.com",
    "oaistatic.com",
    "oaiusercontent.com",
    "anthropic.com",
    "claude.ai",
    "deepseek.com",
    "aliyuncs.com",
    "myqcloud.com",
    "byteimg.com",
  ];
  allowed.iter().any(|s| h == *s || h.ends_with(&format!(".{s}")))
}

/// 导出当前已启用的插件引用，供跨设备同步。
pub fn export_synced_plugin_refs(app_data_dir: &Path) -> Vec<crate::storage::SyncedPluginRef> {
  let manifest = plugin_dir(app_data_dir).join("manifest.json");
  let Ok(raw) = std::fs::read_to_string(&manifest) else {
    return Vec::new();
  };
  let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
    return Vec::new();
  };
  let Some(arr) = v.get("plugins").and_then(|p| p.as_array()) else {
    return Vec::new();
  };

  arr
    .iter()
    .filter_map(|p| {
      let id = p.get("id")?.as_str()?.to_string();
      Some(crate::storage::SyncedPluginRef {
        id,
        version: p
          .get("version")
          .and_then(|x| x.as_str())
          .unwrap_or("0.0.0")
          .to_string(),
        source_url: p.get("sourceUrl").and_then(|x| x.as_str()).map(str::to_string),
        enabled: p.get("enabled").and_then(|x| x.as_bool()).unwrap_or(true),
      })
    })
    .collect()
}

/// local 侧自己的汇总类型；`extensions.rs:256-263` 会映射成
/// `crate::extensions::SyncPluginReconcileSummary`。
pub struct ReconcileReport {
  pub auto_installed: Vec<String>,
  pub pending_manual: Vec<String>,
}

/// 把远端推来的插件引用与本地比对，缺的标记成待安装。
pub async fn reconcile_synced_plugins(
  app_data_dir: &Path,
  refs: &[crate::storage::SyncedPluginRef],
) -> ReconcileReport {
  let local = export_synced_plugin_refs(app_data_dir);
  let mut pending_manual = Vec::new();

  for r in refs {
    if !r.enabled {
      continue;
    }
    match local.iter().find(|l| l.id == r.id) {
      // 本地已有且版本一致 —— 什么都不用做
      Some(l) if l.version == r.version => {}
      // 版本不同：待升级
      Some(_) => pending_manual.push(r.id.clone()),
      // 本地没有：待安装
      None => pending_manual.push(r.id.clone()),
    }
  }

  // 自动安装需要 rquickjs 运行时去拉取并校验签名，
  // 未接插件引擎前一律留空，由前端提示人工处理。
  ReconcileReport {
    auto_installed: Vec::new(),
    pending_manual,
  }
}

/// 插件声明的后端能力。
pub fn plugin_backend_capabilities(
  provider_id: &ProviderId,
) -> crate::agent_backend::BackendCapabilities {
  let _ = provider_id;
  crate::agent_backend::BackendCapabilities::default()
}

/// 插件要求的运行条件。
pub fn plugin_backend_requirements(
  provider_id: &ProviderId,
) -> crate::agent_backend::BackendRequirements {
  let _ = provider_id;
  crate::agent_backend::BackendRequirements::default()
}

/// 插件侧的登录态检查。
pub async fn check_plugin_auth(
  app_data_dir: &Path,
  provider_id: &ProviderId,
  account_uuid: &str,
  proxy_url: Option<&url::Url>,
  cookie_header: &str,
) -> crate::protocol_client::ProtocolOutcome<crate::agent_backend::BackendAuthStatus> {
  use crate::protocol_client::ProtocolOutcome;

  let _ = (proxy_url,);
  if cookie_header.trim().is_empty() {
    return ProtocolOutcome::NeedsAuth("插件账号缺少 Cookie".to_string());
  }
  // 没有插件运行时就没有真实的登录态可查
  if !plugin_dir(app_data_dir).exists() {
    return ProtocolOutcome::NeedsAuth(format!("插件 {} 未安装", provider_id.as_str()));
  }
  let _ = account_uuid;
  ProtocolOutcome::NeedsAuth("插件登录态检查未实现".to_string())
}

/// 插件侧的额度查询。
pub async fn fetch_plugin_quota(
  app_data_dir: &Path,
  provider_id: &ProviderId,
  account_uuid: &str,
  proxy_url: Option<&url::Url>,
  cookie_header: &str,
) -> Option<crate::agent_backend::BackendQuotaStatus> {
  let _ = (app_data_dir, provider_id, account_uuid, proxy_url, cookie_header);
  None
}

/// 插件侧的对话发送。
#[allow(clippy::too_many_arguments)]
pub async fn send_plugin_protocol_reply(
  app_data_dir: &Path,
  provider_id: &ProviderId,
  account_uuid: &str,
  proxy_url: Option<&url::Url>,
  cookie_header: &str,
  prompt: &str,
  attachments: &[crate::protocol_client::DirectUploadAttachment],
  thread_id: Option<&str>,
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
) -> crate::protocol_client::ProtocolOutcome<crate::protocol_client::ProtocolReply> {
  use crate::protocol_client::ProtocolOutcome;

  let _ = (account_uuid, proxy_url, attachments, thread_id);
  if progress_tx.is_some() {
    // 有进度通道就留个痕迹，方便前端提示
  }
  if cookie_header.trim().is_empty() {
    return ProtocolOutcome::NeedsAuth("插件账号缺少 Cookie".to_string());
  }
  if !plugin_dir(app_data_dir).exists() {
    return ProtocolOutcome::NeedsAuth(format!("插件 {} 未安装", provider_id.as_str()));
  }
  let _ = prompt;
  ProtocolOutcome::NeedsAuth("插件对话未实现".to_string())
}

/// 作废某账号的插件会话令牌。
pub fn invalidate_plugin_session_tokens(
  app_data_dir: &Path,
  provider_id: &ProviderId,
  uuid: &str,
) {
  let p = plugin_dir(app_data_dir)
    .join("session")
    .join(format!("{}__{}.json", provider_id.as_str(), uuid));
  let _ = std::fs::remove_file(p);
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn media_host_whitelist() {
    // ProviderId 的字段在真实仓库里是私有的，测试直接测纯函数部分
    assert!(host_allowed("lh3.googleusercontent.com"));
    assert!(host_allowed("cdn.deepseek.com"));
    assert!(host_allowed("googleusercontent.com"));
    assert!(!host_allowed("evil.example.com"));
    assert!(!host_allowed(""));
    // 不能被后缀欺骗：notgoogleusercontent.com 不是 googleusercontent.com 的子域
    assert!(!host_allowed("notgoogleusercontent.com"));
  }
}
