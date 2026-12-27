//! Everything the demos share: sending commands, and hearing what happens on a call.

mod api;
mod call;
mod event;
mod server;

pub use api::{group, place_call, setting, teammate};
pub use call::Call;
pub use event::{Contact, Direction, EndReason, Event, EventKind};
pub use server::serve;
