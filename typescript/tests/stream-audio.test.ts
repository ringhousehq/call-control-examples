// The `stream-audio` app, in both languages.
import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";
import { fromWav } from "../stream-audio/wav.ts";
import { App, LANGUAGES } from "./app.ts";
import type { PretendCall } from "./pretend-ringhouse.ts";

const FOLDERS = { TypeScript: "../stream-audio/", Rust: "../../rust/stream-audio/" };
const COMMANDS = ["answer", "stream", "say: Thank you for listening. Goodbye.", "hang_up"];

for (const language of LANGUAGES) {
  describe(language, { concurrency: true }, () => {
    const folder = new URL(FOLDERS[language], import.meta.url);
    let app: App;
    let sound: Buffer;
    before(async () => {
      app = await App.start(language, "stream-audio");
      sound = fromWav(await readFile(new URL("sound.wav", folder)));
    });
    after(() => app.stop());

    async function answered() {
      const call = app.ringhouse.call({ direction: "inbound" });
      await call.begin();
      return { call, socket: await call.streamOpen };
    }

    /** What they said, from the file the app saved. */
    async function readSaved(call: PretendCall): Promise<number[]> {
      const file = new URL(`caller-${call.id}.wav`, folder);
      const saved = fromWav(await readFile(file));
      await rm(file);
      return [...saved];
    }

    const played = (call: PretendCall) => {
      const pieces = call.streamed.filter((it) => it.event === "media");
      return Buffer.concat(pieces.map((it) => Buffer.from(it.media.payload, "base64")));
    };
    const events = (call: PretendCall) =>
      call.streamed.map((it) => it.event).filter((event) => event !== "media");

    test("plays the whole sound at the speed of speech, and saves what they say", async () => {
      const { call, socket } = await answered();
      const startedAt = Date.now();
      for (const byte of [1, 2, 3]) say(socket, [byte]);
      await call.over;
      const seconds = (Date.now() - startedAt) / 1000;
      const length = sound.length / 8000;
      assert.ok(Math.abs(seconds - length) < 1.5, `${length} s of sound took ${seconds} s`);
      assert.ok(played(call).equals(sound));
      assert.deepEqual(events(call), ["mark", "stop"]);
      assert.deepEqual(call.commands, COMMANDS);
      assert.deepEqual(call.mistakes, []);
      assert.deepEqual(await readSaved(call), [1, 2, 3]);
    });

    test("stops at a key, and the call goes on", async () => {
      const { call, socket } = await answered();
      say(socket, [9]);
      await sleep(500);
      socket.send(JSON.stringify({ event: "dtmf", dtmf: { digit: "5" } }));
      await call.over;
      const part = played(call);
      assert.ok(part.length > 0 && part.length < 16_000, `played ${part.length} bytes`);
      assert.ok(part.equals(sound.subarray(0, part.length)));
      assert.deepEqual(events(call), ["clear", "stop"]);
      assert.deepEqual(call.commands, COMMANDS);
      assert.deepEqual(await readSaved(call), [9]);
    });

    test("saves what they said when they hang up", async () => {
      const { call, socket } = await answered();
      say(socket, [4, 5]);
      await sleep(300);
      call.hangUp();
      await call.over;
      await sleep(300);
      assert.deepEqual(call.commands, ["answer", "stream"]);
      assert.deepEqual(call.refused, []);
      assert.deepEqual(await readSaved(call), [4, 5]);
    });

    test("goes on with the call when the stream is lost", async () => {
      const { call, socket } = await answered();
      socket.terminate();
      await call.over;
      assert.deepEqual(call.commands, COMMANDS);
      assert.deepEqual(await readSaved(call), []);
    });

    test("closes a connection that stays open after the stream has ended", async () => {
      const { call, socket } = await answered();
      const closed = new Promise((resolve) => socket.on("close", resolve));
      call.endStream("failed");
      await closed;
      await call.over;
      assert.deepEqual(call.commands, COMMANDS);
      assert.deepEqual(call.mistakes, []);
      await readSaved(call);
    });

    test("goes on with the call when the stream never opens", async () => {
      const call = app.ringhouse.call({ direction: "inbound", stream: "never_opens" });
      await call.begin();
      await call.over;
      assert.deepEqual(call.commands, COMMANDS);
    });

    test("says why when streams are not turned on, and takes the next call", async () => {
      const call = app.ringhouse.call({ direction: "inbound", stream: "refused" });
      await call.begin();
      await sleep(500);
      const lines = app.output.split("\n").filter((line) => line.includes("forbidden"));
      assert.ok(lines.length > 0, app.output);
      assert.deepEqual(call.commands, ["answer", "stream"]);
      call.hangUp();
      await call.over;
      const next = await answered();
      next.call.hangUp();
      await next.call.over;
      await sleep(300);
      await readSaved(next.call);
    });

    test("20 calls at once do not mix", async () => {
      const calls = await Promise.all(Array.from({ length: 20 }, answered));
      calls.forEach(({ socket }, n) => say(socket, [n]));
      await sleep(400);
      for (const { call } of calls) call.hangUp();
      await Promise.all(calls.map(({ call }) => call.over));
      await sleep(300);
      const saved = await Promise.all(calls.map(({ call }) => readSaved(call)));
      assert.deepEqual(saved, calls.map((_, n) => [n]));
    });

    test("refuses a stream that Ringhouse did not sign", async () => {
      const { call, socket } = await answered();
      const url = socket.url;
      for (const headers of [{}, app.ringhouse.sign("something else")]) {
        const stranger = new WebSocket(url, { headers });
        const opened = await new Promise((resolve) => {
          stranger.on("open", () => resolve(true));
          stranger.on("error", () => resolve(false));
        });
        assert.equal(opened, false);
      }
      call.hangUp();
      await call.over;
      await sleep(300);
      await readSaved(call);
      assert.ok(app.isRunning, app.output);
    });
  });
}

function say(socket: WebSocket, bytes: number[]) {
  const payload = Buffer.from(bytes).toString("base64");
  socket.send(JSON.stringify({ event: "media", media: { payload } }));
}
