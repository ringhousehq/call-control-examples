// Streams a sound to the caller, piece by piece, and saves what they say meanwhile. Pressing any key stops it.
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { Call } from "../ringhouse/call.ts";
import { serve } from "../ringhouse/index.ts";
import { BYTES_PER_MS, type SoundStream } from "../ringhouse/stream.ts";
import { fromWav, toWav } from "./wav.ts";

const PIECE_MS = 100;
/** How early each piece is sent, so that a slow moment on the network leaves no gap. */
const AHEAD_MS = 300;

// This could be any live sound: a radio show, a microphone, or speech you make as you go.
const sound = fromWav(await readFile(new URL("sound.wav", import.meta.url)));

async function onCall(call: Call) {
  await call.answer();
  await call.stream((caller) => playAndListen(caller, call.id));
  await call.say("Thank you for listening. Goodbye.");
  await call.hangUp();
}

async function playAndListen(caller: SoundStream, callId: string) {
  const heard: Buffer[] = [];
  caller.onSound = (piece) => heard.push(piece);

  let keyPressed = false;
  caller.onKey = () => {
    keyPressed = true;
    caller.clear();
  };

  const startedAt = Date.now();
  const pieceBytes = PIECE_MS * BYTES_PER_MS;
  for (let at = 0; caller.isOpen && !keyPressed && at < sound.length; at += pieceBytes) {
    caller.play(sound.subarray(at, at + pieceBytes));
    const nextAt = startedAt + (at + pieceBytes) / BYTES_PER_MS - AHEAD_MS;
    await sleep(Math.max(0, nextAt - Date.now()));
  }
  // The last pieces are sent, but not heard yet.
  if (!keyPressed) await caller.played();

  const file = new URL(`caller-${callId}.wav`, import.meta.url);
  await writeFile(file, toWav(Buffer.concat(heard)));
  console.log("Saved what they said in", file.pathname);
}

await serve(onCall);
