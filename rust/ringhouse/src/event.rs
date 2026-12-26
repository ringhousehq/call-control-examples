//! What Ringhouse sends you. Only the parts the demos use.

use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    #[serde(flatten)]
    pub kind: EventKind,
    pub call_id: String,
    /// Counts up from 1 within a call.
    pub sequence: i64,
    /// What you gave `place_call`.
    #[serde(default)]
    pub metadata: Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "type", rename_all_fields = "camelCase")]
pub enum EventKind {
    #[serde(rename = "call.incoming")]
    Incoming {
        from: String,
        contact: Option<Contact>,
    },
    #[serde(rename = "call.ringing")]
    Ringing,
    #[serde(rename = "call.answered")]
    Answered,
    #[serde(rename = "participant.joined")]
    Joined { participant_id: String },
    #[serde(rename = "participant.left")]
    Left { participant_id: String },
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
    pub reason: String,
    /// What they pressed, after a `gather`.
    #[serde(default)]
    pub keys: String,
    /// Who they asked the AI for. None when anyone will do.
    pub transfer_to: Option<TransferTo>,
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
