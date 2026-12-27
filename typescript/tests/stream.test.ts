// A call's live sound, both ways. TypeScript only, until the Rust version has streams.
import assert from "node:assert/strict";
import { before, test } from "node:test";
import type { WebSocket } from "ws";
import type { Call } from "../ringhouse/call.ts";
import type { CallStream } from "../ringhouse/stream.ts";
import { PretendRinghouse } from "./pretend-ringhouse.ts";

const ringhouse = new PretendRinghouse();
const PORT = 4300 + (process.pid % 500);
/** What the next call runs. */
let onCall: (call: Call) => Promise<void>;

before(async () => {
  ringhouse.appUrl = `http://127.0.0.1:${PORT}`;
  Object.assign(process.env, {
    RINGHOUSE_API_URL: await ringhouse.start(),
    RINGHOUSE_API_KEY: "pretend",
    PUBLIC_URL: ringhouse.appUrl,
    PORT: String(PORT),
  });
  const { serve } = await import("../ringhouse/index.ts");
  await serve((call) => onCall(call));
});

/** Someone calls, and your code answers and opens a stream. */
async function streaming<Result>(onStream: (stream: CallStream) => Promise<void>, then: (call: Call) => Promise<Result>) {
  const call = ringhouse.call({ direction: "inbound" });
  let settle: (outcome: { ended?: string; error?: unknown }) => void;
  const outcome = new Promise<{ ended?: string; error?: unknown }>((resolve) => {
    settle = resolve;
  });
  onCall = async (live) => {
    await live.answer();
    try {
      const { reason } = await live.stream(onStream);
      settle({ ended: reason });
    } catch (error) {
      settle({ error });
      throw error;
    }
    await then(live);
  };
  await call.begin();
  return { call, outcome, socket: await call.streamOpen };
}

const say = (socket: WebSocket, bytes: number[]) =>
  socket.send(JSON.stringify({ event: "media", media: { payload: Buffer.from(bytes).toString("base64") } }));
const untilClosed = (stream: CallStream) =>
  new Promise<void>((done) => {
    stream.onClose = done;
  });
const hangUp = (call: Call) => call.hangUp();

test("sound goes both ways, byte for byte and in order", async () => {
  const heard: number[] = [];
  const { call, outcome, socket } = await streaming(async (stream) => {
    const enough = new Promise<void>((done) => {
      stream.onSound = (sound) => heard.push(...sound) === 300 && done();
    });
    for (let piece = 0; piece < 100; piece++) stream.play(Buffer.from([piece, 255 - piece]));
    assert.equal(await stream.played(), true);
    await enough;
  }, hangUp);
  for (let piece = 0; piece < 100; piece++) say(socket, [piece, 0, 255]);
  assert.deepEqual(await outcome, { ended: "finished" });
  await call.over;

  assert.deepEqual(heard, Array.from({ length: 100 }, (_, piece) => [piece, 0, 255]).flat());
  const played = call.streamed.filter((it) => it.event === "media").map((it) => it.media.payload);
  const expected = Array.from({ length: 100 }, (_, n) => Buffer.from([n, 255 - n]).toString("base64"));
  assert.deepEqual(played, expected);
  assert.deepEqual(call.mistakes, []);
});

test("keys are heard, and can cut the sound short", async () => {
  const { call, outcome, socket } = await streaming(async (stream) => {
    const key = await new Promise((done) => {
      stream.onKey = done;
    });
    assert.equal(key, "5");
    stream.clear();
  }, hangUp);
  socket.send(JSON.stringify({ event: "dtmf", dtmf: { digit: "5" } }));
  assert.deepEqual(await outcome, { ended: "finished" });
  assert.deepEqual(call.streamed.map((it) => it.event), ["clear", "stop"]);
  await call.over;
});

test("a hang-up ends the stream, and whoever waits for sound to be played", async () => {
  let played: boolean | undefined;
  const { call, outcome, socket } = await streaming(async (stream) => {
    await untilClosed(stream);
    stream.play(Buffer.from([1]));
    played = await stream.played();
  }, hangUp);
  assert.equal(socket.readyState, socket.OPEN);
  call.hangUp();
  assert.equal((await outcome).error?.constructor.name, "CallEnded");
  assert.equal(played, false);
  await call.over;
  assert.deepEqual(call.refused, []);
});

test("a lost connection ends the stream, and the call goes on", async () => {
  const { call, outcome, socket } = await streaming(untilClosed, hangUp);
  socket.terminate();
  assert.deepEqual(await outcome, { ended: "failed" });
  await call.over;
  assert.deepEqual(call.commands, ["answer", "stream", "hang_up"]);
});

test("a connection that never closes by itself is closed", async () => {
  const { call, outcome } = await streaming(untilClosed, hangUp);
  call.endStream("failed");
  assert.deepEqual(await outcome, { ended: "failed" });
  await call.over;
});

test("a mistake in `onStream` is thrown to your call", async () => {
  const { call, outcome } = await streaming(async () => {
    throw new Error("my own mistake");
  }, hangUp);
  assert.equal(String((await outcome).error), "Error: my own mistake");
  call.hangUp();
  await call.over;
});

test("a mistake in `onSound` ends only that stream", async () => {
  const { call, outcome, socket } = await streaming(async (stream) => {
    stream.onSound = () => {
      throw new Error("my own mistake");
    };
    await untilClosed(stream);
  }, hangUp);
  say(socket, [1]);
  assert.deepEqual(await outcome, { ended: "failed" });
  await call.over;
});

test("two streams on two calls do not mix", async () => {
  const heard: Record<string, number[]> = { a: [], b: [] };
  const listen = (name: string) => async (stream: CallStream) => {
    await new Promise<void>((done) => {
      stream.onSound = (sound) => {
        heard[name].push(...sound);
        done();
      };
    });
  };
  const a = await streaming(listen("a"), hangUp);
  const b = await streaming(listen("b"), hangUp);
  say(b.socket, [2]);
  say(a.socket, [1]);
  await Promise.all([a.outcome, b.outcome, a.call.over, b.call.over]);
  assert.deepEqual(heard, { a: [1], b: [2] });
});
