//! Streams a sound to the caller, and saves what they say. Any key stops it.

mod wav;

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Result;
use ringhouse::{BYTES_PER_MS, Call, Heard, Speaker, serve};
use tokio::fs;
use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::{Instant, sleep_until};
use wav::{from_wav, to_wav};

const FOLDER: &str = env!("CARGO_MANIFEST_DIR");
const PIECE: Duration = Duration::from_millis(100);
const PIECE_BYTES: usize = PIECE.as_millis() as usize * BYTES_PER_MS;
/// How early each piece is sent, so a slow network leaves no gap.
const AHEAD: Duration = Duration::from_millis(300);

#[tokio::main]
async fn main() -> Result<()> {
    // This could be any live sound: a radio show, or speech you make as you go.
    let file = fs::read(Path::new(FOLDER).join("sound.wav")).await?;
    let sound: Arc<[u8]> = from_wav(&file)?.into();
    let server = serve(move |call| on_call(call, sound.clone()), |_| {}).await?;
    server.await?;
    Ok(())
}

async fn on_call(mut call: Call, sound: Arc<[u8]>) -> Result<()> {
    let call_id = call.id.clone();
    call.answer().await?;
    call.stream(|speaker, heard| play_and_listen(speaker, heard, &sound, &call_id))
        .await?;
    call.say("Thank you for listening. Goodbye.").await?;
    call.hang_up().await
}

async fn play_and_listen(
    speaker: Speaker,
    mut heard: UnboundedReceiver<Heard>,
    sound: &[u8],
    call_id: &str,
) -> Result<()> {
    let mut caller = Vec::new();
    tokio::select! {
        _ = play(&speaker, sound) => {}
        // Ends when they press a key, or the stream is over.
        _ = listen(&mut heard, &mut caller) => speaker.clear(),
    }

    let file = Path::new(FOLDER).join(format!("caller-{call_id}.wav"));
    fs::write(&file, to_wav(&caller)).await?;
    println!("Saved what they said in {}", file.display());
    Ok(())
}

async fn play(speaker: &Speaker, sound: &[u8]) {
    let mut next_at = Instant::now();
    for piece in sound.chunks(PIECE_BYTES) {
        speaker.play(piece);
        next_at += PIECE;
        sleep_until(next_at - AHEAD).await;
    }
    // The last pieces are sent, but not heard yet.
    speaker.played().await;
}

/// Keep what they say, until they press a key.
async fn listen(heard: &mut UnboundedReceiver<Heard>, caller: &mut Vec<u8>) {
    while let Some(Heard::Sound(piece)) = heard.recv().await {
        caller.extend(piece);
    }
}
