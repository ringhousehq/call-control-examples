//! An AI, described here in full, talks to callers and passes them to a person when they ask for one.

use anyhow::Result;
use ringhouse::{Call, EndReason, group, serve, setting};
use serde_json::{Value, json};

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

    let agent = json!({
        "voice": { "id": "baraka" },
        "knowledge": [{
            "type": "text",
            "content": "We are open 8 to 5, Monday to Friday. Delivery in Accra costs GH¢30.",
        }],
        "tools": [{ "type": "transfer", "name": "The team", "to": [team] }],
    });
    let mut greeting = "Hello, how can I help you today?";
    loop {
        let ai = call
            .ai(json!({
                "greeting": greeting,
                "instructions": "You answer the phone for Acme. Be brief and friendly.",
                "agent": agent,
            }))
            .await?;
        if ai.reason == EndReason::Finished {
            break;
        }

        // They asked for a person, or the AI could not be reached.
        let to = ai.transfer_to.map_or(json!([team]), |person| person.to);
        let ring = call.ring(json!({ "to": to, "ringSeconds": 20 })).await?;
        if ring.reason == EndReason::Answered {
            return Ok(());
        }

        if ai.reason == EndReason::Failed {
            call.say("Sorry, nobody can take your call right now. Please try again later.")
                .await?;
            break;
        }
        greeting = "Sorry, nobody is free right now. Can I take a message?";
    }
    call.hang_up().await
}
