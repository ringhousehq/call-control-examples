//! An AI, described here in full, talks to callers and passes them to a person when they ask for one.

use anyhow::Result;
use ringhouse::{Call, CommandEnded, EndReason, group, serve, setting, was_refused};
use serde_json::{Value, json};

const SORRY: &str = "Sorry, nobody can take your call right now. Please try again later.";

#[tokio::main]
async fn main() -> Result<()> {
    let team = group(&setting("TEAM_GROUP")?).await?;
    let server = serve(move |call| assist(call, team.clone()), |_| {}).await?;
    server.await?;
    Ok(())
}

async fn assist(mut call: Call, team: Value) -> Result<()> {
    call.answer().await?;
    // The AI takes a few seconds to join.
    call.say("Welcome to Acme. One moment please.").await?;

    let ai = talk_to_ai(&mut call, &team, "Hello, how can I help you today?").await?;
    if has_finished(&ai) {
        return call.hang_up().await;
    }

    // They asked for a person, or there is no AI to talk to.
    let ai_works = ai.is_some();
    let person = ai.and_then(|ai| ai.transfer_to);
    let to = person.map_or(json!([team]), |person| person.to);
    let ring = call.ring(json!({ "to": to, "ringSeconds": 20 })).await?;
    if ring.reason == EndReason::Answered {
        return Ok(());
    }

    let mut message = None;
    if ai_works {
        let greeting = "Sorry, nobody is free right now. Can I take a message?";
        message = talk_to_ai(&mut call, &team, greeting).await?;
    }
    if !has_finished(&message) {
        call.say(SORRY).await?;
    }
    call.hang_up().await
}

/// How their talk with the AI ended, or `None` if the AI could not talk to them.
async fn talk_to_ai(call: &mut Call, team: &Value, greeting: &str) -> Result<Option<CommandEnded>> {
    let agent = json!({
        "voice": { "id": "baraka" },
        "knowledge": [{
            "type": "text",
            "content": "We are open 8 to 5, Monday to Friday. Delivery in Accra costs GH¢30.",
        }],
        "tools": [{ "type": "transfer", "name": "The team", "to": [team] }],
    });
    let options = json!({
        "greeting": greeting,
        "instructions": "You answer the phone for Acme. Be brief and friendly.",
        "agent": agent,
    });
    match call.ai(options).await {
        Ok(ai) => Ok(Some(ai).filter(|ai| ai.reason != EndReason::Failed)),
        // Ringhouse refused to start it. They are still on the line, so carry on without it.
        Err(e) if was_refused(&e) => {
            eprintln!("{e}");
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

fn has_finished(ai: &Option<CommandEnded>) -> bool {
    ai.as_ref()
        .is_some_and(|ai| ai.reason == EndReason::Finished)
}
