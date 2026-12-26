// Connect a customer with their rider, bring in a supervisor if it takes long, then ask for a rating.
import type { Call } from "../ringhouse/call.ts";
import { placeCall, serve, setting } from "../ringhouse/index.ts";

const SUPERVISOR_AFTER_SECONDS = Number(process.env.SUPERVISOR_AFTER_SECONDS ?? 120);

async function deliver(call: Call) {
  await call.answered();
  await call.say("Hello, this is Acme. Your rider is nearby. We are connecting you now.");

  const rider = await add(call, setting("RIDER_NUMBER"));
  if (!rider) {
    await call.say("Your rider cannot talk right now. They will call you shortly.");
    await call.hangUp();
    return;
  }

  const riderLeft = await call.waitFor("participant.left", { seconds: SUPERVISOR_AFTER_SECONDS });
  if (!riderLeft) await handOver(call, rider);

  const { keys } = await call.gather({
    prompt: { text: "How was your delivery? Press a number from 1 to 5, where 5 is great." },
    validKeys: "12345",
    maxTries: 2,
  });
  console.log(`Rating: ${keys || "none"}`);
  await call.say("Thank you. Goodbye.");
  await call.hangUp();
}

/** Ring someone into the call. When they leave, the customer stays on with us. */
async function add(call: Call, number: string): Promise<string | undefined> {
  const { reason } = await call.ring({ to: [{ number }], whenTheyLeave: "continue" });
  if (reason !== "answered") return;
  return (await call.waitFor("participant.joined"))?.participantId;
}

/** Bring in the supervisor, and let the rider get back on the road. */
async function handOver(call: Call, rider: string) {
  const supervisor = await add(call, setting("SUPERVISOR_NUMBER"));
  if (supervisor) {
    const onTheCall = await call.participants();
    // The rider may have hung up by now.
    if (onTheCall.some((person) => person.participantId === rider)) await call.remove(rider);
    await call.waitFor("participant.left");
  }
  // Whoever is still talking to the customer.
  await call.waitFor("participant.left");
}

await serve(deliver);
await placeCall({ to: setting("CUSTOMER_NUMBER") });
