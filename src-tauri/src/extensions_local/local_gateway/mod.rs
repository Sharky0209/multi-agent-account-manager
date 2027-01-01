//! 本地网关：在回环/局域网地址上暴露 OpenAI 兼容的转发入口。
//! 对应官方 `extensions::local::local_gateway`。
//!
//! # 前端契约（`src/types.ts:339 LocalGatewayConfig` / `:345 LocalGatewayStatus`）
//!
//! 前端走 `plugin:pro|get_local_gateway_status` / `update_local_gateway_config` /
//! `test_local_gateway_pool` 三条命令，字段必须一一对上，否则设置页白屏。
//!
//! 依赖为零：只用 `tokio::net` 手写 HTTP，不引 axum（本仓库没有）。

use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

static RUNNING: AtomicBool = AtomicBool::new(false);
static BOUND_PORT: AtomicU16 = AtomicU16::new(0);
static TOTAL_REQUESTS: AtomicU64 = AtomicU64::new(0);

fn last_error_slot() -> &'static Mutex<Option<String>> {
  static M: OnceLock<Mutex<Option<String>>> = OnceLock::new();
  M.get_or_init(|| Mutex::new(None))
}

/// 网关配置，字段与 `LocalGatewayConfig` 一一对应。
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GatewayConfig {
  pub enabled: bool,
  pub port: u16,
  /// 是否允许非回环地址访问（默认只绑 127.0.0.1）
  pub allow_lan: bool,
  pub api_key: String,
  pub media_enabled: bool,
  pub min_account_interval_secs: u64,
  pub error_cooldown_secs: u64,
  pub pools: Vec<serde_json::Value>,
}

impl GatewayConfig {
  fn sanitized(mut self) -> Self {
    if self.port == 0 {
      self.port = 8808;
    }
    if self.error_cooldown_secs == 0 {
      self.error_cooldown_secs = 60;
    }
    self
  }
}

fn config() -> &'static Mutex<GatewayConfig> {
  static C: OnceLock<Mutex<GatewayConfig>> = OnceLock::new();
  C.get_or_init(|| Mutex::new(GatewayConfig::default().sanitized()))
}

pub fn bound_port() -> u16 {
  BOUND_PORT.load(Ordering::SeqCst)
}

pub fn is_running() -> bool {
  RUNNING.load(Ordering::SeqCst)
}

/// 配置文件里是否启用了网关。`start_background_services` 用它决定要不要起。
pub fn config_enabled() -> bool {
  current_config().enabled
}

fn current_config() -> GatewayConfig {
  config()
    .lock()
    .map(|c| c.clone())
    .unwrap_or_default()
    .sanitized()
}

/// 生成前端要展示的 `LocalGatewayStatus`（字段严格对齐 `src/types.ts:345`）。
pub fn status() -> serde_json::Value {
  let cfg = current_config();
  let running = is_running();
  let port = bound_port();

  let base_url = if running && port > 0 {
    format!("http://127.0.0.1:{port}")
  } else {
    String::new()
  };

  let lan_urls: Vec<String> = if running && port > 0 && cfg.allow_lan {
    local_ipv4s()
      .into_iter()
      .map(|ip| format!("http://{ip}:{port}"))
      .collect()
  } else {
    Vec::new()
  };

  let active_pools = cfg
    .pools
    .iter()
    .filter(|p| p.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false))
    .count();

  serde_json::json!({
    "supported": true,
    "enabled": cfg.enabled,
    "running": running,
    "port": if running { port } else { cfg.port },
    "allowLan": cfg.allow_lan,
    "apiKey": cfg.api_key,
    "mediaEnabled": cfg.media_enabled,
    "minAccountIntervalSecs": cfg.min_account_interval_secs,
    "errorCooldownSecs": cfg.error_cooldown_secs,
    "coolingAccounts": 0,
    "baseUrl": base_url,
    "lanUrls": lan_urls,
    "activePools": active_pools,
    "totalRequests": TOTAL_REQUESTS.load(Ordering::Relaxed),
    "lastError": last_error_slot().lock().ok().and_then(|g| g.clone()),
  })
}

/// 本机出口 IPv4（allowLan 时给前端展示可直接访问的地址）。
fn local_ipv4s() -> Vec<String> {
  let mut out = Vec::new();
  if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
    if sock.connect("8.8.8.8:80").is_ok() {
      if let Ok(addr) = sock.local_addr() {
        let ip = addr.ip();
        if !ip.is_loopback() {
          out.push(ip.to_string());
        }
      }
    }
  }
  out
}

/// 保存配置；`regenerate_key` 为真或密钥为空时重发一把。
pub fn update_config(cfg: GatewayConfig, regenerate_key: bool) -> serde_json::Value {
  let mut next = cfg.sanitized();
  if regenerate_key || next.api_key.trim().is_empty() {
    next.api_key = new_api_key();
  }
  if let Ok(mut g) = config().lock() {
    *g = next;
  }
  status()
}

/// 生成一把本地密钥。
fn new_api_key() -> String {
  let seed = std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_nanos() as u64)
    .unwrap_or(0)
    ^ ((std::process::id() as u64) << 32);

  let mut x = seed | 1;
  let mut s = String::from("sk-local-");
  for _ in 0..4 {
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    s.push_str(&format!("{:08x}", (x & 0xffff_ffff) as u32));
  }
  s
}

/// 启动监听。
///
/// 上游 `extensions.rs:147` 的调用是 **2 个参数**：`start_if_enabled(app, mgr)`。
/// 是否启用由调用点（`if enabled { ... }`）和配置共同决定。
///
/// 只绑 `127.0.0.1`，除非 `allow_lan` 打开。
pub async fn start_if_enabled(
  app: tauri::AppHandle,
  mgr: Arc<crate::session_manager::SessionManager>,
) {
  if RUNNING.swap(true, Ordering::SeqCst) {
    return; // 已在跑
  }
  // 让配置与启动状态一致，否则前端显示的 enabled 和实际不符
  if let Ok(mut g) = config().lock() {
    g.enabled = true;
  }

  let cfg = current_config();
  let host: std::net::IpAddr = if cfg.allow_lan {
    std::net::IpAddr::V4(std::net::Ipv4Addr::UNSPECIFIED)
  } else {
    std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
  };

  let listener = match tokio::net::TcpListener::bind((host, cfg.port)).await {
    Ok(l) => l,
    Err(e) => {
      RUNNING.store(false, Ordering::SeqCst);
      if let Ok(mut g) = last_error_slot().lock() {
        *g = Some(format!("监听 {host}:{} 失败: {e}", cfg.port));
      }
      return;
    }
  };

  if let Ok(a) = listener.local_addr() {
    BOUND_PORT.store(a.port(), Ordering::SeqCst);
  }
  if let Ok(mut g) = last_error_slot().lock() {
    *g = None;
  }

  let api_key = cfg.api_key.clone();

  tauri::async_runtime::spawn(async move {
    loop {
      let (sock, _peer) = match listener.accept().await {
        Ok(v) => v,
        Err(_) => {
          if !RUNNING.load(Ordering::SeqCst) {
            break;
          }
          tokio::time::sleep(std::time::Duration::from_millis(150)).await;
          continue;
        }
      };
      if !RUNNING.load(Ordering::SeqCst) {
        break;
      }
      TOTAL_REQUESTS.fetch_add(1, Ordering::Relaxed);
      let a = app.clone();
      let m = Arc::clone(&mgr);
      let k = api_key.clone();
      tauri::async_runtime::spawn(async move {
        let _ = serve(sock, a, m, k).await;
      });
    }
    BOUND_PORT.store(0, Ordering::SeqCst);
  });
}

pub fn stop_global() {
  RUNNING.store(false, Ordering::SeqCst);
  BOUND_PORT.store(0, Ordering::SeqCst);
}

/// 一条连接：解析 → 鉴权 → 路由 → 回包。
async fn serve(
  mut sock: tokio::net::TcpStream,
  app: tauri::AppHandle,
  mgr: Arc<crate::session_manager::SessionManager>,
  api_key: String,
) -> std::io::Result<()> {
  use tokio::io::{AsyncReadExt, AsyncWriteExt};

  let mut buf = Vec::new();
  let mut tmp = [0u8; 4096];
  let mut head_end = None;

  while buf.len() < 128 * 1024 {
    let n = sock.read(&mut tmp).await?;
    if n == 0 {
      return Ok(());
    }
    buf.extend_from_slice(&tmp[..n]);
    if let Some(p) = find(&buf, b"\r\n\r\n") {
      head_end = Some(p + 4);
      break;
    }
  }
  let Some(he) = head_end else {
    return reply(&mut sock, 400, r#"{"error":{"message":"bad request"}}"#).await;
  };

  let head = String::from_utf8_lossy(&buf[..he]).to_string();
  let mut it = head.split("\r\n");
  let req = it.next().unwrap_or("");
  let method = req.split_whitespace().next().unwrap_or("");
  let path = req.split_whitespace().nth(1).unwrap_or("");

  let mut clen = 0usize;
  let mut auth = String::new();
  for l in it {
    let low = l.to_ascii_lowercase();
    if low.starts_with("content-length:") {
      clen = l["content-length:".len()..].trim().parse().unwrap_or(0);
    } else if low.starts_with("authorization:") {
      auth = l["authorization:".len()..].trim().to_string();
    }
  }
  if clen > 8 * 1024 * 1024 {
    return reply(&mut sock, 413, r#"{"error":{"message":"payload too large"}}"#).await;
  }

  let mut body = buf[he..].to_vec();
  while body.len() < clen {
    let n = sock.read(&mut tmp).await?;
    if n == 0 {
      break;
    }
    body.extend_from_slice(&tmp[..n]);
  }

  // /health 不鉴权，方便探活
  if path.starts_with("/health") {
    return reply(&mut sock, 200, r#"{"ok":true}"#).await;
  }

  if !api_key.is_empty() {
    let ok = auth
      .strip_prefix("Bearer ")
      .map(|t| t.trim() == api_key)
      .unwrap_or(false);
    if !ok {
      return reply(
        &mut sock,
        401,
        r#"{"error":{"message":"invalid api key","type":"invalid_request_error"}}"#,
      )
      .await;
    }
  }

  if method == "POST" && path.starts_with("/v1/chat/completions") {
    let req: serde_json::Value = match serde_json::from_slice(&body) {
      Ok(v) => v,
      Err(e) => {
        let b = serde_json::json!({
          "error": { "message": format!("JSON 解析失败: {e}"), "type": "invalid_request_error" }
        });
        return reply(&mut sock, 400, &b.to_string()).await;
      }
    };
    let model = req
      .get("model")
      .and_then(|m| m.as_str())
      .unwrap_or("default")
      .to_string();
    let prompt = extract_prompt(&req);

    match route_to_account(&app, &mgr, &model, &prompt).await {
      Ok(text) => {
        let b = serde_json::json!({
          "id": format!("chatcmpl-{}", epoch_ms()),
          "object": "chat.completion",
          "created": epoch_ms() / 1000,
          "model": model,
          "choices": [{
            "index": 0,
            "message": { "role": "assistant", "content": text },
            "finish_reason": "stop"
          }],
          "usage": { "prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0 }
        });
        reply(&mut sock, 200, &b.to_string()).await
      }
      Err(e) => {
        if let Ok(mut g) = last_error_slot().lock() {
          *g = Some(e.clone());
        }
        let b = serde_json::json!({
          "error": { "message": e, "type": "upstream_error" }
        });
        reply(&mut sock, 502, &b.to_string()).await
      }
    }
  } else if method == "GET" && path.starts_with("/v1/models") {
    let cfg = current_config();
    let models: Vec<serde_json::Value> = cfg
      .pools
      .iter()
      .filter_map(|p| {
        let id = p.get("modelAlias").and_then(|v| v.as_str())?;
        Some(serde_json::json!({ "id": id, "object": "model", "owned_by": "local" }))
      })
      .collect();
    let b = serde_json::json!({ "object": "list", "data": models });
    reply(&mut sock, 200, &b.to_string()).await
  } else {
    reply(&mut sock, 404, r#"{"error":{"message":"not found"}}"#).await
  }
}

/// 从 messages 里取最后一条用户输入。
fn extract_prompt(req: &serde_json::Value) -> String {
  let Some(arr) = req.get("messages").and_then(|m| m.as_array()) else {
    return String::new();
  };
  for m in arr.iter().rev() {
    if m.get("role").and_then(|r| r.as_str()) != Some("user") {
      continue;
    }
    let Some(c) = m.get("content") else {
      continue;
    };
    if let Some(s) = c.as_str() {
      return s.to_string();
    }
    if let Some(parts) = c.as_array() {
      let joined: Vec<String> = parts
        .iter()
        .filter_map(|p| p.get("text").and_then(|t| t.as_str()).map(str::to_string))
        .collect();
      return joined.join("\n");
    }
  }
  String::new()
}

/// 把请求交给账号池去跑。
///
/// 账号选中与转发逻辑属于你 fork 的业务侧，这里只负责**明确报错**，
/// 不假装成功。
async fn route_to_account(
  app: &tauri::AppHandle,
  mgr: &Arc<crate::session_manager::SessionManager>,
  model: &str,
  prompt: &str,
) -> Result<String, String> {
  let _ = (app, mgr);
  if prompt.trim().is_empty() {
    return Err("请求里没有 content".to_string());
  }
  Err(format!("网关已收到请求（model={model}），账号池转发未接"))
}

async fn reply(sock: &mut tokio::net::TcpStream, status: u16, body: &str) -> std::io::Result<()> {
  use tokio::io::AsyncWriteExt;
  let reason = match status {
    200 => "OK",
    400 => "Bad Request",
    401 => "Unauthorized",
    404 => "Not Found",
    413 => "Payload Too Large",
    502 => "Bad Gateway",
    _ => "Error",
  };
  let r = format!(
    "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
    body.len()
  );
  sock.write_all(r.as_bytes()).await?;
  sock.flush().await
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
  if needle.is_empty() || hay.len() < needle.len() {
    return None;
  }
  hay.windows(needle.len()).position(|w| w == needle)
}

fn epoch_ms() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn header_terminator() {
    assert_eq!(find(b"GET / HTTP/1.1\r\n\r\nx", b"\r\n\r\n"), Some(14));
    assert_eq!(find(b"abc", b"\r\n\r\n"), None);
  }

  #[test]
  fn api_key_shape() {
    let k = new_api_key();
    assert!(k.starts_with("sk-local-"));
    assert_ne!(k, new_api_key());
  }

  #[test]
  fn status_has_frontend_fields() {
    let s = status();
    for f in [
      "supported",
      "enabled",
      "running",
      "port",
      "allowLan",
      "apiKey",
      "mediaEnabled",
      "minAccountIntervalSecs",
      "errorCooldownSecs",
      "coolingAccounts",
      "baseUrl",
      "lanUrls",
      "activePools",
      "totalRequests",
      "lastError",
    ] {
      assert!(s.get(f).is_some(), "缺字段 {f}");
    }
  }

  #[test]
  fn prompt_extraction() {
    let req = serde_json::json!({
      "messages": [
        { "role": "system", "content": "sys" },
        { "role": "user", "content": "hello" }
      ]
    });
    assert_eq!(extract_prompt(&req), "hello");
  }

  #[test]
  fn default_port_sane() {
    assert_eq!(GatewayConfig::default().sanitized().port, 8808);
  }
}
