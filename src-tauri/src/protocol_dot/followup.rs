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
  let normalized: Vec<Value> = items.iter().filter_map(room::normalized).collect();
  let mut rows: Vec<&Value> = normalized.iter().collect();
  let is_old = |v: &Value| {
    v["id"]
      .as_str()
      .is_some_and(|s| meta.baseline_msg_ids.contains(s))
  };
  let same_request =
    |v: &Value| !meta.sent_req_id.is_empty() && v["request_id"].as_str() == Some(&meta.sent_req_id);
  let is_user = |v: &Value| {
    is_dot_room_user(v, &meta.dot_member_user_ids)
      || (room::role(v).is_empty() && room::matches_echo(v, meta))
  };
  let sent_id = meta.sent_msg_id.as_deref().filter(|s| !s.is_empty());
  let is_sent = |v: &Value| {
    !is_old(v)
      && ((is_user(v) && same_request(v))
        || (sent_id.is_some_and(|s| v["id"].as_str() == Some(s))
          && (is_user(v)
            || (room::role(v).is_empty()
              && !v["generation"].is_object()
              && !v["raw_messages"].is_array()
              && !v["sender_aeon_id"].is_string()))))
  };
  let times = rows
    .iter()
    .map(|v| parse_dot_item_created_at_ms(v))
    .filter(|t| *t > 0)
    .collect::<Vec<_>>();
  let newest_first = match (times.first(), times.last()) {
    (Some(a), Some(b)) if a != b => a > b,
    _ => {
      // Timestamps may be rounded to a second or absent. Only a known
      // prompt/ID in front of the old boundary warrants reversing order.
      let anchor = rows
        .iter()
        .position(|v| is_sent(v) || (is_user(v) && !is_old(v) && room::matches_echo(v, meta)));
      let old = rows.iter().position(|v| is_old(v));
      matches!((anchor,old), (Some(a),Some(b)) if a<b)
    }
  };
  if newest_first {
    rows.reverse();
  }
  let sent = rows.iter().position(|v| is_sent(v));
  let boundary = rows.iter().rposition(|v| is_old(v));
  let trusted_after = after_query && sent_id.is_some() && boundary.is_none();
  let mut start = sent.or(boundary).map_or(0, |i| i + 1);
  let mut anchored = sent.is_some() || trusted_after || boundary.is_some();
  let mut echo = sent;
  if sent.is_none() {
    if let Some(i) = rows[start..]
      .iter()
      .position(|v| is_user(v))
      .map(|i| i + start)
    {
      let created = parse_dot_item_created_at_ms(rows[i]);
      let timed = meta.submitted_at_ms > 0
        && created > 0
        && created.saturating_add(2000) >= meta.submitted_at_ms;
      if room::matches_echo(rows[i], meta)
        && (anchored || timed)
        && (created == 0 || meta.submitted_at_ms == 0 || timed)
      {
        start = i + 1;
        echo = Some(i);
        anchored = true;
      } else if !trusted_after
        || (start..i).any(|n| {
          // A server that ignored the cursor can return an old, undated
          // fragment before an unrelated user. Fall back to the full page.
          let t = parse_dot_item_created_at_ms(rows[n]);
          t == 0 || t.saturating_add(2000) < meta.submitted_at_ms
        })
      {
        anchored = false;
      }
    }
  }
  let echoed_id = echo.and_then(|i| rows[i]["id"].as_str());
  let echoed_req = echo
    .and_then(|i| rows[i]["request_id"].as_str())
    .filter(|s| !s.is_empty());
  let mut candidates = Vec::new();
  let mut next_user = false;
  for v in rows.iter().skip(start).copied() {
    if is_old(v) {
      continue;
    }
    if is_user(v) {
      next_user = true;
      continue;
    }
    let created = parse_dot_item_created_at_ms(v);
    let parent = v["reply_to_id"].as_str();
    let matches_parent = parent.is_some() && (parent == sent_id || parent == echoed_id);
    let correlated = same_request(v)
      || sent_id.is_some_and(|s| v["id"].as_str() == Some(s))
      || matches_parent
      || echoed_req.is_some_and(|s| v["request_id"].as_str() == Some(s));
    if created > 0 && created.saturating_add(2000) < meta.submitted_at_ms && !correlated {
      continue;
    }
    if parent.is_some()
      && !matches_parent
      && !same_request(v)
      && (v["reply_to_message_id"].is_string() || v["in_reply_to"].is_string())
    {
      continue;
    }
    // Some servers ignore `after` and return only an old assistant row.
    // Without an echo, baseline, parent or timestamp, verify via the full
    // page before handing an otherwise unidentifiable fragment to the UI.
    let cursor_only = trusted_after && echo.is_none();
    if !correlated
      && (next_user || !anchored || (cursor_only && (created == 0 || meta.submitted_at_ms == 0)))
    {
      continue;
    }
    candidates.push(v);
  }
  let mut result = collect_room_reply(candidates, meta);
  if result.diagnostic.is_none()
    && !result.in_progress
    && result.messages.is_empty()
    && !items.is_empty()
  {
    // An empty but valid page at the right boundary means we are still
    // waiting. Keep the pending receipt without reporting a failed read.
    result.diagnostic = if normalized.is_empty() {
      Some("Dot 返回了无法解析的消息条目".into())
    } else if !anchored {
      Some("Dot 历史中未找到本轮请求或发送前的消息边界".into())
    } else if next_user {
      Some("本轮还没有匹配的回复，已排除后续轮次".into())
    } else {
      None
    };
  }
  result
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
  if meta.room_id.is_empty()
    || !meta
      .room_id
      .bytes()
      .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b':'))
  {
    return ProtocolOutcome::FallbackWebView("Dot 原请求缺少有效房间标识".into());
  }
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
    let Some(items) = room::list(&page) else {
      let detail =
        room::auth_or_error_detail(&page).unwrap_or_else(|| "返回格式缺少消息列表".into());
      if after {
        cursor_failure = Some(detail);
        continue;
      }
      return ProtocolOutcome::FallbackWebView(format!("Dot 消息查询失败：{detail}"));
    };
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
    if !after {
      return ProtocolOutcome::Ok(snap);
    }
  }
  ProtocolOutcome::Ok(RoomReplySnapshot::default())
}

pub(super) fn asb_reply(value: &Value, meta: &DotFollowupMeta) -> RoomReplySnapshot {
  let value = value
    .get("result")
    .or_else(|| value.get("data"))
    .unwrap_or(value);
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
          || turn["client_user_message_id"].as_str() == Some(&meta.sent_req_id)
          || turn["items"]
            .get("values")
            .unwrap_or(&turn["items"])
            .as_array()
            .is_some_and(|items| {
              items.iter().any(|item| {
                [
                  "/userMessage/clientUserMessageId",
                  "/user_message/client_user_message_id",
                  "/userMessage/id",
                ]
                .iter()
                .any(|k| item.pointer(k).and_then(Value::as_str) == Some(&meta.sent_req_id))
              })
            })))
  }) else {
    return RoomReplySnapshot::default();
  };
  if matches!(
    turn["status"].as_str(),
    Some("failed" | "cancelled" | "error")
  ) {
    return RoomReplySnapshot {
      diagnostic: Some(format!(
        "Dot 生成失败：{}",
        room::auth_or_error_detail(turn).unwrap_or_else(|| "服务端已终止该轮".into())
      )),
      ..Default::default()
    };
  }
  let messages = parse_read_thread_messages(&serde_json::json!({"turns":[turn]}))
    .into_iter()
    .filter(|msg| msg.role == "assistant")
    .map(|msg| DotRoomMessage {
      id: if msg.id.starts_with("dot-a-") {
        format!(
          "asb-{}-{}",
          turn["id"].as_str().unwrap_or(&meta.sent_req_id),
          msg.id
        )
      } else {
        msg.id
      },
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
    diagnostic: None,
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
  fn accepted_echo_without_a_reply_is_pending_not_a_failed_read() {
    let rows = [
      json!({"id":"base","role":"assistant","content":"old"}),
      json!({"id":"replaced","request_id":"server","role":"user","content":"Hi"}),
    ];
    let pending = confirmed_reply(&rows, &meta(), false);
    assert!(pending.messages.is_empty() && pending.diagnostic.is_none());
    assert!(confirmed_reply(&[json!(null)], &meta(), false)
      .diagnostic
      .is_some());
    let alien = [json!({"id":"other","role":"user","content":"other prompt"})];
    assert!(confirmed_reply(&alien, &meta(), false).diagnostic.is_some());
  }

  #[test]
  fn cursor_alone_cannot_claim_an_undated_reply_without_a_boundary() {
    let row = json!({"id":"fragment","role":"assistant","content":"ambiguous"});
    assert!(confirmed_reply(std::slice::from_ref(&row), &meta(), true)
      .messages
      .is_empty());
    let echo = json!({"id":"sent","role":"user","content":"Hi"});
    assert_eq!(confirmed_reply(&[echo, row], &meta(), false).text, "ambiguous");
    let direct = json!({"id":"new","request_id":"local","role":"assistant","content":"ours"});
    assert_eq!(confirmed_reply(&[direct], &meta(), true).text, "ours");
  }

  #[test]
  fn ignored_cursor_cannot_adopt_an_undated_fragment_before_another_user() {
    let rows = vec![
      json!({"id":"old","role":"assistant","content":"stale"}),
      json!({"id":"other","role":"user","content":"unrelated"}),
      json!({"id":"reply","role":"assistant","content":"not ours"}),
    ];
    assert!(confirmed_reply(&rows, &meta(), true).text.is_empty());
    let legitimate = vec![
      json!({"id":"valid","role":"assistant","content":"right","created_at":2001}),
      rows[1].clone(),
      rows[2].clone(),
    ];
    assert_eq!(confirmed_reply(&legitimate, &meta(), true).text, "right");
  }

  #[test]
  fn asb_claims_exact_turn_only() {
    let value = json!({"thread":{"turns":[
      {"id":"sent","items":[{"agentMessage":{"text":"right"}}]},
      {"id":"later","items":[{"agentMessage":{"text":"wrong"}}]}
    ]}});
    assert_eq!(asb_reply(&value, &meta()).text, "right");
  }

  #[test]
  fn roleless_matching_request_empty_raw_and_split_parts_are_not_silenced() {
    let page = json!({"data":{"messages":{"items":[
      {"messageId":"base","author":{"role":"assistant"},"content":"prior"},
      {"message":{"id":"sent","author":{"role":"user"},"content":{"parts":["Hi"]}}},
      {"message_id":"new","requestId":"local","rawMessages":[],
       "generation":{"status":"completed"},"content":{"parts":["第一段",{"text":"第二段"}]}},
      {"message_id":"new","requestId":"local","generation":{"status":"completed"},"content":"duplicate"},
      {"id":"prior-request","role":"assistant","reply_to_message_id":"other","content":"not ours"},
      {"id":"hidden","role":"assistant","raw_messages":[{"channel":"analysis","author":{"role":"assistant"},"content":{"text":"private"}}],"content":"never render"},
      {"id":"next","author":{"role":"user"},"content":"later"},
      {"id":"later","role":"assistant","content":"different turn"}
    ]}}});
    let rows = room::list(&page).unwrap();
    let result = confirmed_reply(rows, &meta(), false);
    assert_eq!(result.text, "第一段\n第二段");
    assert_eq!(result.messages.len(), 1);
    assert_eq!(
      room::ack_id(&json!({"id":"transaction","data":{"message":{"id":"sent"}}})).unwrap(),
      "sent"
    );
    assert_eq!(
      room::baseline(&rows[..2]),
      HashSet::from(["base".into(), "sent".into()])
    );
  }

  #[test]
  fn no_timestamps_reversed_rewritten_ids_and_attachment_only() {
    let rows = vec![
      json!({"message":{"id":84,"role":"assistant","content":"secondary"}}),
      json!({"message":{"id":83,"role":"assistant","raw_messages":[],"attachments":[{"id":"file-test-image","mime_type":"image/png","name":"drawing.png"}]}}),
      json!({"message":{"id":82,"role":"user","requestId":"server","content":{"parts":[{"text":"Hi"}]}}}),
      json!({"id":"base","content":"old","role":"assistant"}),
    ];
    let result = confirmed_reply(&rows, &meta(), false);
    assert_eq!(result.text, "secondary");
    assert_eq!(result.messages.len(), 2);
    assert_eq!(result.messages[0].id, "83");
    assert_eq!(result.media.len(), 1);
  }

  #[test]
  fn redirected_ack_and_visible_reply_with_matching_id_are_not_consumed_as_echo() {
    let rows = vec![
      json!({"id":"base","role":"assistant","content":"old"}),
      json!({"id":"sent","request_id":"local","role":"assistant","content":"accepted"}),
    ];
    assert_eq!(confirmed_reply(&rows, &meta(), false).text, "accepted");
    let failed = vec![
      json!({"id":"failed","role":"assistant","request_id":"local",
      "generation":{"status":"failed","error":{"message":"server unavailable"}}}),
    ];
    let result = confirmed_reply(&failed, &meta(), false);
    assert!(result.text.is_empty());
    assert!(result.diagnostic.unwrap().contains("server unavailable"));
  }

  #[test]
  fn accepts_legacy_receipt_and_handles_timezone_offsets() {
    let receipt: DotFollowupMeta =
      serde_json::from_value(json!({"roomId":"sample","sentReqId":"abc"})).unwrap();
    assert_eq!(receipt.room_id, "sample");
    assert!(receipt.sent_msg_id.is_none());
    assert_eq!(
      parse_dot_item_created_at_ms(&json!({"created_at":"2026-12-16T16:00:00.750-07:00"})),
      parse_dot_item_created_at_ms(&json!({"created_at":"2026-12-16T23:00:00.750Z"}))
    );
    assert_eq!(
      parse_dot_item_created_at_ms(&json!({"created_at_ms":"2000123"})),
      2000123
    );
    assert!(
      room::auth_or_error_detail(&json!({"message":"Bad https://example.invalid/path"})).is_none()
    );
  }
}
