//! One live call: each command waits until it is over, then gives you its ended event.

use std::collections::HashMap;
use std::pin::pin;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::timeout;

use crate::api;
use crate::event::{CommandEnded, Contact, Direction, EndReason, Event, EventKind};
use crate::stream::{Connection, Heard, Speaker, expect_stream};

const ANSWERED: &str = "call.answered";

/// Stops a demo when the call is over, wherever it had got to.
#[derive(Debug)]
pub(crate) struct CallEnded;

impl std::fmt::Display for CallEnded {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the call has ended")
    }
}

impl std::error::Error for CallEnded {}

pub struct Call {
    pub id: String,
    pub direction: Direction,
    /// Your number on a call you placed, the person's on one they made. `to` is the other.
    pub from: String,
    pub to: String,
    /// Who is calling. None when your team has not saved them, or you placed the call.
    pub contact: Option<Contact>,
    /// What you gave `place_call`.
    pub metadata: Value,
    incoming_events: UnboundedReceiver<Event>,
    /// Every event so far that someone can wait for, each under an id that only it has.
    events: HashMap<String, EventKind>,
    last_sequence: i64,
}

impl Call {
    pub(crate) fn new(first: &Event, incoming_events: UnboundedReceiver<Event>) -> Self {
        let mut call = Self {
            id: first.call_id.clone(),
            direction: first.direction,
            from: first.from.clone(),
            to: first.to.clone(),
            contact: None,
            metadata: first.metadata.clone(),
            incoming_events,
            events: HashMap::new(),
            last_sequence: 0,
        };
        match &first.kind {
            EventKind::Incoming { contact } => call.contact = contact.clone(),
            EventKind::Ringing => {}
            // A backup server that takes over midway never hears of the answer.
            _ => call.keep(ANSWERED, EventKind::Answered),
        }
        call
    }

    /// Pick up an incoming call, and wait until the line is connected. Before that, nothing can be played.
    pub async fn answer(&mut self) -> Result<()> {
        self.post("answer", json!({})).await?;
        self.answered().await
    }

    /// Wait until they pick up.
    pub async fn answered(&mut self) -> Result<()> {
        self.wait(ANSWERED).await?;
        Ok(())
    }

    /// Get sounds ready, so they start without a wait when you use the same ones later. Works before you answer too.
    /// If it fails, they are made when you use them, as usual.
    pub async fn preload(&self, sounds: Value) -> Result<()> {
        match self.post("preload", json!({ "audio": sounds })).await {
            Err(e) if api::was_refused(&e) => {
                eprintln!("{e}");
                Ok(())
            }
            answer => answer.map(|_| ()),
        }
    }

    pub async fn say(&mut self, text: &str) -> Result<CommandEnded> {
        self.command("say", json!({ "text": text })).await
    }

    /// Speak in this voice, such as `{ "id": "…" }`, from `GET /v1/voices`.
    pub async fn say_in_voice(&mut self, text: &str, voice: Value) -> Result<CommandEnded> {
        self.command("say", json!({ "text": text, "voice": voice }))
            .await
    }

    pub async fn play(&mut self, sound: Value) -> Result<CommandEnded> {
        self.command("play", sound).await
    }

    pub async fn gather(&mut self, options: Value) -> Result<CommandEnded> {
        self.command("gather", options).await
    }

    pub async fn ring(&mut self, options: Value) -> Result<CommandEnded> {
        self.command("ring", options).await
    }

    pub async fn ai(&mut self, options: Value) -> Result<CommandEnded> {
        self.command("ai", options).await
    }

    /// Send and hear the call's live sound, until `on_stream` returns. Nothing more is heard once the stream is over.
    pub async fn stream<Flow>(
        &mut self,
        on_stream: impl FnOnce(Speaker, UnboundedReceiver<Heard>) -> Flow,
    ) -> Result<CommandEnded>
    where
        Flow: Future<Output = Result<()>>,
    {
        let (url, opened) = expect_stream(&api::setting("PUBLIC_URL")?)?;
        let mut command = pin!(self.command("stream", json!({ "url": url })));
        let socket = tokio::select! {
            // It never opened.
            ended = &mut command => return ended,
            Ok(socket) = opened => socket,
        };

        let (connection, speaker, heard) = Connection::new(socket);
        let handle = async {
            let handled = on_stream(speaker.clone(), heard).await;
            speaker.stop();
            handled
        };
        // Closes the connection when either is over.
        let carry = async {
            tokio::select! {
                ended = &mut command => ended,
                Err(e) = connection.run() => {
                    eprintln!("stream: {e:#}");
                    command.await
                }
            }
        };
        let (handled, ended) = tokio::join!(handle, carry);
        handled?;
        ended
    }

    /// End the call. Fine if it is over already: that is what you asked for.
    pub async fn hang_up(&mut self) -> Result<()> {
        match self.command("hang_up", json!({})).await {
            Err(e) if e.is::<CallEnded>() => Ok(()),
            ended => ended.map(|_| ()),
        }
    }

    /// Wait until this person, whom you rang, has left.
    pub async fn left(&mut self, participant_id: &str) -> Result<()> {
        self.wait(participant_id).await?;
        Ok(())
    }

    /// Whether this person leaves within this time.
    pub async fn left_within(&mut self, participant_id: &str, limit: Duration) -> Result<bool> {
        match timeout(limit, self.left(participant_id)).await {
            Ok(left) => left.map(|()| true),
            Err(_) => Ok(false),
        }
    }

    /// Hang up on one person you rang; the others go on talking.
    pub async fn remove(&self, participant_id: &str) -> Result<()> {
        let path = format!("participants/{participant_id}/remove");
        match self.post(&path, json!({})).await {
            // They hung up first.
            Err(e) if api::has_code(&e, "not_found") => Ok(()),
            answer => answer.map(|_| ()),
        }
    }

    async fn command(&mut self, name: &str, options: Value) -> Result<CommandEnded> {
        let accepted = self.post(name, options).await?;
        let id = accepted["commandId"].as_str().context("a command id")?;
        match self.wait(id).await? {
            EventKind::CommandEnded(ended) if ended.reason == EndReason::CallEnded => {
                bail!(CallEnded)
            }
            EventKind::CommandEnded(ended) => Ok(ended),
            other => bail!("{name} ended with {other:?}"),
        }
    }

    async fn post(&self, path: &str, body: Value) -> Result<Value> {
        match api::post(&format!("/v1/calls/{}/{path}", self.id), body).await {
            // They hung up just before we asked.
            Err(e) if api::has_code(&e, "call_ended") => bail!(CallEnded),
            answer => answer,
        }
    }

    /// The event with this id, whether it has come already or not.
    async fn wait(&mut self, id: &str) -> Result<EventKind> {
        loop {
            if let Some(event) = self.events.get(id) {
                return Ok(event.clone());
            }
            let Some(event) = self.incoming_events.recv().await else {
                bail!(CallEnded);
            };
            self.hear(event);
        }
    }

    /// Keep an event for whoever waits for it, now or later.
    fn hear(&mut self, Event { kind, sequence, .. }: Event) {
        // Ringhouse sends an event again if we were slow to answer.
        if sequence <= self.last_sequence {
            return;
        }
        self.last_sequence = sequence;

        match &kind {
            EventKind::Answered => self.keep(ANSWERED, kind),
            EventKind::CommandEnded(ended) => {
                let id = ended.command_id.clone();
                self.keep(&id, kind);
            }
            // If the whole call is over, nothing more comes, and that tells whoever waits.
            EventKind::Left {
                participant_id,
                reason,
            } if reason != "call_ended" => self.keep(&participant_id.clone(), kind),
            _ => {}
        }
    }

    fn keep(&mut self, id: &str, event: EventKind) {
        self.events.insert(id.to_string(), event);
    }
}
