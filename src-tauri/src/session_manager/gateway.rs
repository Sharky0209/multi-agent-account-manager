//! A loopback-only OpenAI chat endpoint. Each client request is routed to one
//! configured pool. It cannot invoke the desktop automation or remote tool API.
use super::*;
use crate::protocol_client::ProtocolOutcome;
use crate::storage::{
  GatewayRoutingStrategy, LocalGatewayConfig as Config, LocalGatewayPool as Pool,
  LocalGatewayPoolTestResult as Probe, LocalGatewayStatus as Status,
};
use futures_util::{future::BoxFuture, stream, StreamExt};
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited, StreamBody};
use hyper::{
  body::{Bytes, Frame, Incoming},
  server::conn::http1,
  service::service_fn,
  Method, Request, Response, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::{json, Value};
use std::{
  convert::Infallible,
  net::Ipv4Addr,
  time::{Duration, Instant},
};
use subtle::ConstantTimeEq;
use tokio::{
  net::TcpListener,
  sync::{mpsc, watch, Semaphore},
  time::timeout,
};

type Body = UnsyncBoxBody<Bytes, Infallible>;
type Progress = mpsc::UnboundedSender<String>;
type Reply = Result<String, &'static str>;
type Execute =
  Arc<dyn Fn(Pool, String, Option<Progress>) -> BoxFuture<'static, Reply> + Send + Sync>;

#[derive(Default)]
pub(super) struct Runtime {
  server: Mutex<ListenerState>,
  hits: Arc<AtomicU64>,
  cursors: std::sync::Mutex<HashMap<String, usize>>,
  accounts: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

#[derive(Default)]
struct ListenerState {
  current: Option<(u16, watch::Sender<Config>, tokio::task::JoinHandle<()>)>,
  error: Option<String>,
}

fn valid_pool_member(raw: &str) -> bool {
  raw.split_once(':').is_some_and(|(pid, id)| {
    ProviderId::parse(pid).is_some_and(|p| p.as_str() == pid && p.supports_protocol_chat())
      && normalize_uuid(id).is_some()
  })
}

fn normalize(cfg: &mut Config) -> Result<(), String> {
  cfg.allow_lan = false;
  if cfg.port < 1024 {
    return Err("网关端口须为 1024 至 65535".into());
  }
  let mut ids = HashSet::new();
  let mut aliases = HashSet::new();
  for pool in &mut cfg.pools {
    pool.model_alias = pool.model_alias.trim().into();
    if pool.id.is_empty()
      || !ids.insert(pool.id.clone())
      || pool.model_alias.is_empty()
      || pool.model_alias.len() > 80
      || !pool
        .model_alias
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"._-/".contains(&b))
      || !aliases.insert(pool.model_alias.clone())
    {
      return Err("模型别名不能重复，请使用英文字母、数字或 . _ - /".into());
    }
    if pool.name.trim().is_empty() {
      pool.name = pool.model_alias.clone();
    }
    let mut unique = HashSet::new();
    pool.account_keys.retain(|k| unique.insert(k.clone()));
    if pool.account_keys.is_empty() || !pool.account_keys.iter().all(|k| valid_pool_member(k)) {
      return Err("每个池至少需要一个受支持的协议账号".into());
    }
  }
  Ok(())
}

fn candidates(pool: &Pool, cursors: &mut HashMap<String, usize>) -> Vec<String> {
  let mut keys = pool.account_keys.clone();
  if pool.strategy == GatewayRoutingStrategy::RoundRobin && !keys.is_empty() {
    let cursor = cursors.entry(pool.id.clone()).or_default();
    let n = keys.len();
    keys.rotate_left(*cursor % n);
    *cursor = cursor.wrapping_add(1) % n;
  }
  keys
}

fn parse(input: &Value) -> Result<(&str, String, bool), &'static str> {
  let model = input
    .get("model")
    .and_then(Value::as_str)
    .filter(|s| !s.is_empty())
    .ok_or("model is required")?;
  let messages = input
    .get("messages")
    .and_then(Value::as_array)
    .filter(|m| !m.is_empty() && m.len() <= 256)
    .ok_or("expected 1–256 messages")?;
  if input.get("tools").is_some_and(|v| !v.is_null())
    || input.get("functions").is_some()
    || input.get("n").and_then(Value::as_u64).unwrap_or(1) != 1
  {
    return Err("only a single text completion is supported");
  }
  let mut conversation = vec![];
  for msg in messages {
    let role = match msg.get("role").and_then(Value::as_str) {
      Some(role @ ("system" | "developer" | "user" | "assistant")) => role,
      _ => return Err("unsupported message role"),
    };
    let content = match msg.get("content") {
      Some(Value::String(s)) => s.clone(),
      Some(Value::Array(parts)) => parts
        .iter()
        .map(|part| {
          if part["type"] != "text" {
            return Err("only text parts are supported");
          }
          part
            .get("text")
            .and_then(Value::as_str)
            .ok_or("expected text content")
        })
        .collect::<Result<Vec<_>, _>>()?
        .join("\n"),
      _ => return Err("missing text content"),
    };
    if content.trim().is_empty() {
      return Err("empty message");
    }
    conversation.push(if messages.len() == 1 && role == "user" {
      content
    } else {
      format!("[{role}]\n{content}")
    });
  }
  let prompt = conversation.join("\n\n");
  if prompt.len() > 128 * 1024 {
    return Err("conversation is too large");
  }
  Ok((
    model,
    prompt,
    input
      .get("stream")
      .and_then(Value::as_bool)
      .unwrap_or(false),
  ))
}

fn json_response(code: StatusCode, body: Value) -> Response<Body> {
  Response::builder()
    .status(code)
    .header("Content-Type", "application/json; charset=utf-8")
    .header("Cache-Control", "no-store")
    .body(Full::new(Bytes::from(body.to_string())).boxed_unsync())
    .unwrap()
}

fn error(code: StatusCode, message: &str) -> Response<Body> {
  let kind = if code.is_server_error() {
    "server_error"
  } else {
    "invalid_request_error"
  };
  json_response(
    code,
    json!({"error":{"message":message,"type":kind,"param":null,"code":code.as_u16()}}),
  )
}

async fn serve(
  listener: TcpListener,
  mut config: watch::Receiver<Config>,
  hits: Arc<AtomicU64>,
  execute: Execute,
) {
  let permits = Arc::new(Semaphore::new(16));
  loop {
    let incoming = tokio::select! {
      changed=config.changed()=>{if changed.is_err() {break;} continue;},
      next=listener.accept()=>next,
    };
    let Ok((socket, peer)) = incoming else {
      break;
    };
    if !peer.ip().is_loopback() {
      continue;
    }
    let Ok(permit) = permits.clone().try_acquire_owned() else {
      continue;
    };
    let (mut control, execute, hits) = (config.clone(), execute.clone(), hits.clone());
    let cfg = control.borrow_and_update().clone();
    tokio::spawn(async move {
      let _permit = permit;
      let service = service_fn(move |req| {
        let (cfg, execute, hits) = (cfg.clone(), execute.clone(), hits.clone());
        async move { Ok::<_, Infallible>(handle(req, cfg, hits, execute).await) }
      });
      let mut builder = http1::Builder::new();
      builder
        .timer(TokioTimer::new())
        .header_read_timeout(Duration::from_secs(10))
        .keep_alive(false)
        .max_buf_size(64 * 1024);
      tokio::select! {
        _=control.changed()=>{},
        _=timeout(Duration::from_secs(220),builder.serve_connection(TokioIo::new(socket),service))=>{},
      }
    });
  }
}

async fn handle(
  req: Request<Incoming>,
  cfg: Config,
  hits: Arc<AtomicU64>,
  execute: Execute,
) -> Response<Body> {
  if !cfg.enabled || req.headers().contains_key("origin") {
    return error(
      StatusCode::FORBIDDEN,
      "only local API clients are supported",
    );
  }
  let key = req
    .headers()
    .get("authorization")
    .and_then(|v| v.to_str().ok())
    .and_then(|s| s.strip_prefix("Bearer "))
    .or_else(|| req.headers().get("x-api-key").and_then(|v| v.to_str().ok()))
    .unwrap_or("");
  if cfg.api_key.is_empty() || !bool::from(cfg.api_key.as_bytes().ct_eq(key.as_bytes())) {
    return error(StatusCode::UNAUTHORIZED, "invalid API key");
  }
  if req.method() == Method::GET && req.uri().path() == "/v1/models" {
    let models = cfg
      .pools
      .iter()
      .filter(|p| p.enabled)
      .map(|p| json!({"id":p.model_alias,"object":"model","created":0,"owned_by":"sharky"}))
      .collect::<Vec<_>>();
    return json_response(StatusCode::OK, json!({"object":"list","data":models}));
  }
  if req.method() != Method::POST || req.uri().path() != "/v1/chat/completions" {
    return error(StatusCode::NOT_FOUND, "unknown API endpoint");
  }
  let Ok(Ok(body)) = timeout(
    Duration::from_secs(12),
    Limited::new(req.into_body(), 512 * 1024).collect(),
  )
  .await
  else {
    return error(StatusCode::PAYLOAD_TOO_LARGE, "invalid or oversized body");
  };
  let Ok(input) = serde_json::from_slice::<Value>(&body.to_bytes()) else {
    return error(StatusCode::BAD_REQUEST, "invalid JSON");
  };
  let (model, prompt, stream) = match parse(&input) {
    Ok(request) => request,
    Err(reason) => return error(StatusCode::BAD_REQUEST, reason),
  };
  let Some(pool) = cfg
    .pools
    .into_iter()
    .find(|p| p.enabled && p.model_alias == model)
  else {
    return error(StatusCode::NOT_FOUND, "model is not available");
  };
  hits.fetch_add(1, Ordering::Relaxed);
  let id = format!("chatcmpl-{}", Uuid::new_v4().simple());
  let created = now_ms() / 1000;
  if !stream {
    return match timeout(Duration::from_secs(180), execute(pool, prompt, None)).await {
      Ok(Ok(text)) => json_response(
        StatusCode::OK,
        json!({"id":id,"created":created,"object":"chat.completion","model":model,"choices":[{"index":0,"message":{"role":"assistant","content":text},"finish_reason":"stop"}]}),
      ),
      Ok(Err(reason)) => error(StatusCode::BAD_GATEWAY, reason),
      Err(_) => error(StatusCode::GATEWAY_TIMEOUT, "upstream timeout"),
    };
  }
  let (out, recv) = mpsc::channel::<Bytes>(16);
  let model = model.to_string();
  tokio::spawn(async move {
    let chunk = |delta: Value, finish: Option<&str>| {
      Bytes::from(format!(
        "data: {}\n\n",
        json!({"id":id,"created":created,"object":"chat.completion.chunk","model":model,"choices":[{"index":0,"delta":delta,"finish_reason":finish}]})
      ))
    };
    if out
      .send(chunk(json!({"role":"assistant","content":""}), None))
      .await
      .is_err()
    {
      return;
    }
    let (tx, mut progress) = mpsc::unbounded_channel();
    let mut turn = Box::pin(timeout(
      Duration::from_secs(180),
      execute(pool, prompt, Some(tx)),
    ));
    let mut sent = String::new();
    let result = loop {
      tokio::select! {
        _=out.closed()=>return,
        Some(text)=progress.recv()=>{
          if let Some(delta)=text.strip_prefix(&sent).filter(|s|!s.is_empty()) {
            if out.send(chunk(json!({"content":delta}),None)).await.is_err() {return;}
            sent=text;
          }
        },
        result=&mut turn=>break result.unwrap_or(Err("upstream timeout")),
      };
    };
    let final_frame = match result {
      Ok(text) if text.starts_with(&sent) => {
        let delta = &text[sent.len()..];
        if !delta.is_empty() {
          let _ = out.send(chunk(json!({"content":delta}), None)).await;
        }
        chunk(json!({}), Some("stop"))
      }
      other => {
        let reason = other
          .err()
          .unwrap_or("upstream rewrote a previously streamed message");
        Bytes::from(format!(
          "data: {}\n\n",
          json!({"error":{"message":reason,"type":"server_error"}})
        ))
      }
    };
    let _ = out.send(final_frame).await;
    let _ = out.send(Bytes::from_static(b"data: [DONE]\n\n")).await;
  });
  let frames = stream::unfold(recv, |mut recv| async move {
    recv
      .recv()
      .await
      .map(|data| (Ok::<_, Infallible>(Frame::data(data)), recv))
  });
  Response::builder()
    .header("Content-Type", "text/event-stream")
    .header("Cache-Control", "no-cache, no-store")
    .body(StreamBody::new(frames).boxed_unsync())
    .unwrap()
}

impl SessionManager {
  pub(crate) async fn gateway_status(&self) -> Status {
    let server = self.gateway.server.lock().await;
    let locked = self.inner.lock().await;
    let cfg = &locked.store.settings.local_gateway;
    Status {
      supported: true,
      enabled: cfg.enabled,
      port: cfg.port,
      allow_lan: false,
      api_key: cfg.api_key.clone(),
      media_enabled: cfg.media_enabled,
      min_account_interval_secs: cfg.min_account_interval_secs,
      error_cooldown_secs: cfg.error_cooldown_secs,
      cooling_accounts: 0,
      running: server
        .current
        .as_ref()
        .is_some_and(|(port, _, task)| !task.is_finished() && *port == cfg.port),
      base_url: format!("http://127.0.0.1:{}/v1", cfg.port),
      lan_urls: vec![],
      active_pools: cfg.pools.iter().filter(|p| p.enabled).count(),
      total_requests: self.gateway.hits.load(Ordering::Relaxed),
      last_error: server.error.clone(),
    }
  }

  pub(crate) async fn configure_gateway(
    self: &Arc<Self>,
    app: &AppHandle,
    mut cfg: Config,
    rotate: bool,
  ) -> Result<Status, String> {
    normalize(&mut cfg)?;
    let mut server = self.gateway.server.lock().await;
    let reuse = server
      .current
      .as_ref()
      .is_some_and(|(port, _, task)| cfg.enabled && *port == cfg.port && !task.is_finished());
    let listener = if cfg.enabled && !reuse {
      Some(
        TcpListener::bind((Ipv4Addr::LOCALHOST, cfg.port))
          .await
          .map_err(|e| format!("本机端口 {} 监听失败：{e}", cfg.port))?,
      )
    } else {
      None
    };
    let mut locked = self.inner.lock().await;
    let old = &locked.store.settings.local_gateway;
    cfg.api_key = if !rotate
      && old.api_key.starts_with("sk-sharky-")
      && old.api_key.len() >= 48
      && old
        .api_key
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
      old.api_key.clone()
    } else {
      format!(
        "sk-sharky-{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
      )
    };
    let before = std::mem::replace(&mut locked.store.settings.local_gateway, cfg.clone());
    if let Err(err) = locked.persist_metadata() {
      locked.store.settings.local_gateway = before;
      return Err(err);
    }
    drop(locked);
    if reuse {
      if let Some((_, control, _)) = &server.current {
        control.send_replace(cfg);
      }
    } else {
      if let Some((_, _, task)) = server.current.take() {
        task.abort();
      }
      if let Some(listener) = listener {
        let weak = Arc::downgrade(self);
        let app = app.clone();
        let execute: Execute = Arc::new(move |pool, prompt, progress| {
          let weak = weak.clone();
          let app = app.clone();
          Box::pin(async move {
            let manager = weak.upgrade().ok_or("service stopped")?;
            manager.gateway_turn(&app, pool, prompt, progress).await
          })
        });
        let port = cfg.port;
        let (control, recv) = watch::channel(cfg);
        let task = tokio::spawn(serve(listener, recv, self.gateway.hits.clone(), execute));
        server.current = Some((port, control, task));
      }
    }
    server.error = None;
    drop(server);
    self.mark_store_dirty();
    self.emit_current_snapshot(app).await;
    Ok(self.gateway_status().await)
  }

  pub(super) async fn restore_gateway(self: &Arc<Self>, app: &AppHandle) {
    let cfg = self.inner.lock().await.store.settings.local_gateway.clone();
    if cfg.enabled {
      if let Err(reason) = self.configure_gateway(app, cfg, false).await {
        self.gateway.server.lock().await.error = Some(reason);
      }
    }
  }

  async fn gateway_account(
    &self,
    raw: &str,
  ) -> Result<(AccountKey, String, Option<Url>, Option<String>), &'static str> {
    let locked = self.inner.lock().await;
    let (provider, id) = raw.split_once(':').ok_or("invalid pool member")?;
    let a = locked
      .store
      .accounts
      .iter()
      .find(|a| a.provider_id.as_str() == provider && a.uuid == id)
      .ok_or("account removed")?;
    if a.auth_state != AuthState::Authenticated {
      return Err("account needs login");
    }
    if evaluate_account_quota(a).depleted {
      return Err("quota exhausted");
    }
    let proxy = Self::resolve_account_effective_proxy(&locked.store, a)
      .map_err(|_| "account proxy unavailable")?;
    let key = AccountKey {
      provider_id: a.provider_id.clone(),
      uuid: a.uuid.clone(),
    };
    Ok((key, a.alias.clone(), proxy, a.timezone.clone()))
  }

  async fn gateway_turn(
    self: &Arc<Self>,
    app: &AppHandle,
    pool: Pool,
    prompt: String,
    progress: Option<Progress>,
  ) -> Reply {
    let keys = candidates(
      &pool,
      &mut *self
        .gateway
        .cursors
        .lock()
        .map_err(|_| "routing unavailable")?,
    );
    let mut last = "no eligible accounts";
    for raw in keys {
      let lock = self
        .gateway
        .accounts
        .lock()
        .await
        .entry(raw.clone())
        .or_default()
        .clone();
      let Ok(_guard) = lock.try_lock_owned() else {
        last = "account busy";
        continue;
      };
      let (key, _, proxy, timezone) = match self.gateway_account(&raw).await {
        Ok(member) => member,
        Err(e) => {
          last = e;
          continue;
        }
      };
      // A provider may have received a turn even if its connection fails.
      // Do not re-submit that prompt elsewhere on an ambiguous failure.
      match self
        .run_gateway_protocol_turn(app, &key, proxy, timezone, &prompt, &[], progress.clone())
        .await
      {
        ProtocolOutcome::Ok(reply) if !reply.text.trim().is_empty() => return Ok(reply.text),
        ProtocolOutcome::NeedsAuth(_) => {
          last = "account needs login";
          continue;
        }
        ProtocolOutcome::NeedsApproval { .. } => {
          return Err("approval required; open the account in Sharky")
        }
        _ => return Err("provider did not confirm a reply; check the account in Sharky"),
      }
    }
    Err(last)
  }

  pub(crate) async fn probe_pool(
    self: &Arc<Self>,
    app: &AppHandle,
    id: &str,
  ) -> Result<Probe, String> {
    let pool = self
      .inner
      .lock()
      .await
      .store
      .settings
      .local_gateway
      .pools
      .iter()
      .find(|p| p.id == id)
      .cloned()
      .ok_or("请先保存账号池")?;
    let started = Instant::now();
    let rows: Vec<_> = stream::iter(pool.account_keys)
      .map(|raw| async move {
        let start = Instant::now();
        let Ok((key, name, proxy, _)) = self.gateway_account(&raw).await else {
          return (false, "不可用（检查登录、额度和代理）".into());
        };
        let ok = timeout(
          Duration::from_secs(30),
          self.gateway_probe_status(app, &key, proxy.as_ref()),
        )
        .await
        .unwrap_or(false);
        (
          ok,
          format!(
            "{} · {} ms · {}",
            name,
            start.elapsed().as_millis(),
            if ok { "正常" } else { "状态请求失败" }
          ),
        )
      })
      .buffered(3)
      .collect()
      .await;
    let live = rows.iter().filter(|(ok, _)| *ok).count();
    let details = rows
      .iter()
      .map(|(_, line)| line.as_str())
      .collect::<Vec<_>>()
      .join(" / ");
    Ok(Probe {
      ok: live > 0,
      account_label: Some(format!("{live}/{} 个可用", rows.len())),
      reply_preview: Some(details.clone()),
      latency_ms: started.elapsed().as_millis() as u64,
      error: (live == 0).then_some(details),
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  fn config() -> Config {
    Config {
      enabled: true,
      api_key: Uuid::new_v4().to_string(),
      pools: vec![Pool {
        id: "1".into(),
        name: "test".into(),
        model_alias: "ocean".into(),
        enabled: true,
        strategy: GatewayRoutingStrategy::RoundRobin,
        account_keys: vec![
          format!("muse:{}", Uuid::new_v4()),
          format!("hark:{}", Uuid::new_v4()),
        ],
      }],
      ..Default::default()
    }
  }
  #[test]
  fn gateway_accepts_gemini_but_never_external_or_web_only_accounts() {
    let id = Uuid::new_v4();
    assert!(valid_pool_member(&format!("gemini:{id}")));
    for slug in ["api", "cli", "grok", "custom-web", "GEMINI"] {
      assert!(!valid_pool_member(&format!("{slug}:{id}")));
    }
    assert!(!valid_pool_member("gemini:"));
  }

  #[test]
  fn local_only_round_robin_failover_and_model_validation() {
    let mut cfg = config();
    cfg.allow_lan = true;
    normalize(&mut cfg).unwrap();
    assert!(!cfg.allow_lan);
    let pool = &mut cfg.pools[0];
    let mut cursors = HashMap::new();
    assert_eq!(candidates(pool, &mut cursors)[0], pool.account_keys[0]);
    assert_eq!(candidates(pool, &mut cursors)[0], pool.account_keys[1]);
    pool.strategy = GatewayRoutingStrategy::Failover;
    assert_eq!(candidates(pool, &mut cursors)[0], pool.account_keys[0]);
    assert_eq!(candidates(pool, &mut cursors)[0], pool.account_keys[0]);
    pool.model_alias = "invalid alias\"".into();
    assert!(normalize(&mut cfg).is_err());
  }

  #[tokio::test]
  async fn wechat_compatible_api_discovers_model_and_receives_three_streamed_options() {
    let cfg = config();
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let (_control, rx) = watch::channel(cfg.clone());
    let hits = Arc::new(AtomicU64::new(0));
    let server = tokio::spawn(serve(listener, rx, hits.clone(), Arc::new(|_pool, prompt, progress| {
      Box::pin(async move {
        assert_eq!(prompt, "[system]\n只起草\n\n[user]\n下午讨论方案");
        let body = json!({"options":[
          {"action":"答复","bubbles":["下午可以"]},
          {"action":"推进","bubbles":["我先整理要点","下午讨论"]},
          {"action":"提议","bubbles":["先过一下预算吧"]}
        ]}).to_string();
        progress.unwrap().send("{".to_string()).unwrap();
        Ok(body)
      })
    })));
    let listed = crate::group_transport::fetch_openai_models(&base, &cfg.api_key).await.unwrap();
    assert_eq!(listed, vec!["ocean"]);
    let api: crate::storage::ExternalAgentRecord = serde_json::from_value(json!({
      "id":Uuid::new_v4().to_string(),"name":"fixture","kind":"openai_api","baseUrl":base,
      "apiKey":cfg.api_key,"model":listed[0]
    })).unwrap();
    let text = crate::group_transport::execute_openai_api_turn(&api, "只起草", "下午讨论方案", |_| {}).await.unwrap();
    server.abort();
    let parsed: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(parsed["options"].as_array().unwrap().len(), 3);
    assert_eq!(parsed["options"][1]["bubbles"][1], "下午讨论");
    assert_eq!(hits.load(Ordering::Relaxed), 1);
  }

  #[tokio::test]
  async fn real_loopback_models_auth_completions_and_stream() {
    let cfg = config();
    let key = &cfg.api_key;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let (control, rx) = watch::channel(cfg.clone());
    let hits = Arc::new(AtomicU64::new(0));
    let task = tokio::spawn(serve(
      listener,
      rx,
      hits.clone(),
      Arc::new(|_pool, prompt, progress| {
        Box::pin(async move {
          assert_eq!(prompt, "Hi");
          if let Some(tx) = progress {
            let _ = tx.send("海".into());
            let _ = tx.send("海浪".into());
          }
          Ok("海浪！".into())
        })
      }),
    ));
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let models = format!("{base}/models");
    assert_eq!(client.get(&models).send().await.unwrap().status(), 401);
    assert_eq!(
      client
        .get(&models)
        .bearer_auth(key)
        .header("origin", "https://example.test")
        .send()
        .await
        .unwrap()
        .status(),
      403
    );
    let found = client
      .get(&models)
      .bearer_auth(key)
      .send()
      .await
      .unwrap()
      .json::<Value>()
      .await
      .unwrap();
    assert_eq!(found["data"][0]["id"], "ocean");
    let req = |stream: bool| {
      client
        .post(format!("{base}/chat/completions"))
        .bearer_auth(key)
        .json(&json!({"model":"ocean","messages":[{"role":"user","content":"Hi"}],"stream":stream}))
    };
    let answer = req(false)
      .send()
      .await
      .unwrap()
      .json::<Value>()
      .await
      .unwrap();
    assert_eq!(answer["choices"][0]["message"]["content"], "海浪！");
    let stream = req(true).send().await.unwrap().text().await.unwrap();
    assert!(stream.ends_with("data: [DONE]\n\n"));
    let text = stream
      .lines()
      .filter_map(|s| serde_json::from_str::<Value>(s.strip_prefix("data: ")?).ok())
      .filter_map(|s| {
        s["choices"][0]["delta"]["content"]
          .as_str()
          .map(str::to_owned)
      })
      .collect::<String>();
    assert_eq!(text, "海浪！");
    assert_eq!(hits.load(Ordering::Relaxed), 2);
    control.send_replace(config());
    assert_eq!(req(false).send().await.unwrap().status(), 401);
    task.abort();
  }
}
