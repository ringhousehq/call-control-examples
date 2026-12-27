//! Answer customers who call in: greet them by name, offer a menu, and find someone to help.

use anyhow::Result;
use ringhouse::{Call, EndReason, group, serve, setting, teammate};
use serde_json::{Value, json};

#[tokio::main]
async fn main() -> Result<()> {
    let on_duty = teammate(&setting("TEAMMATE_EMAIL")?).await?;
    let team = group(&setting("TEAM_GROUP")?).await?;
    let server = serve(
        move |call| support(call, on_duty.clone(), team.clone()),
        |_| {},
    )
    .await?;
    server.await?;
    Ok(())
}

async fn support(mut call: Call, on_duty: Value, team: Value) -> Result<()> {
    call.answer().await?;
    let greeting = match &call.contact {
        Some(contact) => format!("Hello {}.", contact.first_name),
        None => "Welcome to Acme.".to_string(),
    };
    call.say(&greeting).await?;

    loop {
        let gathered = call
            .gather(json!({
                "prompt": { "text": "To talk to someone, press 1. For our opening hours, press 2." },
                "invalidPrompt": { "text": "Sorry, that is not a choice." },
                "validKeys": "12",
                "maxTries": 3,
            }))
            .await?;
        match gathered.keys.as_str() {
            "1" => return find_someone(call, on_duty, team).await,
            "2" => {
                call.say("We are open from 8 to 5, Monday to Friday.")
                    .await?
            }
            _ => break,
        };
    }
    call.say("Goodbye.").await?;
    call.hang_up().await
}

/// Try the person on duty, then the whole team, then offer to call back.
async fn find_someone(mut call: Call, on_duty: Value, team: Value) -> Result<()> {
    let waiting = json!({ "text": "Thank you for waiting. We are finding someone for you." });

    let first = call
        .ring(json!({ "to": [on_duty], "ringSeconds": 15, "waitingAudio": waiting }))
        .await?;
    if first.reason == EndReason::Answered {
        return Ok(());
    }

    call.say("Still trying to reach someone for you.").await?;
    let everyone = call
        .ring(json!({ "to": [team], "ringSeconds": 30, "waitingAudio": waiting }))
        .await?;
    if everyone.reason == EndReason::Answered {
        return Ok(());
    }

    let gathered = call
        .gather(json!({
            "prompt": { "text": "Sorry, everyone is busy. Enter the number we should call you back on, then press hash." },
            "maxKeys": 15,
            "finishOnKey": "#",
            "nextKeySeconds": 5,
        }))
        .await?;
    let number = match gathered.keys.as_str() {
        "" => call.from.as_deref().unwrap_or("unknown"),
        keys => keys,
    };
    println!("Call back {number}");
    call.say("Thank you. We will call you back today.").await?;
    call.hang_up().await
}
