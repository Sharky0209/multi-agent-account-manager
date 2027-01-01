//! 私有扩展入口 —— 对应官方 `src-tauri/src/extensions_local/mod.rs`。
//!
//! # 编译期开关
//!
//! `build.rs` 只做一件事：
//!
//! ```rust,ignore
//! if std::path::Path::new("src/extensions_local/mod.rs").exists() {
//!     println!("cargo:rustc-cfg=has_local_extensions");
//! }
//! ```
//!
//! **目录在 = 官方版，目录删掉 = 社区版。** `extensions.rs` 一个字符都不用改。
//!
//! # 与 `pro-plugins` feature 的区别
//!
//! - `has_local_extensions` 是 **cfg**，由本目录存在与否决定。
//! - `pro-plugins` 是 **feature**，由 `--features pro-plugins` 决定，会拉进
//!   rquickjs / zeroize / keyring / jni / ndk-context 五个依赖。
//!
//! `scripts/build-ios-ipa.sh` 已经内置这个判断：只要看到本文件，
//! 就自动把 `pro-plugins` 加进 `IOS_FEATURES` 并配好 bindgen / LIBCLANG_PATH。
//! **现有 CI 一行都不用改。**
//!
//! 插件相关的 12 个入口挂在 `cfg(all(has_local_extensions, feature = "pro-plugins"))` 下；
//! 只做远程控制、不做 Agent 插件时**不必开这个 feature**。

pub mod agent_plugins;
pub mod cdp_client;
pub mod command_impl;
pub mod fp_group;
pub mod group_tasks;
pub mod local_gateway;
pub mod remote_control;
pub mod studio;

use std::sync::Arc;

/// 统一时间戳，各子模块共用。
pub(crate) fn now_ms() -> u64 {
  std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_millis() as u64)
    .unwrap_or(0)
}

/// 后台服务总入口。`extensions.rs` 的 `start_pro_background_services` 调它。
///
/// 官方版在这里起群调度 watcher、定时器、本地网关等常驻任务。
pub async fn start_background_services(
  app: tauri::AppHandle,
  mgr: Arc<crate::session_manager::SessionManager>,
) {
  // 本地网关：只有配置里 enabled=true 才起，别无条件拉起来。
  // iOS 上 `sync_restored_local_gateway` 被 cfg(desktop) 挡住，这里是唯一入口；
  // 用户在设置里改开关时由 `update_local_gateway_config` 负责启停。
  if local_gateway::config_enabled() {
    local_gateway::start_if_enabled(app.clone(), Arc::clone(&mgr)).await;
  }

  // 插件目录初始化
  agent_plugins::reload_and_sync_plugins(std::path::Path::new("."));
}

/// 注册 `pro` 插件（18 条 `plugin:pro|*` 命令的 invoke handler）。
///
/// ⚠️ 两个坑：
///
/// 1. **不能**在这里调 `builder.invoke_handler(...)` —— `lib.rs:4726` 已经注册过，
///    tauri 的 `invoke_handler` 是覆盖语义，再调一次会把主程序全部命令干掉。
///    正确做法是注册一个**独立插件**：`builder.plugin(plugin::Builder::new("pro")...)`。
/// 2. **只写 `commands.txt` 不够**。`build.rs` 的 `InlinedPlugin` 只生成 ACL 权限定义，
///    不会注册 invoke handler。不注册插件的话，前端调用会收到：
///    `plugin pro not found`（见 tauri `PluginStore::run_invoke_handler`）。
///
/// 还需要配套改两处上游文件（见 `FIX_ACL.md`）：
/// - `build.rs`：`.default_permission(DefaultPermissionRule::AllowAllCommands)`
/// - `capabilities/manager.json`：`permissions` 里加 `"pro:default"`
pub fn register_plugins(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
  builder.plugin(
    tauri::plugin::Builder::<tauri::Wry, ()>::new("pro")
      .invoke_handler(tauri::generate_handler![
        command_impl::get_local_gateway_status,
        command_impl::update_local_gateway_config,
        command_impl::test_local_gateway_pool,
        command_impl::get_pro_license_status,
        command_impl::activate_pro_license,
        command_impl::clear_pro_license,
        command_impl::sync_pro_license_from_account,
        command_impl::batch_import_accounts,
        command_impl::upsert_group_task_card,
        command_impl::update_group_task_card_status,
        command_impl::delete_group_task_card,
        command_impl::save_group_relay_template,
        command_impl::delete_group_relay_template,
        command_impl::save_task_as_relay_template,
        command_impl::update_group_automation,
        command_impl::trigger_group_daily_report,
        command_impl::approve_remote_tool,
        command_impl::local_gateway_runtime_status,
      ])
      .build(),
  )
}

/// 进程退出钩子。`extensions.rs` 的 `on_app_exit` 调它。
pub fn on_app_exit() {
  local_gateway::stop_global();
}

// 远程审批与网关运行态两条命令已移入 `command_impl.rs`，
// 并登记到 `commands.txt`，通过 `plugin:pro|<name>` 暴露。
