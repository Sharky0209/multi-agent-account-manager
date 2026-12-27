//! Keep the private payload out of manager-state broadcasts and generic backups.
//! The sync channel only carries read models. Actions need a bound Desk device.
use crate::self_hosted_sync::{push_single_event, SyncEventPayload};
use crate::session_manager::SessionManager;
use crate::storage::{now_ms, CloudSyncProvider, WebDavConfig};
use crate::sync_bundle::{decrypt_sync_event_json, encrypt_sync_event_json};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, sync::Arc};
use tauri::{AppHandle, Emitter, State};

const MAX_BYTES: usize = 1_450_000; // encrypted event must fit the 2 MiB server limit
pub(crate) const CACHE_ERROR: &str = "微信待办缓存不可用";

fn configured(c: &WebDavConfig) -> bool {
  c.provider == CloudSyncProvider::SelfHosted
    && !c.auth_token.is_empty()
    && !c.username.trim().is_empty()
    && !c.sync_device_id.is_empty()
    && !c.url.is_empty()
    && c.sync_passphrase.trim().chars().count() >= 4
}

fn checked_source(s: &Value, now: u64) -> Result<u64, String> {
  let fail = "微信待办快照格式异常";
  let stamp = s["sourceAtMs"]
    .as_u64()
    .filter(|t| *t > 0 && *t <= now + 60_000)
    .ok_or(fail)?;
  if !matches!(
    s["contract"].as_str(),
    Some("wechat-todo/v3" | "wechat-todo-readonly/v2")
  ) || !matches!(
    s["completeness"].as_str(),
    Some("partial" | "complete" | "stale" | "read_failed")
  ) || !s["items"].is_array()
    || s["items"].as_array().unwrap().len() > 5000
    || (s["completeness"] == "read_failed" && !s["counts"].is_null())
    || serde_json::to_vec(s).map_err(|_| fail)?.len() > MAX_BYTES
  {
    return Err(fail.into());
  }
  fn private_keys(v: &Value) -> bool {
    match v {
      Value::Object(o) => o.iter().any(|(key, v)| {
        let k = key.to_ascii_lowercase().replace('_', "");
        matches!(
          k.as_str(),
          "target"
            | "wxid"
            | "apikey"
            | "token"
            | "accesstoken"
            | "password"
            | "credentials"
            | "localpath"
            | "accountwxid"
        ) || private_keys(v)
      }),
      Value::Array(a) => a.iter().any(private_keys),
      _ => false,
    }
  }
  if private_keys(s) {
    return Err("微信待办快照包含禁止同步的字段".into());
  }
  let mut keys = std::collections::HashSet::new();
  for row in s["items"].as_array().unwrap() {
    let id = row["rowKey"]
      .as_str()
      .filter(|s| !s.is_empty())
      .ok_or(fail)?;
    let role = row["accountRole"].as_str().ok_or(fail)?;
    if !matches!(role, "primary" | "secondary" | "unknown")
      || !keys.insert(id)
      || !id.starts_with(&format!("{role}:"))
      || row["itemVersion"].as_str().is_none_or(str::is_empty)
    {
      return Err(fail.into());
    }
  }
  Ok(stamp)
}

// The data key is derived by the existing sync library. Never persist the
// unencrypted snapshot, a bearer, device identifier or contact address in SQL.
struct Cache {
  db: Connection,
  scope: String,
  secret: String,
}
impl Cache {
  fn partition(&self, name: &str) -> Vec<u8> {
    let mut h = Sha256::new();
    h.update(self.scope.as_bytes());
    h.update([0]);
    h.update(name.as_bytes());
    h.finalize().to_vec()
  }
  fn open(dir: &Path, scope: String, secret: String) -> Result<Self, String> {
    let db = Connection::open(dir.join("wechat-workbench.db")).map_err(|_| CACHE_ERROR)?;
    db.execute_batch(
      "CREATE TABLE IF NOT EXISTS cache(name TEXT PRIMARY KEY, payload TEXT NOT NULL);",
    )
    .map_err(|_| CACHE_ERROR)?;
    Ok(Self { db, scope, secret })
  }
  fn for_sync(dir: &Path, c: &WebDavConfig) -> Result<Self, String> {
    if !configured(c) {
      return Err("自建同步未登录".into());
    }
    let scope = json!(["wechat-sync-v1", c.url, c.username, c.sync_device_id]).to_string();
    Self::open(dir, scope, c.sync_passphrase.clone())
  }
  fn read(&self, name: &str) -> Result<Option<Value>, String> {
    let encrypted: Option<String> = self
      .db
      .query_row(
        "SELECT payload FROM cache WHERE name=?1",
        [self.partition(name)],
        |r| r.get(0),
      )
      .optional()
      .map_err(|_| CACHE_ERROR)?;
    encrypted
      .map(|e| decrypt_sync_event_json(&e, &self.secret, &format!("{}:{name}", self.scope)))
      .transpose()
  }
  fn save(&self, name: &str, value: &Value) -> Result<(), String> {
    let e = encrypt_sync_event_json(value, &self.secret, &format!("{}:{name}", self.scope))?;
    self
      .db
      .execute(
        "INSERT OR REPLACE INTO cache(name,payload) VALUES(?1,?2)",
        params![self.partition(name), e],
      )
      .map_err(|_| CACHE_ERROR)?;
    Ok(())
  }
  fn accept(&self, name: &str, host: &str, snapshot: &Value) -> Result<bool, String> {
    let stamp = checked_source(snapshot, now_ms())?;
    if host.is_empty() {
      return Err("缺少桌面来源".into());
    }
    let tx = self.db.unchecked_transaction().map_err(|_| CACHE_ERROR)?;
    if let Some(previous) = self.read(name)? {
      if previous["host"] != host {
        return Err("电脑来源已变更，请重新核对绑定".into());
      }
      let old = previous["snapshot"]["sourceAtMs"].as_u64().unwrap_or(0);
      if old > stamp {
        return Ok(false);
      }
      if old == stamp {
        if previous["snapshot"] != *snapshot {
          return Err("同一版本的快照内容冲突".into());
        }
        return Ok(false);
      }
    }
    self.save(name, &json!({"host":host,"snapshot":snapshot}))?;
    tx.commit().map_err(|_| CACHE_ERROR)?;
    Ok(true)
  }
}

#[cfg(mobile)]
async fn desk_cache(app: &AppHandle, dir: &Path) -> Result<Option<Cache>, String> {
  let raw = crate::platform::mobile::link_vault(app, "read", "").await?;
  if raw.is_empty() {
    return Ok(None);
  }
  let device: Value = serde_json::from_str(&raw).map_err(|_| "无效的设备凭据")?;
  let Some(token) = device["token"].as_str().filter(|t| !t.is_empty()) else {
    return Ok(None);
  };
  let id = device["id"]
    .as_str()
    .filter(|v| !v.is_empty())
    .ok_or("缺少设备绑定")?;
  Cache::open(dir, format!("wechat-desk-v1:{id}"), token.to_owned()).map(Some)
}

#[tauri::command]
pub async fn wechat_todo_local(
  app: AppHandle,
  webview: tauri::Webview,
  mgr: State<'_, Arc<SessionManager>>,
  action: String,
  payload: Option<Value>,
) -> Result<Value, String> {
  if webview.label() != "manager" {
    return Err("仅限工作台".into());
  }
  let dir = mgr.app_data_dir().await;
  let cfg = mgr.inner.lock().await.store.settings.webdav.clone();
  #[cfg(mobile)]
  let desk = desk_cache(&app, &dir).await?;
  #[cfg(not(mobile))]
  let desk: Option<Cache> = {
    let _ = app;
    None
  };
  match action.as_str() {
    "read" => {
      let mut data = json!({"source":"none","local":{}});
      if let Some(cache) = &desk {
        data["local"] = cache.read("local")?.unwrap_or(json!({}));
        if let Some(row) = cache.read("desk")? {
          data["source"] = json!("desk");
          data["snapshot"] = row["snapshot"].clone();
        }
      }
      if configured(&cfg) && desk.is_none() {
        if let Some(row) = Cache::for_sync(&dir, &cfg)?.read("sync")? {
          // A paired Desk is authoritative for this device. Do not mix a
          // different logged-in sync user's rows with its drafts or commands.
          data["source"] = json!("sync");
          data["snapshot"] = row["snapshot"].clone();
        }
      }
      Ok(data)
    }
    "cache" => {
      let snapshot = payload.ok_or("缺少快照")?;
      let cache = desk.ok_or("等待电脑绑定")?;
      cache.accept("desk", "paired", &snapshot)?;
      Ok(cache.read("desk")?.ok_or(CACHE_ERROR)?["snapshot"].clone())
    }
    "save" => {
      let local = payload.ok_or("缺少草稿")?;
      if !local.is_object() || local.to_string().len() > 500_000 {
        return Err("待办草稿过大，请先清理旧草稿".into());
      }
      desk
        .ok_or("尚未绑定，草稿仅在本次打开时保留")?
        .save("local", &local)?;
      Ok(json!(true))
    }
    _ => Err("不支持的本机操作".into()),
  }
}

impl SessionManager {
  pub(crate) async fn accept_todo_event(
    &self,
    app: &AppHandle,
    cfg: &WebDavConfig,
    from: &str,
    snapshot: &Value,
  ) -> Result<(), String> {
    if !configured(cfg) || from.is_empty() || from == cfg.sync_device_id {
      return Ok(());
    }
    let dir = self.app_data_dir().await;
    if Cache::for_sync(&dir, cfg)?.accept("sync", from, snapshot)? {
      app
        .emit_to("manager", "wechat-todo-changed", ())
        .map_err(|_| "待办刷新通知失败")?;
    }
    Ok(())
  }

  #[cfg(windows)]
  pub(crate) async fn publish_wechat_todo_snapshot_if_new(
    &self,
    app: &AppHandle,
  ) -> Result<(), String> {
    // Only an explicitly bound desktop publishes to its designated account.
    let (Ok(owner), Ok(server)) = (
      std::env::var("SHARKY_TODO_SYNC_USER"),
      std::env::var("SHARKY_TODO_SYNC_URL"),
    ) else {
      return Ok(());
    };
    let (cfg, dir) = {
      let locked = self.inner.lock().await;
      (
        locked.store.settings.webdav.clone(),
        locked.app_data_dir.clone(),
      )
    };
    if !configured(&cfg)
      || !cfg.auto_sync_enabled
      || !cfg.sync_realtime_enabled
      || cfg.username != owner
      || cfg.url != server
      || !server.starts_with("https://")
    {
      return Ok(());
    }
    let path = std::env::var_os("SHARKY_TODO_SNAPSHOT_FILE")
      .map(std::path::PathBuf::from)
      .unwrap_or_else(|| {
        std::path::PathBuf::from(
          r"C:\ProgramData\WeChatUnansweredAssistant\sharky-wechat-todo-snapshot.json",
        )
      });
    let raw = std::fs::read(path).map_err(|_| "无法读取微信待办快照")?;
    if raw.len() > MAX_BYTES {
      return Err("待办快照超过加密同步容量".into());
    }
    let snapshot: Value = serde_json::from_slice(&raw).map_err(|_| "待办快照损坏")?;
    let stamp = checked_source(&snapshot, now_ms())?;
    static PUBLISH: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let Ok(_guard) = PUBLISH.try_lock() else {
      return Ok(());
    };
    let event_id = format!("wechat-todo-{}-{stamp}", cfg.sync_device_id);
    {
      let cache = Cache::for_sync(&dir, &cfg)?;
      if cache
        .read("published")?
        .and_then(|v| v.as_u64())
        .unwrap_or(0)
        >= stamp
      {
        return Ok(());
      }
    }
    let event = SyncEventPayload::WechatTodoSnapshot { snapshot };
    let seq = push_single_event(
      app,
      &cfg.url,
      &cfg.auth_token,
      &cfg.sync_passphrase,
      &event_id,
      event.expected_kind(),
      "wechat-workbench",
      &event,
    )
    .await?;
    if seq == 0 {
      return Err("同步服务器没有返回有效回执".into());
    }
    Cache::for_sync(&dir, &cfg)?.save("published", &json!(stamp))?;
    Ok(())
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn ordered_private_snapshot_survives_reopen() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).unwrap();
    let sample = |t| {
      json!({"contract":"wechat-todo/v3","sourceAtMs":t,"completeness":"complete",
      "items":[{"rowKey":"primary:P1","accountRole":"primary","displayName":"private-example","itemVersion":"sample"}]})
    };
    let open = |owner: &str| Cache::open(&dir, owner.into(), "fixture-pass".into()).unwrap();
    {
      let c = open("one");
      assert!(c.accept("sync", "desk", &sample(100)).unwrap());
      assert!(!c.accept("sync", "desk", &sample(99)).unwrap());
      assert!(!c.accept("sync", "desk", &sample(100)).unwrap());
      assert!(c.accept("sync", "other", &sample(101)).is_err());
      let mut bad = sample(101);
      bad["items"][0]["wxid"] = json!("hidden");
      assert!(c.accept("sync", "desk", &bad).is_err());
      assert!(c
        .accept("sync", "desk", &sample(now_ms() + 120_000))
        .is_err());
      c.save("local", &json!({"draft":"private-example"}))
        .unwrap();
    }
    let other = open("two");
    assert!(other.read("sync").unwrap().is_none());
    assert!(other.read("local").unwrap().is_none());
    assert!(other.accept("sync", "desk-two", &sample(90)).unwrap());
    drop(other);
    assert!(Cache::open(&dir, "one".into(), "unrelated-pass".into())
      .unwrap()
      .read("sync")
      .is_err());
    assert_eq!(
      open("one").read("sync").unwrap().unwrap()["snapshot"],
      sample(100)
    );
    assert!(
      !String::from_utf8_lossy(&std::fs::read(dir.join("wechat-workbench.db")).unwrap())
        .contains("private-example")
    );
    std::fs::remove_file(dir.join("wechat-workbench.db")).unwrap();
    std::fs::remove_dir(dir).unwrap();
  }
}
