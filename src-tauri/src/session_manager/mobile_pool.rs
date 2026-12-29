//! One recency order for both native implementations. Oldest eligible page
//! leaves first. Pinned pages and the visible page survive a capacity change.
use super::*;
#[cfg(mobile)]
pub(super) static DARK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

#[derive(Clone, Default)]
pub(super) struct MobilePool {
  pub(super) recent: Vec<AccountKey>,
  pub(super) previous_foreground: Option<AccountKey>,
  pinned: HashSet<String>,
  revision: u64,
}

impl MobilePool {
  pub(super) fn forget(&mut self, key: &AccountKey) {
    if self.previous_foreground.as_ref() == Some(key) { self.previous_foreground = None; }
    self.recent.retain(|k| k != key);
    self.revision += 1;
  }

  fn trim(&mut self, limit: u8, active: Option<&AccountKey>) {
    while self.recent.len() > limit.clamp(1, 24) as usize {
      let Some(idx) = self
        .recent
        .iter()
        .position(|k| Some(k) != active && !self.pinned.contains(&k.uuid))
      else {
        break;
      };
      self.recent.remove(idx);
    }
    self.revision += 1;
  }

  pub(super) fn touch(&mut self, key: &AccountKey, limit: u8, active: Option<&AccountKey>) -> bool {
    self.recent.retain(|k| k != key);
    self.recent.push(key.clone());
    self.trim(limit, active);
    self.recent.contains(key)
  }

  pub(super) fn policy(&self) -> (u64, Vec<String>) {
    (
      self.revision,
      self.recent.iter().map(|k| k.uuid.clone()).collect(),
    )
  }
}

#[cfg(any(mobile, test))]
fn switch_status(
  auth: AuthState,
  expired: bool,
  unbound: bool,
  error: bool,
) -> (&'static str, &'static str) {
  match auth {
    AuthState::LoggedOut => ("auth", "需重新登录"),
    _ if expired => ("auth", "需重新登录"),
    _ if unbound => ("error", "需绑定节点"),
    _ if error => ("error", "连接异常"),
    AuthState::Authenticated => ("online", "在线"),
    AuthState::Unknown => ("unknown", "待核验"),
  }
}

#[cfg(mobile)]
impl SessionManager {
  pub(super) async fn invalidate_mobile_routes(
    &self,
    app: &AppHandle,
    locked: &mut InnerState,
    affected: &[AccountKey],
  ) -> Result<(), String> {
    if affected.is_empty() {
      return Ok(());
    }
    for key in affected {
      locked.mobile_pool.forget(key);
    }
    let (rev, keep) = locked.mobile_pool.policy();
    platform::mobile::deliver_mobile_ui(
      app,
      0,
      "pool",
      serde_json::json!({"revision":rev,"keep":keep}),
    )
    .await?;
    if locked
      .active_slot
      .as_ref()
      .is_some_and(|s| affected.contains(&s.account_key))
    {
      let next = self.current_seq.fetch_add(1, Ordering::SeqCst) + 1;
      self.hide_foreground_slot(app, next, locked).await;
    }
    Ok(())
  }

  pub(crate) async fn configure_mobile_pool(
    &self,
    app: &AppHandle,
    limit: Option<u8>,
    pins: Vec<String>,
  ) -> Result<ManagerSnapshot, String> {
    let (rev, keep, snap) = {
      let mut state = self.inner.lock().await;
      if let Some(limit) = limit {
        let old = state.store.settings.max_warm_mobile_views;
        state.store.settings.max_warm_mobile_views = limit.clamp(1, 24);
        if let Err(err) = state.persist_metadata() {
          state.store.settings.max_warm_mobile_views = old;
          return Err(err);
        }
        self.mark_store_dirty();
      }
      let active = state.active_slot.as_ref().map(|s| s.account_key.clone());
      let cap = state.store.settings.max_warm_mobile_views;
      let current: HashSet<_> = state
        .store
        .accounts
        .iter()
        .map(|a| a.uuid.clone())
        .collect();
      state.mobile_pool.pinned = pins.into_iter().filter(|id| current.contains(id)).collect();
      state
        .mobile_pool
        .recent
        .retain(|key| current.contains(&key.uuid));
      state.mobile_pool.trim(cap, active.as_ref());
      let (rev, keep) = state.mobile_pool.policy();
      (rev, keep, Self::snapshot_from_locked(&state))
    };
    platform::mobile::deliver_mobile_ui(
      app,
      0,
      "pool",
      serde_json::json!({"revision":rev,"keep":keep}),
    )
    .await?;
    Ok(snap)
  }

  pub(super) async fn prewarm_mobile(
    self: &Arc<Self>,
    app: &AppHandle,
    provider: &str,
    uuid: &str,
  ) -> Result<(), String> {
    let Some(provider_id) = ProviderId::parse(provider) else {
      return Ok(());
    };
    let Some(uuid) = normalize_uuid(uuid) else {
      return Ok(());
    };
    let key = AccountKey { provider_id, uuid };
    let seq = self.current_seq.load(Ordering::SeqCst);
    let account = {
      let state = self.inner.lock().await;
      if !state.conflicts.is_empty()
        || state.store.pending_cleanup.contains(&key)
        || state
          .active_slot
          .as_ref()
          .is_some_and(|s| s.account_key == key)
        || state.mobile_pool.recent.contains(&key)
      {
        return Ok(());
      }
      let Some(account) = state
        .store
        .accounts
        .iter()
        .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
      else {
        return Ok(());
      };
      if Self::uses_native_direct_stage(account) || account.auth_state != AuthState::Authenticated {
        return Ok(());
      }
      account.clone()
    };
    self
      .open_mobile_session(
        app,
        account,
        seq,
        self.view_counter.fetch_add(1, Ordering::SeqCst),
        false,
        true,
        false,
        None,
      )
      .await?;
    Ok(())
  }

  async fn mobile_panel_rows(
    &self,
    app: &AppHandle,
    seq: u64,
    view: u64,
    panel: &str,
  ) -> Result<Vec<serde_json::Value>, String> {
    let (key, proxy) = {
      let locked = self.inner.lock().await;
      let slot = locked
        .active_slot
        .as_ref()
        .filter(|s| s.switch_seq == seq && s.view_instance_id == view)
        .ok_or("已切换账号")?;
      let key = slot.account_key.clone();
      if panel == "accounts" {
        let mut out = Vec::new();
        for a in &locked.store.accounts {
          let k = AccountKey {
            provider_id: a.provider_id.clone(),
            uuid: a.uuid.clone(),
          };
          if locked.store.pending_cleanup.contains(&k) {
            continue;
          }
          let Some(spec) = resolve_provider(&a.provider_id).filter(|s| s.info.enabled) else {
            continue;
          };
          let route_failed = a.dedicated_proxy_required
            && locked.quota_errors.get(&k).is_some_and(|reason| {
              [
                "专用节点",
                "代理",
                "阻止直连",
                "节点不可用",
                "连接失败",
                "HTTP 502",
                "proxy",
              ]
              .iter()
              .any(|part| reason.contains(part))
            });
          let (state, label) = switch_status(
            a.auth_state,
            a.cookie_expires_at_ms.is_some_and(|ts| ts <= now_ms()),
            a.check_configured_route(&locked.store.proxy_pools).is_err(),
            route_failed || locked.account_page_errors.contains_key(&k),
          );
          let name = a
            .alias
            .trim()
            .rsplit(['·', '•'])
            .next()
            .unwrap_or_default()
            .trim();
          out.push(serde_json::json!({
            "id":a.uuid, "providerId":a.provider_id.as_str(), "title":a.alias,
            "initial":name.chars().next().map(|c|c.to_uppercase().to_string()),
            "detail":spec.info.short_name, "state":state, "label":label,
            "used":a.quota_detail.as_ref().and_then(|d|d.plan_used_percent).or_else(||a.quota_percent.map(|p|100u8.saturating_sub(p))),
            "extra":a.quota_detail.as_ref().and_then(|d|d.extra_used_percent),
            "previous":k != key && locked.mobile_pool.previous_foreground.as_ref()==Some(&k) && state=="online",
            "current":k==key, "warm":locked.mobile_pool.recent.contains(&k),
            "pinned":locked.mobile_pool.pinned.contains(&a.uuid),
            "avatar":a.avatar_url.as_deref().filter(|s|s.starts_with("data:image/"))
          }));
        }
        out.sort_by_key(|v| (v["current"] != true, v["pinned"] != true));
        return Ok(out);
      }
      if panel != "sessions" || !key.provider_id.is_muse() {
        return Err("当前账号不支持会话抽屉".into());
      }
      let acc = locked
        .store
        .accounts
        .iter()
        .find(|a| a.uuid == key.uuid && a.provider_id == key.provider_id)
        .ok_or("账号已移除")?;
      let proxy = Self::resolve_account_effective_proxy(&locked.store, acc)?;
      (key, proxy)
    };
    let cookie = tokio::time::timeout(
      std::time::Duration::from_secs(5),
      self.read_protocol_cookie_header_for_key(app, &key),
    )
    .await
    .map_err(|_| "读取 Muse 登录信息超时，请稍后重试")?
    .map_err(|_| "未读取到 Muse 登录信息，请先登录")?;
    if cookie.trim().is_empty() {
      return Err("未读取到 Muse 登录信息，请先登录".into());
    }
    crate::protocol_muse::list_sessions(proxy.as_ref(), &cookie).await
  }

  pub(super) async fn show_mobile_panel(
    &self,
    app: &AppHandle,
    seq: u64,
    view: u64,
    panel: String,
    request_id: u64,
  ) {
    // Bound the whole operation, including the shared cookie lock. Both mobile
    // hosts additionally protect against a missing or malformed IPC callback.
    let rows = tokio::time::timeout(
      std::time::Duration::from_secs(if panel == "accounts" { 4 } else { 17 }),
      self.mobile_panel_rows(app, seq, view, &panel),
    )
    .await
    .unwrap_or_else(|_| Err("加载超时，请检查网络或账号代理后重试".into()));
    if self.current_seq.load(Ordering::SeqCst) != seq {
      return;
    }
    let mut data = match rows {
      Ok(items) => serde_json::json!({"requestId":request_id,"items":items}),
      Err(err) => serde_json::json!({"requestId":request_id,"error":err}),
    };
    data["dark"] = DARK.load(Ordering::Relaxed).into();
    if panel == "sessions" && data["items"].is_array() {
      data["jump"] = include_str!("session_jump.js").into();
    }
    if !matches!(
      tokio::time::timeout(
        std::time::Duration::from_secs(2),
        platform::mobile::deliver_mobile_ui(app, seq, &panel, data)
      )
      .await,
      Ok(Ok(()))
    ) {
      eprintln!("Sharky: mobile drawer response was not delivered");
    }
  }

  pub(super) async fn switch_from_mobile_panel(
    self: &Arc<Self>,
    app: &AppHandle,
    seq: u64,
    view: u64,
    provider: String,
    uuid: String,
  ) {
    {
      let locked = self.inner.lock().await;
      if !locked
        .active_slot
        .as_ref()
        .is_some_and(|s| s.switch_seq == seq && s.view_instance_id == view)
        || self.current_seq.load(Ordering::SeqCst) != seq
        || !locked
          .store
          .accounts
          .iter()
          .any(|a| a.uuid == uuid && a.provider_id.as_str() == provider)
      {
        return;
      }
    }
    {
      let mut locked=self.inner.lock().await;
      let needs_route=locked.store.accounts.iter().any(|a| a.uuid==uuid && a.provider_id.as_str()==provider
        && a.check_configured_route(&locked.store.proxy_pools).is_err());
      if needs_route {
        if self.current_seq.compare_exchange(seq,seq+1,Ordering::SeqCst,Ordering::SeqCst).is_err(){return;}
        self.hide_foreground_slot(app,seq+1,&mut locked).await;
        self.emit_snapshot(app,&Self::snapshot_from_locked(&locked));
        let _=app.emit_to("manager","sharky-fix-route",serde_json::json!({"providerId":provider,"uuid":uuid}));
        return;
      }
    }
    match self.switch_account(app, &provider, &uuid).await {
      Ok(snap) => {
        let direct = snap.accounts.iter().any(|a| {
          a.uuid == uuid && a.provider_id.as_str() == provider && Self::uses_native_direct_stage(a)
        });
        self.emit_snapshot(app, &snap);
        if direct
          && snap
            .active_account
            .as_ref()
            .is_some_and(|key| key.uuid == uuid)
        {
          let _ = app.emit_to(
            "manager",
            "sharky-open-direct",
            serde_json::json!({"providerId":provider,"uuid":uuid}),
          );
        }
      }
      Err(reason) => {
        let mut locked = self.inner.lock().await;
        locked.notice = Some(reason);
        self.emit_snapshot(app, &Self::snapshot_from_locked(&locked));
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn switcher_never_marks_logged_out_or_unbound_online() {
    assert_eq!(
      switch_status(AuthState::Authenticated, true, false, false).0,
      "auth"
    );
    assert_eq!(
      switch_status(AuthState::Authenticated, false, false, true).0,
      "error"
    );
    assert_eq!(switch_status(AuthState::LoggedOut, false, false, true).0, "auth");
    assert_eq!(
      switch_status(AuthState::Authenticated, false, true, false).0,
      "error"
    );
    assert_eq!(
      switch_status(AuthState::Unknown, false, false, false).0,
      "unknown"
    );
    assert_eq!(
      switch_status(AuthState::Authenticated, false, false, false).0,
      "online"
    );
  }
  #[test]
  fn six_webviews_lru_pins_and_current_survive_resize() {
    let mut pool = MobilePool::default();
    let keys: Vec<_> = (0..8)
      .map(|n| AccountKey {
        provider_id: ProviderId::muse(),
        uuid: n.to_string(),
      })
      .collect();
    let cap = AppSettings::default().max_warm_mobile_views;
    assert_eq!(cap, 6);
    pool.pinned.insert("0".into());
    for key in &keys[..6] {
      assert!(pool.touch(key, cap, Some(key)));
    }
    pool.touch(&keys[1], cap, Some(&keys[1]));
    pool.touch(&keys[6], cap, Some(&keys[6]));
    assert_eq!(pool.policy().1, ["0", "3", "4", "5", "1", "6"]);
    pool.trim(1, Some(&keys[6]));
    assert_eq!(pool.policy().1, ["0", "6"]);
    assert!(!pool.touch(&keys[7], 1, Some(&keys[6])));
    pool.forget(&keys[0]);
    assert_eq!(pool.policy().1, ["6"]);
  }
}

#[cfg(mobile)]
impl SessionManager {
  /// A cold account can have a boolean-only auth response and a client-rendered
  /// avatar. Query its own WebView profile after publishing the quota. This
  /// read-only fallback never calls open_account_session or changes LRU.
  pub(super) fn schedule_portrait_probe(self: &Arc<Self>, app: &AppHandle, key: AccountKey) {
    let mgr = self.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
      let _ = mgr.sync_official_portrait(&app, key).await;
    });
  }

  pub async fn sync_official_portrait(self: &Arc<Self>, app: &AppHandle, key: AccountKey) -> Option<(String, bool)> {
    static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(if cfg!(target_os = "ios") { 2 } else { 1 });
    let mgr = self;
    let Ok(_permit) = SLOT.acquire().await else {
      return None;
    };
    let Some(spec) = resolve_provider(&key.provider_id) else {
      return None;
    };
    let (route, tz, epoch, previous, alias) = {
      let locked = mgr.inner.lock().await;
      if !locked.conflicts.is_empty() || locked.store.pending_cleanup.contains(&key) {
        return None;
      }
      let Some(acc) = locked.store.accounts.iter().find(|a| {
        a.provider_id == key.provider_id && a.uuid == key.uuid && a.auth_state == AuthState::Authenticated
      }) else {
        return None;
      };
      let Ok(proxy) = Self::resolve_account_effective_proxy(&locked.store, acc) else {
        return None;
      };
      (
        proxy,
        acc.timezone.clone(),
        acc.auth_updated_at_ms,
        acc.avatar_url.clone(),
        acc.alias.clone(),
      )
    };
    let Ok(proxy) = route
      .as_ref()
      .map(crate::proxy_bridge::resolve_local_http_proxy)
      .transpose()
    else {
      return None;
    };
    let image = if key.provider_id.is_dot() {
      let (profile, thread) = {
        let locked = mgr.inner.lock().await;
        (
          locked.app_data_dir.join("profiles").join(&key.uuid),
          locked
            .store
            .cue_direct_chats
            .iter()
            .find(|c| c.provider_id.as_ref() == Some(&key.provider_id) && c.account_uuid == key.uuid)
            .and_then(|c| c.thread_url.clone()),
        )
      };
      let cookie = if crate::protocol_dot::has_oauth_credentials(&profile) {
        String::new()
      } else {
        mgr
          .read_protocol_cookie_header_for_key(app, &key)
          .await
          .unwrap_or_default()
      };
      let crate::protocol_client::ProtocolOutcome::Ok(session) =
        crate::protocol_dot::resolve_session_info(&profile, route.as_ref(), &cookie).await
      else {
        return None;
      };
      let Ok(Some(photo)) =
        crate::protocol_dot::fetch_dot_avatar_data_url(route.as_ref(), &session, thread.as_deref()).await
      else {
        return None;
      };
      photo
    } else {
      let host = if key.provider_id.is_muse() {
        "muse.ai"
      } else if key.provider_id.is_hark() {
        "app.hark.com"
      } else {
        return None;
      };
      let script = if key.provider_id.is_muse() {
        let name = alias.rsplit('·').next().unwrap_or("").trim();
        let expected = if name.eq_ignore_ascii_case("lion") && alias.starts_with("Muse D") {
          "Dee"
        } else {
          name
        };
        format!("(() => {{if(location.hostname!=='muse.ai' && !location.hostname.endsWith('.muse.ai')) return ''; {}\nreturn officialAvatar({});}})()",include_str!("officialAvatar.js"),serde_json::json!(expected))
      } else {
        format!("(() => {{if (window!==window.top || location.protocol!=='https:' || !(location.hostname==='{host}' || location.hostname.endsWith('.{host}'))) return ''; {} \nreturn extractAvatar(true);}})()",include_str!("avatar.js"))
      };
      let call = platform::mobile::probe_portrait(
        app,
        &key.uuid,
        &spec.info.entry_url,
        proxy.as_ref().map(platform::format_account_proxy),
        tz.as_deref().map(platform::build_timezone_override_init_js),
        script,
      );
      let Ok(Ok(Some(raw))) = tokio::time::timeout(std::time::Duration::from_secs(16), call).await else {
        return None;
      };
      if key.provider_id.is_muse() && !raw.starts_with("https://") {
        use base64::Engine;
        if raw.len() > 90000
          || !(raw.starts_with("data:image/png;base64,") || raw.starts_with("data:image/webp;base64,"))
        {
          return None;
        }
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(raw.split_once(',').unwrap().1)
        else {
          return None;
        };
        let Ok(reader) = image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format() else {
          return None;
        };
        if reader.into_dimensions().ok() != Some((112, 112)) {
          return None;
        }
      }
      let Some(image) = crate::protocol_client::web_avatar(route.as_ref(), &key.provider_id, Some(raw)).await
      else {
        return None;
      };
      image
    };
    let snap = {
      let mut locked = mgr.inner.lock().await;
      if !locked.conflicts.is_empty() || locked.store.pending_cleanup.contains(&key) {
        return None;
      }
      let Some(index) = locked.store.accounts.iter().position(|a| {
        a.uuid == key.uuid
          && a.provider_id == key.provider_id
          && a.auth_state == AuthState::Authenticated
          && a.auth_updated_at_ms == epoch
          && a.timezone == tz
          && a.alias == alias
          && a.avatar_url == previous
      }) else {
        return None;
      };
      let Ok(current) = Self::resolve_account_effective_proxy(&locked.store, &locked.store.accounts[index])
      else {
        return None;
      };
      if current != route {
        return None;
      }
      if previous.as_ref() == Some(&image) {
        return Some((image, false));
      }
      locked.store.accounts[index].avatar_url = Some(image.clone());
      if let Err(error) = locked.persist_metadata() {
        locked.store.accounts[index].avatar_url = previous;
        locked.notice = Some(error);
        return None;
      }
      Self::snapshot_from_locked(&locked)
    };
    mgr.emit_snapshot(app, &snap);
    Some((image, true))
  }
}
