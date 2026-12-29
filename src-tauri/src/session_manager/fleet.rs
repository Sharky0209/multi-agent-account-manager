use super::*;
use crate::protocol_muse::fleet;
use serde_json::Value;

fn watchers() -> &'static tokio::sync::Mutex<HashMap<String, String>> {
  static TOKENS: std::sync::OnceLock<tokio::sync::Mutex<HashMap<String, String>>> =
    std::sync::OnceLock::new();
  TOKENS.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

impl SessionManager {
  async fn fleet_identity(&self, key: &AccountKey) -> Result<(Option<url::Url>, String), String> {
    let locked = self.inner.lock().await;
    if !locked.conflicts.is_empty() || locked.store.pending_cleanup.contains(key) {
      return Err("请先处理账号冲突".into());
    }
    let a = locked
      .store
      .accounts
      .iter()
      .find(|a| {
        a.provider_id == key.provider_id
          && a.uuid == key.uuid
          && a.auth_state == AuthState::Authenticated
      })
      .ok_or("请选择已登录的 Muse 账号")?;
    Ok((
      Self::resolve_account_effective_proxy(&locked.store, a)?,
      a.alias.clone(),
    ))
  }

  pub(crate) async fn fleet_call(
    self: &Arc<Self>,
    app: &AppHandle,
    uuid: &str,
    action: &str,
    p: Value,
  ) -> Result<Value, String> {
    let key = AccountKey {
      provider_id: ProviderId::parse("muse").ok_or("Muse 不可用")?,
      uuid: normalize_uuid(uuid).ok_or("账号无效")?,
    };
    if action == "stop" {
      let mut watches = watchers().lock().await;
      if watches.get(uuid).map(String::as_str) == p["token"].as_str() {
        watches.remove(uuid);
      }
      return Ok(Value::Null);
    }
    let identity = self.fleet_identity(&key).await?;
    if action == "observe" {
      let token = p["token"]
        .as_str()
        .and_then(normalize_uuid)
        .ok_or("无效订阅")?;
      watchers().lock().await.insert(uuid.to_owned(), token);
    }
    #[cfg(mobile)]
    if action == "open" {
      let slug = p["slug"].as_str().ok_or("请选择空间")?;
      if !fleet::valid_slug(slug) {
        return Err("空间地址无效".into());
      }
      let url = format!("https://muse.ai/space/{slug}");
      self
        .switch_account_with_sidebar(app, key, false, false, Some(url))
        .await?;
      return Ok(Value::Null);
    }
    let cookie = self.read_protocol_cookie_header_for_key(app, &key).await?;
    if cookie.is_empty() || self.fleet_identity(&key).await? != identity {
      return Err("请重新确认 Muse 登录".into());
    }
    let proxy = identity.0.as_ref();
    if action == "observe" {
      let token = p["token"]
        .as_str()
        .and_then(normalize_uuid)
        .ok_or("无效订阅")?;
      let thread = p["thread"].as_str().unwrap_or("");
      if thread.len() > 2048 {
        return Err("会话地址无效".into());
      }
      let mut observer = Box::pin(fleet::observe(proxy, &cookie, thread, uuid, &token, app));
      loop {
        tokio::select! {
          value=&mut observer=>return value,
          _=tokio::time::sleep(std::time::Duration::from_secs(3))=>{
            let current=watchers().lock().await.get(uuid).cloned();
            if current.as_deref()!=Some(&token) ||
               self.fleet_identity(&key).await?!=identity{return Ok(Value::Null)}
          }
        }
      }
    }
    let result = match action {
      "spaces" => fleet::spaces(proxy, &cookie).await,
      "board" => tokio::time::timeout(
        std::time::Duration::from_secs(26),
        fleet::read_board(proxy, &cookie, p["sinceVersion"].as_u64()),
      )
      .await
      .map_err(|_| "舰队拉取超时")?,
      "handoff" => {
        let op = p["operationId"]
          .as_str()
          .and_then(normalize_uuid)
          .ok_or("操作编号无效")?;
        let text = p["prompt"]
          .as_str()
          .filter(|x| !x.trim().is_empty() && x.len() <= 32000)
          .ok_or("交接内容无效")?;
        let title = p["title"]
          .as_str()
          .filter(|x| !x.is_empty() && x.chars().count() <= 64)
          .ok_or("交接标题无效")?;
        fleet::handoff(&key.uuid, proxy, &cookie, text, title, &op, app).await
      }
      _ => Err("未知空间操作".into()),
    }?;
    if self.fleet_identity(&key).await? != identity {
      return Err("账号已切换，请重新进入".into());
    }
    Ok(result)
  }
}
