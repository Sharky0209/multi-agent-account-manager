//! Read-only Muse session picker for the mobile account page.
use super::*;
use serde_json::json;

fn flag(row: &Value, fields: &[&str]) -> bool {
  fields
    .iter()
    .any(|k| row[*k].as_bool().unwrap_or(false) || row[*k].as_u64().unwrap_or(0) > 0)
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
  Some(link.to_string())
}

fn drawer_rows(val: &Value) -> Result<Vec<Value>, String> {
  let root = unwrap_muse_api_result(val)?;
  let data = root.get("data").unwrap_or(root);
  let rows = data
    .get("sessions")
    .or_else(|| data.get("items"))
    .unwrap_or(data)
    .as_array()
    .ok_or("Muse 会话列表格式异常")?;
  let mut seen = HashSet::new();
  let mut out = Vec::new();
  let main_id = string(
    data,
    &["main_session_id", "mainSessionId", "primary_session_id"],
  );
  let explicit_main = data.get("main_session").or_else(|| data.get("mainSession"));
  for row in explicit_main.into_iter().chain(rows.iter()) {
    if flag(
      row,
      &[
        "deleted",
        "archived",
        "is_archived",
        "isDeleted",
        "isArchived",
      ],
    ) {
      continue;
    }
    let primary = explicit_main.is_some_and(|m| std::ptr::eq(m, row))
      || flag(row, &["main", "is_main", "isMain", "primary", "is_default"])
      || string(row, &["type", "kind", "session_type"])
        .is_some_and(|s| matches!(s, "main" | "primary" | "default"));
    let id = match string(row, &["session_id", "sessionId", "id"]) {
      Some(id) => id,
      None if primary => "main",
      None => continue,
    };
    let primary =
      primary || main_id == Some(id) || matches!(id, "main" | "default" | "primary" | "root" | "0");
    if (!primary && !valid_side_session_id(id)) || id.len() > 256 || !seen.insert(id.to_string()) {
      continue;
    }
    let title = string(row, &["title", "name", "display_name"]).unwrap_or(if primary {
      "主聊"
    } else {
      "未命名旁聊"
    });
    let url = string(
      row,
      &["web_url", "webUrl", "deep_link", "deepLink", "url", "href"],
    )
    .and_then(validated_link);
    let pinned = flag(
      row,
      &[
        "pinned",
        "is_pinned",
        "isPinned",
        "pinned_at_ms",
        "pinnedAt",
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
      ],
    );
    out.push(
      json!({"id":id,"title":title.chars().take(160).collect::<String>(),"main":primary,
      "detail":if primary{"主聊"}else{"旁聊"},"pinned":pinned,"unread":unread,"link":url}),
    );
  }
  if !out.iter().any(|row| row["main"] == true) {
    out.push(json!({"id":main_id.unwrap_or("main"),"title":"主聊","detail":"主聊","main":true,"pinned":false,"unread":false,"link":format!("{MUSE_ORIGIN}/")}));
  }
  out.sort_by_key(|row| (row["pinned"] != true, row["main"] != true));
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
    assert_eq!(rows[0]["id"], "s2");
    assert_eq!(rows[0]["unread"], true);
    assert_eq!(rows[0]["link"], "https://muse.ai/c/s2");
    assert_eq!(rows[1]["main"], true);
    assert!(rows[2]["link"].is_null());
    assert!(validated_link("javascript:void(0)").is_none());
  }
}
