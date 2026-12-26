// Only the trusted manager may ask Rust to check the desktop. Never expose the
// token or claim secret to the JS renderer, backups, URLs or diagnostics.
use serde_json::json;
use serde_json::Value;
const ROOT: &str = "https://aaa.tail324d03.ts.net/sharkydesk-mobile/v1";
#[derive(serde::Serialize, serde::Deserialize)]
struct Device {
    id: String,
    token: String,
}

#[cfg(mobile)]
use crate::platform::mobile::link_vault;
#[cfg(not(mobile))]
async fn link_vault(_: &tauri::AppHandle, _: &str, _: &str) -> Result<String, String> {
    Err("需要移动端".into())
}

#[tauri::command]
pub async fn desk_request(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    action: Option<String>,
    payload: Option<Value>,
) -> Result<Value, String> {
    if webview.label() != "manager" {
        return Err("仅限管理页".into());
    }

    {
        static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _guard = LOCK.lock().await;
        let raw = link_vault(&app, "read", "").await?;
        let persist = |d: &Device| serde_json::to_string(d).map_err(|_| "无法保存设备信息");
        let mut d = if raw.is_empty() {
            let fresh = Device {
                id: uuid::Uuid::new_v4().to_string(),
                token: String::new(),
            };
            link_vault(&app, "save", &persist(&fresh)?).await?;
            fresh
        } else {
            serde_json::from_str::<Device>(&raw).map_err(|_| "设备凭证格式错误")?
        };
        let action = action.as_deref().unwrap_or("sync");
        if action == "identity" {
            return Ok(json!({"device":d.id,"registered":!d.token.is_empty()}));
        }
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(12))
            .build()
            .map_err(|_| "无法建立连接")?;
        if d.token.is_empty() {
            if action != "sync" {
                return Err("等待设备认领".into());
            }
            let response = client
                .post(format!("{ROOT}/device-claims"))
                .header("X-Device-Id", &d.id)
                .json(&json!({}))
                .send()
                .await
                .map_err(|_| "认领服务不可达")?;
            let http = response.status().as_u16();
            if http != 201 {
                return Ok(json!({"device":d.id,"pending":true,"http":http,"online":false}));
            }
            let grant: Value = response
                .json()
                .await
                .map_err(|_| "认领响应异常，请检查本机授权")?;
            d.token = credential(&grant, &d.id)?;
            link_vault(&app, "save", &persist(&d)?).await?;
        }
        let get = |path: &str| {
            client
                .get(format!("{ROOT}/{path}"))
                .bearer_auth(&d.token)
                .header("X-Device-Id", &d.id)
        };
        if action == "handoff" {
            let p = payload.unwrap_or(Value::Null);
            let op = operation(&p["operation_id"])?;
            let card = operation(&p["task_card_id"])?;
            let title = p["title"].as_str().map(str::trim).filter(|s| (1..=180).contains(&s.len()))
                .ok_or("无效任务标题")?;
            let instruction = p["instruction"].as_str().map(str::trim).filter(|s| (1..=12000).contains(&s.len()))
                .ok_or("无效任务指令")?;
            let account = uuid::Uuid::parse_str(p["target_account_id"].as_str().unwrap_or(""))
                .map_err(|_| "无效目标 Muse 账号")?;
            let response = client.post(format!("{ROOT}/work/handoff"))
                .bearer_auth(&d.token).header("X-Device-Id", &d.id)
                .json(&json!({"operation_id":op,"task_card_id":card,"title":title,
                    "instruction":instruction,"source":"sharky-mobile",
                    "target_account_id":account.to_string()}))
                .send().await.map_err(|_| "交接服务不可达")?;
            let status = response.status().as_u16();
            let body: Value = response.json().await.map_err(|_| "交接响应异常")?;
            if !(200..300).contains(&status) { return Err(format!("交接接口 HTTP {status}")); }
            return Ok(body);
        }
        if action == "work-status" {
            let p = payload.unwrap_or(Value::Null);
            let op = operation(&p["operation_id"])?;
            let response = get(&format!("work/{op}")).send().await.map_err(|_| "任务状态不可达")?;
            let status = response.status().as_u16();
            let body: Value = response.json().await.map_err(|_| "任务状态响应异常")?;
            if !(200..300).contains(&status) { return Err(format!("任务状态接口 HTTP {status}")); }
            return Ok(body);
        }
        if action == "work-complete" {
            let p = payload.unwrap_or(Value::Null);
            let op = operation(&p["operation_id"])?;
            let response = client.post(format!("{ROOT}/work/{op}/complete"))
                .bearer_auth(&d.token).header("X-Device-Id", &d.id)
                .json(&p).send().await.map_err(|_| "完成回写不可达")?;
            let status = response.status().as_u16();
            let body: Value = response.json().await.map_err(|_| "完成回写响应异常")?;
            if !(200..300).contains(&status) { return Err(format!("完成回写接口 HTTP {status}")); }
            return Ok(body);
        }
        if action == "relay" || action == "task" {
            let p = payload.unwrap_or(Value::Null);
            let op = operation(&p["operation_id"])?;
            let req = if action == "task" {
                get(&format!("tasks/{op}"))
            } else {
                let source = operation(&p["source_task_id"])?;
                let account = uuid::Uuid::parse_str(p["account_id"].as_str().unwrap_or(""))
                    .map_err(|_| "无效目标")?;
                client.post(format!("{ROOT}/theater/relay")).bearer_auth(&d.token).header("X-Device-Id",&d.id)
              .json(&json!({"operation_id":op,"source_task_id":source,"account_id":account.to_string(),"title":"剧场接力"}))
            };
            let res = req.send().await.map_err(|_| "状态未知，请查询原任务")?;
            if !res.status().is_success() {
                return Err(format!("任务接口 HTTP {}", res.status().as_u16()));
            }
            let body: Value = res.json().await.map_err(|_| "响应异常")?;
            return Ok(json!({"status":body["task"]["status"]}));
        }
        let started = std::time::Instant::now();
        let res = get("status").send().await.map_err(|_| "中继不可达")?;
        if !res.status().is_success() {
            return Err(format!("中继认证失败 · HTTP {}", res.status().as_u16()));
        }
        let ms = started.elapsed().as_millis();
        let data: Value = res.json().await.map_err(|_| "响应格式不符")?;
        if data["service"] != "sharkydesk-mobile" || data["ok"] != true {
            return Err("服务类型不符".into());
        }
        let mut summary = Value::Null;
        if data["relay_ok"] == true {
            if let Ok(res) = get("snapshot").send().await {
                if res.status().is_success() {
                    if let Ok(body) = res.json::<Value>().await {
                        if let (Some(rows), Some(tasks)) =
                            (body["accounts"].as_array(), body["tasks"].as_array())
                        {
                            if body["ok"] == true {
                                let targets: Vec<_> = rows
                                    .iter()
                                    .filter(|r| r["supported"] == true)
                                    .map(|r| json!({"id":r["id"],"name":r["name"]}))
                                    .collect();
                                let jobs:Vec<_>=tasks.iter().map(|t|json!({"id":t["operation_id"],"status":t["status"],"account":t["account_id"]})).collect();
                                summary = json!({"count":rows.len(),"at":crate::storage::now_ms(),"targets":targets,"jobs":jobs});
                            }
                        }
                    }
                }
            }
        }
        Ok(json!({
            "online": data["relay_ok"] == true,
            "ms": ms,
            "summary": summary,
            "device": d.id,
            "protocol": data["protocol"].clone(),
            "capabilities": data["capabilities"].clone(),
        }))
    }
}
fn operation(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|s| {
            (1..=100).contains(&s.len())
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        })
        .ok_or_else(|| "无效任务编号".into())
}
fn credential(data: &Value, id: &str) -> Result<String, String> {
    if data["ok"] != true || data["device_id"] != id || data["token_type"] != "Bearer" {
        return Err("认领响应未匹配本机".into());
    }
    data["access_token"]
        .as_str()
        .filter(|s| (16..=1024).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_graphic()))
        .map(str::to_owned)
        .ok_or_else(|| "授权格式错误".into())
}
#[test]
fn verify_claim_and_task_ids() {
    let grant =
        json!({"ok":true,"device_id":"test","token_type":"Bearer","access_token":"x".repeat(32)});
    assert!(credential(&grant, "test").is_ok());
    assert!(credential(&grant, "another").is_err());
    assert!(operation(&json!("../a")).is_err());
    assert!(operation(&json!("job_2-ok")).is_ok());
}
