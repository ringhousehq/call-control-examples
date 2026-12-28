//! A call's live sound, both ways, in the format phones use: G.711 μ-law.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex, MutexGuard};

use anyhow::{Context, Result};
use axum::extract::ws::{Message, WebSocket};
use base64::prelude::{BASE64_STANDARD, Engine};
use reqwest::Url;
use serde_json::{Value, json};
use tokio::sync::mpsc::{self, UnboundedReceiver, UnboundedSender};
use tokio::sync::oneshot;
use uuid::Uuid;

pub const BYTES_PER_MS: usize = 8;

type Expected = HashMap<String, oneshot::Sender<WebSocket>>;

/// Who waits for each stream we asked for, by the id we put in its address.
static EXPECTED: LazyLock<Mutex<Expected>> = LazyLock::new(Mutex::default);

fn lock_expected() -> MutexGuard<'static, Expected> {
    EXPECTED
        .lock()
        .expect("no thread panics while holding this")
}

/// An address for a new stream, and its socket once Ringhouse opens it.
pub(crate) fn expect_stream(public_url: &str) -> Result<(String, oneshot::Receiver<WebSocket>)> {
    let id = Uuid::new_v4().to_string();
    let mut url = Url::parse(&public_url.replacen("http", "ws", 1))?;
    url.query_pairs_mut().append_pair("stream", &id);

    let (open, opened) = oneshot::channel();
    let mut expected = lock_expected();
    // Forget those that never opened.
    expected.retain(|_, open| !open.is_closed());
    expected.insert(id, open);
    Ok((url.into(), opened))
}

/// Give a socket to whoever expects it. If nobody does, it closes.
pub(crate) fn stream_opened(id: &str, socket: WebSocket) {
    // Each address opens once.
    let expected = lock_expected().remove(id);
    if let Some(open) = expected {
        open.send(socket).ok();
    }
}

/// What the person on the call does.
#[derive(Debug, PartialEq)]
pub enum Heard {
    Sound(Vec<u8>),
    Key(String),
}

/// Plays sound to the person on the call. Does nothing once the stream is over.
#[derive(Clone)]
pub struct Speaker {
    orders: UnboundedSender<Order>,
}

enum Order {
    Play(Vec<u8>),
    Clear,
    /// Tell whoever waits once everything before this was heard.
    TellWhenPlayed(oneshot::Sender<()>),
    Stop,
}

impl Speaker {
    /// Play this after everything you sent before it.
    pub fn play(&self, sound: &[u8]) {
        self.order(Order::Play(sound.to_vec()));
    }

    /// Stop playing, and forget what has not been played.
    pub fn clear(&self) {
        self.order(Order::Clear);
    }

    /// Wait until they have heard everything you sent. False if it was cut off.
    pub async fn played(&self) -> bool {
        let (tell, played) = oneshot::channel();
        self.order(Order::TellWhenPlayed(tell));
        played.await.is_ok()
    }

    /// End the stream. The call goes on.
    pub fn stop(&self) {
        self.order(Order::Stop);
    }

    pub fn is_open(&self) -> bool {
        !self.orders.is_closed()
    }

    fn order(&self, order: Order) {
        // Refused only when the stream is over.
        self.orders.send(order).ok();
    }
}

/// Carries sound between a socket and your code. Dropping it closes the stream.
pub(crate) struct Connection {
    socket: WebSocket,
    orders: UnboundedReceiver<Order>,
    hear: UnboundedSender<Heard>,
    /// Who waits for their sound to have been played, by the name of the mark after it.
    waiting: HashMap<String, oneshot::Sender<()>>,
    marks: u64,
}

impl Connection {
    pub fn new(socket: WebSocket) -> (Self, Speaker, UnboundedReceiver<Heard>) {
        let (send_order, orders) = mpsc::unbounded_channel();
        let (hear, heard) = mpsc::unbounded_channel();
        let connection = Self {
            socket,
            orders,
            hear,
            waiting: HashMap::new(),
            marks: 0,
        };
        (connection, Speaker { orders: send_order }, heard)
    }

    /// Pass on what each side sends, until the socket closes.
    pub async fn run(mut self) -> Result<()> {
        loop {
            tokio::select! {
                message = self.socket.recv() => match message {
                    Some(message) => self.receive(message?)?,
                    None => return Ok(()),
                },
                Some(order) = self.orders.recv() => self.carry_out(order).await?,
            }
        }
    }

    fn receive(&mut self, message: Message) -> Result<()> {
        let Message::Text(text) = message else {
            return Ok(());
        };
        let message: Value = serde_json::from_str(&text)?;
        // Sending fails only when your code no longer listens.
        match message["event"].as_str() {
            Some("media") => {
                let sound = message["media"]["payload"].as_str().context("a sound")?;
                self.hear
                    .send(Heard::Sound(BASE64_STANDARD.decode(sound)?))
                    .ok();
            }
            Some("dtmf") => {
                let key = message["dtmf"]["digit"].as_str().context("a key")?;
                self.hear.send(Heard::Key(key.to_string())).ok();
            }
            Some("mark") => {
                let name = message["mark"]["name"].as_str().context("a name")?;
                if let Some(tell) = self.waiting.remove(name) {
                    tell.send(()).ok();
                }
            }
            Some("error") => eprintln!("stream: {}", message["error"]["message"]),
            // Nothing we need, or newer than this program.
            _ => {}
        }
        Ok(())
    }

    async fn carry_out(&mut self, order: Order) -> Result<()> {
        let message = match order {
            Order::Play(sound) => {
                json!({ "event": "media", "media": { "payload": BASE64_STANDARD.encode(sound) } })
            }
            Order::Clear => {
                self.waiting.clear();
                json!({ "event": "clear" })
            }
            Order::TellWhenPlayed(tell) => {
                self.marks += 1;
                let name = self.marks.to_string();
                self.waiting.insert(name.clone(), tell);
                json!({ "event": "mark", "mark": { "name": name } })
            }
            Order::Stop => json!({ "event": "stop" }),
        };
        self.socket.send(Message::text(message.to_string())).await?;
        Ok(())
    }
}

#[cfg(test)]
#[path = "stream_tests.rs"]
mod tests;
