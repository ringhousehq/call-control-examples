// An AI, described here in full, talks to callers and passes them to a person when they ask for one.
import type { Call } from "../ringhouse/call.ts";
import { group, serve, setting } from "../ringhouse/index.ts";
import type { Agent } from "../ringhouse/types.ts";

const team = await group(setting("TEAM_GROUP"));

const agent: Agent = {
  voice: { id: "baraka" },
  knowledge: [
    { type: "text", content: "We are open 8 to 5, Monday to Friday. Delivery in Accra costs GH¢30." },
  ],
  tools: [{ type: "transfer", name: "The team", to: [team] }],
};

async function assist(call: Call) {
  await call.answer();
  // The AI takes a few seconds to join.
  await call.say("Welcome to Acme. One moment please.");

  let greeting = "Hello, how can I help you today?";
  while (true) {
    const ai = await call.ai({
      greeting,
      instructions: "You answer the phone for Acme. Be brief and friendly.",
      agent,
    });
    if (ai.reason === "finished") break;

    // They asked for a person, or the AI could not be reached.
    const { reason } = await call.ring({ to: ai.transferTo?.to ?? [team], ringSeconds: 20 });
    if (reason === "answered") return;

    if (ai.reason === "failed") {
      await call.say("Sorry, nobody can take your call right now. Please try again later.");
      break;
    }
    greeting = "Sorry, nobody is free right now. Can I take a message?";
  }
  await call.hangUp();
}

await serve(assist);
