//! Local group board. The store owns the board and its reminder watermarks.
//! Only the manager WebView can mutate it. Reports never dispatch an AI turn.
use super::*;
use crate::storage::GroupAutomationConfig;
use chrono::{DateTime, Local, NaiveTime, Timelike};

pub(crate) enum BoardChange {
  Upsert {
    id: Option<String>,
    title: String,
    owner: Option<AccountKey>,
    step: Option<String>,
    path: Option<String>,
  },
  Status {
    id: String,
    status: GroupTaskCardStatus,
    owner: Option<AccountKey>,
  },
  Handoff {
    id: String,
    handoff: crate::storage::SharkyWorkHandoff,
    expected_revision: Option<u64>,
  },
  Delete(String),
  FromChain {
    id: String,
    name: Option<String>,
  },
  Template(GroupRelayTemplate),
  DeleteTemplate(String),
  Configure(GroupAutomationConfig),
  Report,
}

fn text(value: &str, max: usize, label: &str) -> Result<String, String> {
  if value.chars().count() > max {
    return Err(format!("{label}不能超过 {max} 字"));
  }
  Ok(value.trim().to_string())
}

pub(super) fn card_title(raw: &str) -> String {
  let title = raw
    .lines()
    .map(str::trim)
    .find(|s| !s.is_empty())
    .unwrap_or("接力任务");
  title.chars().take(100).collect()
}

fn deliverable(
  path: &str,
  label: &str,
  owner: Option<&AccountKey>,
  owner_name: &str,
  ts: u64,
) -> TaskDeliverable {
  let name = path
    .split('?')
    .next()
    .unwrap_or(path)
    .rsplit(['/', '\\'])
    .next()
    .unwrap_or(path);
  TaskDeliverable {
    id: Uuid::new_v4().to_string(),
    kind: if path.starts_with("https://") || path.starts_with("http://") {
      "link"
    } else {
      "file"
    }
    .into(),
    label: if label.is_empty() { name } else { label }
      .chars()
      .take(128)
      .collect(),
    path_or_url: path.to_string(),
    from_member: owner.cloned(),
    from_name: owner_name.to_string(),
    created_at_ms: ts,
  }
}

pub(super) fn extract_deliverables(
  content: &str,
  media: &[GroupMediaAttachment],
  owner: Option<&AccountKey>,
  owner_name: &str,
  ts: u64,
) -> Vec<TaskDeliverable> {
  let mut items = Vec::new();
  let mut seen = HashSet::new();
  let mut add = |s: &str, name: &str| {
    if !s.is_empty()
      && s.len() <= 4096
      && items.len() < 24
      && !s.starts_with("data:")
      && seen.insert(s.to_owned())
    {
      items.push(deliverable(s, name, owner, owner_name, ts));
    }
  };
  for a in media {
    add(
      a.local_path.as_deref().unwrap_or(&a.url),
      a.name.as_deref().unwrap_or(""),
    );
  }
  for token in
    content.split(|c: char| c.is_whitespace() || "()<>[]「」。，：、（）\u{60}\"".contains(c))
  {
    let path = token.trim_end_matches([',', '.', ';']);
    if path.starts_with("https://")
      || path.starts_with("http://")
      || path.starts_with("/mnt/data/")
      || path.starts_with("sandbox:/mnt/data/")
    {
      add(path, "");
    }
  }
  items
}

fn valid_owner(g: &GroupChatRecord, key: &AccountKey) -> Result<(), String> {
  if !g.members.contains(key) {
    return Err("该成员已离开本群，请重新选择".into());
  }
  Ok(())
}

fn save_template(
  g: &mut GroupChatRecord,
  mut tpl: GroupRelayTemplate,
  now: u64,
) -> Result<(), String> {
  tpl.name = text(&tpl.name, 100, "模板名")?;
  tpl.description = text(&tpl.description, 1000, "说明")?;
  if tpl.name.is_empty()
    || tpl.steps.is_empty()
  {
    return Err("请输入模板名，并至少设置一个步骤".into());
  }
  for step in &mut tpl.steps {
    valid_owner(g, &step.member)?;
    step.stage_prompt = text(&step.stage_prompt, 4000, "步骤说明")?;
    step.expected_deliverable = text(&step.expected_deliverable, 1000, "交付说明")?;
  }
  tpl.updated_at_ms = now;
  if tpl.id.is_empty() {
    tpl.id = Uuid::new_v4().to_string();
    tpl.created_at_ms = now;
    g.relay_templates.push(tpl);
  } else {
    let idx = editable_template(g, &tpl.id)?;
    tpl.created_at_ms = g.relay_templates[idx].created_at_ms;
    g.relay_templates[idx] = tpl;
  }
  Ok(())
}

fn editable_template(g: &GroupChatRecord, id: &str) -> Result<usize, String> {
  if g
    .task_cards
    .iter()
    .any(|c| c.template_id.as_deref() == Some(id) && c.status != GroupTaskCardStatus::Done)
  {
    return Err("该模板仍有未完成的任务，请先完成任务或另存模板".into());
  }
  g.relay_templates
    .iter()
    .position(|t| t.id == id)
    .ok_or_else(|| "模板不存在".into())
}

fn mark_progress(card: &mut GroupTaskCard, now: u64) {
  card.updated_at_ms = now;
  card.escalated_at_ms = None;
  card.last_nudged_at_ms = None;
}

fn change(
  g: &mut GroupChatRecord,
  op: BoardChange,
  names: &HashMap<AccountKey, String>,
  now: u64,
) -> Result<(), String> {
  use BoardChange::*;
  let name_of = |k: &AccountKey| names.get(k).cloned().unwrap_or_else(|| "群成员".into());
  let locate = |g: &GroupChatRecord, id: &str| {
    g.task_cards
      .iter()
      .position(|c| c.id == id)
      .ok_or_else(|| "任务不存在".to_string())
  };
  match op {
    Upsert {
      id,
      title,
      owner,
      step,
      path,
    } => {
      let title = text(&title, 200, "任务标题")?;
      if title.is_empty() {
        return Err("请输入任务标题".into());
      }
      if let Some(key) = &owner {
        valid_owner(g, key)?;
      }
      let step = text(step.as_deref().unwrap_or(""), 200, "当前阶段")?;
      let path = text(path.as_deref().unwrap_or(""), 4096, "交付物")?;
      let idx = if let Some(id) = id {
        locate(g, &id)?
      } else {
        g.task_cards.push(GroupTaskCard {
          id: Uuid::new_v4().to_string(),
          title: String::new(),
          status: GroupTaskCardStatus::Todo,
          root_user_msg_id: None,
          current_owner: None,
          current_owner_name: String::new(),
          step_label: String::new(),
          hop_count: 0,
          template_id: None,
          template_step_index: None,
          deliverables: vec![],
          last_error: None,
          created_at_ms: now,
          updated_at_ms: now,
          handoff: None,
          last_nudged_at_ms: None,
          escalated_at_ms: None,
        });
        g.task_cards.len() - 1
      };
      let card = &mut g.task_cards[idx];
      card.title = title;
      card.current_owner_name = owner.as_ref().map(name_of).unwrap_or_default();
      card.current_owner = owner;
      card.step_label = step;
      if !path.is_empty() && !card.deliverables.iter().any(|x| x.path_or_url == path) {
        card.deliverables.push(deliverable(
          &path,
          "",
          card.current_owner.as_ref(),
          &card.current_owner_name,
          now,
        ));
      }
      mark_progress(card, now);
    }
    Status { id, status, owner } => {
      if let Some(key) = &owner {
        valid_owner(g, key)?;
      }
      let idx = locate(g, &id)?;
      let card = &mut g.task_cards[idx];
      if let Some(key) = owner {
        card.current_owner_name = name_of(&key);
        card.current_owner = Some(key);
      }
      card.status = status;
      if status != GroupTaskCardStatus::Blocked {
        card.last_error = None;
      }
      mark_progress(card, now);
    }
    Handoff { id, handoff, expected_revision } => {
      let idx = locate(g, &id)?;
      let card = &mut g.task_cards[idx];
      // A verified desktop assignee is independent of the group card owner.
      // Pin the explicit choice for the lifetime of this operation.
      if handoff.target_account_id.as_deref().and_then(|id| Uuid::parse_str(id).ok()).is_none() ||
          Uuid::parse_str(&handoff.operation_id).is_err() {
        return Err("交接身份或操作编号无效".into());
      }
      if let Some(old)=&card.handoff {
        if old.operation_id!=handoff.operation_id || old.target_account_id!=handoff.target_account_id ||
          handoff.server_task_id.as_ref().is_none_or(|id| id.trim().is_empty()) ||
          (old.server_task_id.is_some() && old.server_task_id!=handoff.server_task_id) ||
          old.updated_at_ms>=handoff.updated_at_ms || matches!(old.status.as_str(),"done"|"failed"|"expired") {
          return Err("交接回执已变化".into());
        }
      } else if expected_revision!=Some(card.updated_at_ms) || handoff.server_task_id.is_some() ||
        handoff.status!="unknown" || handoff.updated_at_ms!=0 || !matches!(card.status,GroupTaskCardStatus::Todo|GroupTaskCardStatus::Blocked) {
        return Err("请先登记交接".into());
      }
      card.status=match handoff.status.as_str(){
        "done" if handoff.result_summary.as_ref().is_some_and(|s| !s.trim().is_empty())=>GroupTaskCardStatus::Done,
        "failed"|"expired" if handoff.result_summary.as_ref().is_some_and(|s| !s.trim().is_empty())=>GroupTaskCardStatus::Blocked,
        "needs_attention"=>GroupTaskCardStatus::Blocked,
        "queued"|"assigned"|"running"|"awaiting_result"=>GroupTaskCardStatus::InProgress,
        "unknown"=>card.status,
        _=>return Err("无效交接状态".into()),
      };
      card.handoff = Some(handoff);
      card.updated_at_ms = now;
    }
    Delete(id) => {
      let idx = locate(g, &id)?;
      if let Some(root) = &g.task_cards[idx].root_user_msg_id {
        if g.messages.iter().any(|m| {
          m.task.as_ref().is_some_and(|t| &t.user_msg_id == root)
            && matches!(
              m.status,
              GroupReplyStatus::Queued
                | GroupReplyStatus::Sending
                | GroupReplyStatus::Streaming
                | GroupReplyStatus::WaitingApproval
            )
        }) {
          return Err("该任务仍在执行，请先停止接力".into());
        }
      }
      g.task_cards.remove(idx);
    }
    FromChain { id, name } => {
      let card = &g.task_cards[locate(g, &id)?];
      // Reuse explicit instructions only. Prompts and prior user messages stay in the original conversation.
      let mut steps = card
        .template_id
        .as_ref()
        .and_then(|id| g.relay_templates.iter().find(|t| &t.id == id))
        .map(|t| t.steps.clone())
        .unwrap_or_default();
      if steps.is_empty() {
        if let Some(root) = &card.root_user_msg_id {
          for m in g
            .messages
            .iter()
            .filter(|m| m.task.as_ref().is_some_and(|t| &t.user_msg_id == root))
          {
            if let Some(key) = m.sender.clone() {
              steps.push(GroupRelayTemplateStep {
                member: key,
                stage_prompt: String::new(),
                expected_deliverable: String::new(),
              });
            }
          }
        }
      }
      if steps.is_empty() {
        let member = card.current_owner.clone().ok_or("请先分派成员")?;
        steps.push(GroupRelayTemplateStep {
          member,
          stage_prompt: card.step_label.clone(),
          expected_deliverable: String::new(),
        });
      }
      let tpl = GroupRelayTemplate {
        name: name.unwrap_or_else(|| card_title(&card.title)),
        id: String::new(),
        description: String::new(),
        steps,
        created_at_ms: now,
        updated_at_ms: now,
      };
      save_template(g, tpl, now)?;
    }
    Template(tpl) => save_template(g, tpl, now)?,
    DeleteTemplate(id) => {
      let idx = editable_template(g, &id)?;
      g.relay_templates.remove(idx);
    }
    Configure(mut c) => {
      if !(1..=1440).contains(&c.stall_remind_mins) || !(1..=1440).contains(&c.stall_escalate_mins)
      {
        return Err("停滞与升级提醒须为 1 到 1440 分钟".into());
      }
      for clock in [&c.daily_report_time, &c.dnd_start, &c.dnd_end] {
        if minute(clock).is_none() {
          return Err("时间格式须为 HH:MM，例如 08:00".into());
        }
      }
      if c.dnd_enabled && c.dnd_start == c.dnd_end {
        return Err("免打扰开始与结束不能相同".into());
      }
      c.last_daily_report_date = g.automation.last_daily_report_date.clone();
      c.daily_report_use_brain = false;
      c.daily_report_push_im = false;
      g.automation = c;
    }
    Report => {
      let date = local_date(now);
      append_event(g, "日报", report(g, &date), now);
    }
  }
  Ok(())
}

fn minute(value: &str) -> Option<u32> {
  if value.len() != 5 {
    return None;
  }
  NaiveTime::parse_from_str(value, "%H:%M")
    .ok()
    .map(|t| t.hour() * 60 + t.minute())
}

fn quiet(cfg: &GroupAutomationConfig, time: u32) -> bool {
  if !cfg.dnd_enabled {
    return false;
  }
  let (Some(start), Some(end)) = (minute(&cfg.dnd_start), minute(&cfg.dnd_end)) else {
    return true;
  };
  if start <= end {
    time >= start && time < end
  } else {
    time >= start || time < end
  }
}

fn local_date(ms: u64) -> String {
  DateTime::from_timestamp_millis(ms as i64)
    .map(|t| t.with_timezone(&Local).date_naive().to_string())
    .unwrap_or_default()
}

fn report(g: &GroupChatRecord, date: &str) -> String {
  use GroupTaskCardStatus::*;
  let mut buckets = [vec![], vec![], vec![]];
  for card in &g.task_cards {
    let category = match card.status {
      Done if local_date(card.updated_at_ms) == date => 0,
      Done => continue,
      Blocked => 1,
      InProgress | Todo => 2,
    };
    let owner = if card.current_owner_name.is_empty() {
      "未分派"
    } else {
      &card.current_owner_name
    };
    let reason = card
      .last_error
      .as_deref()
      .filter(|_| category == 1)
      .map(|s| format!(" · {}", s.chars().take(120).collect::<String>()))
      .unwrap_or_default();
    buckets[category].push(format!("• {}（{owner}）{reason}", card.title));
  }
  let mut out = format!("{date} · {}", g.name);
  for (title, items) in ["今日完成", "仍然卡住", "明日待办"]
    .into_iter()
    .zip(buckets)
  {
    out.push_str(&format!(
      "\n\n{title}  {}\n{}",
      items.len(),
      if items.is_empty() {
        "无".into()
      } else {
        items.join("\n")
      }
    ));
  }
  out
}

fn append_event(g: &mut GroupChatRecord, label: &str, content: String, now: u64) {
  g.messages.push(GroupChatMessage {
    id: Uuid::new_v4().to_string(),
    role: "assistant".into(),
    sender: None,
    sender_name: format!("Sharky · {label}"),
    content,
    created_at_ms: now,
    status: GroupReplyStatus::Done,
    targets: vec![],
    error: None,
    stage_label: None,
    hop_depth: 0,
    auto_routed_channel: None,
    media: vec![],
    pending_approval: None,
    remote_id: None,
    note_actions: vec![],
    reply_to_id: None,
    task: None,
  });
}

// Local wall clock controls the schedule. Durable watermarks prevent duplicate
// events after a restart, clock change or waking from a suspended mobile app.
fn tick(g: &mut GroupChatRecord, now: u64, date: &str, time: u32) -> Vec<String> {
  let cfg = &g.automation;
  if quiet(cfg, time) {
    return vec![];
  }
  let mut events = vec![];
  if cfg.stall_remind_enabled {
    for c in &mut g.task_cards {
      if c.status == GroupTaskCardStatus::Done
        || c.escalated_at_ms.is_some_and(|n| n >= c.updated_at_ms)
      {
        continue;
      }
      let last = c.last_nudged_at_ms.filter(|n| *n >= c.updated_at_ms);
      let label = if let Some(nudged) = last {
        if now.saturating_sub(nudged) < cfg.stall_escalate_mins as u64 * 60_000 {
          continue;
        }
        c.escalated_at_ms = Some(now);
        "升级提醒"
      } else {
        if now.saturating_sub(c.updated_at_ms) < cfg.stall_remind_mins as u64 * 60_000 {
          continue;
        }
        c.last_nudged_at_ms = Some(now);
        "进度提醒"
      };
      let owner = if c.current_owner_name.is_empty() {
        "未分派"
      } else {
        &c.current_owner_name
      };
      events.push((
        label,
        format!(
          "{} · {} 分钟无进展，负责人：{owner}",
          c.title,
          now.saturating_sub(c.updated_at_ms) / 60_000
        ),
      ));
    }
  }
  if cfg.daily_report_enabled
    && minute(&cfg.daily_report_time).is_some_and(|due| time >= due)
    && cfg
      .last_daily_report_date
      .as_deref()
      .is_none_or(|last| last < date)
  {
    events.push(("日报", report(g, date)));
    g.automation.last_daily_report_date = Some(date.to_owned());
  }
  let mut notices = vec![];
  for (label, body) in events {
    notices.push(format!("{label} · {}", body.lines().next().unwrap_or("")));
    append_event(g, label, body, now + notices.len() as u64);
  }
  notices
}

impl SessionManager {
  pub(crate) async fn change_board(
    &self,
    app: &AppHandle,
    group_id: String,
    op: BoardChange,
  ) -> Result<ManagerSnapshot, String> {
    let mut locked = self.inner.lock().await;
    let idx = locked
      .store
      .group_chats
      .iter()
      .position(|g| g.id == group_id)
      .ok_or("群聊不存在")?;
    let g = &locked.store.group_chats[idx];
    let names = g
      .members
      .iter()
      .filter_map(|key| {
        Some((
          key.clone(),
          Self::resolve_member_alias_locked(&locked, key)?,
        ))
      })
      .collect();
    let mut next = g.clone();
    change(&mut next, op, &names, now_ms())?;
    let previous = std::mem::replace(&mut locked.store.group_chats[idx], next);
    if let Err(e) = locked.persist_metadata() {
      locked.store.group_chats[idx] = previous;
      return Err(e);
    }
    let snap = Self::snapshot_from_locked(&locked);
    drop(locked);
    self.mark_store_dirty();
    self.emit_snapshot(app, &snap);
    Ok(snap)
  }

  pub(super) fn start_board_timer(self: &Arc<Self>, app: AppHandle) {
    let weak = Arc::downgrade(self);
    tauri::async_runtime::spawn(async move {
      let mut timer = tokio::time::interval(std::time::Duration::from_secs(30));
      timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
      loop {
        timer.tick().await;
        let Some(mgr) = weak.upgrade() else {
          break;
        };
        mgr.poll_boards(&app).await;
      }
    });
  }

  async fn poll_boards(&self, app: &AppHandle) {
    let local = Local::now();
    let (time, date) = (
      local.hour() * 60 + local.minute(),
      local.date_naive().to_string(),
    );
    let mut locked = self.inner.lock().await;
    let mut undo = vec![];
    let mut notices = vec![];
    for (index, g) in locked.store.group_chats.iter_mut().enumerate() {
      if !(g.automation.stall_remind_enabled || g.automation.daily_report_enabled) {
        continue;
      }
      let old = (
        index,
        g.messages.len(),
        g.task_cards.clone(),
        g.automation.clone(),
      );
      let events = tick(g, local.timestamp_millis() as u64, &date, time);
      if !events.is_empty() {
        undo.push(old);
        notices.push((g.id.clone(), g.name.clone(), events.join("\n")));
      }
    }
    if undo.is_empty() {
      return;
    }
    if let Err(e) = locked.persist_metadata() {
      for (idx, len, cards, cfg) in undo {
        let g = &mut locked.store.group_chats[idx];
        g.messages.truncate(len);
        g.task_cards = cards;
        g.automation = cfg;
      }
      locked.notice = Some(e);
      notices.clear();
    } else {
      self.mark_store_dirty();
    }
    let snap = Self::snapshot_from_locked(&locked);
    drop(locked);
    self.emit_snapshot(app, &snap);
    for (id, name, body) in notices {
      self
        .notify_ai_reply(app, "group", name, body, None, None, Some(id))
        .await;
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  fn board() -> GroupChatRecord {
    serde_json::from_value(
      json!({"id":"test","name":"产品","members":[{"providerId":"muse","uuid":"x"}]}),
    )
    .unwrap()
  }
  fn card(g: &mut GroupChatRecord, now: u64) {
    change(
      g,
      BoardChange::Upsert {
        id: None,
        title: "整理报价".into(),
        owner: None,
        step: None,
        path: None,
      },
      &HashMap::new(),
      now,
    )
    .unwrap();
  }
  #[test]
  fn handoff_preserves_desktop_binding_and_rejects_stale_cards() {
    let mut g=board();
    card(&mut g, 101);
    let id=g.task_cards[0].id.clone();
    let op=Uuid::new_v4().to_string();
    let actor=Uuid::new_v4().to_string();
    let bind=|revision, target: &str, time| BoardChange::Handoff {
      id:id.clone(),expected_revision:revision,
      handoff:crate::storage::SharkyWorkHandoff {
        operation_id:op.clone(),target_account_id:Some(target.to_string()),updated_at_ms:time,
        server_task_id:if time==0 {None} else {Some("job".into())},
        status:if time==0 {"unknown"} else {"running"}.into(),result_summary:None,
      },
    };
    assert!(change(&mut g,bind(Some(100),&actor,0),&HashMap::new(),102).is_err());
    change(&mut g,bind(Some(101),&actor,0),&HashMap::new(),102).unwrap();
    assert!(change(&mut g,bind(None,&Uuid::new_v4().to_string(),103),&HashMap::new(),103).is_err());
    change(&mut g,bind(None,&actor,103),&HashMap::new(),103).unwrap();
    assert!(g.task_cards[0].current_owner.is_none());
    assert_eq!(g.task_cards[0].status, GroupTaskCardStatus::InProgress);
  }
  #[test]
  fn task_moves_owners_saves_template_and_rolls_into_report() {
    let mut g = board();
    let t = now_ms();
    card(&mut g, t);
    let key = g.members[0].clone();
    let names = HashMap::from([(key.clone(), "M".into())]);
    let id = g.task_cards[0].id.clone();
    assert_eq!(g.task_cards[0].status, GroupTaskCardStatus::Todo);
    for status in [
      GroupTaskCardStatus::InProgress,
      GroupTaskCardStatus::Blocked,
      GroupTaskCardStatus::Done,
    ] {
      change(
        &mut g,
        BoardChange::Status {
          id: id.clone(),
          status,
          owner: Some(key.clone()),
        },
        &names,
        t,
      )
      .unwrap();
      assert_eq!(g.task_cards[0].status, status);
    }
    change(&mut g, BoardChange::FromChain { id, name: None }, &names, t).unwrap();
    assert_eq!(g.relay_templates[0].steps[0].member, key);
    let date = local_date(t);
    let r = report(&g, &date);
    assert!(r.contains("今日完成  1\n• 整理报价（M）") && r.contains("明日待办  0"));
    let mut invalid = g.relay_templates[0].clone();
    invalid.steps[0].member.uuid = "outsider".into();
    assert!(save_template(&mut g, invalid, t).is_err());
  }

  #[test]
  fn overnight_quiet_hours_and_persistent_once_only_reminders() {
    let mut g = board();
    card(&mut g, 0);
    g.automation = GroupAutomationConfig {
      dnd_enabled: true,
      stall_remind_enabled: true,
      daily_report_enabled: true,
      daily_report_time: "06:00".into(),
      ..Default::default()
    };
    let date = "2026-12-17";
    let now = 3_600_000;
    for t in [23 * 60, 0, 479] {
      assert!(tick(&mut g, now, date, t).is_empty());
    }
    assert_eq!(tick(&mut g, now, date, 480).len(), 2);
    let mut restored: GroupChatRecord =
      serde_json::from_value(serde_json::to_value(&g).unwrap()).unwrap();
    assert!(tick(&mut restored, now + 1, date, 481).is_empty());
    assert!(tick(&mut restored, now + 1_800_000, date, 510)[0].contains("升级"));
    assert!(tick(&mut restored, now + 3_600_000, date, 540).is_empty());
    assert_eq!(
      tick(&mut restored, now + 86_400_000, "2026-12-18", 541).len(),
      1
    );
    assert!(minute("32:00").is_none());
  }
}
