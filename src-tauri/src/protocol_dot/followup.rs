use super::*;

pub(super) fn fingerprint(text: &str) -> String {
  format!("{:x}", Sha256::digest(text.trim().as_bytes()))
}

/// Includes the exact echo when available. On older servers request IDs can
/// change. In that case a pre-send boundary and the prompt digest delimit the
/// turn. Never let a subsequent user message be claimed as our own.
pub(super) fn confirmed_reply(
  items: &[Value],
  meta: &DotFollowupMeta,
  after_query: bool,
) -> RoomReplySnapshot {
  let mut rows: Vec<&Value> = items.iter().collect();
  if let (Some(first), Some(last)) = (rows.first(), rows.last()) {
    let (a, b) = (
      parse_dot_item_created_at_ms(first),
      parse_dot_item_created_at_ms(last),
    );
    if a > 0 && b > 0 && a > b {
      rows.reverse();
    }
  }
  let is_user = |v: &Value| is_dot_room_user(v, &meta.dot_member_user_ids);
  let is_old = |v: &Value| {
    v["id"]
      .as_str()
      .is_some_and(|id| meta.baseline_msg_ids.contains(id))
  };
  let same_request =
    |v: &Value| !meta.sent_req_id.is_empty() && v["request_id"].as_str() == Some(&meta.sent_req_id);
  let sent = rows.iter().position(|v| {
    !is_old(v)
      && (meta
        .sent_msg_id
        .as_deref()
        .is_some_and(|s| v["id"].as_str() == Some(s))
        || (is_user(v) && same_request(v)))
  });
  let boundary = rows.iter().rposition(|v| is_old(v));
  // A server can accept an unknown ?after= cursor and return a normal page.
  // If it contains our baseline, that cursor is not evidence of ordering.
  let trusted_after = after_query && meta.sent_msg_id.is_some() && boundary.is_none();
  let mut start = sent.or(boundary).map_or(0, |i| i + 1);
  let mut anchored = sent.is_some() || trusted_after || boundary.is_some();
  if sent.is_none() {
    if let Some(i) = rows[start..]
      .iter()
      .position(|v| is_user(v))
      .map(|i| i + start)
    {
      let echo = rows[i]
        .pointer("/content/text")
        .and_then(Value::as_str)
        .or_else(|| rows[i]["content"].as_str());
      let created = parse_dot_item_created_at_ms(rows[i]);
      let timed = meta.submitted_at_ms > 0
        && created > 0
        && created.saturating_add(2000) >= meta.submitted_at_ms;
      if echo.is_some_and(|text| fingerprint(text) == meta.prompt_digest)
        && (anchored || timed)
        && (created == 0 || meta.submitted_at_ms == 0 || timed)
      {
        start = i + 1;
        anchored = true;
      } else if !trusted_after {
        // Ambiguous turn. Do not attach an orphan response before a foreign
        // user message merely because it appeared after the last known ID.
        anchored = false;
      }
    }
  }
  let mut candidates = Vec::new();
  let mut next_user = false;
  for v in rows.into_iter().skip(start) {
    if is_old(v) {
      continue;
    }
    if is_user(v) {
      next_user = true;
      continue;
    }
    let created = parse_dot_item_created_at_ms(v);
    if !same_request(v)
      && (next_user
        || !anchored
        || (created != 0 && created.saturating_add(2000) < meta.submitted_at_ms))
    {
      continue;
    }
    candidates.push(v);
  }
  collect_room_reply(candidates, meta)
}

/// Shared by foreground polling, manual retry and both follow-up watchers.
/// Never re-POST. Unknown/ignored cursors must fall back to the regular page
/// and use the pre-submission boundary. Authentication failures are terminal.
pub(super) async fn read_room_reply(
  client: &reqwest::Client,
  proxy: Option<&Url>,
  session: &DotSessionInfo,
  meta: &DotFollowupMeta,
) -> ProtocolOutcome<RoomReplySnapshot> {
  let path = format!("/messaging/rooms/{}/messages", meta.room_id);
  let mut cursor_failure = None;
  for after in [true, false] {
    let query = if after {
      let Some(id) = meta.sent_msg_id.as_deref().filter(|s| !s.is_empty()) else {
        continue;
      };
      let q = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("after", id)
        .append_pair("limit", "30")
        .finish();
      format!("{path}?{q}")
    } else {
      format!("{path}?limit=50")
    };
    let page =
      match backend_api_json(client, proxy, session, reqwest::Method::GET, &query, None).await {
        ProtocolOutcome::Ok(value) => value,
        ProtocolOutcome::NeedsAuth(e) => return ProtocolOutcome::NeedsAuth(e),
        ProtocolOutcome::FallbackWebView(e) if after => {
          cursor_failure = Some(e);
          continue;
        }
        ProtocolOutcome::FallbackWebView(e) => return ProtocolOutcome::FallbackWebView(e),
        ProtocolOutcome::NeedsApproval { .. } => unreachable!(),
      };
    let items = page
      .get("items")
      .unwrap_or(&page)
      .as_array()
      .map(Vec::as_slice)
      .unwrap_or_default();
    // Groups, the local gateway and direct chats must all stop at the next
    // user message, including when the server ignores the cursor.
    let snap = confirmed_reply(items, meta, after);
    if !snap.text.is_empty() || !snap.media.is_empty() || snap.in_progress {
      return ProtocolOutcome::Ok(snap);
    }
    if !after && items.is_empty() {
      if let Some(reason) = cursor_failure {
        return ProtocolOutcome::FallbackWebView(reason);
      }
    }
  }
  ProtocolOutcome::Ok(RoomReplySnapshot::default())
}

pub(super) fn asb_reply(value: &Value, meta: &DotFollowupMeta) -> RoomReplySnapshot {
  let thread = value.get("thread").unwrap_or(value);
  let turns = &thread["turns"];
  let Some(rows) = turns.get("values").unwrap_or(turns).as_array() else {
    return RoomReplySnapshot::default();
  };
  let Some(turn) = rows.iter().find(|turn| {
    meta
      .sent_msg_id
      .as_deref()
      .is_some_and(|id| turn["id"].as_str() == Some(id))
      || (!meta.sent_req_id.is_empty()
        && (turn["clientUserMessageId"].as_str() == Some(&meta.sent_req_id)
          || turn["client_user_message_id"].as_str() == Some(&meta.sent_req_id)))
  }) else {
    return RoomReplySnapshot::default();
  };
  let messages = parse_read_thread_messages(&serde_json::json!({"turns":[turn]}))
    .into_iter()
    .filter(|msg| msg.role == "assistant")
    .map(|msg| DotRoomMessage {
      id: msg.id,
      text: msg.content,
      created_at_ms: msg.created_at_ms,
      media: Vec::new(),
    })
    .collect::<Vec<_>>();
  let text = messages
    .iter()
    .map(|m| m.text.as_str())
    .collect::<Vec<_>>()
    .join("\n\n");
  let in_progress = matches!(
    turn["status"].as_str(),
    Some("in_progress" | "inProgress" | "running" | "pending")
  );
  RoomReplySnapshot {
    messages,
    text,
    in_progress,
    media: Vec::new(),
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn meta() -> DotFollowupMeta {
    DotFollowupMeta {
      sent_req_id: "local".into(),
      sent_msg_id: Some("sent".into()),
      baseline_msg_ids: HashSet::from(["base".to_string()]),
      prompt_digest: fingerprint("Hi"),
      submitted_at_ms: 2_000_000,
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
    assert_eq!(confirmed_reply(&rows, &meta(), true).text, "new");
    assert_eq!(confirmed_reply(&rows[2..], &meta(), true).text, "new");
    assert!(confirmed_reply(&rows[2..], &meta(), false)
      .messages
      .is_empty());
    let mut without_echo = meta();
    without_echo.sent_msg_id = None;
    assert_eq!(confirmed_reply(&rows, &without_echo, false).text, "new");
    without_echo.prompt_digest = fingerprint("a different request");
    assert!(confirmed_reply(&rows, &without_echo, false)
      .messages
      .is_empty());
  }

  #[test]
  fn unanchored_and_adjacent_foreign_turns_are_not_adopted() {
    let other = vec![
      json!({"id":"base","role":"assistant","content":{"text":"old"}}),
      json!({"id":"orphan","role":"assistant","content":{"text":"orphan"}}),
      json!({"id":"user","role":"user","content":{"text":"unrelated"}}),
      json!({"id":"wrong","role":"assistant","content":{"text":"wrong"}}),
    ];
    for cursor in [true, false] {
      assert!(confirmed_reply(&other, &meta(), cursor).text.is_empty());
    }
    let completed = vec![
      json!({"id":"late","role":"assistant","created_at":2010,"content":{"text":"next"}}),
      json!({"id":"other","role":"user","created_at":2008,"content":{"text":"other"}}),
      json!({"id":"answer","role":"assistant","created_at":2002,"content":{"text":"right"}}),
      json!({"id":"rewritten","role":"user","created_at":2000,"content":{"text":"Hi"}}),
      json!({"id":"old","role":"assistant","created_at":1990,"content":{"text":"unrelated"}}),
    ];
    assert_eq!(confirmed_reply(&completed, &meta(), false).text, "right");
  }

  #[test]
  fn gateway_and_direct_replies_stop_at_the_next_user_even_on_an_exact_echo() {
    let echo = vec![
      json!({"id":"wrong","role":"assistant","created_at":2005,"content":{"text":"another reply"}}),
      json!({"id":"other","role":"user","created_at":2004,"content":{"text":"another prompt"}}),
      json!({"id":"mine","role":"assistant","created_at":2003,"content":{"text":"expected"}}),
      json!({"id":"mine","role":"assistant","created_at":2003,"content":{"text":"expected"}}),
      json!({"id":"sent","role":"user","created_at":2002,"request_id":"local","content":{"text":"Hi"}}),
      json!({"id":"base","role":"assistant","created_at":2000,"content":{"text":"old"}}),
    ];
    for after in [false, true] {
      let result = confirmed_reply(&echo, &meta(), after);
      assert_eq!(result.text, "expected");
      assert_eq!(result.messages.len(), 1);
      assert_eq!(result.messages[0].id, "mine");
    }
  }

  #[test]
  fn asb_missing_turn_id_requires_the_client_id_and_never_takes_the_last_reply() {
    let history = json!({"thread":{"turns":[
      {"id":"t0","clientUserMessageId":"","items":[{"agentMessage":{"text":"older"}}]},
      {"id":"t1","client_user_message_id":"local","items":[{"agentMessage":{"text":"right"}}]},
      {"id":"t2","items":[{"agentMessage":{"text":"other"}}]}
    ]}});
    let mut receipt = meta();
    receipt.sent_msg_id = None;
    assert_eq!(asb_reply(&history, &receipt).text, "right");
    receipt.sent_req_id.clear();
    assert!(asb_reply(&history, &receipt).text.is_empty());
  }

  #[test]
  fn asb_claims_exact_turn_only() {
    let value = json!({"thread":{"turns":[
      {"id":"sent","items":[{"agentMessage":{"text":"right"}}]},
      {"id":"later","items":[{"agentMessage":{"text":"wrong"}}]}
    ]}});
    assert_eq!(asb_reply(&value, &meta()).text, "right");
  }
}
