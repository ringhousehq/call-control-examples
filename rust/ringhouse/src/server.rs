//! Your server, which Ringhouse tells what happens on each call.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result};
use axum::Router;
use axum::body::Bytes;
use axum::http::{HeaderMap, StatusCode};
use standardwebhooks::Webhook;
use tokio::net::TcpListener;
use tokio::sync::mpsc::{self, UnboundedSender};
use tokio::task::JoinHandle;

use crate::api::{self, setting};
use crate::call::{Call, CallEnded};
use crate::event::{Event, EventKind};

/// Where each live call hears its events.
type LiveCalls = Arc<Mutex<HashMap<String, UnboundedSender<Event>>>>;

/// Listen for calls, until the program stops. `on_call` runs once for each one, and `on_event` hears everything.
pub async fn serve<OnCall, Flow>(on_call: OnCall, on_event: fn(&Event)) -> Result<JoinHandle<()>>
where
    OnCall: Fn(Call) -> Flow + Clone + Send + Sync + 'static,
    Flow: Future<Output = Result<()>> + Send + 'static,
{
    let secret = api::get("/v1/call-control/signing-secret").await?;
    let secret = secret["signingSecret"]
        .as_str()
        .context("a signing secret")?;
    let webhook = Arc::new(Webhook::new(secret)?);
    let calls = LiveCalls::default();

    let receive = async move |headers: HeaderMap, body: Bytes| {
        // Refuse anything Ringhouse did not sign.
        if webhook.verify(&body, &headers).is_err() {
            return StatusCode::UNAUTHORIZED;
        }
        match serde_json::from_slice::<Event>(&body) {
            Ok(event) => {
                println!("{} {:?}", &event.call_id[..8], event.kind);
                on_event(&event);
                pass_on(event, &calls, &on_call);
            }
            Err(e) => eprintln!("An event we could not read: {e}"),
        }
        StatusCode::OK
    };

    let port = setting("PORT").unwrap_or("3000".to_string());
    let listener = TcpListener::bind(format!("0.0.0.0:{port}")).await?;
    println!("Listening on port {port}");
    let app = Router::new().fallback(receive);
    Ok(tokio::spawn(async move {
        axum::serve(listener, app).await.expect("the server runs");
    }))
}

/// Give an event to its call, starting the call's flow if this is the first we hear of it.
fn pass_on<Flow>(event: Event, calls: &LiveCalls, on_call: &impl Fn(Call) -> Flow)
where
    Flow: Future<Output = Result<()>> + Send + 'static,
{
    let mut calls = calls.lock().expect("no thread panics while holding this");
    match event.kind {
        // Its flow sees that nothing more is coming, and stops.
        EventKind::Ended { .. } => {
            calls.remove(&event.call_id);
        }
        // These two come after the call is over.
        EventKind::RecordingCompleted { .. } | EventKind::Cost { .. } => {}
        _ => {
            let call = calls.entry(event.call_id.clone()).or_insert_with(|| {
                let (sender, events) = mpsc::unbounded_channel();
                let call_id = event.call_id.clone();
                tokio::spawn(run(call_id, on_call(Call::new(&event, events))));
                sender
            });
            // Refused only when the flow is already done.
            call.send(event).ok();
        }
    }
}

async fn run(call_id: String, flow: impl Future<Output = Result<()>>) {
    if let Err(e) = flow.await
        && !e.is::<CallEnded>()
    {
        eprintln!("{} {e:#}", &call_id[..8]);
    }
}
