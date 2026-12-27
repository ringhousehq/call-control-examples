//! Call customers about their appointments. They press 1 to confirm, or 2 to talk to someone.

use anyhow::Result;
use ringhouse::{Call, EndReason, Event, EventKind, group, place_call, serve, setting};
use serde_json::{Value, json};

struct Appointment {
    name: &'static str,
    time: &'static str,
    phone: String,
}

#[tokio::main]
async fn main() -> Result<()> {
    let appointments = [Appointment {
        name: "Kofi",
        time: "tomorrow at 10 in the morning",
        phone: setting("CUSTOMER_NUMBER")?,
    }];

    let team = group(&setting("TEAM_GROUP")?).await?;
    let server = serve(move |call| remind(call, team.clone()), log_results).await?;

    for Appointment { name, time, phone } in appointments {
        let mut call = json!({
            "to": phone,
            "record": true,
            "metadata": { "name": name, "time": time },
            // Made while the phone rings, so they hear it as soon as they pick up.
            "preloadAudio": [question(name, time)],
            // Heard if no server answers at all.
            "fallback": { "text": "Sorry, something went wrong. We will call you again." },
        });
        // Takes over if this server stops answering.
        if let Ok(backup) = setting("BACKUP_URL") {
            call["failoverUrl"] = backup.into();
        }
        place_call(call).await?;
    }

    server.await?;
    Ok(())
}

fn question(name: &str, time: &str) -> Value {
    json!({ "text": format!(
        "Hello {name}, this is Acme. Your appointment is {time}. Press 1 to confirm it, or 2 to talk to someone."
    ) })
}

async fn remind(mut call: Call, team: Value) -> Result<()> {
    let name = call.metadata["name"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let time = call.metadata["time"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    call.answered().await?;

    let gathered = call
        .gather(json!({
            "prompt": question(&name, &time),
            "invalidPrompt": { "text": "Sorry, that is not a choice." },
            "validKeys": "12",
            "maxTries": 3,
        }))
        .await?;

    match gathered.keys.as_str() {
        "1" => {
            println!("{name} confirmed");
            call.say("Thank you, you are confirmed. Goodbye.").await?;
        }
        "2" => {
            let ring = call
                .ring(json!({
                    "to": [team],
                    "waitingAudio": { "text": "Please hold while we find someone for you." },
                }))
                .await?;
            // They are talking now, and the call ends when our teammate hangs up.
            if ring.reason == EndReason::Answered {
                return Ok(());
            }
            call.say("Sorry, nobody is free. We will call you back. Goodbye.")
                .await?;
        }
        _ => {
            call.say("We did not hear from you, so we will call again later. Goodbye.")
                .await?;
        }
    }
    call.hang_up().await
}

fn log_results(event: &Event) {
    match &event.kind {
        EventKind::Ended { reason } => {
            println!(
                "{}: {reason}",
                event.metadata["name"].as_str().unwrap_or_default()
            );
        }
        EventKind::RecordingCompleted { url } => println!("Recording: {url}"),
        EventKind::Cost { currency, total } => println!("Cost: {total} {currency}"),
        _ => {}
    }
}
