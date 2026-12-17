//! Canonical room fields. TBO sends different shapes for a room preview,
//! a POST acknowledgement and a paged history. Normalize all three before
//! comparing IDs, never a "last message" without the originating turn.
use super::*;

fn scalar(v: &Value) -> Option<String> {
  non_empty_str(Some(v)).or_else(|| v.as_u64().map(|n| n.to_string()))
}

fn field(v: &Value, paths: &[&str]) -> Option<String> {
  paths.iter().find_map(|path| scalar(v.pointer(path)?))
}

pub(super) fn ack_id(page: &Value) -> Option<String> {
  // Prefer the actual posted message ID over envelope / transaction IDs.
  field(
    page,
    &[
      "/data/message/id",
      "/data/item/id",
      "/message/id",
      "/item/id",
      "/data/message_id",
      "/message_id",
      "/messageId",
      "/result/message/id",
      "/result/id",
      "/data/id",
      "/id",
    ],
  )
}

pub(super) fn visible(row: &Value) -> bool {
  ![
    "/metadata/is_hidden",
    "/metadata/hidden",
    "/metadata/is_visually_hidden_from_conversation",
    "/is_hidden",
    "/hidden",
    "/deleted",
  ]
  .iter()
  .any(|k| row.pointer(k).and_then(Value::as_bool) == Some(true))
    && !matches!(
      row["channel"].as_str(),
      Some("analysis" | "reasoning" | "internal")
    )
    && row
      .get("deleted_at")
      .is_none_or(|v| v.is_null() || v.as_str() == Some(""))
}

pub(super) fn role(row: &Value) -> &str {
  match row["role"]
    .as_str()
    .filter(|s| !s.is_empty())
    .or_else(|| row.pointer("/author/role")?.as_str())
    .or_else(|| row.pointer("/sender/role")?.as_str())
    .unwrap_or("")
  {
    "user" | "human" | "USER" => "user",
    "assistant" | "bot" | "aeon" | "ASSISTANT" | "agent" => "assistant",
    other => other,
  }
}

pub(super) fn text(row: &Value) -> String {
  let content = &row["content"];
  if let Some(t) = non_empty_str(Some(content))
    .or_else(|| non_empty_str(content.get("text")))
    .or_else(|| non_empty_str(row.get("text")))
  {
    return t;
  }
  content
    .get("parts")
    .unwrap_or(content)
    .as_array()
    .into_iter()
    .flatten()
    .filter(|part| {
      visible(part)
        && !matches!(
          part["type"].as_str(),
          Some("reasoning" | "analysis" | "tool_call")
        )
    })
    .filter_map(|part| non_empty_str(Some(part)).or_else(|| non_empty_str(part.get("text"))))
    .collect::<Vec<_>>()
    .join("\n")
}

pub(super) fn list(page: &Value) -> Option<&[Value]> {
  let paths = [
    "",
    "/items",
    "/messages",
    "/messages/items",
    "/data/items",
    "/data/messages/items",
    "/data/messages",
    "/data",
    "/result/items",
    "/result/messages",
    "/room/messages",
    "/latest_messages",
  ];
  paths
    .iter()
    .find_map(|path| page.pointer(path)?.as_array().map(Vec::as_slice))
}

pub(super) fn normalized(item: &Value) -> Option<Value> {
  let mut row = item.as_object()?.clone();
  if let Some(nested) = item.get("message").and_then(Value::as_object) {
    for (k, v) in nested {
      row.insert(k.clone(), v.clone());
    }
  }
  let mut v = Value::Object(row);
  for (key, fields) in [
    (
      "id",
      &[
        "/id",
        "/message_id",
        "/messageId",
        "/uuid",
        "/generation/message_id",
        "/raw_messages/0/id",
      ][..],
    ),
    (
      "request_id",
      &[
        "/request_id",
        "/requestId",
        "/metadata/request_id",
        "/generation/request_id",
        "/generation/requestId",
        "/idempotency_token",
      ],
    ),
    (
      "account_user_id",
      &[
        "/account_user_id",
        "/accountUserId",
        "/sender/account_user_id",
        "/author/account_user_id",
      ],
    ),
    (
      "sender_aeon_id",
      &[
        "/sender_aeon_id",
        "/senderAeonId",
        "/sender/aeon_id",
        "/aeon_id",
      ],
    ),
    (
      "reply_to_id",
      &[
        "/reply_to_id",
        "/reply_to_message_id",
        "/in_reply_to",
        "/parent_message_id",
        "/parent_id",
        "/generation/user_message_id",
        "/metadata/parent_id",
      ],
    ),
  ] {
    if let Some(value) = field(&v, fields) {
      v[key] = Value::String(value);
    }
  }
  if let Some(raw) = v["rawMessages"].as_array().cloned() {
    v["raw_messages"] = raw.into();
  }
  let explicit = role(&v);
  if !explicit.is_empty() {
    v["role"] = explicit.to_string().into();
  } else if let Some(raw) = v["raw_messages"].as_array() {
    let assistant = raw.iter().any(|m| role(m) == "assistant" && visible(m));
    if assistant {
      v["role"] = "assistant".into();
    } else if let Some(user) = raw.iter().find(|m| role(m) == "user" && visible(m)) {
      let t = text(user);
      v["role"] = "user".into();
      if !t.is_empty() {
        v["content"] = t.into();
      }
    }
  }
  // A stable transport identifier is needed for de-duplication even when an
  // intermediary exposes a generation with no top-level message ID.
  if !v["id"].is_string() {
    let ts = parse_dot_item_created_at_ms(&v);
    if let Some(id) = field(&v, &["/generation/id", "/generation_id"]) {
      v["id"] = format!("generation-{id}").into();
    } else if let Some(req) = field(&v, &["/request_id"]) {
      v["id"] = format!("request-{req}-{}-{ts}", role(&v)).into();
    } else if ts > 0 && !text(&v).is_empty() {
      let digest = followup::fingerprint(&text(&v));
      v["id"] = format!("message-{ts}-{digest}").into();
    }
  }
  Some(v)
}

pub(super) fn baseline(rows: &[Value]) -> HashSet<String> {
  rows
    .iter()
    .filter_map(normalized)
    .filter_map(|m| non_empty_str(m.get("id")))
    .collect()
}

pub(super) fn matches_echo(row: &Value, meta: &DotFollowupMeta) -> bool {
  !meta.prompt_digest.is_empty() && followup::fingerprint(&text(row)) == meta.prompt_digest
}

pub(super) fn generation(row: &Value) -> &str {
  row
    .pointer("/generation/status")
    .and_then(Value::as_str)
    .or_else(|| row["status"].as_str())
    .unwrap_or_default()
}

pub(super) fn auth_or_error_detail(value: &Value) -> Option<String> {
  let message = field(
    value,
    &[
      "/detail/message",
      "/error/message",
      "/message",
      "/detail",
      "/error/code",
      "/code",
    ],
  )?;
  let lower = message.to_ascii_lowercase();
  if [
    "bearer ",
    "authorization",
    "cookie",
    "token=",
    "secret",
    "password",
    "https://",
    "http://",
    "eyj",
  ]
  .iter()
  .any(|needle| lower.contains(needle))
  {
    return None;
  }
  Some(
    message
      .split_whitespace()
      .collect::<Vec<_>>()
      .join(" ")
      .chars()
      .take(180)
      .collect(),
  )
}
