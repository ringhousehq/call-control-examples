//! One live call: each command waits until it is over, then gives you its ended event.

use std::time::Duration;

use anyhow::{Context, Result, bail};
use serde_json::{Value, json};
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::timeout;

use crate::api;
use crate::event::{CommandEnded, Contact, Event, EventKind};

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
    /// What you gave `place_call`.
    pub metadata: Value,
    /// Who is calling, on an incoming call.
    pub from: Option<String>,
    /// Set when your team has them saved.
    pub contact: Option<Contact>,
    /// From the start, on a backup server that takes over midway.
    answered: bool,
    events: UnboundedReceiver<Event>,
    /// Heard, but not asked for yet.
    unread: Vec<EventKind>,
    last_sequence: i64,
}

impl Call {
    pub(crate) fn new(first: &Event, events: UnboundedReceiver<Event>) -> Self {
        let (from, contact) = match &first.kind {
            EventKind::Incoming { from, contact } => (Some(from.clone()), contact.clone()),
            _ => (None, None),
        };
        Self {
            id: first.call_id.clone(),
            metadata: first.metadata.clone(),
            from,
            contact,
            answered: !matches!(first.kind, EventKind::Incoming { .. } | EventKind::Ringing),
            events,
            unread: Vec::new(),
            last_sequence: 0,
        }
    }

    /// Pick up an incoming call.
    pub async fn answer(&mut self) -> Result<()> {
        self.post("answer", json!({})).await?;
        self.answered().await
    }

    /// Wait until they pick up.
    pub async fn answered(&mut self) -> Result<()> {
        if !self.answered {
            self.next(|event| matches!(event, EventKind::Answered))
                .await?;
            self.answered = true;
        }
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
        self.command("ring", options).await
    }

    pub async fn ai(&mut self, options: Value) -> Result<CommandEnded> {
        self.command("ai", options).await
    }

    pub async fn hang_up(&mut self) -> Result<()> {
        self.command("hang_up", json!({})).await?;
        Ok(())
    }

    /// The id of the next person to join.
    pub async fn joined(&mut self) -> Result<String> {
        match self
            .next(|event| matches!(event, EventKind::Joined { .. }))
            .await?
        {
            EventKind::Joined { participant_id } => Ok(participant_id),
            _ => unreachable!("we asked for someone joining"),
        }
    }

    /// Wait until someone you rang leaves.
    pub async fn left(&mut self) -> Result<()> {
        self.next(|event| matches!(event, EventKind::Left { .. }))
            .await?;
        Ok(())
    }

    /// Whether someone you rang leaves within this time.
    pub async fn left_within(&mut self, limit: Duration) -> Result<bool> {
        match timeout(limit, self.left()).await {
            Ok(left) => left.map(|()| true),
            Err(_) => Ok(false),
        }
    }

    /// The ids of everyone on the call.
    pub async fn participants(&self) -> Result<Vec<String>> {
        let list = api::get(&format!("/v1/calls/{}/participants", self.id)).await?;
        let people = list["participants"].as_array().context("a list")?;
        let ids = people
            .iter()
            .filter_map(|person| person["participantId"].as_str());
        Ok(ids.map(str::to_string).collect())
    }

    /// Hang up on one person you rang; the others go on talking.
    pub async fn remove(&self, participant_id: &str) -> Result<()> {
        let path = format!("participants/{participant_id}/remove");
        self.post(&path, json!({})).await?;
        Ok(())
    }

    async fn command(&mut self, name: &str, options: Value) -> Result<CommandEnded> {
        let accepted = self.post(name, options).await?;
        let id = accepted["commandId"].as_str().context("a command id")?;
        let ended = self
            .next(|event| matches!(event, EventKind::CommandEnded(ended) if ended.command_id == id))
            .await?;
        match ended {
            EventKind::CommandEnded(ended) if ended.reason == "call_ended" => bail!(CallEnded),
            EventKind::CommandEnded(ended) => Ok(ended),
            _ => unreachable!("we asked for a command ending"),
        }
    }

    async fn post(&self, path: &str, body: Value) -> Result<Value> {
        api::post(&format!("/v1/calls/{}/{path}", self.id), body).await
    }

    /// The next event we want. Others are kept until someone asks for them.
    async fn next(&mut self, wanted: impl Fn(&EventKind) -> bool) -> Result<EventKind> {
        if let Some(already) = self.unread.iter().position(&wanted) {
            return Ok(self.unread.remove(already));
        }
        while let Some(event) = self.events.recv().await {
            // Ringhouse sends an event again if we were slow to answer.
            if event.sequence <= self.last_sequence {
                continue;
            }
            self.last_sequence = event.sequence;
            if wanted(&event.kind) {
                return Ok(event.kind);
            }
            self.unread.push(event.kind);
        }
        bail!(CallEnded)
    }
}
