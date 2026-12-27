// Sends a command, and waits for it only later. Meanwhile they may hang up.
import { setTimeout as sleep } from "node:timers/promises";
import { serve } from "../../ringhouse/index.ts";

await serve(async (call) => {
  await call.answer();
  const speaking = call.say("Please hold.");
  await sleep(200);
  await speaking;
  await call.hangUp();
});
