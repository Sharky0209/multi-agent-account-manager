//! Some clients receive only {ok: true} from auth/check. Check the same
//! first-party page bootstrap used by Muse itself; do not request a VM,
//! wake an agent or enter any session in order to resolve a portrait.
use super::*;

fn from_page_data(value: &Value, depth: usize) -> Option<String> {
  if depth > 7 {
    return None;
  }
  if let Some(rows) = value.as_array() {
    // React Flight nodes have component props in slot three. An arbitrary
    // list can contain chat participants and may never be treated as self.
    if rows.first().and_then(Value::as_str) == Some("$") {
      return from_page_data(rows.get(3)?, depth + 1);
    }
    return None;
  }
  let obj = value.as_object()?;
  for key in [
    "hatch",
    "agent",
    "hatchProfile",
    "hatch_profile",
    "assistant",
    "companion",
    "viewer",
    "currentUser",
    "current_user",
    "me",
    "profile",
    "user",
    "account",
    "hatchAvatar",
    "hatch_avatar",
  ] {
    if let Some(node) = obj.get(key) {
      let identity = if matches!(key, "hatchAvatar" | "hatch_avatar") {
        serde_json::json!({"hatchAvatar":node})
      } else {
        serde_json::json!({"profile":node})
      };
      if let Some(pic) = crate::portrait::identity_url(&identity) {
        return Some(pic);
      }
    }
  }
  for k in [
    "props",
    "pageProps",
    "initialState",
    "session",
    "data",
    "result",
    "initialData",
    "children",
  ] {
    if let Some(url) = obj.get(k).and_then(|n| from_page_data(n, depth + 1)) {
      return Some(url);
    }
  }
  None
}

fn from_document(html: &str) -> Option<String> {
  // Do not match strings in message text or execute script sources.
  for tag in html.split("<script").skip(1) {
    let Some((attrs, rest)) = tag.split_once('>') else {
      continue;
    };
    let Some((data, _)) = rest.split_once("</script>") else {
      continue;
    };
    if attrs.contains("__NEXT_DATA__") {
      if let Some(pic) = serde_json::from_str::<Value>(data.trim())
        .ok()
        .and_then(|v| from_page_data(&v, 0))
      {
        return Some(pic);
      }
    }
    let Some((_, data)) = data.split_once("self.__next_f.push(") else {
      continue;
    };
    let Some((data, _)) = data.rsplit_once(')') else {
      continue;
    };
    let Ok(bootstrap) = serde_json::from_str::<Value>(data) else {
      continue;
    };
    let Some(text) = bootstrap.get(1).and_then(Value::as_str) else {
      continue;
    };
    for line in text.lines() {
      let Some((_, chunk)) = line.split_once(':') else {
        continue;
      };
      if let Some(pic) = serde_json::from_str::<Value>(chunk)
        .ok()
        .and_then(|v| from_page_data(&v, 0))
      {
        return Some(pic);
      }
    }
  }
  None
}

pub(crate) async fn profile_image(
  proxy: Option<&url::Url>,
  cookie: &str,
  identity: &Value,
) -> Option<String> {
  let provider = crate::providers::ProviderId::muse();
  let photo = crate::portrait::identity_url(identity);
  if let Some(pic) = crate::protocol_client::account_avatar(proxy, &provider, cookie, photo).await {
    return Some(pic);
  }
  let client = build_protocol_http_client(proxy, 9).ok()?;
  let mut page = client
    .get(format!("{MUSE_ORIGIN}/"))
    .headers(muse_headers(cookie))
    .header(reqwest::header::CACHE_CONTROL, "no-cache")
    .send()
    .await
    .ok()?;
  if !page.status().is_success()
    || page.url().origin() != url::Url::parse(MUSE_ORIGIN).ok()?.origin()
  {
    return None;
  }
  let bytes = crate::protocol_client::read_media_bytes(&mut page, 3 * 1024 * 1024).await?;
  let pic = from_document(std::str::from_utf8(&bytes).ok()?);
  crate::protocol_client::account_avatar(proxy, &provider, cookie, pic).await
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn muse_page_uses_own_profile_without_contact_or_history_images() {
    let html = r#"<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"messages":[{"user":{"image":"/wrong.png"}}],"initialState":{"hatch":{"avatar":{"static":{"url":"/mine.png"}}}}}}}</script>"#;
    assert_eq!(from_document(html).as_deref(), Some("/mine.png"));
    let text = r#"<script>self.__next_f.push([1,"1:[\"$\",\"$a\",null,{\"currentUser\":{\"avatarUrl\":\"/me\"}}]\n"])</script>"#;
    assert_eq!(from_document(text).as_deref(), Some("/me"));
    assert_eq!(
      from_document(
        r#"<script id="__NEXT_DATA__">{"messages":[{"user":{"image":"/x"}}]}</script>"#
      ),
      None
    );
  }
}
