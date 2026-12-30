//! An AI takes food orders, says where an order is, and changes or cancels one the kitchen has not started.

mod db;
mod kitchen;
mod tools;

use anyhow::Result;
use ringhouse::{Call, CommandEnded, EndReason, group, serve, setting, was_refused};
use serde_json::{Value, json};

const INSTRUCTIONS: [&str; 8] = [
    "You answer the phone for Sam's Bistro, a restaurant that delivers. Be brief and friendly.",
    "To take an order: ask what they want and how many, then whether we deliver it or they pick it up, then their name.",
    "Read the whole order and its total back to them, and place it only when they say yes.",
    "Always tell them their order number.",
    "Use the tools for anything about an order. Never make up an order number, a price or where an order is.",
    "Prices are in Ghana cedis. Say them the way people do, like thirty cedis.",
    "The tools find an order by the caller's phone number, so ask for an order number only when a tool asks for it.",
    "If a tool says it is too late, say so kindly and offer to pass them to the kitchen.",
];

const WELCOME: &str =
    "Welcome to Sam's Bistro, authentic Ghanaian cuisine. What would you like to order?";
const WELCOME_BACK: &str =
    "Welcome back to Sam's Bistro. Is this about your order, or would you like a new one?";
const SORRY: &str =
    "Sorry, nobody in the kitchen can talk right now. Please call again in a few minutes.";

#[tokio::main]
async fn main() -> Result<()> {
    let kitchen = group(&setting("TEAM_GROUP")?).await?;
    let mut tools = tools::describe_tools()?;
    tools.push(json!({ "type": "transfer", "name": "The kitchen", "to": [kitchen] }));
    let agent = json!({
        "voice": { "id": "amani" },
        "knowledge": [{ "type": "text", "content": kitchen::describe_menu() }],
        "tools": tools,
    });

    tools::serve_tools().await?;
    let server = serve(
        move |call| take_orders(call, kitchen.clone(), agent.clone()),
        |_| {},
    )
    .await?;
    server.await?;
    Ok(())
}

async fn take_orders(mut call: Call, kitchen: Value, agent: Value) -> Result<()> {
    call.answer().await?;
    let ai = talk_to_ai(&mut call, agent).await?;
    if ai
        .as_ref()
        .is_some_and(|ai| ai.reason == EndReason::Finished)
    {
        return call.hang_up().await;
    }

    // They asked for the kitchen, or there is no AI to talk to.
    let person = ai.and_then(|ai| ai.transfer_to);
    let to = person.map_or(json!([kitchen]), |person| person.to);
    let ring = call.ring(json!({ "to": to, "ringSeconds": 20 })).await?;
    if ring.reason == EndReason::Answered {
        return Ok(());
    }
    call.say(SORRY).await?;
    call.hang_up().await
}

/// How their talk with the AI ended, or `None` if the AI could not talk to them.
async fn talk_to_ai(call: &mut Call, agent: Value) -> Result<Option<CommandEnded>> {
    // Someone who ordered from this phone before is asked about that order first.
    let last_order = kitchen::check_last_order(&call.from);
    let mut instructions = INSTRUCTIONS.join(" ");
    let mut greeting = WELCOME;
    if let Some(last_order) = last_order {
        instructions += &format!(" This caller already has an order: {last_order}");
        greeting = WELCOME_BACK;
    }
    let options = json!({
        "greeting": greeting,
        "instructions": instructions,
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
