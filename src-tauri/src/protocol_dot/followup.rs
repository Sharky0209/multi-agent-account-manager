use super::*;

pub(super) fn fingerprint(text: &str) -> String {
  format!("{:x}", Sha256::digest(text.trim().as_bytes()))
}

/// Includes the exact echo when available. On older servers request IDs can
/// change. In that case a pre-send boundary and the prompt digest delimit the
/// turn. Never let a subsequent user message be claimed as our own.
pub(super) fn confirmed_reply(
  items: &[Value], meta: &DotFollowupMeta, after_query: bool,
) -> RoomReplySnapshot {
  let mut rows: Vec<&Value> = items.iter().collect();
  if let (Some(first), Some(last)) = (rows.first(), rows.last()) {
    let (a,b) = (parse_dot_item_created_at_ms(first), parse_dot_item_created_at_ms(last));
    if a > 0 && b > 0 && a > b { rows.reverse(); }
  }
  let is_user = |v: &Value| is_dot_room_user(v, &meta.dot_member_user_ids);
  let is_old = |v: &Value| v["id"].as_str().is_some_and(|id| meta.baseline_msg_ids.contains(id));
  let sent = rows.iter().position(|v| {
    !is_old(v) && (meta.sent_msg_id.as_deref().is_some_and(|s| v["id"].as_str() == Some(s))
      || (is_user(v) && v["request_id"].as_str() == Some(&meta.sent_req_id)))
  });
  let boundary = rows.iter().rposition(|v| is_old(v));
  let trusted_after = after_query && meta.sent_msg_id.is_some();
  let mut start = sent.or(boundary).map_or(0, |i| i + 1);
  if sent.is_none() {
    let first_user = rows[start..].iter().position(|v| is_user(v)).map(|i| i + start);
    if let Some(i) = first_user {
      let echo = rows[i].pointer("/content/text").and_then(Value::as_str);
      if echo.is_some_and(|text| fingerprint(text) == meta.prompt_digest)
        && boundary.is_some() && !trusted_after
      {
        start = i + 1;
      }
    }
  }
  let mut candidates = Vec::new();
  let mut next_user = false;
  for v in rows.into_iter().skip(start) {
    if is_old(v) { continue; }
    if is_user(v) {
      next_user = true;
      continue;
    }
    let exact_request = v["request_id"].as_str() == Some(&meta.sent_req_id);
    let created = parse_dot_item_created_at_ms(v);
    if !exact_request && (next_user
      || (sent.is_none() && !trusted_after && boundary.is_none())
      || (created != 0 && created.saturating_add(2000) < meta.submitted_at_ms))
    { continue; }
    if non_empty_str(v.get("id")).is_none() { continue; }
    candidates.push(v.clone());
  }
  extract_room_dot_reply_inner(
    &candidates, None, &meta.sent_req_id, &meta.dot_member_user_ids,
    &meta.baseline_msg_ids, Some(true),
  )
}

pub(super) fn asb_reply(value: &Value, meta: &DotFollowupMeta) -> RoomReplySnapshot {
  let thread = value.get("thread").unwrap_or(value);
  let turns = &thread["turns"];
  let Some(rows) = turns.get("values").unwrap_or(turns).as_array() else {
    return RoomReplySnapshot::default();
  };
  let Some(turn) = rows.iter().find(|turn| {
    meta.sent_msg_id.as_deref().is_some_and(|id| turn["id"].as_str() == Some(id))
      || turn["clientUserMessageId"].as_str() == Some(&meta.sent_req_id)
      || turn["client_user_message_id"].as_str() == Some(&meta.sent_req_id)
  }) else { return RoomReplySnapshot::default() };
  let messages = parse_read_thread_messages(&serde_json::json!({"turns":[turn]})).into_iter()
    .filter(|msg| msg.role == "assistant")
    .map(|msg| DotRoomMessage { id: msg.id, text: msg.content, created_at_ms: msg.created_at_ms })
    .collect::<Vec<_>>();
  let text = messages.iter().map(|m| m.text.as_str()).collect::<Vec<_>>().join("\n\n");
  let in_progress = matches!(turn["status"].as_str(), Some("in_progress" | "inProgress" | "running" | "pending"));
  RoomReplySnapshot { messages, text, in_progress }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn meta() -> DotFollowupMeta {
    DotFollowupMeta {
      sent_req_id: "local".into(), sent_msg_id: Some("sent".into()),
      baseline_msg_ids: HashSet::from(["base".to_string()]),
      prompt_digest: fingerprint("Hi"), submitted_at_ms: 2_000_000,
      ..Default::default()
    }
  }

  #[test]
  fn baseline_handles_both_rewritten_ids_without_stealing_neighbours() {
    let rows = vec![
      json!({"id":"not-in-baseline","role":"assistant","content":{"text":"stale"}}),
      json!({"id":"base","role":"assistant","content":{"text":"old"}}),
      json!({"id":"rewrite","role":"user","request_id":"rewrite","content":{"text":"Hi"}}),
      json!({"id":"answer","role":"assistant","content":{"text":"new"}}),
      json!({"id":"answer","role":"assistant","content":{"text":"duplicate"}}),
      json!({"id":"other","role":"user","content":{"text":"other"}}),
      json!({"id":"foreign","role":"assistant","content":{"text":"wrong"}}),
    ];
    assert_eq!(confirmed_reply(&rows, &meta(), false).text, "new");
    assert!(confirmed_reply(&rows[2..], &meta(), false).messages.is_empty());
    let mut without_echo = meta();
    without_echo.sent_msg_id = None;
    assert_eq!(confirmed_reply(&rows, &without_echo, false).text, "new");
    without_echo.prompt_digest = fingerprint("a different request");
    assert!(confirmed_reply(&rows, &without_echo, false).messages.is_empty());
  }

  #[test]
  fn asb_claims_exact_turn_only() {
    let value = json!({"thread":{"turns":[
      {"id":"sent","items":[{"agentMessage":{"text":"right"}}]},
      {"id":"later","items":[{"agentMessage":{"text":"wrong"}}]}
    ]}});
    assert_eq!(asb_reply(&value, &meta()).text,"right");
  }
}
