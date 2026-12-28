// An AI, described here in full, talks to callers and passes them to a person when they ask for one.
import type { Call } from "../ringhouse/call.ts";
import { ApiError, group, serve, setting } from "../ringhouse/index.ts";
import type { Agent, EventNamed, Nullable } from "../ringhouse/types.ts";

const team = await group(setting("TEAM_GROUP"));

const agent: Agent = {
  voice: { id: "baraka" },
  knowledge: [
    { type: "text", content: "We are open 8 to 5, Monday to Friday. Delivery in Accra costs GH¢30." },
  ],
  tools: [{ type: "transfer", name: "The team", to: [team] }],
};

const SORRY = "Sorry, nobody can take your call right now. Please try again later.";

async function assist(call: Call) {
  await call.answer();
  // The AI takes a few seconds to join.
  await call.say("Welcome to Acme. One moment please.");

  const ai = await talkToAi(call, "Hello, how can I help you today?");
  if (ai?.reason === "finished") return call.hangUp();

  // They asked for a person, or there is no AI to talk to.
  const { reason } = await call.ring({ to: ai?.transferTo?.to ?? [team], ringSeconds: 20 });
  if (reason === "answered") return;

  const message =
    ai && (await talkToAi(call, "Sorry, nobody is free right now. Can I take a message?"));
  if (message?.reason !== "finished") await call.say(SORRY);
  await call.hangUp();
}

/** How their talk with the AI ended, or null if the AI could not talk to them. */
async function talkToAi(call: Call, greeting: string): Promise<Nullable<EventNamed<"ai.ended">>> {
  const instructions = "You answer the phone for Acme. Be brief and friendly.";
  try {
    const ai = await call.ai({ greeting, instructions, agent });
    return ai.reason === "failed" ? null : ai;
  } catch (error) {
    // Ringhouse refused to start it. They are still on the line, so carry on without it.
    if (!(error instanceof ApiError)) throw error;
    console.error(error.message);
    return null;
  }
}

await serve(assist);
