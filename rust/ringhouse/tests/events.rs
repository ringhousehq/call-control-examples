//! We can read every event that Ringhouse sends. `ringhouse-events.json` is a copy of its own examples.

use ringhouse::{EndReason, Event, EventKind};
use serde_json::Value;

const EXAMPLES: &str = include_str!("../../../typescript/tests/ringhouse-events.json");

#[test]
fn every_event_ringhouse_sends_can_be_read() {
    let examples: Vec<Value> = serde_json::from_str(EXAMPLES).unwrap();
    assert!(!examples.is_empty());
    for example in examples {
        let event: Event = serde_json::from_value(example.clone())
            .unwrap_or_else(|e| panic!("{e} in {example}"));
        let is_known = match event.kind {
            // Only the TypeScript SDK can stream.
            EventKind::Unknown => example["type"] == "stream.ended",
            EventKind::CommandEnded(ended) => ended.reason != EndReason::Unknown,
            _ => true,
        };
        assert!(is_known, "nothing here reads {example}");
    }
}
