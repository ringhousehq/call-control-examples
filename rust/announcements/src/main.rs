//! Call a whole list of people with one message, and always leave a few lines free for people calling you.

use std::time::Duration;

use anyhow::Result;
use ringhouse::{Call, Event, EventKind, get_capacity, has_code, place_call, serve, setting};
use serde_json::{Value, json};
use tokio::time::sleep;

const MESSAGE: &str =
    "Hello, this is Acme. The ring road is closed today, so please plan another way. Goodbye.";
/// Lines we never use, so that people calling you still get through.
const KEEP_FREE: u32 = 2;

#[tokio::main]
async fn main() -> Result<()> {
    let people = setting("CUSTOMER_NUMBERS")?;
    let check_every = match setting("CHECK_EVERY_SECONDS") {
        Ok(seconds) => Duration::from_secs_f64(seconds.parse()?),
        Err(_) => Duration::from_secs(2),
    };
    let server = serve(announce, log_results).await?;

    for phone in people.split(',') {
        // Made while the phone rings, so they hear it as soon as they pick up.
        let call = json!({ "to": phone.trim(), "preloadAudio": [{ "text": MESSAGE }] });
        place_when_free(call, check_every).await?;
    }
    println!("Everyone has been called");

    server.await?;
    Ok(())
}

async fn announce(mut call: Call) -> Result<()> {
    call.answered().await?;
    call.say(MESSAGE).await?;
    call.hang_up().await
}

/// Place this call as soon as there is a line for it.
async fn place_when_free(call: Value, check_every: Duration) -> Result<()> {
    while !(has_free_line().await? && try_to_place(call.clone()).await?) {
        sleep(check_every).await;
    }
    Ok(())
}

async fn has_free_line() -> Result<bool> {
    let capacity = get_capacity().await?;
    // On a small plan we still use one line, or nobody would ever be called.
    Ok(capacity
        .limit
        .is_none_or(|limit| capacity.running < limit.saturating_sub(KEEP_FREE).max(1)))
}

/// False if someone else took the last line since we looked.
async fn try_to_place(call: Value) -> Result<bool> {
    match place_call(call).await {
        Err(e) if has_code(&e, "call_limit_reached") => Ok(false),
        placed => placed.map(|()| true),
    }
}

fn log_results(event: &Event) {
    if let EventKind::Ended { reason } = &event.kind {
        println!("{}: {reason}", event.to);
    }
}
