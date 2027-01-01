//! 群任务 / 群自动化。对应官方 `extensions::local::group_tasks`。

use crate::storage::{AccountKey, GroupMediaAttachment, TaskDeliverable};

/// 群自动化总开关。
///
/// `group_chat.rs:1880` 与 `group_execution.rs:4501` 都读它；
/// 返回 `false` 时群调度整块不启动。
pub async fn is_group_automation_allowed(app: &tauri::AppHandle) -> bool {
  let _ = app;
  true
}

/// 清洗任务卡标题：去掉「任务：」「【】」这类壳子，并截断过长标题。
pub fn clean_task_card_title(raw: &str) -> String {
  let mut s = raw.trim();

  for p in ["任务名称：", "任务名称:", "任务：", "任务:", "主题：", "主题:"] {
    if let Some(rest) = s.strip_prefix(p) {
      s = rest.trim_start();
      break;
    }
  }

  // 去掉包裹的括号（可能嵌套一层）
  for _ in 0..2 {
    let trimmed = s
      .strip_prefix('【').and_then(|x| x.strip_suffix('】'))
      .or_else(|| s.strip_prefix('[').and_then(|x| x.strip_suffix(']')))
      .or_else(|| s.strip_prefix('「').and_then(|x| x.strip_suffix('」')));
    match trimmed {
      Some(inner) => s = inner.trim(),
      None => break,
    }
  }

  // 去掉末尾的破折号尾巴
  s = s.trim_end_matches(['-', '—', '|', ' ']);

  s.chars().take(60).collect::<String>().trim().to_string()
}

/// 从回复正文 + 媒体附件里抽取可交付物。
pub fn extract_deliverables_from_reply(
  content: &str,
  media: &[GroupMediaAttachment],
  owner: Option<&AccountKey>,
  owner_name: &str,
  now_ms: u64,
) -> Vec<TaskDeliverable> {
  let mut out: Vec<TaskDeliverable> = Vec::new();

  // 独立函数而不是闭包：闭包会长期可变借用 `out`，
  // 下面循环里的 `out.iter()` 就变成二次借用，编译不过。
  fn push_deliverable(
    out: &mut Vec<TaskDeliverable>,
    kind: &str,
    label: String,
    path_or_url: String,
    owner: Option<&AccountKey>,
    owner_name: &str,
    now_ms: u64,
  ) {
    if out.len() >= 40 || label.trim().is_empty() {
      return;
    }
    out.push(TaskDeliverable {
      id: format!("dl-{now_ms}-{}", out.len()),
      kind: kind.to_string(),
      label,
      path_or_url,
      from_member: owner.cloned(),
      from_name: owner_name.to_string(),
      created_at_ms: now_ms,
    });
  }

  // 1) 正文里的链接
  for token in content.split_whitespace() {
    let t = token.trim_matches(|c: char| "()[]<>.,;:!?\"'、，。；：！？（）【】".contains(c));
    if !(t.starts_with("http://") || t.starts_with("https://") || t.starts_with("www.")) {
      continue;
    }
    if t.len() > 512 || out.iter().any(|d| d.path_or_url == t) {
      continue;
    }
    push_deliverable(&mut out, "link", t.to_string(), t.to_string(), owner, owner_name, now_ms);
  }

  // 2) 媒体附件
  for m in media {
    let label = m
      .name
      .clone()
      .or_else(|| m.text_preview.clone())
      .unwrap_or_else(|| m.url.clone());
    let target = m.local_path.clone().unwrap_or_else(|| m.url.clone());
    push_deliverable(&mut out, &m.kind, label, target, owner, owner_name, now_ms);
  }

  out
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn title_cleaning() {
    assert_eq!(clean_task_card_title("任务：整理客户名单"), "整理客户名单");
    assert_eq!(clean_task_card_title("【周报】"), "周报");
    assert_eq!(clean_task_card_title("  普通标题  "), "普通标题");
  }

  #[test]
  fn extracts_links_and_media() {
    let media = vec![GroupMediaAttachment {
      kind: "image".to_string(),
      url: "https://cdn.example.com/a.png".to_string(),
      mime_type: Some("image/png".to_string()),
      name: Some("a.png".to_string()),
      local_path: None,
      text_preview: None,
      size_bytes: Some(1234),
    }];
    let got = extract_deliverables_from_reply(
      "看这个 https://example.com/report 。",
      &media,
      None,
      "张三",
      1700000000000,
    );
    assert_eq!(got.len(), 2);
    assert_eq!(got[0].kind, "link");
    assert_eq!(got[0].path_or_url, "https://example.com/report");
    assert_eq!(got[1].kind, "image");
    assert_eq!(got[1].from_name, "张三");
  }
}
