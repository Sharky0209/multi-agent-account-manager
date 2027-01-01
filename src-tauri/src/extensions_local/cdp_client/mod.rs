//! 极简 Chrome DevTools Protocol 客户端。对应官方 `extensions::local::cdp_client`。
//!
//! 指纹浏览器（AdsPower / BitBrowser 之类）在本机端口暴露 CDP，
//! 这里只做三件事：求值、导航、取当前 URL。
//!
//! 依赖已在 `Cargo.toml` 里：`tokio-tungstenite 0.26`、`reqwest 0.13`、`futures-util`。

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio_tungstenite::tungstenite::Message;

/// 一次 CDP 往返：连 ws → 发一条 → 收匹配 id 的回包。
async fn call(ws_url: &str, method: &str, params: Value) -> Result<Value, String> {
  let (mut ws, _) = tokio_tungstenite::connect_async(ws_url)
    .await
    .map_err(|e| format!("CDP 连接失败: {e}"))?;

  let req = json!({ "id": 1, "method": method, "params": params });
  ws.send(Message::Text(req.to_string().into()))
    .await
    .map_err(|e| format!("CDP 发送失败: {e}"))?;

  // 事件帧（没有 id）会被跳过，直到拿到 id=1 的回包
  let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
  loop {
    let left = deadline.saturating_duration_since(tokio::time::Instant::now());
    if left.is_zero() {
      return Err(format!("CDP 超时: {method}"));
    }
    let msg = match tokio::time::timeout(left, ws.next()).await {
      Err(_) => return Err(format!("CDP 超时: {method}")),
      Ok(None) => return Err(format!("CDP 连接已关闭: {method}")),
      Ok(Some(Err(e))) => return Err(format!("CDP 读帧失败: {e}")),
      Ok(Some(Ok(m))) => m,
    };

    let text = match msg {
      Message::Text(t) => t.to_string(),
      Message::Binary(b) => String::from_utf8_lossy(&b).into_owned(),
      Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => continue,
      Message::Close(_) => return Err(format!("CDP 对端关闭: {method}")),
    };

    let v: Value = match serde_json::from_str(&text) {
      Ok(v) => v,
      Err(_) => continue,
    };

    if v.get("id").and_then(|x| x.as_u64()) != Some(1) {
      continue; // 事件帧，忽略
    }
    if let Some(err) = v.get("error") {
      return Err(format!("CDP 报错: {err}"));
    }
    let _ = ws.close(None).await;
    return Ok(v.get("result").cloned().unwrap_or(Value::Null));
  }
}

/// 从 `/json/list` 找目标页签的 webSocketDebuggerUrl。
async fn ws_url_of_tab(port: u16, tab_id: &str) -> Result<String, String> {
  let list_url = format!("http://127.0.0.1:{port}/json/list");
  let resp = reqwest::Client::new()
    .get(&list_url)
    .timeout(std::time::Duration::from_secs(5))
    .send()
    .await
    .map_err(|e| format!("读取 CDP 页签列表失败（端口 {port}）: {e}"))?;

  let arr: Vec<Value> = resp
    .json()
    .await
    .map_err(|e| format!("解析 CDP 页签列表失败: {e}"))?;

  // tab_id 既可能是 targetId，也可能是 ws 路径片段
  for t in &arr {
    let id = t.get("id").and_then(|x| x.as_str()).unwrap_or("");
    let ws = t.get("webSocketDebuggerUrl").and_then(|x| x.as_str());
    if id == tab_id {
      if let Some(w) = ws {
        return Ok(w.to_string());
      }
    }
  }
  // 退一步：拿第一个 page 类型
  for t in &arr {
    if t.get("type").and_then(|x| x.as_str()) == Some("page") {
      if let Some(w) = t.get("webSocketDebuggerUrl").and_then(|x| x.as_str()) {
        return Ok(w.to_string());
      }
    }
  }
  Err(format!("端口 {port} 上找不到页签 {tab_id}"))
}

/// 在页签里跑 JS 并取回 JSON 结果。
pub async fn eval_json_on_tab(port: u16, tab_id: &str, js: &str) -> Result<Value, String> {
  let ws = ws_url_of_tab(port, tab_id).await?;
  let res = call(
    &ws,
    "Runtime.evaluate",
    json!({
      "expression": js,
      "returnByValue": true,
      "awaitPromise": true,
      "userGesture": true,
    }),
  )
  .await?;

  if let Some(exc) = res.get("exceptionDetails") {
    let msg = exc
      .get("exception")
      .and_then(|e| e.get("description"))
      .and_then(|d| d.as_str())
      .unwrap_or("脚本执行异常");
    return Err(msg.to_string());
  }
  Ok(res.get("result").and_then(|r| r.get("value")).cloned().unwrap_or(Value::Null))
}

/// 让页签跳转并等 load。
pub async fn navigate_tab(port: u16, tab_id: &str, target_url: &str) -> Result<(), String> {
  let ws = ws_url_of_tab(port, tab_id).await?;

  call(&ws, "Page.enable", json!({})).await.ok();
  call(&ws, "Page.navigate", json!({ "url": target_url })).await?;

  // 等 load 事件；拿不到也不报错（有些页面常驻不触发）
  let _ = tokio::time::timeout(std::time::Duration::from_secs(20), async {
    let (mut s, _) = tokio_tungstenite::connect_async(&ws).await.ok()?;
    let mut _ticks = 0u32;
    while let Some(Ok(m)) = s.next().await {
      let txt = match m {
        Message::Text(t) => t.to_string(),
        _ => continue,
      };
      if txt.contains("Page.loadEventFired") {
        let _ = s.close(None).await;
        return Some(());
      }
    }
    None
  })
  .await;

  Ok(())
}

/// 取当前页签 URL。
pub async fn get_tab_url(port: u16, tab_id: &str) -> Option<String> {
  let ws = ws_url_of_tab(port, tab_id).await.ok()?;
  let res = call(&ws, "Runtime.evaluate", json!({
    "expression": "location.href",
    "returnByValue": true,
  }))
  .await
  .ok()?;
  res.get("result")
    .and_then(|r| r.get("value"))
    .and_then(|v| v.as_str())
    .map(|s| s.to_string())
}

/// 探测某端口是不是在跑 CDP（给 fp_group 用）。
pub async fn probe_port(port: u16) -> bool {
  let url = format!("http://127.0.0.1:{port}/json/version");
  matches!(
    reqwest::Client::new()
      .get(&url)
      .timeout(std::time::Duration::from_millis(800))
      .send()
      .await,
    Ok(r) if r.status().is_success()
  )
}
