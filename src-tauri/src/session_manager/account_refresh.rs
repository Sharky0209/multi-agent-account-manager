use super::*;
use crate::protocol_client::{account_avatar, ProtocolOutcome};
use futures_util::StreamExt;
use std::time::Duration;

/// A backup or a proxy change can supersede a request without changing the
/// stored login timestamp. Its old result must not clear the next request.
#[derive(Clone, Copy)]
pub(super) struct RefreshTicket {
  id: Uuid,
  auth: AuthState,
  changed: u64,
}

impl RefreshTicket {
  fn start(locked: &mut InnerState, key: &AccountKey) -> Result<Option<Self>, String> {
    let account = locked
      .store
      .accounts
      .iter()
      .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
      .ok_or_else(|| "找不到该账号".to_string())?;
    let std::collections::hash_map::Entry::Vacant(slot) = locked.refreshing_accounts.entry(key.clone())
    else {
      return Ok(None);
    };
    let id = Uuid::new_v4();
    slot.insert(id);
    Ok(Some(Self {
      id,
      auth: account.auth_state,
      changed: account.auth_updated_at_ms,
    }))
  }

  pub(super) fn current(self, locked: &InnerState, key: &AccountKey) -> bool {
    locked.refreshing_accounts.get(key) == Some(&self.id)
      && locked.store.accounts.iter().any(|a| {
        a.provider_id == key.provider_id
          && a.uuid == key.uuid
          && self.auth == a.auth_state
          && self.changed == a.auth_updated_at_ms
      })
  }

  fn finish(self, locked: &mut InnerState, key: &AccountKey) -> bool {
    if locked.refreshing_accounts.get(key) != Some(&self.id) {
      return false;
    }
    locked.refreshing_accounts.remove(key);
    true
  }
}

struct Status {
  name: Option<String>,
  avatar: Option<String>,
  text: Option<String>,
  percent: Option<u8>,
  detail: Option<QuotaDetail>,
  quota_error: Option<String>,
}

enum RefreshError {
  Login(String),
  Request(String),
}

impl From<String> for RefreshError {
  fn from(reason: String) -> Self {
    Self::Request(reason)
  }
}

fn checked<T>(result: ProtocolOutcome<T>) -> Result<T, RefreshError> {
  match result {
    ProtocolOutcome::Ok(value) => Ok(value),
    ProtocolOutcome::NeedsAuth(reason) => Err(RefreshError::Login(reason)),
    ProtocolOutcome::FallbackWebView(reason) => Err(RefreshError::Request(reason)),
    ProtocolOutcome::NeedsApproval { .. } => Err(RefreshError::Request("额度请求需要确认".into())),
  }
}

fn should_refresh(provider: &ProviderId, auth: AuthState, lightweight: bool, mobile: bool) -> bool {
  if provider.is_muse() || provider.is_hark() {
    return auth != AuthState::LoggedOut
      && (mobile || lightweight || auth == AuthState::Authenticated);
  }
  auth != AuthState::LoggedOut && (provider.is_dot() || provider.is_xiaodou() || provider.is_cue() || provider.is_gemini())
}

// Opening an account is an explicit refresh, independent of periodic checks.
// Never try another brain if the configured first target is unavailable.
#[cfg(any(mobile, test))]
fn opened_muse_target(locked: &InnerState, channel: &AccountKey) -> Option<AccountKey> {
  if !locked.conflicts.is_empty() {
    return None;
  }
  let key = if channel.provider_id.is_muse() {
    channel.clone()
  } else if crate::storage::is_local_brain_channel_key(channel) {
    let first = locked.store.settings.computer_use.local_brain_agent_keys.first()?;
    let uuid = normalize_uuid(first.strip_prefix("muse:")?)?;
    AccountKey { provider_id: ProviderId::muse(), uuid }
  } else {
    return None;
  };
  if locked.store.pending_cleanup.contains(&key) || locked.refreshing_accounts.contains_key(&key) {
    return None;
  }
  locked.store.accounts.iter().any(|a| {
    a.provider_id == key.provider_id && a.uuid == key.uuid && a.auth_state == AuthState::Authenticated
  }).then_some(key)
}

/// Focus and visibility often arrive on the same tick. Claim the interval
/// once before queueing any accounts, even when the clock has not advanced.
pub(super) fn claim_quota_refresh(
  last: &AtomicU64, now: u64, interval_mins: u16, force: bool,
) -> bool {
  if force {
    last.store(now, Ordering::SeqCst);
    return true;
  }
  let interval_ms = u64::from(interval_mins) * 60_000;
  interval_ms > 0 && last.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |previous| {
    (previous == 0 || now < previous || now - previous >= interval_ms).then_some(now)
  }).is_ok()
}

impl SessionManager {
  pub(super) async fn schedule_account_refresh(self: &Arc<Self>, app: &AppHandle, force: bool) {
    let keys = {
      let locked = self.inner.lock().await;
      locked
        .store
        .accounts
        .iter()
        .filter(|a| {
          should_refresh(
            &a.provider_id,
            a.auth_state,
            a.lightweight_chat,
            cfg!(mobile) || force,
          )
        })
        .map(|a| AccountKey {
          provider_id: a.provider_id.clone(),
          uuid: a.uuid.clone(),
        })
        .collect::<Vec<_>>()
    };
    self.enqueue_account_refresh(app, keys);
  }

  // A profile can be new or already signed in on this device. Resolve the
  // current credentials only after the import has finished writing them.
  pub(super) fn enqueue_account_refresh(self: &Arc<Self>, app: &AppHandle, keys: Vec<AccountKey>) {
    if keys.is_empty() {
      return;
    }
    let (mgr, app) = (Arc::clone(self), app.clone());
    tauri::async_runtime::spawn(async move {
      futures_util::stream::iter(keys)
        .for_each_concurrent(4, |key| {
          let (mgr, app) = (Arc::clone(&mgr), app.clone());
          async move {
            // Startup, imports and timers may overlap. Share their concurrency
            // budget and recheck the account in case it was signed out in line.
            let Ok(_slot) = mgr.background_refresh_slots.acquire().await else {
              return;
            };
            let eligible = mgr.inner.lock().await.store.accounts.iter().any(|a| {
              a.provider_id == key.provider_id
                && a.uuid == key.uuid
                && should_refresh(&a.provider_id, a.auth_state, a.lightweight_chat, true)
            });
            if !eligible {
              return;
            }
            let _ = mgr
              .refresh_lightweight_account_status(&app, key, false)
              .await;
          }
        })
        .await;
    });
  }

  #[cfg(mobile)]
  pub(super) fn refresh_opened_muse(self: &Arc<Self>, app: &AppHandle, channel: &AccountKey) {
    if !channel.provider_id.is_muse() && !crate::storage::is_local_brain_channel_key(channel) {
      return;
    }
    let (mgr, app, channel) = (Arc::clone(self), app.clone(), channel.clone());
    tauri::async_runtime::spawn(async move {
      let key = {
        let locked = mgr.inner.lock().await;
        let Some(key) = opened_muse_target(&locked, &channel) else { return };
        key
      };
      let Ok(_slot) = mgr.background_refresh_slots.acquire().await else { return };
      let _ = mgr.refresh_status(&app, key, false, true).await;
    });
  }

  pub async fn refresh_lightweight_account_status(
    self: &Arc<Self>,
    app: &AppHandle,
    key: AccountKey,
    emit_notice: bool,
  ) -> Result<ManagerSnapshot, String> {
    self.refresh_status(app, key, emit_notice, false).await
  }

  async fn refresh_status(
    self: &Arc<Self>,
    app: &AppHandle,
    key: AccountKey,
    emit_notice: bool,
    opened_muse: bool,
  ) -> Result<ManagerSnapshot, String> {
    if key.provider_id.is_cue() {
      return self.refresh_cue_account_status(app, &key.uuid).await;
    }
    let generation = {
      let mut locked = self.inner.lock().await;
      #[cfg(mobile)]
      if opened_muse && opened_muse_target(&locked, &key).is_none() {
        return Ok(Self::snapshot_from_locked(&locked));
      }
      let Some(generation) = RefreshTicket::start(&mut locked, &key)? else {
        return Ok(Self::snapshot_from_locked(&locked));
      };
      locked.quota_errors.remove(&key);
      self.emit_snapshot(app, &Self::snapshot_from_locked(&locked));
      generation
    };
    let result = tokio::time::timeout(
      Duration::from_secs(75),
      self.fetch_protocol_status(app, &key, opened_muse),
    )
    .await
    .unwrap_or_else(|_| {
      Err(RefreshError::Request(
        "额度请求超时，请检查网络或代理后重试".into(),
      ))
    });
    {
      let mut locked = self.inner.lock().await;
      if !generation.current(&locked, &key) {
        generation.finish(&mut locked, &key);
        let snap = Self::snapshot_from_locked(&locked);
        self.emit_snapshot(app, &snap);
        return Ok(snap);
      }
    }
    let error = match result {
      Ok(st) => {
        #[cfg(mobile)]
        let probe = key.provider_id.is_muse() || (st.avatar.is_none() && key.provider_id.is_hark());
        self
          .apply_detected_metadata_guarded(
            Some(generation),
            app,
            key.clone(),
            0,
            st.name,
            None,
            st.avatar,
            st.text,
            st.percent,
            st.detail,
          )
          .await;
        #[cfg(mobile)]
        if probe && !opened_muse {
          self.schedule_portrait_probe(app, key.clone());
        }
        #[cfg(target_os = "macos")]
        self
          .refresh_account_cookie_expiry(app, key.clone(), emit_notice)
          .await;
        st.quota_error
      }
      // Opening a view is not a sign-out operation. A failed quota lookup
      // must not evict an active session or erase its previous reading.
      Err(RefreshError::Login(reason)) if opened_muse => Some(reason),
      Err(RefreshError::Login(reason)) => {
        self
          .apply_logged_out_state_guarded(Some(generation), app, key.clone(), 0)
          .await;
        Some(reason)
      }
      Err(RefreshError::Request(reason)) => Some(reason),
    };
    let snap = {
      let mut locked = self.inner.lock().await;
      if !generation.finish(&mut locked, &key) {
        return Ok(Self::snapshot_from_locked(&locked));
      }
      if let Some(reason) = &error {
        locked
          .quota_errors
          .insert(key.clone(), reason.chars().take(240).collect());
      }
      if emit_notice {
        locked.notice = Some(error.unwrap_or_else(|| "已刷新账号状态与额度".into()));
      }
      Self::snapshot_from_locked(&locked)
    };
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  #[cfg(desktop)]
  pub(super) async fn gateway_probe_status(
    &self,
    app: &AppHandle,
    key: &AccountKey,
    proxy: Option<&Url>,
  ) -> bool {
    if key.provider_id.is_cue() {
      let Ok(cookie) = self.read_cue_cookie_header_for_key(app, key).await else {
        return false;
      };
      return matches!(
        crate::protocol_cue::check_session(proxy, &cookie).await,
        ProtocolOutcome::Ok(_)
      );
    }
    self
      .fetch_protocol_status(app, key, false)
      .await
      .is_ok_and(|s| s.quota_error.is_none())
  }

  async fn fetch_protocol_status(
    &self,
    app: &AppHandle,
    key: &AccountKey,
    opened_muse: bool,
  ) -> Result<Status, RefreshError> {
    let (proxy, profile, thread) = {
      let locked = self.inner.lock().await;
      let account = locked
        .store
        .accounts
        .iter()
        .find(|a| a.provider_id == key.provider_id && a.uuid == key.uuid)
        .ok_or_else(|| "账号已移除".to_string())?;
      let thread = locked
        .store
        .cue_direct_chats
        .iter()
        .find(|c| c.provider_id.as_ref() == Some(&key.provider_id) && c.account_uuid == key.uuid)
        .and_then(|c| c.thread_url.clone())
        .filter(|url| !url.trim().is_empty())
        .or_else(|| {
          locked
            .store
            .group_chats
            .iter()
            .flat_map(|g| &g.thread_bindings)
            .filter(|binding| &binding.member == key)
            .max_by_key(|binding| binding.updated_at_ms)
            .map(|binding| binding.thread_url.clone())
        });
      (
        Self::resolve_account_effective_proxy(&locked.store, account)?,
        locked.app_data_dir.join("profiles").join(&key.uuid),
        thread,
      )
    };
    let p = proxy.as_ref();
    let cookie = if key.provider_id.is_dot() && crate::protocol_dot::has_oauth_credentials(&profile) {
      String::new()
    } else {
      self
        .read_protocol_cookie_header_for_key(app, key)
        .await
        .map_err(|reason| RefreshError::Request(format!("读取账号登录态失败：{reason}")))?
    };
    if cookie.is_empty() && !key.provider_id.is_dot() {
      return Err(RefreshError::Request(
        "未读到登录 Cookie，请打开账号登录后重试".into(),
      ));
    }
    let (name, avatar, text, percent, detail) = if key.provider_id.is_muse() {
      let profile = checked(crate::protocol_muse::checked_profile(p, &cookie).await)?;
      let (avatar, quota) = if opened_muse {
        (None, crate::protocol_muse::fetch_account_status(p, &cookie).await)
      } else {
        tokio::join!(
          crate::protocol_muse::profile_image(p, &cookie, &profile),
          crate::protocol_muse::fetch_account_status(p, &cookie),
        )
      };
      return match checked(quota) {
        Ok(s) => Ok(Status {
          name: None,
          avatar,
          text: s.quota_text,
          percent: s.quota_percent,
          detail: s.quota_detail,
          quota_error: None,
        }),
        Err(RefreshError::Request(reason)) => Ok(Status {
          name: None,
          avatar,
          text: None,
          percent: None,
          detail: None,
          quota_error: Some(reason),
        }),
        Err(e) => Err(e),
      };
    } else if key.provider_id.is_hark() {
      let s = checked(crate::protocol_hark::fetch_account_status(p, &cookie).await)?;
      return Ok(Status {
        name: s.email.or(s.name),
        avatar: account_avatar(p, &key.provider_id, &cookie, s.avatar_url).await,
        text: s.quota_text,
        percent: s.quota_percent,
        detail: s.quota_detail,
        quota_error: s.quota_error,
      });
    } else if key.provider_id.is_xiaodou() {
      let s = checked(crate::protocol_xiaodou::fetch_account_status(p, &cookie).await)?;
      (
        s.name.or(s.mobile),
        s.avatar_url,
        s.quota_text,
        s.quota_percent,
        s.quota_detail,
      )
    } else if key.provider_id.is_gemini() {
      let s = checked(
        crate::protocol_gemini::resolve_session_info(&profile, &key.uuid, p, &cookie, true).await,
      )?;
      (s.email.or(s.display_name), s.avatar_url, None, None, None)
    } else if key.provider_id.is_dot() {
      let s = checked(crate::protocol_dot::resolve_session_info(&profile, p, &cookie).await)?;
      let (avatar, q) = tokio::join!(
        crate::protocol_dot::fetch_dot_avatar_data_url(p, &s, thread.as_deref()),
        crate::protocol_dot::fetch_dot_quota(p, &s),
      );
      let q = q.map_err(RefreshError::Login)?;
      (
        s.email.or(s.display_name),
        avatar.map_err(RefreshError::Login)?,
        q.summary,
        q.remaining_percent,
        q.detail,
      )
    } else {
      return Err(RefreshError::Request("此服务不支持协议刷新".into()));
    };
    let avatar = account_avatar(p, &key.provider_id, &cookie, avatar).await;
    Ok(Status {
      name,
      avatar,
      text,
      percent,
      detail,
      quota_error: None,
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[tokio::test]
  async fn opened_muse_refresh_targets_only_this_account_even_with_prior_quota() {
    let dir = std::env::temp_dir().join(format!("sharky-open-quota-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    {
      let mgr = SessionManager::new(dir.clone());
      let mut locked = mgr.inner.lock().await;
      let account = AccountKey { provider_id: ProviderId::muse(), uuid: Uuid::new_v4().to_string() };
      let brain = AccountKey { provider_id: ProviderId::api(), uuid: crate::storage::local_brain_channel_uuid().into() };
      let other = AccountKey { provider_id: ProviderId::muse(), uuid: Uuid::new_v4().to_string() };
      for key in [&account, &other] {
        locked.store.accounts.push(serde_json::from_value(serde_json::json!({
          "providerId":"muse","uuid":key.uuid,"alias":"Same","createdAtMs":1,
          "authState":"authenticated","quotaText":"old","quotaPercent":15
        })).unwrap());
      }
      locked.store.settings.silent_sync_interval_mins = 15;
      for native in [false, true] {
        locked.store.accounts[0].lightweight_chat = native;
        assert_eq!(opened_muse_target(&locked, &account), Some(account.clone()));
      }
      assert_eq!(opened_muse_target(&locked, &brain), None);
      let candidates = vec![format!("muse:{}",account.uuid),format!("muse:{}",other.uuid)];
      locked.store.settings.computer_use.local_brain_agent_keys = candidates;
      assert_eq!(opened_muse_target(&locked, &brain), Some(account.clone()));
      let ticket = RefreshTicket::start(&mut locked, &account).unwrap().unwrap();
      assert_eq!(opened_muse_target(&locked, &brain), None);
      assert_eq!(opened_muse_target(&locked, &other), Some(other.clone()));
      assert!(ticket.finish(&mut locked, &account));
      locked.store.accounts[0].auth_state = AuthState::LoggedOut;
      assert_eq!(opened_muse_target(&locked, &brain), None);
      locked.store.settings.silent_sync_interval_mins = 0;
      // Opening the account is an explicit refresh even when background timers are disabled.
      assert_eq!(opened_muse_target(&locked, &other), Some(other.clone()));
    }
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn quota_timer_and_app_resume_share_the_manual_only_setting_and_cooldown() {
    let last = AtomicU64::new(0);
    let now = 1_000_000;
    assert!(!claim_quota_refresh(&last, now, 0, false));
    assert!(claim_quota_refresh(&last, now, 15, false));
    assert!(!claim_quota_refresh(&last, now, 15, false));
    assert!(!claim_quota_refresh(&last, now + 899_999, 15, false));
    assert!(claim_quota_refresh(&last, now + 900_000, 15, false));
    assert!(claim_quota_refresh(&last, now + 900_001, 0, true));
    assert!(!claim_quota_refresh(&last, now + 900_002, 15, false));
  }

  #[tokio::test]
  async fn old_refresh_cannot_clear_a_newer_import_or_route_check() {
    let dir = std::env::temp_dir().join(format!("sharky-refresh-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    {
      let mgr = SessionManager::new(dir.clone());
      let mut locked = mgr.inner.lock().await;
      let key = AccountKey {
        provider_id: ProviderId::muse(),
        uuid: Uuid::new_v4().to_string(),
      };
      locked.store.accounts.push(
        serde_json::from_value(serde_json::json!({
          "providerId":"muse","uuid":key.uuid,"alias":"Test","createdAtMs":1,"authState":"unknown"
        }))
        .unwrap(),
      );
      let old = RefreshTicket::start(&mut locked, &key).unwrap().unwrap();
      assert!(old.current(&locked, &key));
      assert!(RefreshTicket::start(&mut locked, &key).unwrap().is_none());
      SessionManager::clear_changed_route(&mut locked, &key);
      let new = RefreshTicket::start(&mut locked, &key).unwrap().unwrap();
      assert!(!old.current(&locked, &key));
      assert!(!old.finish(&mut locked, &key));
      assert!(new.current(&locked, &key));
      locked.store.accounts.last_mut().unwrap().auth_state = AuthState::LoggedOut;
      assert!(!new.current(&locked, &key));
      assert!(new.finish(&mut locked, &key));
      assert!(locked.refreshing_accounts.is_empty());
    }
    let _ = std::fs::remove_dir_all(dir);
  }

  #[test]
  fn imported_profiles_are_checked_before_webview_login_and_skip_explicit_logout() {
    for provider in [
      ProviderId::muse(),
      ProviderId::hark(),
      ProviderId::dot(),
      ProviderId::gemini(),
      ProviderId::cue(),
      ProviderId::xiaodou(),
    ] {
      assert!(should_refresh(&provider, AuthState::Unknown, false, true));
      assert!(!should_refresh(&provider, AuthState::LoggedOut, true, true));
    }
    assert!(should_refresh(
      &ProviderId::dot(),
      AuthState::Unknown,
      true,
      false
    ));
  }

  #[test]
  fn all_six_mobile_web_accounts_are_eligible_on_startup_and_timer() {
    let accounts = [false, false, false, true, false, true];
    for provider in [ProviderId::muse(), ProviderId::hark()] {
      assert_eq!(
        accounts
          .into_iter()
          .filter(|lw| should_refresh(&provider, AuthState::Authenticated, *lw, true))
          .count(),
        6
      );
      assert!(should_refresh(&provider, AuthState::Unknown, false, true));
      assert!(!should_refresh(
        &provider,
        AuthState::LoggedOut,
        false,
        true
      ));
      // An authenticated desktop web account may be cold. Still update its portrait.
      assert!(should_refresh(
        &provider,
        AuthState::Authenticated,
        false,
        false
      ));
      assert!(!should_refresh(&provider, AuthState::Unknown, false, false));
    }
  }
}
