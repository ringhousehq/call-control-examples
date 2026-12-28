//! Your server, which Ringhouse tells what happens on each call.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use anyhow::{Context, Result};
use axum::Router;
use axum::body::Bytes;
use axum::extract::{Query, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use serde::Deserialize;
use standardwebhooks::Webhook;
use tokio::net::TcpListener;
use tokio::sync::mpsc::{self, UnboundedSender};
use tokio::task::JoinHandle;

use crate::api::{self, setting};
use crate::call::{Call, CallEnded};
use crate::event::{Event, EventKind};
use crate::stream::stream_opened;

/// Where each call hears its events. `None` once it has ended.
type Calls = Arc<Mutex<HashMap<String, Option<UnboundedSender<Event>>>>>;

/// What we put in the address of a stream.
#[derive(Deserialize)]
struct StreamAddress {
    stream: String,
}

/// Longer than any event of a call can be late.
const KEEP_ENDED: Duration = Duration::from_secs(60 * 60);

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
    let calls = Calls::default();

    // Ringhouse opens a socket here for each `call.stream`.
    let stream_webhook = webhook.clone();
    let open_stream = async move |headers: HeaderMap,
                                  Query(address): Query<StreamAddress>,
                                  upgrade: WebSocketUpgrade|
                -> Response {
        if stream_webhook.verify(b"", &headers).is_err() {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        upgrade.on_upgrade(async move |socket| stream_opened(&address.stream, socket))
    };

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
    let app = Router::new().fallback_service(get(open_stream).fallback(receive));
    Ok(tokio::spawn(async move {
        axum::serve(listener, app).await.expect("the server runs");
    }))
}

/// Give an event to its call, starting the call's flow if this is the first we hear of it.
fn pass_on<Flow>(event: Event, calls: &Calls, on_call: &impl Fn(Call) -> Flow)
where
    Flow: Future<Output = Result<()>> + Send + 'static,
{
    let mut live = calls.lock().expect("no thread panics while holding this");
    match event.kind {
        // Its flow sees that nothing more is coming, and stops.
        EventKind::Ended { .. } => {
            if let Some(call) = live.get_mut(&event.call_id) {
                *call = None;
                tokio::spawn(forget_later(calls.clone(), event.call_id));
            }
        }
        // These two come after the call is over.
        EventKind::RecordingCompleted { .. } | EventKind::Cost { .. } => {}
        _ => {
            let call = live.entry(event.call_id.clone()).or_insert_with(|| {
                let (sender, events) = mpsc::unbounded_channel();
                let call_id = event.call_id.clone();
                tokio::spawn(run(call_id, on_call(Call::new(&event, events))));
                Some(sender)
            });
            if let Some(call) = call {
                // Refused only when the flow is already done.
                call.send(event).ok();
            }
        }
    }
}

/// Kept a while, so that an event that comes late does not start the flow again.
async fn forget_later(calls: Calls, call_id: String) {
    tokio::time::sleep(KEEP_ENDED).await;
    let mut calls = calls.lock().expect("no thread panics while holding this");
    calls.remove(&call_id);
}

async fn run(call_id: String, flow: impl Future<Output = Result<()>>) {
    if let Err(e) = flow.await
        && !e.is::<CallEnded>()
    {
        eprintln!("{} {e:#}", &call_id[..8]);
    }
}
