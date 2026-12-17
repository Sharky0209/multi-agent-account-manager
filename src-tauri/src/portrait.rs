//! Account-owned images. Never walk a whole conversation or a roster looking
//! for an arbitrary "avatar" field. The first such field often belongs to a
//! different account, a human in a Dot room, or a message attachment.
use base64::Engine as _;
use serde_json::Value;

pub(crate) fn generic_ref(raw: &str) -> bool {
  let lower = raw
    .split(['?', '#'])
    .next()
    .unwrap_or("")
    .to_ascii_lowercase();
  if lower.starts_with("data:") {
    return false;
  }
  let clean = lower.replace(['_', '-'], "");
  [
    "defaultavatar",
    "avatardefault",
    "avatarplaceholder",
    "placeholderavatar",
    "defaultdot",
    "dotdefault",
    "defaultaeon",
    "aeondefault",
    "genericavatar",
    "defaultprofile",
    "anonymousavatar",
    "avatar/blank.",
    "/avatar/default.",
    "avatar/fallback.",
  ]
  .iter()
  .any(|pattern| clean.contains(pattern))
}

fn usable_ref(v: &Value) -> Option<String> {
  let s = v.as_str()?.trim();
  let data = s.starts_with("data:image/") && !s.starts_with("data:image/svg") && s.len() < 480_000;
  let http = s.len() <= 8192
    && (s.starts_with("https://")
      || (s.starts_with('/') && !s.starts_with("//") && !s.contains('\\')));
  ((data || http) && !generic_ref(s)).then(|| s.to_owned())
}

pub(crate) fn identity_url(value: &Value) -> Option<String> {
  // Prioritise the companion rather than its owner's login thumbnail.
  let roots = [
    "",
    "/data",
    "/result",
    "/session",
    "/data/session",
    "/props/pageProps",
  ];
  for path in [
    "/hatch",
    "/hatchProfile",
    "/hatch_profile",
    "/agent",
    "/assistant",
    "/companion",
    "/user/hatch",
    "/user/agent",
    "/viewer/agent",
    "/me",
    "/profile",
    "/user/profile",
    "/viewer/profile",
    "/account/profile",
    "/user",
    "/viewer",
    "/account",
    "",
  ] {
    for root in roots {
      let Some(obj) = value
        .pointer(&format!("{root}{path}"))
        .filter(|v| v.is_object())
      else {
        continue;
      };
      if obj.get("is_default").and_then(Value::as_bool) == Some(true) {
        continue;
      }
      for key in [
        "avatar_manifest",
        "avatarManifest",
        "hatchAvatar",
        "hatch_avatar",
        "avatar_url",
        "avatarUrl",
        "avatarURL",
        "avatarUri",
        "avatar_uri",
        "profile_pic_url",
        "profile_picture_url",
        "profilePictureUrl",
        "profileImageUrl",
        "profile_picture",
        "profilePicture",
        "profilePhoto",
        "photoURL",
        "photoUrl",
        "portrait",
        "avatar",
        "picture",
        "imageUrl",
        "image_url",
        "image",
      ] {
        let Some(field) = obj.get(key) else { continue };
        if field["is_default"] == true || field["isDefault"] == true {
          continue;
        }
        for attr in [
          "",
          "/snapshot/url",
          "/snapshot/uri",
          "/snapshot/asset_url",
          "/snapshot/image_url",
          "/static/url",
          "/image/url",
          "/image/uri",
          "/url",
          "/uri",
          "/src",
          "/data/url",
          "/data/uri",
          "/picture/url",
          "/thumbnail/url",
          "/poster",
          "/posterUrl",
          "/poster_url",
          "/url_list/0",
        ] {
          if let Some(raw) = field.pointer(attr).and_then(usable_ref) {
            return Some(raw);
          }
        }
      }
    }
  }
  None
}

pub(crate) fn absolute(provider: &crate::providers::ProviderId, raw: &str) -> Option<String> {
  let raw = raw.trim();
  if !raw.starts_with('/') {
    return Some(raw.to_owned());
  }
  let origin = if provider.is_muse() {
    "https://muse.ai/"
  } else if provider.is_hark() {
    "https://app.hark.com/"
  } else {
    return None;
  };
  let origin = url::Url::parse(origin).ok()?;
  let url = origin.join(raw).ok()?;
  (url.origin() == origin.origin()).then(|| url.to_string())
}

fn decode(bytes: &[u8]) -> Option<image::DynamicImage> {
  let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
    .with_guessed_format()
    .ok()?;
  let mut limits = image::Limits::default();
  limits.max_image_width = Some(4096);
  limits.max_image_height = Some(4096);
  limits.max_alloc = Some(64 * 1024 * 1024);
  reader.limits(limits);
  reader.decode().ok()
}

// Distinguish the common Dot placeholder (white cloud with two short, dark,
// symmetric oval eyes) from real pale photographs. Check the silhouette and
// both eyes independently; a white background alone is never a reason to drop.
fn generic_dot(im: &image::DynamicImage) -> bool {
  if im.width().abs_diff(im.height()) > im.width() / 8 {
    return false;
  }
  let thumb = im
    .resize_exact(48, 48, image::imageops::FilterType::Triangle)
    .into_rgba8();
  let mut bright = 0;
  let mut dark = 0;
  let mut eyes = [0, 0];
  let mut occupied = 0;
  let mut empty_corners = 0;
  for (x, y, p) in thumb.enumerate_pixels() {
    let [r, g, b, a] = p.0;
    let hi = r.max(g).max(b);
    let lo = r.min(g).min(b);
    if (x < 5 || x >= 43) && (y < 5 || y >= 43) && (a < 40 || hi < 150) {
      empty_corners += 1;
    }
    if a < 100 || !(6..42).contains(&x) || !(6..42).contains(&y) {
      continue;
    }
    occupied += 1;
    if lo >= 178 && hi - lo <= 48 {
      bright += 1;
    }
    if hi < 100 {
      dark += 1;
      if (12..29).contains(&y) {
        if (12..23).contains(&x) {
          eyes[0] += 1;
        }
        if (25..36).contains(&x) {
          eyes[1] += 1;
        }
      }
    }
  }
  occupied > 1000
    && bright * 100 > occupied * 87
    && empty_corners >= 50
    && eyes.iter().all(|n| (5..=55).contains(n))
    && eyes[0].max(eyes[1]) <= 2 * eyes[0].min(eyes[1])
    && dark * 4 <= (eyes[0] + eyes[1]) * 5
}

pub(crate) fn cached_default(raw: &str) -> bool {
  if !raw.starts_with("data:") {
    return generic_ref(raw);
  }
  if raw.len() > 480_000 {
    return false;
  }
  let Some((_, src)) = raw.split_once(";base64,") else {
    return false;
  };
  base64::engine::general_purpose::STANDARD
    .decode(src)
    .ok()
    .and_then(|b| decode(&b))
    .is_some_and(|im| generic_dot(&im))
}

pub(crate) async fn dot_data(raw: String) -> Option<String> {
  if raw.len() > 480_000 || !raw.starts_with("data:image/") {
    return None;
  }
  tokio::task::spawn_blocking(move || {
    let (_, src) = raw.split_once(";base64,")?;
    let bytes = base64::engine::general_purpose::STANDARD.decode(src).ok()?;
    // A login page returned as HTTP 200 or a placeholder must not stop the
    // search for a usable photo in the other official sources.
    let mime = crate::protocol_dot::detect_image_mime(None, &bytes)?;
    if matches!(mime, "image/png" | "image/jpeg" | "image/webp") {
      let image = decode(&bytes)?;
      if image.width() < 8 || image.height() < 8 || generic_dot(&image) {
        return None;
      }
    }
    Some(raw)
  })
  .await
  .ok()?
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;
  #[test]
  fn portrait_prefers_identified_agent_without_scraping_messages() {
    let mut page = json!({"user":{"image":"https://example.invalid/owner.png"},
      "data":{"hatch":{"avatarManifest":{"snapshot":{"url":"/current.png"}}}}});
    assert_eq!(identity_url(&page).as_deref(), Some("/current.png"));
    page["data"]["hatch"]["avatarManifest"]["snapshot"]["url"] = "/updated.png".into();
    assert_eq!(identity_url(&page).as_deref(), Some("/updated.png"));
    assert_eq!(
      identity_url(&json!({"messages":[{"avatarUrl":"/other.png"}],
      "members":[{"picture":"/member"}],"account":{"avatarUrl":"/default-avatar.png"}})),
      None
    );
    assert!(absolute(
      &crate::providers::ProviderId::muse(),
      "//other.invalid/test"
    )
    .is_none());
    assert_eq!(
      absolute(&crate::providers::ProviderId::hark(), "/profile/img").as_deref(),
      Some("https://app.hark.com/profile/img")
    );
  }
  #[test]
  fn dot_placeholder_needs_eyes_and_silhouette() {
    let mut im = image::RgbaImage::from_pixel(48, 48, image::Rgba([240, 242, 250, 255]));
    assert!(!generic_dot(&image::DynamicImage::ImageRgba8(im.clone())));
    for (x, y, p) in im.enumerate_pixels_mut() {
      if x.abs_diff(24).pow(2) + y.abs_diff(24).pow(2) > 22 * 22 {
        p.0[3] = 0;
      }
      if (x.abs_diff(18) < 2 || x.abs_diff(30) < 2) && y.abs_diff(21) < 3 {
        *p = image::Rgba([20, 15, 28, 255]);
      }
    }
    assert!(generic_dot(&image::DynamicImage::ImageRgba8(im.clone())));
    for (x, _, p) in im.enumerate_pixels_mut() {
      if x > 24 {
        p.0[1] = 30;
      }
    }
    assert!(!generic_dot(&image::DynamicImage::ImageRgba8(im)));
  }
}
