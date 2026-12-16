//! One recency order for both native implementations. Oldest eligible page
//! leaves first. Pinned pages and the visible page survive a capacity change.
use super::*;

#[derive(Clone, Default)]
pub(super) struct MobilePool {
  pub(super) recent: Vec<AccountKey>,
  pinned: HashSet<String>,
  revision: u64,
}

impl MobilePool {
  pub(super) fn forget(&mut self, key: &AccountKey) {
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

#[cfg(mobile)]
impl SessionManager {
  pub(super) async fn invalidate_mobile_routes(
    &self, app: &AppHandle, locked: &mut InnerState, affected: &[AccountKey],
  ) -> Result<(), String> {
    if affected.is_empty() { return Ok(()); }
    for key in affected {
      locked.mobile_pool.forget(key);
    }
    let (rev, keep) = locked.mobile_pool.policy();
    platform::mobile::deliver_mobile_ui(
      app, 0, "pool", serde_json::json!({"revision":rev,"keep":keep}),
    ).await?;
    if locked.active_slot.as_ref().is_some_and(|s| affected.contains(&s.account_key)) {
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
      )
      .await?;
    Ok(())
  }

  pub(super) async fn show_mobile_panel(
    &self,
    app: &AppHandle,
    seq: u64,
    view: u64,
    panel: String,
    request_id: u64,
  ) {
    let rows:Result<Vec<serde_json::Value>,String>=async {
      let locked=self.inner.lock().await;
      let slot=locked.active_slot.as_ref().filter(|s| s.switch_seq==seq && s.view_instance_id==view)
        .ok_or("已切换账号")?;
      let key=slot.account_key.clone();
      if panel=="accounts" {
        let mut out=vec![];
        for a in &locked.store.accounts {
          if a.uuid==key.uuid || locked.store.pending_cleanup.iter().any(|k|k.uuid==a.uuid) {continue;}
          let Some(spec)=resolve_provider(&a.provider_id).filter(|s|s.info.enabled) else{continue;};
          let state=match a.auth_state {AuthState::Authenticated=>"已登录",AuthState::LoggedOut=>"需登录",_=>"待核验"};
          out.push(serde_json::json!({"id":a.uuid,"providerId":a.provider_id.as_str(),"title":a.alias,
            "detail":format!("{} · {state}",spec.info.short_name),"pinned":locked.mobile_pool.pinned.contains(&a.uuid),
            "avatar":a.avatar_url.as_deref().filter(|s|s.starts_with("data:image/"))}));
        }
        out.sort_by_key(|v|v["pinned"]!=true);
        return Ok(out);
      }
      if panel!="sessions" || !key.provider_id.is_muse(){return Err("当前账号不支持会话抽屉".into());}
      let acc=locked.store.accounts.iter().find(|a|a.uuid==key.uuid && a.provider_id==key.provider_id).ok_or("账号已移除")?;
      let proxy=Self::resolve_account_effective_proxy(&locked.store,acc)?;
      drop(locked);
      let cookie=self.read_protocol_cookie_header_for_key(app,&key).await.map_err(|_|"未读取到 Muse 登录信息，请先登录")?;
      tokio::time::timeout(std::time::Duration::from_secs(30),crate::protocol_muse::list_sessions(proxy.as_ref(),&cookie)).await
        .map_err(|_|"会话列表加载超时，请重试")?
    }.await;
    if self.current_seq.load(Ordering::SeqCst) != seq {
      return;
    }
    let data = match rows {
      Ok(items) => {
        serde_json::json!({"requestId":request_id,"items":items,"jump":include_str!("session_jump.js")})
      }
      Err(err) => serde_json::json!({"requestId":request_id,"error":err}),
    };
    let _ = platform::mobile::deliver_mobile_ui(app, seq, &panel, data).await;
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
