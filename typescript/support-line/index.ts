// Answer customers who call in: greet them by name, offer a menu, and find someone to help.
import type { Call } from "../ringhouse/call.ts";
import { group, serve, setting, teammate } from "../ringhouse/index.ts";

const onDuty = await teammate(setting("TEAMMATE_EMAIL"));
const team = await group(setting("TEAM_GROUP"));

const menu = { text: "To talk to someone, press 1. For our opening hours, press 2." };
const waitingAudio = { text: "Thank you for waiting. We are finding someone for you." };

async function support(call: Call) {
  const greeting = call.contact ? `Hello ${call.contact.firstName}.` : "Welcome to Acme.";
  // Made while it still rings, so nobody waits for our voice.
  await call.preload([{ text: greeting }, menu, waitingAudio]);
  await call.answer();
  await call.say(greeting);

  while (true) {
    const { keys } = await call.gather({
      prompt: menu,
      invalidPrompt: { text: "Sorry, that is not a choice." },
      validKeys: "12",
      maxTries: 3,
    });
    if (keys === "1") return findSomeone(call);
    if (keys !== "2") break;
    await call.say("We are open from 8 to 5, Monday to Friday.");
  }
  await call.say("Goodbye.");
  await call.hangUp();
}

/** Try the person on duty, then the whole team, then offer to call back. */
async function findSomeone(call: Call) {
  const first = await call.ring({ to: [onDuty], ringSeconds: 15, waitingAudio });
  if (first.reason === "answered") return;

  await call.say("Still trying to reach someone for you.");
  const everyone = await call.ring({ to: [team], ringSeconds: 30, waitingAudio });
  if (everyone.reason === "answered") return;

  const { keys } = await call.gather({
    prompt: {
      text: "Sorry, everyone is busy. Enter the number we should call you back on, then press hash.",
    },
    maxKeys: 15,
    finishOnKey: "#",
    nextKeySeconds: 5,
  });
  console.log(`Call back ${keys || call.from}`);
  await call.say("Thank you. We will call you back today.");
  await call.hangUp();
}

await serve(support);
