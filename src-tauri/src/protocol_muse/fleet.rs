// Private Muse calls use the selected mobile profile, never the desktop relay.
use super::*;
use serde_json::json;

const FLEET: &str = "zhang-hao-jian-dui-tong-bu-kong-jian";

async fn connection(proxy: Option<&url::Url>, cookie: &str) -> Result<MuseNoiseConn, String> {
  let client = build_protocol_http_client(proxy, 25)?;
  match connect_muse_noise(&client, proxy, cookie).await {
    ProtocolOutcome::Ok(c) => Ok(c),
    ProtocolOutcome::NeedsAuth(_) => Err("该 Muse 登录已过期，请登录后再试".into()),
    _ => Err("Muse 网关不可达，请检查手机网络和账号代理".into()),
  }
}

async fn action(c: &mut MuseNoiseConn, action: &str, args: Value) -> Result<Value, String> {
  if !matches!(action, "getDash" | "listBlockers") {
    return Err("操作不可用".into());
  }
  let req = json!({"action":action,"args":args}).to_string();
  let (status, data) = c
    .unary_json(
      SERVICE_DAEMON,
      "POST",
      &format!("/spaces/v2/{FLEET}/actions"),
      req.as_bytes(),
      Duration::from_secs(18),
    )
    .await
    .map_err(|_| format!("{action} 拉取失败"))?;
  if !(200..300).contains(&status) {
    return Err(format!("{action} HTTP {status}"));
  }
  let root =
    unwrap_muse_api_result(&data).map_err(|_| format!("{action} 请求失败，请检查空间权限"))?;
  root
    .get("data")
    .filter(|v| v.is_object())
    .cloned()
    .ok_or_else(|| format!("{action} 返回结构异常"))
}

pub(crate) async fn read_board(
  proxy: Option<&url::Url>,
  cookie: &str,
  since: Option<u64>,
) -> Result<Value, String> {
  let mut c = connection(proxy, cookie).await?;
  let dashboard = action(&mut c, "getDash", json!({})).await?;
  let blockers = action(
    &mut c,
    "listBlockers",
    since
      .map(|v| json!({"sinceVersion":v}))
      .unwrap_or(json!({})),
  )
  .await?;
  let dash = &dashboard["dash"];
  if !dash["groups"].is_array()
    || !blockers["blockers"].is_array()
    || !blockers["serverVersion"].is_u64()
  {
    return Err("舰队响应不完整".into());
  }
  Ok(
    json!({"updatedAt":dash["updatedAt"],"basics":dash["basics"],"groups":dash["groups"],
    "agenda":dash["agenda"],"blockers":blockers["blockers"],
    "resolvedRecent":blockers["resolvedRecent"],
    "serverVersion":blockers["serverVersion"]}),
  )
}

pub(crate) fn valid_slug(slug: &str) -> bool {
  !slug.is_empty()
    && slug.len() <= 180
    && slug != "."
    && slug != ".."
    && slug
      .bytes()
      .all(|x| x.is_ascii_alphanumeric() || matches!(x, b'-' | b'_' | b'.'))
}

pub(crate) async fn spaces(proxy: Option<&url::Url>, cookie: &str) -> Result<Value, String> {
  let mut c = connection(proxy, cookie).await?;
  let (code, data) = c
    .unary_json(
      SERVICE_DAEMON,
      "GET",
      "/spaces/v2",
      &[],
      Duration::from_secs(40),
    )
    .await
    .map_err(|_| "空间列表拉取失败")?;
  if !(200..300).contains(&code) {
    return Err(format!("空间列表 HTTP {code}"));
  }
  let root = unwrap_muse_api_result(&data).map_err(|_| "空间列表不可用")?;
  let rows = root["spaces"].as_array().ok_or("空间列表响应不完整")?;
  let mut projected = Vec::new();
  for row in rows {
    if let (Some(slug), Some(name)) = (row["slug"].as_str(), row["name"].as_str()) {
      if valid_slug(slug) {
        projected.push(json!({"slug":slug,"name":name,"shared":row["is_shared"]==true}));
      }
    }
  }
  Ok(Value::Array(projected))
}

pub(crate) async fn observe(
  proxy: Option<&url::Url>,
  cookie: &str,
  thread: &str,
  uuid: &str,
  token: &str,
  app: &tauri::AppHandle,
) -> Result<Value, String> {
  use tauri::Emitter;
  let sid = parse_muse_session_id_from_thread_url(thread);
  if !thread.is_empty() && sid.is_none() {
    return Err("未能定位 Muse 会话".into());
  }
  let mut req = json!({"capabilities":["chat_cancel","delta_stream"],"delta_stream":true});
  if let Some(s) = &sid {
    req["session_id"] = json!(s)
  }
  let mut c = connection(proxy, cookie).await?;
  c.send_request_with_id(
    1,
    SERVICE_DAEMON,
    "POST",
    "/chat/subscribe",
    req.to_string().as_bytes(),
  )
  .await
  .map_err(|_| "Muse 订阅不可用")?;
  let mut active = false;
  let mut turn = String::new();
  let mut root = String::new();
  loop {
    let event = c.read_next_event(Duration::from_secs(45)).await;
    match event {
      Ok(MuseStreamEvent::Response {
        stream_id: 1,
        status,
        body,
        ..
      }) if (200..300).contains(&status) => c.push_sub_bytes(&body),
      Ok(MuseStreamEvent::BodyChunk {
        stream_id: 1, data, ..
      }) => c.push_sub_bytes(&data),
      Ok(MuseStreamEvent::Reset { stream_id: 1, .. })
      | Ok(MuseStreamEvent::Response { stream_id: 1, .. })
      | Err(MuseReadErr::Fatal(_)) => return Err("Muse 订阅断开".into()),
      _ => continue,
    }
    while let Some(line) = c.queued_sub_lines.pop_front() {
      let Ok(ev) = serde_json::from_str::<Value>(&line) else {
        continue;
      };
      let p = &ev["payload"];
      if muse_event_name(&ev) != "agent.status" || is_muse_subagent_event(&ev, p) {
        continue;
      }
      let received = p["session_id"]
        .as_str()
        .or_else(|| ev["session_id"].as_str());
      if sid.as_deref().zip(received).is_some_and(|(a, b)| a != b) {
        continue;
      }
      let agent = p["agent_id"]
        .as_str()
        .or_else(|| ev["agent_id"].as_str())
        .unwrap_or("");
      let scope = received.unwrap_or("");
      if active
        && ((!turn.is_empty() && !scope.is_empty() && turn != scope)
          || (!root.is_empty() && !agent.is_empty() && root != agent))
      {
        continue;
      }
      let code = ["activity_code", "status", "state", "phase", "activity"]
        .iter()
        .find_map(|k| p[*k].as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
      let pending = p["subagent_count"]
        .as_u64()
        .or_else(|| p["count"].as_u64())
        .unwrap_or(0)
        > 0;
      let stage = if is_muse_approval_activity(&code) {
        "approval"
      } else if matches!(code.as_str(), "error" | "failed" | "stopped" | "cancelled") {
        "stopped"
      } else if pending || is_muse_active_activity(&code) {
        "running"
      } else if active
        && matches!(
          code.as_str(),
          "idle" | "completed" | "done" | "finished" | "waiting_for_user"
        )
      {
        "done"
      } else {
        continue;
      };
      if !active {
        turn = scope.to_owned();
        root = agent.to_owned()
      }
      active = matches!(stage, "running" | "approval");
      let _ = app.emit_to(
        "manager",
        "muse-observed",
        json!({"uuid":uuid,"token":token,"stage":stage}),
      );
    }
  }
}

// The user submits one specific task. Never reuse a previous conversation by title.
pub(crate) async fn handoff(
  account: &str,
  proxy: Option<&url::Url>,
  cookie: &str,
  prompt: &str,
  title: &str,
  op: &str,
  app: &tauri::AppHandle,
) -> Result<Value, String> {
  use tauri::Emitter;
  let _guard = side_chat_account_lock(account).lock_owned().await;
  let mut c = connection(proxy, cookie).await?;
  let sid = start_fresh_session(&mut c, title)
    .await
    .map_err(|_| "未能确认新旁聊，请检查 Muse 会话")?;
  c.group_turn = Some(GroupReceipt {
    session_id: sid.clone(),
    node_id: op.to_owned(),
  });
  let _ = app.emit_to(
    "manager",
    "fleet-thread",
    json!({"operationId":op,"thread":sid}),
  );
  match send_on_connected_muse(
    &mut c,
    proxy,
    cookie,
    Some(&sid),
    prompt,
    &[],
    None,
    None,
    None,
  )
  .await
  {
    ProtocolOutcome::Ok(r) if !r.text.trim().is_empty() => {
      Ok(json!({"operationId":op,"thread":sid,"reply":r.text}))
    }
    ProtocolOutcome::NeedsApproval { .. } => {
      Ok(json!({"operationId":op,"thread":sid,"approval":true}))
    }
    _ => Err("已建立旁聊，尚未核实回复，请查看原旁聊".into()),
  }
}
