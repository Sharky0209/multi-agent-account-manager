//! Read-only Muse session picker for the mobile account page.
use super::*;
use serde_json::json;

fn flag(row: &Value, fields: &[&str]) -> bool {
  fields.iter().any(|k| match &row[*k] {
    Value::Bool(b) => *b,
    Value::Number(n) => n.as_f64().is_some_and(|n| n > 0.0),
    Value::String(v) => {
      v == "true"
        || v.parse::<u64>().is_ok_and(|n| n > 0)
        || chrono::DateTime::parse_from_rfc3339(v).is_ok()
    }
    _ => false,
  })
}

fn string<'a>(row: &'a Value, fields: &[&str]) -> Option<&'a str> {
  fields
    .iter()
    .find_map(|key| row[*key].as_str().map(str::trim).filter(|s| !s.is_empty()))
}

fn validated_link(raw: &str) -> Option<String> {
  let origin = url::Url::parse(MUSE_ORIGIN).ok()?;
  let link = origin.join(raw).ok()?;
  if link.scheme() != "https"
    || !matches!(link.host_str(), Some("muse.ai" | "www.muse.ai"))
    || !link.username().is_empty()
    || link.password().is_some()
    || link.port().is_some()
  {
    return None;
  }
  if !matches!(
    link.path().split('/').nth(1)?,
    "" | "chat" | "c" | "s" | "session" | "sessions" | "conversation" | "conversations"
  ) {
    return None;
  }
  Some(link.to_string())
}

fn drawer_rows(val: &Value) -> Result<Vec<Value>, String> {
  let root = unwrap_muse_api_result(val)?;
  let data = root.get("data").unwrap_or(root);
  let groups: Vec<_> = [
    "sessions",
    "items",
    "list",
    "side_sessions",
    "sideSessions",
    "side_chats",
    "sideChats",
    "chats",
  ]
  .iter()
  .filter_map(|key| data.get(*key))
  .chain(data.as_array().map(|_| data))
  .collect();
  let mut rows = Vec::new();
  for group in groups {
    if let Some(array) = group.as_array() {
      rows.extend(array.iter().map(|row| (row, None)));
    } else if let Some(map) = group.as_object() {
      rows.extend(map.iter().map(|(id, row)| (row, Some(id.as_str()))));
    }
  }
  let supplied = rows.len();
  let explicit_main = ["main_session", "mainSession", "main", "primary"]
    .iter()
    .find_map(|name| data.get(*name).filter(|v| v.is_object()));
  if explicit_main.is_none()
    && supplied == 0
    && !data.is_array()
    && ![
      "items",
      "sessions",
      "list",
      "side_sessions",
      "sideSessions",
      "side_chats",
      "sideChats",
      "chats",
    ]
    .iter()
    .any(|key| {
      data
        .get(*key)
        .is_some_and(|v| v.is_array() || v.is_object())
    })
  {
    return Err("Muse 未返回可识别的会话列表，请刷新或使用网页菜单".into());
  }
  let mut seen = HashSet::new();
  let mut out = Vec::new();
  let main_id = string(
    data,
    &["main_session_id", "mainSessionId", "primary_session_id"],
  );
  let mut skipped_invalid = false;
  for (item, map_id) in explicit_main.into_iter().map(|v| (v, None)).chain(rows) {
    let row = item
      .get("session")
      .filter(|s| s.is_object())
      .unwrap_or(item);
    if flag(
      row,
      &[
        "deleted",
        "archived",
        "is_archived",
        "isDeleted",
        "isArchived",
        "deleted_at",
        "archived_at",
        "archivedAt",
        "deletedAt",
      ],
    ) {
      continue;
    }
    let primary = explicit_main.is_some_and(|m| std::ptr::eq(m, item))
      || flag(
        row,
        &[
          "main",
          "is_main",
          "isMain",
          "primary",
          "is_default",
          "isPrimary",
          "isDefault",
        ],
      )
      || string(row, &["type", "kind", "session_type"])
        .is_some_and(|s| matches!(s, "main" | "primary" | "default"));
    let numeric = ["id", "session_id", "sessionId"]
      .iter()
      .find_map(|k| row[*k].as_u64())
      .map(|n| n.to_string());
    let id = match string(row, &["session_id", "sessionId", "id", "sid", "uuid"])
      .or(numeric.as_deref())
      .or(map_id)
    {
      Some(id) => id,
      None if primary => "main",
      None => {
        skipped_invalid = true;
        continue;
      }
    };
    let primary =
      primary || main_id == Some(id) || matches!(id, "main" | "default" | "primary" | "root" | "0");
    if (!primary && !valid_side_session_id(id)) || id.len() > 256 {
      skipped_invalid = true;
      continue;
    }
    if !seen.insert(id.to_string()) {
      continue;
    }
    let title = string(
      row,
      &[
        "title",
        "name",
        "display_name",
        "displayName",
        "session_title",
      ],
    )
    .unwrap_or(if primary {
      "主聊天"
    } else {
      "未命名旁聊"
    });
    let url = string(
      row,
      &["web_url", "webUrl", "deep_link", "deepLink", "url", "href"],
    )
    .and_then(validated_link)
    .filter(|link| parse_muse_session_id_from_thread_url(link).is_none_or(|sid| sid == id))
    .filter(|link| primary || !link.ends_with("muse.ai/"));
    let pinned = flag(
      row,
      &[
        "pinned",
        "is_pinned",
        "isPinned",
        "pinned_at_ms",
        "pinnedAt",
        "pinned_at",
        "pinnedAtMs",
        "pin",
      ],
    );
    let unread = flag(
      row,
      &[
        "unread",
        "has_unread",
        "hasUnread",
        "unread_count",
        "unreadCount",
        "is_unread",
        "isUnread",
        "unread_message_count",
        "unreadMessageCount",
      ],
    );
    let pinned = pinned || flag(item, &["pinned", "is_pinned", "pinned_at", "pinnedAt"]);
    let unread = unread || flag(item, &["unread", "unread_count", "hasUnread"]);
    let when = [
      "updated_at_ms",
      "updatedAtMs",
      "updated_at",
      "updatedAt",
      "last_activity_at",
      "last_message_at",
    ]
    .iter()
    .find_map(|key| {
      let v = &row[*key];
      v.as_i64()
        .or_else(|| v.as_str()?.parse::<i64>().ok())
        .map(|n| {
          if n < 10000000000 {
            n.saturating_mul(1000)
          } else {
            n
          }
        })
        .or_else(|| {
          chrono::DateTime::parse_from_rfc3339(v.as_str()?)
            .ok()
            .map(|d| d.timestamp_millis())
        })
    })
    .filter(|n| *n > 0)
    .and_then(chrono::DateTime::from_timestamp_millis)
    .map(|d| {
      d.with_timezone(&chrono::Local)
        .format("%m-%d %H:%M")
        .to_string()
    });
    out.push(
      json!({"id":id,"title":title.chars().take(160).collect::<String>(),"main":primary,"when":when,
      "detail":if primary{"主聊天"}else{"旁聊"},"pinned":pinned,"unread":unread,"link":url}),
    );
  }
  if skipped_invalid && out.is_empty() {
    return Err("会话缺少有效标识，请刷新列表后重试".into());
  }
  if !out.iter().any(|row| row["main"] == true) {
    out.push(json!({"id":main_id.unwrap_or("main"),"title":"主聊天","detail":"主聊天","main":true,"pinned":false,"unread":false,"link":format!("{MUSE_ORIGIN}/")}));
  }
  out.sort_by_key(|row| (row["main"] != true, row["pinned"] != true));
  Ok(out)
}

#[cfg(mobile)]
pub(crate) async fn list_sessions(
  proxy: Option<&url::Url>,
  cookie: &str,
) -> Result<Vec<Value>, String> {
  let client = build_protocol_http_client(proxy, 25)?;
  let mut conn = match connect_muse_noise(&client, proxy, cookie).await {
    ProtocolOutcome::Ok(conn) => conn,
    ProtocolOutcome::NeedsAuth(_) => return Err("Muse 登录已过期，请重新登录".into()),
    _ => return Err("无法连接 Muse，请检查网络与账号代理".into()),
  };
  let (status, val) = conn
    .unary_json(
      SERVICE_DAEMON,
      "GET",
      "/api/session/list",
      &[],
      Duration::from_secs(12),
    )
    .await
    .map_err(|_| "Muse 会话列表请求失败")?;
  if !(200..300).contains(&status) {
    return Err(format!("Muse 会话列表返回 HTTP {status}"));
  }
  drawer_rows(&val)
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn native_muse_rows_filter_archives_sort_pins_and_reject_foreign_links() {
    let rows=drawer_rows(&json!({"result":{"data":{"sessions":[
      {"id":"gone","archived":true},{"sessionId":"s1","title":"A","deepLink":"https://muse.ai.example.test/x"},
      {"session_id":"s2","title":"B","is_pinned":true,"unread_count":3,"url":"/c/s2"}]}}})).unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[1]["id"], "s2");
    assert_eq!(rows[1]["unread"], true);
    assert_eq!(rows[1]["link"], "https://muse.ai/c/s2");
    assert_eq!(rows[0]["main"], true);
    assert!(rows[2]["link"].is_null());
    assert!(validated_link("javascript:void(0)").is_none());
  }

  #[test]
  fn split_sidebar_envelopes_preserve_markers_and_ids() {
    let rows = drawer_rows(&json!({"result":{"data":{
      "mainSession":{"id":"head","title":"主聊天"},
      "sideSessions":[{"session":{"id":27,"displayName":"图片","updatedAt":1700400200000i64},
        "pinnedAt":"2026-10-03T15:59:09Z","unread_count":"1"},{"sid":"nested","href":"/chat/other"}],
      "sessions":{"old":{"archived_at":"2026-10-03T15:59:09Z"},"later":{"name":"笔记","href":"/logout"}}
    }}})).unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["id"], "head");
    assert_eq!(rows[1]["id"], "27");
    assert!(rows[1]["when"].is_string() && rows[1]["pinned"] == true && rows[1]["unread"] == true);
    assert!(rows.iter().all(|item| item["link"].is_null()));
    assert!(drawer_rows(&json!({"sessions":[{"bogus":1}]})).is_err());
    assert!(drawer_rows(&json!({"error":"offline"})).is_err());
  }
}
