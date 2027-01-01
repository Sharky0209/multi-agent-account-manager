//! 可信同步服务白名单。改这里就够了。

/// 精确匹配的完整 URL 前缀。
const TRUSTED_PREFIXES: &[&str] = &[
  // 官方（如果你也想同时放行官方服务）
  // "https://sync.diehao.top",
  // 自建：换成你自己的
  "https://aaa.tail324d03.ts.net/sharkydesk-mobile",
  // 本机调试
  "http://127.0.0.1",
  "http://localhost",
];

/// 额外允许的域名后缀（留空更安全；不要放 `ts.net` 通配后缀）。
const TRUSTED_HOSTS: &[&str] = &[];

pub fn is_trusted(sync_url: &str) -> bool {
  for p in TRUSTED_PREFIXES {
    if matches_prefix_boundary(sync_url, p) {
      return true;
    }
  }
  let host = host_of(sync_url);
  match host {
    Some(h) => TRUSTED_HOSTS.iter().any(|s| h == *s || h.ends_with(&format!(".{s}"))),
    None => false,
  }
}

fn matches_prefix_boundary(url: &str, prefix: &str) -> bool {
  let prefix = prefix.trim_end_matches('/');
  let Some(rest) = url.strip_prefix(prefix) else {
    return false;
  };
  if rest.is_empty() {
    return true;
  }
  let has_path = prefix
    .split_once("://")
    .map(|(_, after_scheme)| after_scheme.contains('/'))
    .unwrap_or(false);
  let next = rest.as_bytes()[0];
  if has_path {
    matches!(next, b'/' | b'?' | b'#')
  } else {
    matches!(next, b'/' | b':' | b'?' | b'#')
  }
}

fn host_of(url: &str) -> Option<&str> {
  let rest = url.split("://").nth(1)?;
  let host = rest.split('/').next()?;
  let host = host.split(':').next()?;
  if host.is_empty() { None } else { Some(host) }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn prefix_and_host_match() {
    assert!(is_trusted("https://aaa.tail324d03.ts.net/sharkydesk-mobile/v1"));
    assert!(is_trusted("http://127.0.0.1:8787"));
    assert!(!is_trusted("https://aaa.tail324d03.ts.net/sharkydesk-mobile-evil"));
    assert!(!is_trusted("http://localhost.evil.com"));
    assert!(!is_trusted("http://127.0.0.1.evil.com"));
    assert!(!is_trusted("https://foo.ts.net/x"));
    assert!(!is_trusted("https://dav.jianguoyun.com/dav/"));
    assert!(!is_trusted(""));
  }
}
