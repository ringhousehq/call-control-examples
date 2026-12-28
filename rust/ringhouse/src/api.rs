//! Requests to Ringhouse.

use std::env;
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use reqwest::{Client, Method, Request, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::time::sleep;
use uuid::Uuid;

/// Longer than Ringhouse ever needs to answer.
const ANSWER_WITHIN: Duration = Duration::from_secs(8);
/// How long to wait before each new try. All tries fit in the 30 seconds Ringhouse waits for a command.
const TRY_AGAIN_AFTER: [Duration; 2] = [Duration::from_millis(250), Duration::from_secs(1)];

static CLIENT: LazyLock<Client> = LazyLock::new(|| {
    let client = Client::builder().timeout(ANSWER_WITHIN);
    client.build().expect("a plain client")
});
static LOAD_ENV_FILE: LazyLock<()> = LazyLock::new(|| {
    dotenvy::dotenv().ok();
});

/// Ringhouse refused a request.
#[derive(Debug)]
struct Refused {
    status: StatusCode,
    request: String,
    answer: String,
}

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {} {}", self.request, self.status, self.answer)
    }
}

impl std::error::Error for Refused {}

/// Whether Ringhouse answered, and said no.
pub fn was_refused(e: &anyhow::Error) -> bool {
    e.is::<Refused>()
}

/// Whether Ringhouse refused with this code, such as `call_ended` or `call_limit_reached`.
pub fn has_code(e: &anyhow::Error, code: &str) -> bool {
    e.downcast_ref::<Refused>().is_some_and(|refused| {
        let answer = serde_json::from_str::<Value>(&refused.answer).unwrap_or_default();
        answer["error"]["code"] == code
    })
}

/// A setting from your .env file.
pub fn setting(name: &str) -> Result<String> {
    LazyLock::force(&LOAD_ENV_FILE);
    env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .with_context(|| format!("Set {name} in your .env file"))
}

pub async fn get(path: &str) -> Result<Value> {
    send(Method::GET, path, None).await
}

pub async fn post(path: &str, body: Value) -> Result<Value> {
    send(Method::POST, path, Some(body)).await
}

/// Send a request to Ringhouse, and again if the connection drops.
async fn send(method: Method, path: &str, body: Option<Value>) -> Result<Value> {
    let api = setting("RINGHOUSE_API_URL").unwrap_or("https://api.ringhouse.app".to_string());
    let mut request = CLIENT
        .request(method.clone(), format!("{api}{path}"))
        .bearer_auth(setting("RINGHOUSE_API_KEY")?)
        // The same on every try, so Ringhouse does it once even if it was only the answer that got lost.
        .header("idempotency-key", Uuid::new_v4().to_string());
    if let Some(body) = body {
        request = request.json(&body);
    }
    let (status, answer) = send_until_answered(request.build()?).await?;
    if !status.is_success() {
        bail!(Refused {
            status,
            request: format!("{method} {path}"),
            answer,
        });
    }
    if answer.is_empty() {
        return Ok(Value::Null);
    }
    Ok(serde_json::from_str(&answer)?)
}

/// Try until Ringhouse answers, whatever the answer is, or we are out of tries.
async fn send_until_answered(request: Request) -> Result<(StatusCode, String)> {
    for wait in TRY_AGAIN_AFTER {
        let again = request.try_clone().context("a body we can send twice")?;
        match send_once(again).await {
            Ok((status, answer)) if !status.is_server_error() => return Ok((status, answer)),
            _ => sleep(wait).await,
        }
    }
    send_once(request).await
}

async fn send_once(request: Request) -> Result<(StatusCode, String)> {
    let response = CLIENT.execute(request).await?;
    Ok((response.status(), response.text().await?))
}

/// Call someone from your number. `serve` hears how it goes.
pub async fn place_call(mut call: Value) -> Result<()> {
    call["from"] = setting("RINGHOUSE_NUMBER")?.into();
    call["controlUrl"] = setting("PUBLIC_URL")?.into();
    post("/v1/calls", call).await?;
    Ok(())
}

/// How many calls you are on now, and how many you may be.
#[derive(Debug, Deserialize)]
pub struct Capacity {
    /// Calls up right now, both ways, ringing ones included.
    pub running: u32,
    /// None when there is no limit.
    pub limit: Option<u32>,
}

pub async fn get_capacity() -> Result<Capacity> {
    Ok(serde_json::from_value(get("/v1/calls/capacity").await?)?)
}

/// A teammate, as someone to ring.
pub async fn teammate(email: &str) -> Result<Value> {
    let id = find_id("/v1/users", "email", email).await?;
    Ok(json!({ "userId": id }))
}

/// A group of teammates, as someone to ring.
pub async fn group(name: &str) -> Result<Value> {
    let id = find_id("/v1/member-groups", "name", name).await?;
    Ok(json!({ "memberGroupId": id }))
}

async fn find_id(path: &str, field: &str, wanted: &str) -> Result<Value> {
    let page = get(path).await?;
    let items = page["data"].as_array().context("a list")?;
    let found = items.iter().find(|item| item[field] == wanted);
    let item = found.with_context(|| format!("Nothing in {path} has the {field} {wanted}"))?;
    Ok(item["id"].clone())
}
