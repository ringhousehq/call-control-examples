// Your server against the outside world: strangers, dropped connections, and restarts in the middle of a call.
import assert from "node:assert/strict";
import { connect } from "node:net";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { App, LANGUAGES } from "./app.ts";
import { CASES } from "./cases.ts";

const CASE = CASES.find((it) => it.app === "support-line" && it.name === "they press nothing");
assert.ok(CASE);
const { script, commands } = CASE;

for (const language of LANGUAGES) {
  describe(language, () => {
    let app: App;
    before(async () => {
      app = await App.start(language, "support-line");
    });
    after(() => app.stop());

    const post = (body: string, headers: Record<string, string>) =>
      fetch(app.ringhouse.appUrl, { method: "POST", body, headers });

    /** It still does its job for the next caller. */
    async function takesACall() {
      const call = app.ringhouse.call(script);
      await call.begin();
      await call.over;
      await sleep(200);
      assert.deepEqual(call.commands, commands);
      assert.deepEqual(call.mistakes, []);
    }

    test("refuses what Ringhouse did not sign", async () => {
      const event = '{"type":"call.incoming","callId":"not-from-ringhouse"}';
      const { ringhouse } = app;
      const old = { ...ringhouse.sign(event), "webhook-timestamp": "1700000000" };
      const signatures = [{}, { "webhook-signature": "v1,AAAA" }, ringhouse.sign("{}"), old];
      for (const headers of signatures) {
        const { status } = await post(event, headers as Record<string, string>);
        assert.ok(status === 401 || status === 400, `answered ${status}`);
      }
      assert.ok(!app.output.includes("not-from"));
      await takesACall();
    });

    test("goes on after someone drops halfway through a request", async () => {
      const socket = connect(Number(new URL(app.ringhouse.appUrl).port), "127.0.0.1");
      socket.write("POST / HTTP/1.1\r\nhost: x\r\ncontent-length: 100\r\n\r\nhalf");
      await sleep(100);
      socket.destroy();
      await sleep(100);
      assert.ok(app.isRunning, app.output);
      await takesACall();
    });

    test("does not start again for what comes after a call", async () => {
      const call = app.ringhouse.call(script);
      await call.begin();
      await call.over;
      await sleep(200);
      const before = call.commands.length + call.refused.length;
      for (const type of ["call.cost", "call.answered", "call.something_new"]) {
        const event = { type, callId: call.id, direction: "inbound", from: "+1", to: "+2" };
        await app.ringhouse.deliver({ ...event, sequence: 1, currency: "USD", total: "1" });
      }
      await sleep(200);
      assert.equal(call.commands.length + call.refused.length, before);
    });

    test("gives up on a call after three tries, and still takes the next one", async () => {
      app.output = "";
      const call = app.ringhouse.call(script, { losesRequests: 3 });
      await call.begin();
      await sleep(2_000);
      assert.deepEqual(call.commands, []);
      assert.ok(app.output.includes(call.id.slice(0, 8)), "it says which call");
      assert.ok(app.isRunning, app.output);
      await takesACall();
    });

    test("takes over a call that was going on before it started", async () => {
      const call = app.ringhouse.call(script, { slowReplies: true });
      await app.kill();
      app.output = "";
      // Ringhouse tries again while the server is away.
      const begun = call.begin();
      await sleep(300);
      await app.run();
      await begun;
      await call.over;
      await sleep(200);
      assert.deepEqual(call.commands, commands);
    });
  });

  test(`${language} places its calls with everything Ringhouse needs`, async () => {
    const it = CASES.find((it) => it.app === "outbound-reminders");
    assert.ok(it);
    const app = await App.start(language, "outbound-reminders", it.script);
    await sleep(200);
    const [{ body, call }] = app.ringhouse.placed;
    await call.over;
    await app.stop();
    assert.deepEqual(call.commands, it.commands);
    assert.deepEqual(body, {
      from: "+233300000002",
      to: "+233200000001",
      controlUrl: app.ringhouse.appUrl,
      record: true,
      metadata: { name: "Kofi", time: "tomorrow at 10 in the morning" },
      preloadAudio: [{ text: it.commands[0].replace("gather: ", "") }],
      fallback: { text: "Sorry, something went wrong. We will call you again." },
    });
  });
}

for (const language of LANGUAGES) {
  test(`${language} places a call once, even when the answer is lost`, async () => {
    const it = CASES.find((it) => it.app === "outbound-reminders");
    assert.ok(it);
    const app = await App.start(language, "outbound-reminders", it.script, { losesAnswers: 1 });
    await sleep(600);
    await app.ringhouse.placed[0].call.over;
    await app.stop();
    assert.equal(app.ringhouse.placed.length, 1);
    assert.deepEqual(app.ringhouse.placed[0].call.commands, it.commands);
  });
}

test("TypeScript goes on when a call ends before you wait for its command", async () => {
  const app = await App.start("TypeScript", "tests/unawaited");
  const cut = app.ringhouse.call({ direction: "inbound" }, { hangUpAfterEvent: 2 });
  await cut.begin();
  await cut.over;
  await sleep(400);
  assert.ok(app.isRunning, app.output);

  const next = app.ringhouse.call({ direction: "inbound" });
  await next.begin();
  await next.over;
  await app.stop();
  assert.deepEqual(next.commands, ["answer", "say: Please hold.", "hang_up"]);
});

test("TypeScript forgets a call once it is over", async () => {
  const app = await App.start("TypeScript", "support-line");
  const play = async (calls: number) => {
    const all: Promise<void>[] = [];
    for (let n = 0; n < calls; n++) {
      const call = app.ringhouse.call(script);
      void call.begin();
      all.push(call.over);
      await sleep(3);
    }
    await Promise.all(all);
    await sleep(300);
  };
  await play(200);
  const before = await app.readMemory();
  await play(1000);
  const kept = (await app.readMemory()) - before;
  await app.stop();
  // One whole call is about 8 KB, and only its id may stay.
  assert.ok(kept < 2, `1000 calls left ${kept.toFixed(1)} MB behind`);
});
