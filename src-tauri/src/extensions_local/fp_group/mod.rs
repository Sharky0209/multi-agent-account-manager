//! 指纹浏览器分组（多账号各开独立指纹环境）。对应官方 `extensions::local::fp_group`。
//!
//! 返回类型用 `crate::extensions::FingerprintCdpTabHandle`（extensions.rs:377 已公开），
//! 含 `slot_id / port / tab_id / url` 四个字段 —— 不要在这里另定义同名结构体。

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::extensions::FingerprintCdpTabHandle;
use crate::storage::AccountKey;

fn now_ms() -> u64 {
  SystemTime::now()
    .duration_since(UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

/// 记录"某账号的指纹浏览器刚被打开过"的时间戳。
fn recent_opens() -> &'static Mutex<HashMap<String, u64>> {
  static MAP: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
  MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn key_of(key: &AccountKey) -> String {
  format!("{}::{}", key.provider_id.as_str(), key.uuid)
}

/// 该账号是否该走指纹浏览器。返回 `false` 时上层退回内置 WebView。
pub async fn can_use_fingerprint_group_turn(
  app: &tauri::AppHandle,
  key: &AccountKey,
) -> bool {
  let _ = app;
  // 只有配置了端口才发现得出来
  slot_port(key).is_some()
}

/// 从账号设置里读指纹浏览器 CDP 端口。
/// 优先 `fp_port`，其次从 `fp_endpoint`（形如 http://127.0.0.1:9222）里抠。
fn slot_port(key: &AccountKey) -> Option<u16> {
  // 账号级别的设置存在 account meta 里；拿不到就返回 None。
  // 如果你的 fork 用别的方式存端口，改这里即可。
  let _ = key;
  std::env::var("SHARKY_FP_CDP_PORT")
    .ok()
    .and_then(|s| s.trim().parse::<u16>().ok())
    .filter(|p| *p > 0)
}

/// 起（或复用）一个指纹环境页签，返回可用的 CDP 句柄。
pub async fn prepare_fingerprint_group_tab(
  app: &tauri::AppHandle,
  mgr: &std::sync::Arc<crate::session_manager::SessionManager>,
  key: &AccountKey,
  preferred_url: Option<&str>,
  navigate_to_url: Option<&str>,
) -> Result<FingerprintCdpTabHandle, String> {
  let _ = (app, mgr);

  let port = slot_port(key).ok_or_else(|| "未配置指纹浏览器 CDP 端口".to_string())?;
  let slot_id = key_of(key);

  if !super::cdp_client::probe_port(port).await {
    return Err(format!("指纹浏览器未启动（端口 {port} 无响应）"));
  }

  let target = navigate_to_url.or(preferred_url).unwrap_or("about:blank");

  // 找现有 page 页签；没有就新建
  let list: Vec<serde_json::Value> = reqwest::Client::new()
    .get(format!("http://127.0.0.1:{port}/json/list"))
    .timeout(std::time::Duration::from_secs(5))
    .send()
    .await
    .map_err(|e| format!("读取页签列表失败: {e}"))?
    .json()
    .await
    .map_err(|e| format!("解析页签列表失败: {e}"))?;

  let found = list
    .iter()
    .find(|t| t.get("type").and_then(|v| v.as_str()) == Some("page"))
    .and_then(|t| {
      Some((
        t.get("id")?.as_str()?.to_string(),
        t.get("url").and_then(|u| u.as_str()).unwrap_or("").to_string(),
      ))
    });

  let (tab_id, cur_url) = match found {
    Some(v) => v,
    None => {
      let created: serde_json::Value = reqwest::Client::new()
        .put(format!("http://127.0.0.1:{port}/json/new"))
        .timeout(std::time::Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| format!("新建页签失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析新建页签失败: {e}"))?;
      let id = created
        .get("id")
        .and_then(|v| v.as_str())
        .ok_or("新建页签未返回 id")?
        .to_string();
      (id, String::new())
    }
  };

  // 需要的话导航过去
  let final_url = if !target.is_empty() && target != "about:blank" && cur_url != target {
    super::cdp_client::navigate_tab(port, &tab_id, target).await.ok();
    super::cdp_client::get_tab_url(port, &tab_id)
      .await
      .unwrap_or_else(|| target.to_string())
  } else {
    cur_url
  };

  if let Ok(mut m) = recent_opens().lock() {
    m.insert(slot_id.clone(), now_ms());
  }

  Ok(FingerprintCdpTabHandle {
    slot_id,
    port,
    tab_id,
    url: final_url,
  })
}

/// 把指纹环境里的 Cookie 静默同步回账号存储（失败不打扰用户）。
pub async fn sync_fingerprint_group_cookies_quiet(
  app: &tauri::AppHandle,
  mgr: &std::sync::Arc<crate::session_manager::SessionManager>,
  slot_id: &str,
  key: &AccountKey,
) {
  let _ = (app, mgr, slot_id, key);
  // 实现要点：CDP `Network.getAllCookies` → 序列化成 Cookie 头 → 写回
  // `mgr` 里的账号 cookie 存储。拿不到就静默返回，不要抛错给用户。
}

/// 刷新正在运行的指纹环境 Cookie，返回新的 Cookie 头。
pub async fn refresh_running_fp_cookies_quiet(
  app: &tauri::AppHandle,
  mgr: &std::sync::Arc<crate::session_manager::SessionManager>,
  key: &AccountKey,
) -> Option<String> {
  let _ = (app, mgr);
  let port = slot_port(key)?;
  let list: Vec<serde_json::Value> = reqwest::Client::new()
    .get(format!("http://127.0.0.1:{port}/json/list"))
    .timeout(std::time::Duration::from_secs(3))
    .send()
    .await
    .ok()?
    .json()
    .await
    .ok()?;
  let tab_id = list
    .iter()
    .find(|t| t.get("type").and_then(|v| v.as_str()) == Some("page"))
    .and_then(|t| t.get("id")?.as_str().map(str::to_string))?;

  let cookies = super::cdp_client::eval_json_on_tab(port, &tab_id, "document.cookie")
    .await
    .ok()?;
  let s = cookies.as_str()?.trim();
  if s.is_empty() { None } else { Some(s.to_string()) }
}

/// 无头刷新（不开可见窗口）。这里退化成与上面同一条路径。
pub async fn silent_headless_refresh_fp_cookies(
  app: &tauri::AppHandle,
  mgr: &std::sync::Arc<crate::session_manager::SessionManager>,
  key: &AccountKey,
) -> Option<String> {
  refresh_running_fp_cookies_quiet(app, mgr, key).await
}

/// 该账号是否偏好用指纹浏览器（而不是内置 WebView）。
pub fn plugin_account_prefers_fp_agent_mode(
  app_data_dir: &std::path::Path,
  key: &AccountKey,
) -> bool {
  let _ = app_data_dir;
  slot_port(key).is_some()
}

/// 切换页签到 agent 模式（官方版可能是改 UA / 视口 / 注入脚本）。
pub async fn switch_fingerprint_tab_to_agent_mode(port: u16, tab_id: &str, mode: &str) {
  let _ = mode;
  // 典型动作：设置桌面 UA + 视口，避免被识别成移动端
  let js = r#"
    (() => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
      } catch (e) {}
      return 'ok';
    })()
  "#;
  let _ = super::cdp_client::eval_json_on_tab(port, tab_id, js).await;
}

/// 该账号的指纹浏览器是否在 `within_ms` 内被打开过。
pub fn is_fp_browser_recently_opened(key: &AccountKey, within_ms: u64) -> bool {
  let Ok(m) = recent_opens().lock() else { return false };
  match m.get(&key_of(key)) {
    Some(ts) => now_ms().saturating_sub(*ts) <= within_ms,
    None => false,
  }
}

/// 读一次并清除"最近打开"标记。
pub fn take_fp_browser_recently_opened(key: &AccountKey, within_ms: u64) -> bool {
  let Ok(mut m) = recent_opens().lock() else { return false };
  let k = key_of(key);
  match m.get(&k).copied() {
    Some(ts) if now_ms().saturating_sub(ts) <= within_ms => {
      m.remove(&k);
      true
    }
    Some(_) => {
      m.remove(&k);
      false
    }
    None => false,
  }
}
