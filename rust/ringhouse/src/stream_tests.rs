//! A stream against a pretend Ringhouse, which opens the address we give it.

use std::time::Duration;

use axum::Router;
use axum::extract::{Query, WebSocketUpgrade};
use futures_util::{SinkExt, StreamExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message as Sent;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

use super::*;

type Ringhouse = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// A server like yours, and its address.
async fn start_server() -> String {
    let open = async |Query(address): Query<HashMap<String, String>>, upgrade: WebSocketUpgrade| {
        upgrade.on_upgrade(async move |socket| stream_opened(&address["stream"], socket))
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}/calls", listener.local_addr().unwrap());
    let app = Router::new().fallback(open);
    tokio::spawn(async move { axum::serve(listener, app).await });
    address
}

/// Both ends of a stream. Its connection runs until you abort the task.
async fn open_stream() -> (Ringhouse, Speaker, UnboundedReceiver<Heard>, JoinHandle<()>) {
    let (url, opened) = expect_stream(&start_server().await).unwrap();
    let (ringhouse, _) = connect_async(url).await.unwrap();
    let (connection, speaker, heard) = Connection::new(opened.await.unwrap());
    let running = tokio::spawn(async { connection.run().await.unwrap_or_default() });
    (ringhouse, speaker, heard, running)
}

async fn tell(ringhouse: &mut Ringhouse, message: Value) {
    let message = Sent::text(message.to_string());
    ringhouse.send(message).await.unwrap();
}

async fn say(ringhouse: &mut Ringhouse, sound: &[u8]) {
    let payload = BASE64_STANDARD.encode(sound);
    tell(
        ringhouse,
        json!({ "event": "media", "media": { "payload": payload } }),
    )
    .await;
}

/// The next message from us. None once we have closed the stream.
async fn next(ringhouse: &mut Ringhouse) -> Option<Value> {
    match soon(ringhouse.next()).await {
        Some(Ok(Sent::Text(text))) => Some(serde_json::from_str(&text).unwrap()),
        _ => None,
    }
}

async fn soon<T>(wait: impl Future<Output = T>) -> T {
    let limit = Duration::from_secs(5);
    timeout(limit, wait).await.expect("this takes no time")
}

#[tokio::test]
async fn sound_goes_both_ways_byte_for_byte_and_in_order() {
    let (mut ringhouse, speaker, mut heard, _running) = open_stream().await;
    for piece in 0..100 {
        speaker.play(&[piece, 255 - piece]);
        say(&mut ringhouse, &[piece, 0, 255]).await;
    }
    for piece in 0..100 {
        let payload = BASE64_STANDARD.encode([piece, 255 - piece]);
        let expected = json!({ "event": "media", "media": { "payload": payload } });
        assert_eq!(next(&mut ringhouse).await, Some(expected));
        let sound = Heard::Sound(vec![piece, 0, 255]);
        assert_eq!(soon(heard.recv()).await, Some(sound));
    }
}

#[tokio::test]
async fn played_waits_until_they_have_heard_it() {
    let (mut ringhouse, speaker, _heard, _running) = open_stream().await;
    let played = tokio::spawn(async move { speaker.played().await });
    let mark = next(&mut ringhouse).await.unwrap();
    assert_eq!(mark["event"], "mark");
    assert!(!played.is_finished());
    tell(&mut ringhouse, mark).await;
    assert!(soon(played).await.unwrap());
}

#[tokio::test]
async fn a_key_is_heard_and_clear_cuts_the_sound_short() {
    let (mut ringhouse, speaker, mut heard, _running) = open_stream().await;
    tell(
        &mut ringhouse,
        json!({ "event": "dtmf", "dtmf": { "digit": "5" } }),
    )
    .await;
    assert_eq!(soon(heard.recv()).await, Some(Heard::Key("5".into())));

    let waiting = speaker.clone();
    let played = tokio::spawn(async move { waiting.played().await });
    assert_eq!(next(&mut ringhouse).await.unwrap()["event"], "mark");
    speaker.clear();
    assert_eq!(
        next(&mut ringhouse).await,
        Some(json!({ "event": "clear" }))
    );
    assert!(!soon(played).await.unwrap());
}

#[tokio::test]
async fn a_lost_connection_ends_the_stream_for_everyone_who_waits() {
    let (ringhouse, speaker, mut heard, _running) = open_stream().await;
    let waiting = speaker.clone();
    let played = tokio::spawn(async move { waiting.played().await });
    drop(ringhouse);
    assert_eq!(soon(heard.recv()).await, None);
    assert!(!soon(played).await.unwrap());
    assert!(!speaker.is_open());
    // These do nothing now.
    speaker.play(&[1]);
    assert!(!soon(speaker.played()).await);
}

#[tokio::test]
async fn dropping_the_connection_closes_the_stream() {
    let (mut ringhouse, speaker, mut heard, running) = open_stream().await;
    running.abort();
    assert_eq!(soon(heard.recv()).await, None);
    assert!(!speaker.is_open());
    assert_eq!(next(&mut ringhouse).await, None);
}

#[tokio::test]
async fn an_address_opens_once_and_only_while_someone_expects_it() {
    let address = start_server().await;
    let (url, opened) = expect_stream(&address).unwrap();
    let (_first, _) = connect_async(&url).await.unwrap();
    let (mut second, _) = connect_async(&url).await.unwrap();
    assert_eq!(next(&mut second).await, None);
    assert!(soon(opened).await.is_ok());

    let (url, opened) = expect_stream(&address).unwrap();
    drop(opened);
    let (mut late, _) = connect_async(&url).await.unwrap();
    assert_eq!(next(&mut late).await, None);
}

#[tokio::test]
async fn messages_nobody_knows_are_ignored_and_broken_ones_end_the_stream() {
    let (mut ringhouse, _speaker, mut heard, _running) = open_stream().await;
    tell(
        &mut ringhouse,
        json!({ "event": "something_new", "new": 1 }),
    )
    .await;
    say(&mut ringhouse, &[7]).await;
    assert_eq!(soon(heard.recv()).await, Some(Heard::Sound(vec![7])));
    ringhouse.send(Sent::text("not json")).await.unwrap();
    assert_eq!(soon(heard.recv()).await, None);
}
