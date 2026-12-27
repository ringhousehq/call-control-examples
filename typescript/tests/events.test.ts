// Our types can hold every event that Ringhouse sends. `ringhouse-events.json` is a copy of its own examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("./", import.meta.url));

test("our types fit every event Ringhouse sends", () => {
  const events: unknown[] = JSON.parse(readFileSync(`${here}ringhouse-events.json`, "utf8"));
  assert.ok(events.length > 0);

  // Types are gone once a program runs, so the compiler has to compare them.
  const file = `${here}every-event.ts`;
  const lines = events.map((event) => `fits(${JSON.stringify(event)});`);
  const program = [
    'import type { CallEvent } from "../ringhouse/types.ts";',
    "function fits<Event extends CallEvent>(_: Event) {}",
    ...lines,
  ];
  writeFileSync(file, `${program.join("\n")}\n`);
  try {
    const checked = spawnSync("npx", ["tsc"], { cwd: `${here}..`, encoding: "utf8" });
    assert.equal(checked.status, 0, checked.stdout);
  } finally {
    rmSync(file);
  }
});
