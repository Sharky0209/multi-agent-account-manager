//! 创作工作台 / 无限画布。官方版对应 `extensions::local::studio`。

pub mod commands;

/// 是否为需要人工审批的工作台操作。
pub fn is_manual_approval(approval_id: &str, session_id: Option<&str>) -> bool {
  let _ = session_id;
  approval_id.starts_with("studio::")
}
