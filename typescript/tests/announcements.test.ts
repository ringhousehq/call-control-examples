// Calling a long list with only a few lines.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { App, LANGUAGES, type Language } from "./app.ts";

const PHONES = Array.from({ length: 12 }, (_, n) => `+2332000000${10 + n}`);

/** Everyone is called exactly once. Returns the most calls that were up at once. */
async function callEveryone(
  language: Language,
  lines: { limit?: number; linesTakenFirst?: number },
): Promise<number> {
  const env = { CUSTOMER_NUMBERS: PHONES.join(",") };
  const app = await App.start(language, "announcements", { direction: "outbound" }, {}, { ...lines, env });
  while (!app.output.includes("Everyone has been called")) await sleep(20);
  await Promise.all(app.ringhouse.placed.map(({ call }) => call.over));
  await app.stop();
  assert.deepEqual(app.ringhouse.placed.map(({ body }) => body.to), PHONES);
  return app.ringhouse.busiest;
}

for (const language of LANGUAGES) {
  test(`${language} leaves two lines free`, { timeout: 20_000 }, async () => {
    const busiest = await callEveryone(language, { limit: 5 });
    assert.ok(busiest > 1 && busiest <= 3, `${busiest} at once`);
  });

  test(`${language} uses the only line of a small plan`, { timeout: 20_000 }, async () => {
    assert.equal(await callEveryone(language, { limit: 1 }), 1);
  });

  test(`${language} waits when someone else takes the last line`, { timeout: 20_000 }, async () => {
    await callEveryone(language, { limit: 5, linesTakenFirst: 3 });
  });

  test(`${language} does not wait without a limit`, { timeout: 20_000 }, async () => {
    await callEveryone(language, {});
  });
}
