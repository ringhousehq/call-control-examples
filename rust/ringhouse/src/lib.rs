//! Everything the demos share: sending commands, and hearing what happens on a call.

mod api;
mod call;
mod event;
mod server;

pub use api::{
    Capacity, get_capacity, group, has_code, place_call, setting, teammate, was_refused,
};
pub use call::Call;
pub use event::{CommandEnded, Contact, Direction, EndReason, Event, EventKind};
pub use server::serve;
