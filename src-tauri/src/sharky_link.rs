// Only the trusted manager may ask Rust to check the desktop. Never expose the
// token or claim secret to the JS renderer, backups, URLs or diagnostics.
use serde_json::json;
use serde_json::Value;
const ROOT: &str = "https://aaa.tail324d03.ts.net/sharkydesk-mobile/v1";
#[derive(serde::Serialize, serde::Deserialize)]
struct Device {
    id: String,
    token: String,
    #[serde(default)]
    claim: String,
}

#[cfg(mobile)]
use crate::platform::mobile::link_vault;
#[cfg(not(mobile))]
async fn link_vault(_: &tauri::AppHandle, _: &str, _: &str) -> Result<String, String> {
    Err("需要移动端".into())
}

#[tauri::command]
pub async fn desk_request(app: tauri::AppHandle, webview: tauri::Webview) -> Result<Value, String> {
    if webview.label() != "manager" {
        return Err("仅限管理页".into());
    }

    {
        let raw = link_vault(&app, "read", "").await?;
        let persist = |d: &Device| serde_json::to_string(d).map_err(|_| "无法保存设备信息");
        let mut d = if raw.is_empty() {
            let fresh = Device {
                id: uuid::Uuid::new_v4().to_string(),
                token: String::new(),
                claim: uuid::Uuid::new_v4().simple().to_string(),
            };
            link_vault(&app, "save", &persist(&fresh)?).await?;
            fresh
        } else {
            serde_json::from_str::<Device>(&raw).map_err(|_| "设备凭证格式错误")?
        };
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .map_err(|_| "无法建立连接")?;
        if d.token.is_empty() {
            if d.claim.len() < 32 {
                return Err("等待电脑预置凭证".into());
            }
            let response = client
                .post(format!("{ROOT}/devices/claim"))
                .header("X-Device-Id", &d.id)
                .json(&json!({"deviceId":d.id,"claimSecret":d.claim,"deviceName":"Sharky Mobile"}))
                .send()
                .await
                .map_err(|_| "中继不可达")?;
            if response.status() != reqwest::StatusCode::OK {
                return Err(format!(
                    "等待电脑认领 · HTTP {}",
                    response.status().as_u16()
                ));
            }
            let grant: Value = response.json().await.map_err(|_| "认领响应格式不符")?;
            if grant["deviceId"] != d.id || grant["approved"] != true {
                return Err("等待电脑确认".into());
            }
            d.token = grant["accessToken"]
                .as_str()
                .filter(|t| (16..=1024).contains(&t.len()))
                .ok_or("缺少授权")?
                .to_owned();
        }
        let get = |path: &str| {
            client
                .get(format!("{ROOT}/{path}"))
                .bearer_auth(&d.token)
                .header("X-Device-Id", &d.id)
        };
        let started = std::time::Instant::now();
        let res = get("health").send().await.map_err(|_| "中继不可达")?;
        if !res.status().is_success() {
            return Err(format!("中继认证失败 · HTTP {}", res.status().as_u16()));
        }
        let data: Value = res.json().await.map_err(|_| "响应格式不符")?;
        if data["service"] != "sharkydesk-mobile" || data["ok"] != true {
            return Err("服务类型不符".into());
        }
        let ms = started.elapsed().as_millis();
        if !d.claim.is_empty() {
            d.claim.clear();
            link_vault(&app, "save", &persist(&d)?).await?;
        }
        let mut summary = Value::Null;
        if data["relay_ok"] == true {
            if let Ok(res) = get("accounts").send().await {
                if res.status().is_success() {
                    if let Ok(body) = res.json::<Value>().await {
                        if let Some(rows) =
                            body["accounts"].as_array().filter(|_| body["ok"] == true)
                        {
                            summary = json!({"count":rows.len(),"at":crate::storage::now_ms()});
                        }
                    }
                }
            }
        }
        Ok(json!({"online":data["relay_ok"]==true,"ms":ms,"summary":summary,"device":d.id}))
    }
}
