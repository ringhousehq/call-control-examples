//! One live call: each command waits until it is over, then gives you its ended event.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::timeout;

use crate::api;
use crate::event::{CommandEnded, Contact, Direction, EndReason, Event, EventKind};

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
    /// Who is calling. None on a call you placed.
    pub from: Option<String>,
    /// Your number that they called. None on a call you placed.
    pub to: Option<String>,
    /// Who `from` is. None when your team has not saved them.
    pub contact: Option<Contact>,
    /// What you gave `place_call`.
    pub metadata: Value,
    incoming_events: UnboundedReceiver<Event>,
    /// Every event so far that someone can wait for, each under an id that only it has.
    events: HashMap<String, EventKind>,
    last_sequence: i64,
    answered_ring_id: String,
}

impl Call {
    pub(crate) fn new(first: &Event, incoming_events: UnboundedReceiver<Event>) -> Self {
        let mut call = Self {
            id: first.call_id.clone(),
            direction: first.direction,
            from: None,
            to: None,
            contact: None,
            metadata: first.metadata.clone(),
            incoming_events,
            events: HashMap::new(),
            last_sequence: 0,
            answered_ring_id: String::new(),
        };
        match &first.kind {
            EventKind::Incoming { from, to, contact } => {
                call.from = Some(from.clone());
                call.to = Some(to.clone());
                call.contact = contact.clone();
            }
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

    pub async fn say(&mut self, text: &str) -> Result<CommandEnded> {
        self.command("say", json!({ "text": text })).await
    }

    pub async fn play(&mut self, sound: Value) -> Result<CommandEnded> {
        self.command("play", sound).await
    }

    pub async fn gather(&mut self, options: Value) -> Result<CommandEnded> {
        self.command("gather", options).await
    }

    pub async fn ring(&mut self, options: Value) -> Result<CommandEnded> {
        let mut ended = self.command("ring", options).await?;
        if ended.reason == EndReason::Answered
            && let EventKind::Joined { participant_id } =
                self.wait(&joined_after(&ended.command_id)).await?
        {
            ended.participant_id = Some(participant_id);
        }
        Ok(ended)
    }

    pub async fn ai(&mut self, options: Value) -> Result<CommandEnded> {
        self.command("ai", options).await
    }

    pub async fn hang_up(&mut self) -> Result<()> {
        self.command("hang_up", json!({})).await?;
        Ok(())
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
            Err(e) if api::is_not_found(&e) => Ok(()),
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
        api::post(&format!("/v1/calls/{}/{path}", self.id), body).await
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
                if ended.reason == EndReason::Answered {
                    self.answered_ring_id = id.clone();
                }
                self.keep(&id, kind);
            }
            // Phones are rung for one ring at a time, so this is who answered the last one.
            EventKind::Joined { .. } => self.keep(&joined_after(&self.answered_ring_id), kind),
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

/// The id we keep a `participant.joined` under: the ring they answered.
fn joined_after(ring_id: &str) -> String {
    format!("joined after {ring_id}")
}
