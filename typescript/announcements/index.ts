// Call a whole list of people with one message, and always leave a few lines free for people calling you.
import { setTimeout as sleep } from "node:timers/promises";
import type { Call } from "../ringhouse/call.ts";
import { ApiError, getCapacity, placeCall, serve, setting } from "../ringhouse/index.ts";
import type { PlaceCall } from "../ringhouse/types.ts";

const PEOPLE = setting("CUSTOMER_NUMBERS").split(",");
const MESSAGE = {
  text: "Hello, this is Acme. The ring road is closed today, so please plan another way. Goodbye.",
};
/** Lines we never use, so that people calling you still get through. */
const KEEP_FREE = 2;
const CHECK_EVERY_MS = Number(process.env.CHECK_EVERY_SECONDS ?? 2) * 1000;

async function announce(call: Call) {
  await call.answered();
  await call.say(MESSAGE.text);
  await call.hangUp();
}

/** Place this call as soon as there is a line for it. */
async function placeWhenFree(call: PlaceCall): Promise<void> {
  while (true) {
    if ((await hasFreeLine()) && (await tryToPlace(call))) return;
    await sleep(CHECK_EVERY_MS);
  }
}

async function hasFreeLine(): Promise<boolean> {
  const { running, limit } = await getCapacity();
  // On a small plan we still use one line, or nobody would ever be called.
  return limit === null || running < Math.max(limit - KEEP_FREE, 1);
}

/** False if someone else took the last line since we looked. */
async function tryToPlace(call: PlaceCall): Promise<boolean> {
  try {
    await placeCall(call);
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.code === "call_limit_reached") return false;
    throw error;
  }
}

await serve(announce, (event) => {
  if (event.type === "call.ended") console.log(`${event.to}: ${event.reason}`);
});

for (const phone of PEOPLE) {
  // Made while the phone rings, so they hear it as soon as they pick up.
  await placeWhenFree({ to: phone.trim(), preloadAudio: [MESSAGE] });
}
console.log("Everyone has been called");
