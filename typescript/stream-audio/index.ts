// Streams a sound to the caller, piece by piece, and saves what they say meanwhile. Pressing any key stops it.
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type { Call } from "../ringhouse/call.ts";
import { serve } from "../ringhouse/index.ts";
import type { SoundStream } from "../ringhouse/stream.ts";
import { fromWav, toWav } from "./wav.ts";

const BYTES_PER_MS = 8;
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
  caller.onSound = (piece) => heard.push(Buffer.from(piece, "base64"));

  let playing = true;
  caller.onClose = () => {
    playing = false;
  };
  caller.onKey = () => {
    playing = false;
    caller.clear();
  };

  const startedAt = Date.now();
  const pieceBytes = PIECE_MS * BYTES_PER_MS;
  for (let at = 0; playing && at < sound.length; at += pieceBytes) {
    caller.play(sound.toString("base64", at, at + pieceBytes));
    const nextAt = startedAt + (at + pieceBytes) / BYTES_PER_MS - AHEAD_MS;
    await sleep(Math.max(0, nextAt - Date.now()));
  }
  // The last pieces are sent, but not heard yet.
  if (playing) await caller.played();

  const file = new URL(`caller-${callId}.wav`, import.meta.url);
  await writeFile(file, toWav(Buffer.concat(heard)));
  console.log("Saved what they said in", file.pathname);
}

await serve(onCall);
