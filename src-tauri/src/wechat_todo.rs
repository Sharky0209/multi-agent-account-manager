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
pub(crate) fn valid_contact_key(key: &str) -> bool {
  key.len() == 32 && key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

// A new snapshot time, profile edit or priority change isn't a new message.
fn attention(s: &Value) -> Option<Vec<(&str, u64, bool)>> {
  if s["completeness"] != "complete" || s["isCurrent"] != true || s["countsComplete"] != true {
    return None;
  }
  Some(s["items"].as_array()?.iter().filter_map(|r| {
    let pending = r["state"] == "open" || (r["state"] == "live" && r["liveOnly"] == true);
    if !pending || r["continuityOnly"] == true || r["promotion"] == true || r["bindingComplete"] != true {
      return None;
    }
    let last = r["messages"].as_array()?.last()?;
    if last["direction"] != "in" { return None; }
    // The same real-time arrival can acquire a ledger row ID on a later scan.
    let key = r["contactKey"].as_str().or_else(|| r["rowKey"].as_str())?;
    Some((key, last["atMs"].as_u64()?, r["priority"]["code"] == 0))
  }).collect())
}

static PREVIEW:std::sync::atomic::AtomicBool=std::sync::atomic::AtomicBool::new(false);
fn notification_summary(old: &Value, current: &Value) -> Option<String> {
  let before = attention(old)?;
  let rows = attention(current)?;
  let mut new_count = 0;
  let mut urgent = 0;
  for &(key, at, high) in &rows {
    if !before.iter().any(|&(k,t,_)| key == k && t >= at) {
      new_count += 1;
      if high { urgent += 1; }
    }
  }
  if new_count == 0 { return None; }
  if PREVIEW.load(std::sync::atomic::Ordering::Relaxed) && new_count==1 {
    if let Some(&(key,at,_))=rows.iter().find(|&&(key,at,_)|!before.iter().any(|&(k,t,_)|key==k && t>=at)){
      if let Some(item)=current["items"].as_array()?.iter().find(|i|i["contactKey"]==key&&i["promotion"]!=true&&
          i["messages"].as_array().and_then(|m|m.last()).is_some_and(|m|m["atMs"]==at&&m["direction"]=="in"&&m["masked"]!=true)){
        let body=item["messages"].as_array()?.last()?["text"].as_str().unwrap_or("");
        if !body.is_empty()&&!private_brain_text(body){
          return Some(format!("{} · {}",item["displayName"].as_str().unwrap_or("微信"),body.chars().filter(|c|!c.is_control()).take(72).collect::<String>()));
        }
      }
    }
  }
  let priority = if urgent > 0 { format!("其中 {urgent} 条紧急，") } else { String::new() };
  Some(format!("新增 {new_count} 条，{priority}共 {} 条待回复", rows.len()))
}

fn notification_target(old: &Value, current: &Value) -> Option<String> {
  let before = attention(old)?;
  attention(current)?.into_iter().find(|&(key, at, _)|
    !before.iter().any(|&(old_key, old_at, _)| old_key == key && old_at >= at)
  ).map(|(key, _, _)| key.to_string())
}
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
    let continuous = row["state"] == "continuous";
    let live = row["state"] == "live";
    let contact = &row["contactKey"];
    let valid_contact = contact.as_str().is_some_and(valid_contact_key);
    if !matches!(role, "primary" | "secondary" | "unknown")
      || (!contact.is_null() && !valid_contact)
      || continuous != (row["continuityOnly"] == true)
      || live != (row["liveOnly"] == true)
      || (continuous && row["continuousChat"] != true)
      || ((live || continuous) && (!valid_contact || role == "unknown"))
      || !keys.insert(id)
      || !id.starts_with(&format!("{role}:"))
      || row["itemVersion"].as_str().is_none_or(str::is_empty)
    {
      return Err(fail.into());
    }
  }
  Ok(stamp)
}

// A failed read must not evict the only copy a paired phone can use.
// A complete empty board, on the other hand, is authoritative.
fn readable_turns(snapshot: &Value) -> bool {
  snapshot["items"].as_array().is_some_and(|rows| rows.iter().any(|row| {
    row["bindingComplete"] == true && row["messagesComplete"] == true
      && row["contactKey"].as_str().is_some_and(valid_contact_key)
      && row["messages"].as_array().is_some_and(|m| !m.is_empty())
  }))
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
      if name == "desk" && host == "paired"
        && snapshot["completeness"] != "complete" && !readable_turns(snapshot)
        && readable_turns(&previous["snapshot"])
      {
        return Err("电脑快照暂不可用，已保留上次可读会话".into());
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

fn private_brain_text(raw: &str) -> bool {
  let text = raw.to_ascii_lowercase();
  if ["身份证","证件号","银行卡","密码","登录码","动态码","验证码","核销码","授权码",
      "病历号","家庭住址","详细地址","手机号","联系方式","微信号","收件地址","含私密信息",
      "api key","api_key","api-key","apikey","token","bearer ","sk-","https://","http://",
      "www.","wxid_","@","＠"].iter().any(|s| text.contains(*s)) {
    return true;
  }
  let mut digits = 0;
  for ch in text.chars() {
    if ch.is_numeric() {
      digits += 1;
      if digits >= 7 { return true; }
    } else if ch != '-' && !ch.is_whitespace() {
      digits = 0;
    }
  }
  false
}

fn brain_message(m: &Value) -> Option<Value> {
  let kind = match m["kind"].as_str().unwrap_or("text") {
    "emoji" => "sticker",
    other => other,
  };
  let raw = m["text"].as_str().unwrap_or("").trim();
  let text = if raw.is_empty() && kind == "image" && m["preview"].as_str().is_some() {
    "[图片]"
  } else { raw };
  if m["masked"] == true || m["truncated"] == true || text.is_empty() || private_brain_text(text)
    || !matches!(m["direction"].as_str(), Some("in" | "out"))
    || !matches!(kind, "text" | "voice" | "image" | "sticker" | "video" | "file")
    || (kind == "voice" && text.contains("未转写"))
  {
    return None;
  }
  Some(json!({"direction":m["direction"], "kind":kind, "text":text}))
}

// Keep the original message indexes so image attachment N still refers to N.
fn draft_messages(messages: &[Value], continuous: bool) -> Result<Vec<Value>, String> {
  if continuous && messages.len() != 1 {
    return Err("持续聊的最新消息已变化，请重新选择".into());
  }
  let mut current = Vec::with_capacity(messages.len());
  let mut skipped_voice = false;
  let mut readable_text = false;
  for m in messages {
    if !continuous && m["direction"] != "in" {
      return Err("当前来信方向已变化，请重新核对".into());
    }
    let raw = m["text"].as_str().unwrap_or("").trim();
    if m["kind"] == "voice" && (raw.is_empty() || raw.contains("未转写")
      || matches!(raw, "[语音]" | "[语音消息]" | "[内容暂不可读]"))
      && m["masked"] != true && m["truncated"] != true && !private_brain_text(raw)
      && matches!(m["direction"].as_str(), Some("in" | "out"))
    {
      skipped_voice = true;
      current.push(json!({"direction":m["direction"],"kind":"voice","text":"[语音未转写]"}));
      continue;
    }
    let parsed = brain_message(m).ok_or("本轮包含私密或无法读取的消息")?;
    readable_text |= matches!(parsed["kind"].as_str(), Some("text" | "voice")) && raw != "[内容暂不可读]";
    current.push(parsed);
  }
  if skipped_voice && !readable_text {
    return Err("本轮语音尚未转写，缺少可用于起草的文字".into());
  }
  Ok(current)
}

// Only JPEG thumbnails projected by the paired desktop for this exact turn.
// Never accept paths, bytes or attachment references from the command payload.
fn muse_images(data: &Value, p: &Value) -> Vec<crate::protocol_client::DirectUploadAttachment> {
  use base64::Engine;
  if p["brainProvider"] != "muse" || p["includeImages"] != true { return Vec::new(); }
  let Some(messages) = data["snapshot"]["items"].as_array().and_then(|rows| rows.iter().find(|r|
    r["rowKey"] == p["rowKey"] && r["accountRole"] == p["accountRole"] && r["itemVersion"] == p["itemVersion"]
  )).and_then(|r| r["messages"].as_array()) else { return Vec::new() };
  let mut images=Vec::new();
  for (i,m) in messages.iter().enumerate().rev() {
    if m["kind"]!="image" || m["direction"]!="in" || m["masked"]==true || m["truncated"]==true { continue; }
    let Some(b64)=m["preview"].as_str().and_then(|s| s.strip_prefix("data:image/jpeg;base64,")) else { continue };
    if b64.len()>114_000 { continue; }
    let Ok(jpeg)=base64::engine::general_purpose::STANDARD.decode(b64) else { continue };
    if jpeg.len()>85_000 || !jpeg.starts_with(&[255,216,255]) || !jpeg.ends_with(&[255,217]) { continue; }
    images.push(crate::protocol_client::DirectUploadAttachment {
      name: format!("message-{}.jpg", i+1), mime_type:"image/jpeg".into(),
      data_base64:b64.to_owned(), size:jpeg.len(),local_path:None,extracted_text:None,
    });
    if images.len()==3 { break; }
  }
  images.reverse();
  images
}

fn brain_prompt(data: &Value, p: &Value, now: u64) -> Result<String, String> {
  let snapshot = &data["snapshot"];
  let stamp = checked_source(snapshot, now)?;
  let scoped = snapshot["actionScope"] == "row-v1";
  let partial = scoped && snapshot["completeness"] == "partial";
  if data["host"] != "paired" || snapshot["contract"] != "wechat-todo/v3"
      || snapshot["completeness"] == "read_failed" {
    return Err("请先在这台手机同步已绑定电脑的微信待办".into());
  }
  // Manual drafting on the phone has no Desk side effects. Automatic requests
  // still need a recently published permission for this exact row.
  let manual = p["manualDraft"] == true;
  if manual && (p["action"] != "regenerate" || p["route"] != "brain" || p["automatic"] == true
      || !p["contactKey"].as_str().is_some_and(valid_contact_key)
      || !p["brainId"].as_str().is_some_and(|v| !v.trim().is_empty())
      || !matches!(p["brainProvider"].as_str(), Some("muse" | "gemini" | "dot" | "api"))) {
    return Err("请核对当前联系人和已选内置大脑".into());
  }
  let fresh = (snapshot["completeness"] == "complete" || partial)
    && (snapshot["isCurrent"] == true || partial)
    && (snapshot["countsComplete"] == true || partial) && stamp <= now && now - stamp < 60_000
    && snapshot["expiresAtMs"].as_u64().is_some_and(|v| v > now)
    && snapshot["enabledActions"].as_array().is_some_and(|a| a.iter().any(|v| v == "regenerate"));
  if !manual && !fresh { return Err("待办已过期或未开放生成，请刷新".into()); }
  let role = p["accountRole"].as_str().filter(|r| matches!(*r,"primary"|"secondary")).ok_or("账号归属异常")?;
  let item = snapshot["items"].as_array().and_then(|items| items.iter().find(|r| {
    r["rowKey"] == p["rowKey"] && r["itemVersion"] == p["itemVersion"] && r["accountRole"] == role
  })).ok_or("待办已变化，请刷新后重试")?;
  if !manual && scoped && !item["enabledActions"].as_array().is_some_and(|a| a.iter().any(|v| v == "regenerate")) {
    return Err("这条待办暂未核实，请刷新后再试".into());
  }
  let continuous = item["state"] == "continuous";
  let live = item["state"] == "live";
  if (p.get("action").is_some() && p["action"] != "regenerate")
    || (p.get("contactKey").is_some() && p["contactKey"] != item["contactKey"])
    || ((continuous || live) && ((!manual && (!scoped || item["currentHead"] != true))
      || p["action"] != "regenerate" || p["contactKey"] != item["contactKey"]))
    || (!continuous && !live && item["state"] != "open")
    || item["bindingComplete"] != true || item["messagesComplete"] != true
  {
    return Err("当前待办不可生成".into());
  }
  let intent = match (continuous, p.get("chatIntent")) {
    (true, Some(v)) if v == "start" => "start",
    (true, Some(v)) if v == "followup" => "followup",
    (false, None) => "reply",
    (false, Some(v)) if v == "reply" => "reply",
    _ => return Err("会话状态已变化，请重新选择起草方式".into()),
  };
  let messages = item["messages"].as_array().filter(|m| !m.is_empty()).ok_or("缺少聊天消息")?;
  let current = draft_messages(messages, continuous)?;
  let history = item["context"].as_array().map(Vec::as_slice).unwrap_or_default();
  let recent: Vec<_> = history[history.len().saturating_sub(6)..].iter().filter_map(brain_message).collect();
  let directions = p["directions"].as_array().ok_or("方向格式异常")?;
  let instruction = p["instruction"].as_str().ok_or("生成要求格式异常")?.trim();
  if directions.len() > 12 || directions.iter().any(|v| v.as_str().is_none_or(|d| {
    !matches!(d,"更简短"|"更热情"|"更冷淡克制"|"更幽默"|"更正式"|"更亲昵"|"追问推进"|
      "答应下来"|"委婉拒绝"|"拖延一下"|"换个话题"|"带表情包感")
  })) || instruction.chars().count() > 240 || private_brain_text(instruction) {
    return Err("请核对生成方向或移除私密信息".into());
  }
  let style = |key: &str| item["profile"][key].as_str().filter(|v| !private_brain_text(v)).unwrap_or("");
  let memory:Vec<&str>=item["profile"]["memory"].as_array().into_iter().flatten()
    .filter_map(Value::as_str).filter(|m| !private_brain_text(m) && m.chars().count()<=180)
    .take(3).collect();
  let mut request = json!({
    "memory":memory, "context":recent,"current":current,"style":style("style"),"relationship":style("intimacy"),
    "directions":directions,"instruction":instruction,"chatIntent":intent
  });
  if let Some(count) = p.get("bubbleCount") {
    request["bubbleCount"] = json!(count.as_u64().filter(|n| (1..=5).contains(n)).ok_or("气泡数须为 1 至 5 的整数")?);
  }
  let prompt = request.to_string();
  if prompt.chars().count() > 10_500 { return Err("本轮消息过长，请手动回复".into()); }
  Ok(prompt)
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
  if action == "brain-status" {
    return Ok(mgr.wechat_brain_status().await);
  }
  let dir = mgr.app_data_dir().await;
  let (cfg, notifications) = {
    let locked = mgr.inner.lock().await;
    let settings = &locked.store.settings;
    (settings.webdav.clone(), settings.reply_notification_enabled)
  };
  #[cfg(mobile)]
  let desk = desk_cache(&app, &dir).await?;
  #[cfg(not(mobile))]
  let desk: Option<Cache> = {
    let _ = app;
    None
  };
  match action.as_str() {
    "activity" => {
      #[cfg(target_os = "ios")]
      {
        let live = payload.as_ref().is_some_and(|p| p["live"] == true);
        PREVIEW.store(payload.as_ref().is_some_and(|p|p["preview"]==true),std::sync::atomic::Ordering::Relaxed);
        // Only a provider tag may reach the lock screen. Omit to keep a running
        // timer on a routine snapshot refresh, or explicitly clear with "".
        let drafting = payload.as_ref().and_then(|p| p["drafting"].as_str());
        if !matches!(drafting, None | Some("" | "muse" | "dot" | "gpt" | "api" | "gemini" | "muse-running" | "muse-approval" | "muse-done" | "codex-done" | "work")) {
          return Err("无效的起草来源".into());
        }
        let independent=matches!(drafting,Some("muse-running"|"muse-approval"|"muse-done"|"codex-done"|"work"));
        let data=if independent {Value::Null} else {desk.as_ref().map(|d|d.read("desk")).transpose()?.flatten().unwrap_or(Value::Null)};
        let snapshot = &data["snapshot"];
        let stamp = snapshot["sourceAtMs"].as_u64().unwrap_or(0);
        let now = now_ms();
        let rows = attention(snapshot).unwrap_or_default();
        let update = json!({
          "total": if drafting==Some("work"){payload.as_ref().and_then(|v|v["workCount"].as_u64()).unwrap_or(0).min(9999)}else{rows.len() as u64}, "urgent": rows.iter().filter(|r| r.2).count(), "updatedAtMs": if independent{now}else{stamp},
          "drafting": drafting,
          "live": live && (independent || now.saturating_sub(stamp) < 300_000 && snapshot["expiresAtMs"].as_u64().unwrap_or(0) > now)
        });
        drop(desk);
        return crate::platform::mobile::wechat_activity(&app, &update).await;
      }
      #[cfg(not(target_os = "ios"))]
      Ok(json!({"enabled":false,"authorized":false}))
    }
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
      let previous = cache.read("desk")?;
      let accepted = cache.accept("desk", "paired", &snapshot)?;
      if notifications && accepted && snapshot["expiresAtMs"].as_u64().unwrap_or(0) > now_ms() {
        if let Some(previous_row) = previous {
          let previous_snapshot = &previous_row["snapshot"];
          if let Some(body) = notification_summary(previous_snapshot, &snapshot) {
            if let Some(contact_key) = notification_target(previous_snapshot, &snapshot) {
              mgr.send_targeted_notification(&app, "wechat-todo", Some("wechat".to_string()), Some(contact_key), "Sharky · 微信待办", &body);
            } else {
              SessionManager::send_system_notification(&app, 1879400511, "Sharky · 微信待办", &body);
            }
          }
        }
      }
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
    "brain" => {
      let cache = desk.ok_or("等待电脑绑定")?;
      let payload = payload.ok_or("缺少内置大脑请求")?;
      let data = cache.read("desk")?.ok_or(CACHE_ERROR)?;
      let prompt = brain_prompt(&data, &payload, now_ms())?;
      #[cfg(mobile)]
      let original_scope = cache.scope.clone();
      drop(cache);
      let images = muse_images(&data, &payload);
      let result = mgr.generate_local_brain_options(&app, &prompt, &payload, &images).await?;
      // Reopen through the current phone binding. A changed session, contact,
      // profile or message must never inherit another turn's late model result.
      #[cfg(mobile)]
      {
        let bound = desk_cache(&app, &dir).await?.ok_or("手机绑定已变化，已放弃本次建议")?;
        if bound.scope != original_scope { return Err("手机绑定已变化，已放弃本次建议".into()); }
        let latest = bound.read("desk")?.ok_or(CACHE_ERROR)?;
        if brain_prompt(&latest, &payload, now_ms())? != prompt {
          return Err("起草期间会话已更新，请按最新内容重新生成".into());
        }
      }
      Ok(result)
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
  fn brain_prompt_only_uses_same_bound_turn_and_six_prior_messages() {
    let p=json!({"rowKey":"primary:P1","itemVersion":"v1","accountRole":"primary","directions":[],"instruction":""});
    let history: Vec<_>=(0..9).map(|i|json!({"direction":"out","kind":"text","text":format!("前文{i}")})).collect();
    let messages: Vec<_>=(0..13).map(|i|json!({"direction":"in","kind":"text","text":format!("本轮{i}")})).collect();
    let mut data=json!({"host":"paired","snapshot":{
      "contract":"wechat-todo/v3","completeness":"complete","countsComplete":true,"isCurrent":true,
      "enabledActions":["regenerate"],"sourceAtMs":100,"expiresAtMs":100000,
      "items":[{"rowKey":"primary:P1","itemVersion":"v1","accountRole":"primary","state":"open",
        "displayName":"隐去昵称","bindingComplete":true,"messagesComplete":true,"context":history,"messages":messages,
        "profile":{"style":"自然","memory":["喜欢简短答复","银行卡号不带入存档"]}}]
    }});
    let prompt=brain_prompt(&data,&p,101).unwrap();
    let v:Value=serde_json::from_str(&prompt).unwrap();
    assert_eq!(v["context"].as_array().unwrap().len(),6);
    assert_eq!(v["context"][0]["text"],"前文3");
    assert_eq!(v["current"].as_array().unwrap().len(),13);
    assert_eq!(v["style"],"自然");
    assert!(prompt.contains("喜欢简短答复"));
    assert!(!prompt.contains("隐去昵称") && !prompt.contains("不带入存档"));
    let mut partial=data.clone();
    partial["snapshot"]["completeness"]=json!("partial");
    partial["snapshot"]["isCurrent"]=json!(false);
    partial["snapshot"]["countsComplete"]=json!(false);
    assert!(brain_prompt(&partial,&p,101).is_err());
    partial["snapshot"]["actionScope"]=json!("row-v1");
    assert!(brain_prompt(&partial,&p,101).is_err());
    partial["snapshot"]["items"][0]["enabledActions"]=json!(["regenerate"]);
    partial["snapshot"]["items"][0]["messages"]=json!([{"direction":"in","kind":"image",
      "text":"[图片]","preview":"data:image/jpeg;base64,/9j/4P/Z"}]);
    let mut request=p.clone();
    request["brainProvider"]=json!("muse");
    request["includeImages"]=json!(true);
    let text=brain_prompt(&partial,&request,101).unwrap();
    assert!(text.contains("[图片]") && !text.contains("base64"));
    assert_eq!(muse_images(&partial,&request).len(),1);
    request["itemVersion"]=json!("expired");
    assert!(muse_images(&partial,&request).is_empty());
    assert!(brain_prompt(&data,&p,60100).is_err());
    for (field,wrong) in [("rowKey","primary:P2"),("accountRole","secondary"),("itemVersion","old"),("instruction","密码")] {
      let mut bad=p.clone();
      bad[field]=json!(wrong);
      assert!(brain_prompt(&data,&bad,101).is_err());
    }
    data["snapshot"]["items"][0]["messages"][0]["masked"]=json!(true);
    assert!(brain_prompt(&data,&p,101).is_err());
    data["snapshot"]["items"][0]["messages"][0]["masked"]=json!(false);
    data["snapshot"]["enabledActions"]=json!([]);
    assert!(brain_prompt(&data,&p,101).is_err());
  }
  fn thread_request(continuous: bool) -> (Value, Value) {
    let key = "ab".repeat(16);
    let mut request = json!({"action":"regenerate","rowKey":"primary:P4","accountRole":"primary",
      "itemVersion":"current","contactKey":key,"directions":[],"instruction":"","bubbleCount":2});
    if continuous { request["chatIntent"] = json!("followup"); }
    let row = json!({"rowKey":"primary:P4","accountRole":"primary","itemVersion":"current","contactKey":key,
      "state":if continuous {"continuous"} else {"live"}, "liveOnly":!continuous,
      "continuousChat":continuous, "continuityOnly":continuous,"currentHead":true,
      "bindingComplete":true,"messagesComplete":true,
      "enabledActions":["regenerate"],"context":[{"text":"前文","kind":"text","direction":"in","atMs":40}],
      "messages":[{"direction":if continuous {"out"} else {"in"},"text":"最近消息","kind":"text","atMs":90}]});
    let data = json!({"host":"paired","snapshot":{"contract":"wechat-todo/v3","completeness":"complete",
      "sourceAtMs":100,"expiresAtMs":100000,"isCurrent":true,"countsComplete":true,"items":[row],
      "enabledActions":["regenerate"],"actionScope":"row-v1"}});
    (data, request)
  }

  #[test]
  fn continuous_drafts_use_one_bound_head_and_preserve_direction() {
    let (mut data, mut request) = thread_request(true);
    for direction in ["in", "out"] {
      data["snapshot"]["items"][0]["messages"][0]["direction"] = json!(direction);
      for intent in ["start", "followup"] {
        request["chatIntent"] = json!(intent);
        let prompt = brain_prompt(&data, &request, 101).unwrap();
        let v: Value = serde_json::from_str(&prompt).unwrap();
        assert_eq!(v["current"][0]["direction"], direction);
        assert_eq!(v["chatIntent"], intent);
        assert!(v.get("contactKey").is_none());
      }
    }
    for field in ["action", "contactKey", "chatIntent"] {
      let mut bad = request.clone();
      bad.as_object_mut().unwrap().remove(field);
      assert!(brain_prompt(&data, &bad, 101).is_err());
    }
    for field in ["continuousChat","continuityOnly","bindingComplete","messagesComplete"] {
      let mut bad = data.clone();
      bad["snapshot"]["items"][0][field] = json!(false);
      assert!(brain_prompt(&bad, &request, 101).is_err());
    }
    let list = data["snapshot"]["items"][0]["messages"].as_array_mut().unwrap();
    list.push(list[0].clone());
    assert!(brain_prompt(&data, &request, 101).is_err());
  }

  #[test]
  fn live_drafts_only_reply_to_verified_inbound() {
    let (mut data, mut request) = thread_request(false);
    let prompt:Value = serde_json::from_str(&brain_prompt(&data, &request, 101).unwrap()).unwrap();
    assert_eq!(prompt["chatIntent"], "reply");
    for (key, value) in [("chatIntent","start"), ("action","send"), ("contactKey","invalid")] {
      let mut bad = request.clone();
      bad[key] = json!(value);
      assert!(brain_prompt(&data, &bad, 101).is_err());
    }
    for n in 1..=5 {
      request["bubbleCount"] = json!(n);
      let prompt:Value = serde_json::from_str(&brain_prompt(&data, &request, 101).unwrap()).unwrap();
      assert_eq!(prompt["bubbleCount"], n);
    }
    for bad in [Value::Null,json!(0),json!(6),json!("2"),json!(2.0),json!(true),json!(-1)] {
      request["bubbleCount"] = bad;
      assert!(brain_prompt(&data, &request, 101).is_err());
    }
    request.as_object_mut().unwrap().remove("bubbleCount");
    assert!(brain_prompt(&data, &request, 101).is_ok());
    data["snapshot"]["items"][0]["messages"][0]["direction"] = json!("out");
    assert!(brain_prompt(&data, &request, 101).is_err());
  }

  #[test]
  fn realtime_and_continuous_drafts_require_permissions_and_exact_key() {
    for continuous in [false,true] {
      let (data, request) = thread_request(continuous);
      assert!(brain_prompt(&data, &request, 60100).is_err());
      let mut bad = data.clone();
      bad["snapshot"]["actionScope"] = Value::Null;
      assert!(brain_prompt(&bad,&request,101).is_err());
      let mut bad = data.clone();
      bad["snapshot"]["items"][0]["currentHead"] = json!(false);
      assert!(brain_prompt(&bad,&request,101).is_err());
      let mut bad = data.clone();
      bad["snapshot"]["items"][0]["enabledActions"] = json!([]);
      assert!(brain_prompt(&bad,&request,101).is_err());
      let mut bad = data.clone();
      bad["snapshot"]["items"][0]["contactKey"] = json!("bb".repeat(16));
      assert!(brain_prompt(&bad,&request,101).is_err());
      bad["snapshot"]["items"][0]["contactKey"] = json!("Z".repeat(32));
      assert!(checked_source(&bad["snapshot"],101).is_err());
    }
  }

  fn manual_muse(continuous: bool) -> (Value, Value) {
    let (mut data, mut request) = thread_request(continuous);
    request["manualDraft"] = json!(true);
    request["route"] = json!("brain");
    request["brainProvider"] = json!("muse");
    request["brainId"] = json!("muse:test");
    let s = &mut data["snapshot"];
    s["completeness"] = json!("stale");
    s["isCurrent"] = json!(false);
    s["countsComplete"] = json!(false);
    s["enabledActions"] = json!([]);
    s["items"][0]["enabledActions"] = json!([]);
    s["items"][0]["currentHead"] = json!(false);
    (data, request)
  }

  #[test]
  fn manual_phone_drafting_uses_only_the_exact_bound_cache() {
    for continuous in [true,false] {
      let (mut data, p) = manual_muse(continuous);
      let late = 5_100_000;
      let answer = brain_prompt(&data, &p, late).unwrap();
      assert!(!answer.contains("muse:test"));
      for field in ["manualDraft", "action", "route", "contactKey", "brainId", "brainProvider"] {
        let mut invalid = p.clone();
        invalid.as_object_mut().unwrap().remove(field);
        assert!(brain_prompt(&data, &invalid, late).is_err(), "missing {field}");
      }
      for (field,wrong) in [("accountRole","secondary"),("contactKey","11111111111111111111111111111111"),
        ("itemVersion","previous"),("rowKey","primary:P5"),("route","assistant"),("action","send")] {
        let mut invalid = p.clone();
        invalid[field] = json!(wrong);
        assert!(brain_prompt(&data, &invalid, late).is_err(), "wrong {field}");
      }
      let mut auto = p.clone();
      auto["automatic"] = json!(true);
      assert!(brain_prompt(&data, &auto, late).is_err());
      for field in ["bindingComplete", "messagesComplete"] {
        let mut invalid = data.clone();
        invalid["snapshot"]["items"][0][field] = json!(false);
        assert!(brain_prompt(&invalid, &p, late).is_err());
      }
      data["host"] = json!("sync");
      assert!(brain_prompt(&data, &p, late).is_err());
    }
    let (mut data,p) = manual_muse(false);
    data["snapshot"]["items"][0]["state"] = json!("open");
    data["snapshot"]["items"][0]["liveOnly"] = json!(false);
    data["snapshot"]["completeness"] = json!("partial");
    assert!(brain_prompt(&data, &p, 5_100_000).is_ok());
  }

  #[test]
  fn untranscribed_voice_only_contributes_a_placeholder_with_readable_text() {
    let (mut data,p) = manual_muse(false);
    let voice = json!({"direction":"in","kind":"voice","text":"[语音·未转写]"});
    let text = json!({"direction":"in","kind":"text","text":"明天去喝茶 ☕"});
    let emoji = json!({"direction":"in","kind":"emoji","text":"[表情]"});
    data["snapshot"]["items"][0]["messages"] = json!([voice, text, emoji]);
    let prompt: Value = serde_json::from_str(&brain_prompt(&data,&p,120000).unwrap()).unwrap();
    assert_eq!(prompt["current"][0]["text"], "[语音未转写]");
    assert_eq!(prompt["current"][1]["text"], "明天去喝茶 ☕");
    assert_eq!(prompt["current"][2]["kind"], "sticker");
    for field in ["masked", "truncated"] {
      let mut bad = data.clone();
      bad["snapshot"]["items"][0]["messages"][0][field] = json!(true);
      assert!(brain_prompt(&bad,&p,120000).is_err());
    }
    data["snapshot"]["items"][0]["messages"] = json!([voice]);
    assert!(brain_prompt(&data,&p,120000).is_err());
  }

  #[test]
  fn paired_cache_keeps_last_readable_turn_until_a_real_update() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir(&dir).unwrap();
    let (data,p) = manual_muse(false);
    let open = || Cache::open(&dir,"desk-test".into(),"test-only".into()).unwrap();
    let original = &data["snapshot"];
    assert!(open().accept("desk","paired",original).unwrap());
    assert!(!open().accept("desk","paired",original).unwrap());
    let mut conflict = original.clone();
    conflict["items"][0]["itemVersion"] = json!("another");
    assert!(open().accept("desk","paired",&conflict).is_err());
    let mut unusable = original.clone();
    unusable["sourceAtMs"] = json!(150);
    unusable["items"] = json!([]);
    for state in ["read_failed","partial","stale"] {
      unusable["completeness"] = json!(state);
      assert!(open().accept("desk","paired",&unusable).is_err());
      let stored = open().read("desk").unwrap().unwrap();
      assert_eq!(stored["snapshot"], *original);
      assert!(brain_prompt(&stored,&p,120000).is_ok());
    }
    unusable["completeness"] = json!("complete");
    unusable["isCurrent"] = json!(true);
    unusable["countsComplete"] = json!(true);
    unusable["counts"] = json!({"total":0});
    assert!(open().accept("desk","paired",&unusable).unwrap());
    assert!(brain_prompt(&open().read("desk").unwrap().unwrap(),&p,120000).is_err());
    std::fs::remove_file(dir.join("wechat-workbench.db")).unwrap();
    std::fs::remove_dir(dir).unwrap();
  }

  #[test]
  fn live_notification_counts_once_and_excludes_continuity() {
    let (held, _) = thread_request(true);
    let (arriving, _) = thread_request(false);
    let mut current = arriving["snapshot"].clone();
    assert_eq!(attention(&held["snapshot"]).unwrap().len(), 0);
    assert!(notification_summary(&held["snapshot"],&current).unwrap().contains("共 1 条待回复"));
    current["items"][0]["state"] = json!("open");
    current["items"][0]["liveOnly"] = json!(false);
    current["items"][0]["rowKey"] = json!("primary:P55");
    assert_eq!(notification_summary(&arriving["snapshot"], &current), None);
  }

  #[test]
  fn no_notification_for_timestamp_only_changes_or_ads() {
    let s = |stamp,at,promotion| json!({
      "completeness":"complete","isCurrent":true,"countsComplete":true,"sourceAtMs":stamp,
      "items":[{"rowKey":"primary:P1","state":"open","bindingComplete":true,
        "messages":[{"atMs":at,"direction":"in"}],"priority":{"code":0},"promotion":promotion}]
    });
    let old=s(1,1,false);
    assert_eq!(notification_summary(&old, &s(2,1,false)),None);
    assert_eq!(notification_summary(&old, &s(2,2,true)),None);
    assert!(notification_summary(&old, &s(2,2,false)).unwrap().contains("1 条紧急"));
  }

  #[test]
  fn notification_target_tracks_one_new_contact_and_ignores_ads() {
    let old = json!({"completeness":"complete","isCurrent":true,"countsComplete":true,
      "items":[{"contactKey":"a","state":"open","bindingComplete":true,
        "messages":[{"atMs":10,"direction":"in"}],"priority":{"code":1},"promotion":false}]});
    let current = json!({"completeness":"complete","isCurrent":true,"countsComplete":true,
      "items":[
        {"contactKey":"a","state":"open","bindingComplete":true,
          "messages":[{"atMs":10,"direction":"in"}],"priority":{"code":1},"promotion":false},
        {"contactKey":"b","state":"open","bindingComplete":true,
          "messages":[{"atMs":20,"direction":"in"}],"priority":{"code":1},"promotion":false}]});
    assert_eq!(notification_target(&old,&current).as_deref(),Some("b"));
    let mut ad=current.clone();ad["items"][1]["promotion"] = json!(true);
    assert_eq!(notification_target(&old,&ad),None);
  }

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
