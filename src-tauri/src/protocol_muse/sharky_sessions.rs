use super::*;

/// A group send is recoverable only by its exact, persistent side session and user node.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupReceipt {
  pub session_id: String,
  pub node_id: String,
}

pub(super) fn valid_side_session_id(sid: &str) -> bool {
  !sid.is_empty() && sid.len() <= 256
    && !matches!(sid.to_ascii_lowercase().as_str(), "main" | "primary" | "default" | "root" | "0")
    && sid.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.' | ':'))
}

fn scope(group: &str, account: &str) -> String {
  format!("{:x}", Sha256::digest(format!("{group}\0{account}")))
}

// Never promote a legacy web URL, an account main thread, or a binding copied
// from another member/group to a send target.
pub fn group_session_binding(group: &str, account: &str, sid: &str) -> String {
  format!("sharky-muse:{}:{sid}", scope(group, account))
}

pub fn group_session_from_binding<'a>(group: &str, account: &str, url: &'a str) -> Option<&'a str> {
  url.strip_prefix(&format!("sharky-muse:{}:", scope(group, account)))
    .filter(|id| valid_side_session_id(id))
}

fn same_session(event: &Value, sid: &str) -> bool {
  [event, &event["payload"], &event["payload"]["metadata"], &event["metadata"]]
    .iter().all(|item| {
      item.get("session_id").or_else(|| item.get("sessionId"))
        .and_then(Value::as_str).is_none_or(|id| id == sid)
    })
}

pub(super) fn scoped_history(mut value: Value, sid: Option<&str>) -> Value {
  let Some(sid) = sid else { return value };
  if !same_session(&value, sid) || !same_session(&value["data"], sid) {
    return Value::Null;
  }
  let root = if value.get("data").is_some() { &mut value["data"] } else { &mut value };
  let key = ["chat_events", "messages", "items"].into_iter().find(|k| root.get(k).is_some());
  let rows = if let Some(key) = key { &mut root[key] } else { root };
  if let Some(items) = rows.as_array_mut() {
    // A foreign user message still delimits turns, but its contents are never usable.
    for item in items {
      if !same_session(item, sid) {
        *item = if history_entry_role(item) == "user" {
          serde_json::json!({"role": "user"})
        } else { Value::Null };
      }
    }
  }
  value
}

impl GroupReceipt {
  pub(super) fn accepts_event(&self, ev: &Value, execution: Option<&str>, known: &HashSet<String>) -> bool {
    if !same_session(ev, &self.session_id)
      || muse_origin(ev).is_some_and(|id| id != self.node_id)
      || execution.zip(muse_execution_id(ev)).is_some_and(|(a,b)| a != b)
    {
      return false;
    }
    if history_entry_role(ev) == "user" {
      return muse_user_matches(ev, &self.node_id);
    }
    // An untagged broadcast could be a replay. The history path handles these
    // using the exact user node and the next user message as a hard boundary.
    muse_origin(ev) == Some(self.node_id.as_str())
      || muse_field(ev, "reply_to_message_id") == Some(self.node_id.as_str())
      || muse_field(ev, "node_id") == Some(self.node_id.as_str())
      || execution.is_some_and(|id| muse_execution_id(ev) == Some(id))
      || muse_field(ev, "message_id").is_some_and(|id| known.contains(id))
  }
}

#[allow(clippy::too_many_arguments)]
pub async fn send_group_reply(
  group_id: &str,
  group_name: &str,
  account_uuid: &str,
  binding: Option<&str>,
  proxy_url: Option<&url::Url>,
  cookie_header: &str,
  prompt: &str,
  attachments: &[DirectUploadAttachment],
  progress_tx: Option<tokio::sync::mpsc::UnboundedSender<String>>,
  auto_approve: Option<&MuseInlineAutoApprove<'_>>,
  checkpoint: SubmissionCheckpoint<'_, GroupReceipt>,
) -> ProtocolOutcome<ProtocolReply> {
  if cookie_header.trim().is_empty() {
    return ProtocolOutcome::NeedsAuth("缺少 Muse 登录 Cookie".to_string());
  }
  // Serialize side-chat creation/sends with upstream direct side chats. Never
  // look up a group by title, which can be shared by two unrelated groups.
  let _guard = side_chat_account_lock(account_uuid).lock_owned().await;
  let client = match build_protocol_http_client(proxy_url, 30) {
    Ok(c) => c,
    Err(e) => return ProtocolOutcome::FallbackWebView(e),
  };
  let mut conn = match connect_muse_noise(&client, proxy_url, cookie_header).await {
    ProtocolOutcome::Ok(c) => c,
    ProtocolOutcome::NeedsAuth(e) => return ProtocolOutcome::NeedsAuth(e),
    ProtocolOutcome::FallbackWebView(e) => return ProtocolOutcome::FallbackWebView(e),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  let sid = match binding.and_then(|b| group_session_from_binding(group_id, account_uuid, b)) {
    Some(sid) => sid.to_owned(),
    None => {
      let title = format!("Sharky 群聊 · {} · {}", group_name.trim().chars().take(56).collect::<String>(), &scope(group_id, account_uuid)[..12]);
      match start_fresh_session(&mut conn, &title).await {
        Ok(id) => id,
        Err(err) => return ProtocolOutcome::FallbackWebView(format!("无法创建群专属会话，已停止发送。{err}")),
      }
    }
  };
  let receipt = GroupReceipt { session_id: sid.clone(), node_id: Uuid::new_v4().to_string() };
  conn.group_turn = Some(receipt.clone());
  let save = |_: bool| checkpoint(receipt.clone());
  send_on_connected_muse(&mut conn, proxy_url, cookie_header, Some(&sid), prompt,
    attachments, progress_tx, auto_approve, Some(&save)).await
}

pub async fn recover_group_reply(
  proxy_url: Option<&url::Url>, cookie: &str, turn: &GroupReceipt,
) -> Result<String, String> {
  if !valid_side_session_id(&turn.session_id) || Uuid::parse_str(&turn.node_id).is_err() {
    return Err("群会话标识无效，已停止同步".into());
  }
  let client = build_protocol_http_client(proxy_url, 25)?;
  let mut conn = match connect_muse_noise(&client, proxy_url, cookie).await {
    ProtocolOutcome::Ok(c) => c,
    ProtocolOutcome::NeedsAuth(e) | ProtocolOutcome::FallbackWebView(e) => return Err(e),
    ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
  };
  let path = muse_history_path_with_limit(Some(&turn.session_id), 100);
  let (status, history) = conn.unary_json(SERVICE_DAEMON, "GET", &path, &[], Duration::from_secs(12)).await?;
  if !(200..300).contains(&status) {
    return Err(format!("读取群专属会话失败 (HTTP {status})"));
  }
  let scoped = scoped_history(history, Some(&turn.session_id));
  let text = extract_current_turn_history_reply_text(&scoped, &turn.node_id);
  if text.trim().is_empty() {
    return Err("群专属会话尚无本轮回复，请稍后重试同步".into());
  }
  Ok(text)
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn member_scoped_binding_rejects_old_main_and_copied_sessions() {
    let url = group_session_binding("g1", "a1", "side_42");
    assert_eq!(group_session_from_binding("g1", "a1", &url), Some("side_42"));
    for (g,a,b) in [("g1","a2",url.as_str()), ("g2","a1",&url),
                    ("g1","a1","https://muse.ai/"), ("g1","a1","")] {
      assert_eq!(group_session_from_binding(g, a, b), None);
    }
    assert!(!valid_side_session_id("main"));
    assert!(!valid_side_session_id("x&session_id=y"));
  }

  #[test]
  fn broadcast_and_history_do_not_leak_main_or_neighbouring_turns() {
    let turn = GroupReceipt { session_id:"side".into(), node_id:"round".into() };
    let seen = HashSet::new();
    for event in [
      json!({"event":"message.assistant","session_id":"main","node_id":"round"}),
      json!({"event":"message.assistant","session_id":"side","node_id":"old"}),
      json!({"event":"message.assistant","payload":{"text":"audit"}}),
      json!({"event":"message.assistant","node_id":"round","payload":{"session_id":"main"}}),
    ] {
      assert!(!turn.accepts_event(&event, None, &seen));
    }
    assert!(turn.accepts_event(&json!({"event":"message.user","node_id":"round"}), None, &seen));
    let history = scoped_history(json!({"data":{"messages":[
      {"role":"assistant","text":"old"},
      {"role":"user","node_id":"round","session_id":"side"},
      {"role":"assistant","text":"audit","session_id":"main"},
      {"role":"assistant","text":"right"},
      {"role":"user","node_id":"next"},
      {"role":"assistant","text":"wrong"}
    ]}}), Some("side"));
    assert_eq!(extract_current_turn_history_reply_text(&history, "round"), "right");
    assert!(scoped_history(json!({"session_id":"main"}), Some("side")).is_null());
  }
}
