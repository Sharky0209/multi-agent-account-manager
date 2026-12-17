//! The label is a selector only. The node and any connection material must
//! already exist in this device's configuration or the encrypted import.
use super::{AccountKey, AccountRecord, AccountsStoreFile, ProxyPool};

fn key(s: &str) -> String {
  s.chars()
    .map(|ch| {
      let ch = if ('！'..='～').contains(&ch) {
        char::from_u32(ch as u32 - 0xfee0).unwrap_or(ch)
      } else {
        ch
      };
      if ch == '國' {
        '国'
      } else {
        ch.to_ascii_lowercase()
      }
    })
    .filter(|ch| ch.is_alphanumeric())
    .collect()
}

fn label_matches(pool: &str, node: &str) -> bool {
  let p = key(pool);
  let name = key(node);
  for prefix in ["蓝快美国", "蓝快us", "蓝快usa"] {
    if name == format!("{prefix}15z") {
      return true;
    }
  }
  let node_is_us = matches!(name.as_str(), "美国15z" | "us15z" | "usa15z")
    || (name == "15z"
      && (node.contains("🇺🇸") || matches!(p.as_str(), "蓝快美国" | "蓝快us" | "蓝快usa")));
  p.contains("蓝快") && node_is_us
}

enum Preset<'a> {
  Unique(&'a str, String),
  Missing,
  Multiple,
  Disabled,
}

fn find_preset(pools: &[ProxyPool]) -> Preset<'_> {
  let mut matches = Vec::new();
  let mut disabled = false;
  for pool in pools {
    if pool.id.trim().is_empty() {
      continue;
    }
    let named_pool = label_matches("", &pool.name);
    for node in &pool.subscription_nodes {
      if !label_matches(&pool.name, &node.name)
        && !(named_pool
          && pool.subscription_nodes.len() == 1
          && pool.proxies.is_empty()
          && matches!(
            key(&node.name).as_str(),
            "美国15z" | "us15z" | "usa15z" | "15z"
          ))
      {
        continue;
      }
      if node.id.trim().is_empty() || !node.enabled || node.id.starts_with("manual:") {
        disabled = true;
        continue;
      }
      if pool
        .subscription_nodes
        .iter()
        .filter(|n| n.id == node.id)
        .count()
        != 1
      {
        return Preset::Multiple;
      }
      matches.push((pool.id.as_str(), node.id.clone()));
    }
    // Manual proxies do not have node labels. Require the whole pool to have
    // the exact preset label and a single, unambiguous static route.
    if named_pool && pool.subscription_nodes.is_empty() && !pool.proxies.is_empty() {
      if pool.proxies.len() != 1 {
        return Preset::Multiple;
      }
      if pool.dynamic_rotating || crate::platform::proxy_url_has_rand_template(&pool.proxies[0]) {
        disabled = true;
        continue;
      }
      matches.push((pool.id.as_str(), format!("manual:{}", pool.proxies[0])));
    }
  }
  if matches.len() > 1 {
    return Preset::Multiple;
  }
  if let Some((pool, node)) = matches.pop() {
    if pools.iter().filter(|p| p.id == pool).count() != 1 {
      return Preset::Multiple;
    }
    Preset::Unique(pool, node)
  } else if disabled {
    Preset::Disabled
  } else {
    Preset::Missing
  }
}

impl AccountRecord {
  fn valid_fixed_binding(&self, pools: &[ProxyPool]) -> bool {
    if self.proxy_via_relay {
      return false;
    }
    let Some(id) = self.proxy_pool_id.as_deref() else {
      return self
        .proxy_url
        .as_deref()
        .is_some_and(|v| !v.trim().is_empty() && !crate::platform::proxy_url_has_rand_template(v));
    };
    let Some(node) = self
      .proxy_pool_node_id
      .as_deref()
      .filter(|id| !id.trim().is_empty())
    else {
      return false;
    };
    let mut scoped = pools.iter().filter(|p| p.id == id);
    let Some(pool) = scoped.next() else {
      return false;
    };
    if scoped.next().is_some() {
      return false;
    }
    if let Some(raw) = node.strip_prefix("manual:") {
      return !raw.trim().is_empty()
        && !crate::platform::proxy_url_has_rand_template(raw)
        && pool.proxies.iter().any(|p| p == raw);
    }
    let mut nodes = pool.subscription_nodes.iter().filter(|n| n.id == node);
    nodes.next().is_some_and(|n| n.enabled) && nodes.next().is_none()
  }

  /// An explicit working route always wins. A new subscription can assign
  /// different IDs, so only rebind a missing route on a unique label match.
  pub(crate) fn repair_dedicated_binding(&mut self, pools: &[ProxyPool]) -> bool {
    if !self.is_everest() || self.valid_fixed_binding(pools) {
      return false;
    }
    // A disabled, explicitly selected node is not a stale ID. Do not
    // change an account to another route when its operator disables it.
    if let (Some(id), Some(pin)) = (&self.proxy_pool_id, &self.proxy_pool_node_id) {
      if pools.iter().any(|p| {
        &p.id == id
          && p
            .subscription_nodes
            .iter()
            .any(|n| &n.id == pin && !n.enabled)
      }) {
        return false;
      }
    }
    let Preset::Unique(pool, node) = find_preset(pools) else {
      return false;
    };
    self.proxy_pool_id = Some(pool.to_string());
    self.proxy_pool_node_id = Some(node);
    self.proxy_url = None;
    self.proxy_via_relay = false;
    true
  }

  pub(crate) fn check_configured_route(&self, pools: &[ProxyPool]) -> Result<(), String> {
    if !self.is_everest() {
      return Ok(());
    }
    if self.valid_fixed_binding(pools) {
      return self.validate_dedicated_route();
    }
    let detail = match find_preset(pools) {
      Preset::Missing => "请导入含代理的加密备份，或在账号设置中指定固定节点",
      Preset::Multiple => "发现多个匹配节点，请在账号设置中手动指定一个",
      Preset::Disabled => "专用节点已停用或并非固定出口，请在代理池中启用固定节点",
      Preset::Unique(..) => "指定节点不可用，请重新绑定并测试连接",
    };
    Err(format!(
      "Everest · Denver 专用节点未就绪，已阻止直连。{detail}"
    ))
  }
}

impl AccountsStoreFile {
  pub(crate) fn restore_dedicated_bindings(&mut self) -> Vec<AccountKey> {
    let mut changed = Vec::new();
    for a in &mut self.accounts {
      if a.repair_dedicated_binding(&self.proxy_pools) {
        changed.push(AccountKey {
          provider_id: a.provider_id.clone(),
          uuid: a.uuid.clone(),
        });
      }
    }
    changed
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn preset_label_uses_complete_region_and_node_number() {
    for (pool, name) in [
      ("蓝快", "🇺🇸 美国 15Z"),
      ("蓝快机场", "us-15z"),
      ("", "蓝快 · 美国１５Ｚ"),
      ("蓝快", "🇺🇸 15Z"),
      ("home", "蓝快美國 15z"),
    ] {
      assert!(label_matches(pool, name), "{pool} {name}");
    }
    for (pool, name) in [
      ("其他", "美国15Z"),
      ("蓝快", "美国115Z"),
      ("蓝快", "美国15ZB"),
      ("蓝快", "加拿大15Z"),
      ("蓝快", "15Z"),
      ("蓝快", "美国15Z备用"),
    ] {
      assert!(!label_matches(pool, name), "{pool} {name}");
    }
  }
}
