//! What Ringhouse sends you. Only the parts the demos use.

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    #[serde(flatten)]
    pub kind: EventKind,
    pub call_id: String,
    pub direction: Direction,
    pub from: String,
    pub to: String,
    /// Counts up from 1 within a call.
    pub sequence: i64,
    /// What you gave `place_call`.
    #[serde(default)]
    pub metadata: Value,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Direction {
    Inbound,
    Outbound,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
pub enum EventKind {
    #[serde(rename = "call.incoming")]
    Incoming { contact: Option<Contact> },
    #[serde(rename = "call.ringing")]
    Ringing,
    #[serde(rename = "call.answered")]
    Answered,
    #[serde(rename = "participant.joined")]
    Joined { participant_id: String },
    #[serde(rename = "participant.left")]
    Left {
        participant_id: String,
        reason: String,
    },
    #[serde(rename = "call.ended")]
    Ended { reason: String },
    #[serde(rename = "call.recording.completed")]
    RecordingCompleted { url: String },
    #[serde(rename = "call.cost")]
    Cost { currency: String, total: String },
    /// A command is over.
    #[serde(
        rename = "say.ended",
        alias = "play.ended",
        alias = "gather.ended",
        alias = "ring.ended",
        alias = "ai.ended",
        alias = "stream.ended",
        alias = "hang_up.ended"
    )]
    CommandEnded(CommandEnded),
    /// Something newer than this program.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandEnded {
    pub command_id: String,
    pub reason: EndReason,
    /// What they pressed, after a `gather`.
    #[serde(default)]
    pub keys: String,
    /// Who they asked the AI for. None when anyone will do.
    pub transfer_to: Option<TransferTo>,
    /// Who answered, after a `ring`. They are talking to the person on the call.
    pub participant_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EndReason {
    Finished,
    Interrupted,
    Failed,
    CallEnded,
    /// No key came in time.
    TimedOut,
    /// What they pressed was still wrong on the last try.
    Invalid,
    Answered,
    NoAnswer,
    Declined,
    /// Everyone is offline, so no phone rang.
    NobodyAvailable,
    /// They asked the AI for a person.
    TransferRequested,
    /// Something newer than this program.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TransferTo {
    pub name: String,
    /// Ready to send as the `to` of a ring.
    pub to: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub first_name: String,
    pub last_name: String,
}
