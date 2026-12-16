//! Import local cookie exports through the same per-profile store as a single
//! import. Validation is offline and never includes the supplied data in errors.
use super::*;
use crate::storage::{
  BatchAccountCookieItem, BatchImportAccountItemResult, BatchImportAccountsResult,
};
use sha2::{Digest, Sha256};

fn valid_count(count: usize) -> Result<(), String> {
  if !(1..=100).contains(&count) {
    return Err("每次请提供 1 至 100 个账号".into());
  }
  Ok(())
}

fn validate(
  raw: &str,
  default_host: &str,
  hosts: &[String],
  now: i64,
  seen: &mut HashSet<[u8; 32]>,
) -> Result<(), String> {
  if raw.trim().is_empty() {
    return Err("Cookie 为空".into());
  }
  if raw.len() > 2 * 1024 * 1024 {
    return Err("单份文件过大，请仅导出本站 Cookie".into());
  }
  let mut specs = platform::parse_imported_cookies(raw, default_host, hosts, now)
    .map_err(|_| "格式不正确、域名不匹配或已过期".to_string())?;
  if specs.is_empty() || specs.iter().all(|c| c.value.is_empty()) {
    return Err("没有有效 Cookie".into());
  }
  specs.sort_unstable_by(|a, b| (&a.domain, &a.path, &a.name).cmp(&(&b.domain, &b.path, &b.name)));
  let mut digest = Sha256::new();
  for s in specs {
    for v in [s.domain, s.path, s.name, s.value] {
      digest.update(v.len().to_le_bytes());
      digest.update(v.as_bytes());
    }
  }
  if !seen.insert(digest.finalize().into()) {
    return Err("与本批次前面的账号重复，已跳过".into());
  }
  Ok(())
}

impl SessionManager {
  #[allow(clippy::too_many_arguments)]
  pub(crate) async fn batch_import(
    self: &Arc<Self>,
    app: &AppHandle,
    provider: &str,
    items: Vec<BatchAccountCookieItem>,
    proxy_url: Option<&str>,
    timezone: Option<&str>,
    pool: Option<&str>,
    node: Option<&str>,
    relay: Option<bool>,
  ) -> Result<BatchImportAccountsResult, String> {
    valid_count(items.len())?;
    let pid = ProviderId::parse(provider).ok_or("服务标识无效")?;
    let spec = resolve_provider(&pid)
      .filter(|s| s.info.enabled)
      .ok_or("服务暂不可用")?;
    let url = Url::parse(&spec.info.entry_url).map_err(|_| "服务入口异常")?;
    let host = url.host_str().ok_or("服务域名无效")?;
    let hosts = spec.cookie_hosts();
    let mut seen = HashSet::new();
    let mut results = Vec::with_capacity(items.len());
    let mut written = Vec::new();
    for (index, item) in items.into_iter().enumerate() {
      let name = item.alias.as_deref().unwrap_or_default().trim();
      let alias = if name.chars().count() > 60 || name.contains(['\n', '\r', '=', ';']) {
        ""
      } else {
        name
      };
      let mut result = BatchImportAccountItemResult {
        index,
        alias: alias.to_string(),
        ok: false,
        uuid: None,
        error: None,
      };
      match validate(
        &item.raw_cookies,
        host,
        &hosts,
        (now_ms() / 1000) as i64,
        &mut seen,
      ) {
        Err(reason) => result.error = Some(reason),
        Ok(()) => {
          match self
            .add_account_inner(
              app,
              provider,
              alias,
              proxy_url,
              timezone,
              Some(&item.raw_cookies),
              pool,
              node,
              relay,
              false,
            )
            .await
          {
            Ok((_, key, label, _)) => {
              result.uuid = Some(key.uuid.clone());
              written.push(key);
              result.alias = label;
              result.ok = true;
            }
            Err(_) => result.error = Some("写入失败，请检查所选代理、时区及本地存储".into()),
          }
        }
      }
      results.push(result);
    }
    let total = results.len();
    let succeeded = results.iter().filter(|r| r.ok).count();
    let snapshot = self.get_snapshot().await;
    self.emit_snapshot(app, &snapshot);
    self.enqueue_account_refresh(app, written);
    Ok(BatchImportAccountsResult {
      snapshot,
      total,
      succeeded,
      failed: total - succeeded,
      results,
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  #[test]
  fn local_import_bounds_expiry_domain_and_duplicate_order() {
    assert!(valid_count(100).is_ok() && valid_count(101).is_err() && valid_count(0).is_err());
    let mut seen = HashSet::new();
    let mut check = |raw| {
      validate(
        raw,
        "example.test",
        &["example.test".into()],
        2_000_000_000,
        &mut seen,
      )
    };
    assert!(check("").is_err());
    assert!(check(r#"[{"domain":"other.test","name":"display","value":"dark"}]"#).is_err());
    assert!(check(
      r#"[{"domain":"example.test","name":"display","value":"light","expirationDate":1700000000}]"#
    )
    .is_err());
    assert!(check("display=dark; language=zh").is_ok());
    assert!(check("language=zh; display=dark").is_err());
    assert!(check("display=light").is_ok());
  }
}
