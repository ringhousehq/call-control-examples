//! Connect a customer with their rider, bring in a supervisor if it takes long, then ask for a rating.

use std::time::Duration;

use anyhow::Result;
use ringhouse::{Call, place_call, serve, setting};
use serde_json::json;

#[tokio::main]
async fn main() -> Result<()> {
    let server = serve(deliver, |_| {}).await?;
    place_call(json!({ "to": setting("CUSTOMER_NUMBER")? })).await?;
    server.await?;
    Ok(())
}

async fn deliver(mut call: Call) -> Result<()> {
    call.answered().await?;
    call.say("Hello, this is Acme. Your rider is nearby. We are connecting you now.")
        .await?;

    let Some(rider) = add(&mut call, &setting("RIDER_NUMBER")?).await? else {
        call.say("Your rider cannot talk right now. They will call you shortly.")
            .await?;
        return call.hang_up().await;
    };

    let supervisor_after: u64 = setting("SUPERVISOR_AFTER_SECONDS")
        .unwrap_or("120".to_string())
        .parse()?;
    if !call
        .left_within(&rider, Duration::from_secs(supervisor_after))
        .await?
    {
        hand_over(&mut call, &rider).await?;
    }

    let rating = call
        .gather(json!({
            "prompt": { "text": "How was your delivery? Press a number from 1 to 5, where 5 is great." },
            "validKeys": "12345",
            "maxTries": 2,
        }))
        .await?;
    match rating.keys.as_str() {
        "" => println!("Rating: none"),
        keys => println!("Rating: {keys}"),
    }
    call.say("Thank you. Goodbye.").await?;
    call.hang_up().await
}

/// Ring someone into the call. When they leave, the customer stays on with us.
async fn add(call: &mut Call, number: &str) -> Result<Option<String>> {
    let ring = call
        .ring(json!({ "to": [{ "number": number }], "whenTheyLeave": "continue" }))
        .await?;
    Ok(ring.participant_id)
}

/// Bring in the supervisor, let the rider get back on the road, and wait until the customer is alone.
async fn hand_over(call: &mut Call, rider: &str) -> Result<()> {
    let Some(supervisor) = add(call, &setting("SUPERVISOR_NUMBER")?).await? else {
        return call.left(rider).await;
    };
    call.remove(rider).await?;
    call.left(&supervisor).await
}
