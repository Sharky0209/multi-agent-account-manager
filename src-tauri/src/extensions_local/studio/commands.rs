//! 工作台 MCP 工具执行入口。

use std::sync::Arc;

pub async fn execute_studio_tool(
  app: &tauri::AppHandle,
  mgr: &Arc<crate::session_manager::SessionManager>,
  tool_name: &str,
  args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
  let _ = (app, mgr, args);
  match tool_name {
    "studio_status" => Ok(serde_json::json!({ "ok": true })),
    other => Err(format!("未知的工作台工具: {other}")),
  }
}
