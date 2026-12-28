// Every example app, in both languages, through everything that can happen on a call.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { App, LANGUAGES } from "./app.ts";
import { APPS, CASES, type Case } from "./cases.ts";
import type { PretendCall, Trouble } from "./pretend-ringhouse.ts";

/** Longer than any app takes to notice that a call is over. */
const SETTLE_MS = 400;

const TROUBLES: Record<string, Trouble> = {
  "nothing goes wrong": {},
  "every event comes twice": { twice: true },
  "old events come again": { stale: true },
  "commands are answered after they ended": { slowReplies: true },
  "events nobody knows come too": { unknownEvents: true },
  "all of it at once": { twice: true, stale: true, slowReplies: true, unknownEvents: true },
  "every request is lost once": { losesRequests: 1 },
  "every answer is lost once": { losesAnswers: 1 },
  "every answer is lost twice and events come twice": { losesAnswers: 2, twice: true },
};

/** What the first run in each language sent, to compare them. */
const sent = new Map<string, object[]>();

for (const language of LANGUAGES) {
  for (const name of APPS) {
    describe(`${language} ${name}`, { concurrency: true }, () => {
      let app: App;
      const cases = CASES.filter((it) => it.app === name);

      before(async () => {
        app = await App.start(language, name, cases[0].script);
      });
      after(() => app.stop());

      for (const it of cases) {
        for (const [what, trouble] of Object.entries(TROUBLES)) {
          test(`${it.name}, when ${what}`, async () => {
            const call = await play(app, it, trouble);
            assert.deepEqual(call.commands, it.commands);
            assert.deepEqual(call.refused, []);
          });
        }

        test(`${it.name}, and they hang up after any one event`, async () => {
          const whole = await play(app, it);
          const events = Array.from({ length: whole.heard }, (_, n) => n + 1);
          await Promise.all(events.map((event) => cutShort(app, it, event)));
        });

        test(`${it.name}, with the same requests in both languages`, async () => {
          const call = await play(app, it);
          const before = sent.get(`${name} ${it.name}`);
          sent.set(`${name} ${it.name}`, call.requests);
          if (before) assert.deepEqual(call.requests, before);
        });
      }

      test("100 calls at once do not mix", async () => {
        const calls = Array.from({ length: 100 }, (_, n) => cases[n % cases.length]);
        await Promise.all(
          calls.map(async (it) => assert.deepEqual((await play(app, it)).commands, it.commands)),
        );
      });
    });
  }
}

let nextStart = 0;

/** Starts calls 5 ms apart: a Mac refuses connections that all come in the same instant. */
async function nextTurn(): Promise<void> {
  nextStart = Math.max(nextStart + 5, Date.now());
  await sleep(nextStart - Date.now());
}

/** One call from start to end. */
async function play(app: App, it: Case, trouble: Trouble = {}): Promise<PretendCall> {
  await nextTurn();
  const call = app.ringhouse.call(it.script, trouble);
  await call.begin();
  // Losing every answer twice adds more than a second to each command.
  await Promise.race([call.over, sleep(20_000).then(() => fail(app, call, "did not end"))]);
  await sleep(SETTLE_MS);
  if (call.mistakes.length || !app.isRunning) fail(app, call, "went wrong");
  return call;
}

/** The app does what it always does, until the call is over, and nothing after it. */
async function cutShort(app: App, it: Case, event: number) {
  const { commands, refused } = await play(app, it, { hangUpAfterEvent: event });
  assert.deepEqual(commands, it.commands.slice(0, commands.length));
  // It may have been sending one command just as they hung up.
  assert.deepEqual(refused, it.commands.slice(commands.length, commands.length + refused.length));
  assert.ok(refused.length <= 1, `went on after the call: ${refused}`);
}

function fail(app: App, call: PretendCall, why: string): never {
  const lines = app.output.split("\n").filter((line) => line.startsWith(call.id.slice(0, 8)));
  assert.fail(
    `${why}. Mistakes: ${call.mistakes}. Commands: ${call.commands.join(", ")}\n${lines.join("\n")}\n${app.output.slice(-1500)}`,
  );
}
