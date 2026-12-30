// An AI takes food orders, says where an order is, and changes or cancels one the kitchen has not started.
import type { Call } from "../ringhouse/call.ts";
import { ApiError, group, serve, setting } from "../ringhouse/index.ts";
import type { Agent, EventNamed, Nullable } from "../ringhouse/types.ts";
import { checkLastOrder, describeMenu } from "./kitchen.ts";
import { describeTools, serveTools } from "./tools.ts";

const kitchen = await group(setting("TEAM_GROUP"));

const agent: Agent = {
  voice: { id: "amani" },
  knowledge: [{ type: "text", content: describeMenu() }],
  tools: [...describeTools(), { type: "transfer", name: "The kitchen", to: [kitchen] }],
};

const INSTRUCTIONS = [
  "You answer the phone for Sam's Bistro, a restaurant that delivers. Be brief and friendly.",
  "To take an order: ask what they want and how many, then whether we deliver it or they pick it up, then their name.",
  "Read the whole order and its total back to them, and place it only when they say yes.",
  "Always tell them their order number.",
  "Use the tools for anything about an order. Never make up an order number, a price or where an order is.",
  "Prices are in Ghana cedis. Say them the way people do, like thirty cedis.",
  "The tools find an order by the caller's phone number, so ask for an order number only when a tool asks for it.",
  "If a tool says it is too late, say so kindly and offer to pass them to the kitchen.",
].join(" ");

const WELCOME = "Welcome to Sam's Bistro, authentic Ghanaian cuisine. What would you like to order?";
const WELCOME_BACK = "Welcome back to Sam's Bistro. Is this about your order, or would you like a new one?";
const SORRY = "Sorry, nobody in the kitchen can talk right now. Please call again in a few minutes.";

async function takeOrders(call: Call) {
  await call.answer();
  const ai = await talkToAi(call);
  if (ai?.reason === "finished") return call.hangUp();

  // They asked for the kitchen, or there is no AI to talk to.
  const { reason } = await call.ring({ to: ai?.transferTo?.to ?? [kitchen], ringSeconds: 20 });
  if (reason === "answered") return;
  await call.say(SORRY);
  await call.hangUp();
}

/** How their talk with the AI ended, or null if the AI could not talk to them. */
async function talkToAi(call: Call): Promise<Nullable<EventNamed<"ai.ended">>> {
  // Someone who ordered from this phone before is asked about that order first.
  const lastOrder = checkLastOrder(call.from);
  const greeting = lastOrder ? WELCOME_BACK : WELCOME;
  const instructions = lastOrder ? `${INSTRUCTIONS} This caller already has an order: ${lastOrder}` : INSTRUCTIONS;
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

await serveTools();
await serve(takeOrders);
