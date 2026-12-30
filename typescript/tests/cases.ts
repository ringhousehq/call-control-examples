// What can happen on a call, and what each example app should then do.
import type { AppName } from "./app.ts";
import type { Script } from "./pretend-ringhouse.ts";

export type Case = { name: string; app: AppName; script: Script; commands: string[] };

const RIDER = "+233200000003";
const SUPERVISOR = "+233200000004";

const outbound = (script: Omit<Script, "direction"> = {}): Script => ({
  direction: "outbound",
  ...script,
});
const inbound = (script: Omit<Script, "direction"> = {}): Script => ({
  direction: "inbound",
  ...script,
});

const HELLO = "say: Hello, this is Acme. Your rider is nearby. We are connecting you now.";
const RATING = [
  "gather: How was your delivery? Press a number from 1 to 5, where 5 is great.",
  "say: Thank you. Goodbye.",
  "hang_up",
];

const delivery: Case[] = [
  {
    name: "the supervisor takes over from the rider",
    script: outbound({ rings: [{}, { leavesAfterMs: 100 }], keys: ["5"] }),
    commands: [HELLO, `ring: ${RIDER}`, `ring: ${SUPERVISOR}`, `remove: ${RIDER}`, ...RATING],
  },
  {
    name: "the rider leaves early, so nobody rings the supervisor",
    script: outbound({ rings: [{ leavesAfterMs: 100 }], keys: ["4"] }),
    commands: [HELLO, `ring: ${RIDER}`, ...RATING],
  },
  {
    name: "the rider leaves while the supervisor is rung, and is not taken for the supervisor",
    script: outbound({ rings: [{ leavesDuringNextRing: true }, { leavesAfterMs: 100 }] }),
    commands: [HELLO, `ring: ${RIDER}`, `ring: ${SUPERVISOR}`, `remove: ${RIDER}`, ...RATING],
  },
  {
    name: "the rider hangs up just before we remove them",
    script: outbound({ rings: [{ goneWhenRemoved: true }, { leavesAfterMs: 100 }] }),
    commands: [HELLO, `ring: ${RIDER}`, `ring: ${SUPERVISOR}`, `remove: ${RIDER}`, ...RATING],
  },
  {
    name: "the supervisor does not answer, and the rider leaves meanwhile",
    script: outbound({ rings: [{ leavesDuringNextRing: true }, "no_answer"] }),
    commands: [HELLO, `ring: ${RIDER}`, `ring: ${SUPERVISOR}`, ...RATING],
  },
  {
    name: "the rider does not answer",
    script: outbound({ rings: ["no_answer"] }),
    commands: [
      HELLO,
      `ring: ${RIDER}`,
      "say: Your rider cannot talk right now. They will call you shortly.",
      "hang_up",
    ],
  },
].map((it) => ({ app: "delivery-dispatch", ...it }));

const MENU = "gather: To talk to someone, press 1. For our opening hours, press 2.";
const STILL_TRYING = "say: Still trying to reach someone for you.";

const support: Case[] = [
  {
    name: "the person on duty answers",
    script: inbound({ keys: ["1"], rings: [{ leavesAfterMs: 100 }] }),
    commands: ["preload", "answer", "say: Welcome to Acme.", MENU, "ring: ama"],
  },
  {
    name: "someone we know hears their name and the opening hours, then the team answers",
    script: inbound({
      contact: { firstName: "Kofi", lastName: "Mensah" },
      keys: ["2", "1"],
      rings: ["declined", { leavesAfterMs: 100 }],
    }),
    commands: [
      "preload", "answer",
      "say: Hello Kofi.",
      MENU,
      "say: We are open from 8 to 5, Monday to Friday.",
      MENU,
      "ring: ama",
      STILL_TRYING,
      "ring: support",
    ],
  },
  {
    name: "nobody is free, so they leave a number",
    script: inbound({ keys: ["1", "0201234567"], rings: ["nobody_available", "no_answer"] }),
    commands: [
      "preload", "answer",
      "say: Welcome to Acme.",
      MENU,
      "ring: ama",
      STILL_TRYING,
      "ring: support",
      "gather: Sorry, everyone is busy. Enter the number we should call you back on, then press hash.",
      "say: Thank you. We will call you back today.",
      "hang_up",
    ],
  },
  {
    name: "they press nothing",
    script: inbound(),
    commands: ["preload", "answer", "say: Welcome to Acme.", MENU, "say: Goodbye.", "hang_up"],
  },
].map((it) => ({ app: "support-line", ...it }));

const WELCOME = "say: Welcome to Acme. One moment please.";
const FIRST_AI = "ai: Hello, how can I help you today?";
const SECOND_AI = "ai: Sorry, nobody is free right now. Can I take a message?";
const team = { name: "The team", to: [{ memberGroupId: "support" }] };

const assistant: Case[] = [
  {
    name: "the AI answers everything",
    script: inbound({ ais: ["finished"] }),
    commands: ["answer", WELCOME, FIRST_AI, "hang_up"],
  },
  {
    name: "they ask for a person, who answers",
    script: inbound({ ais: [{ transferTo: team }], rings: [{ leavesAfterMs: 100 }] }),
    commands: ["answer", WELCOME, FIRST_AI, "ring: support"],
  },
  {
    name: "they ask for anyone, nobody answers, and the AI takes a message",
    script: inbound({ ais: [{ transferTo: null }, "finished"], rings: ["no_answer"] }),
    commands: ["answer", WELCOME, FIRST_AI, "ring: support", SECOND_AI, "hang_up"],
  },
  {
    name: "the AI cannot be reached, and nobody answers",
    script: inbound({ ais: ["failed"], rings: ["no_answer"] }),
    commands: [
      "answer",
      WELCOME,
      FIRST_AI,
      "ring: support",
      "say: Sorry, nobody can take your call right now. Please try again later.",
      "hang_up",
    ],
  },
  {
    name: "the AI is refused, and nobody answers",
    script: inbound({ ais: ["refused"], rings: ["no_answer"] }),
    commands: [
      "answer",
      WELCOME,
      FIRST_AI,
      "ring: support",
      "say: Sorry, nobody can take your call right now. Please try again later.",
      "hang_up",
    ],
  },
  {
    name: "the AI is refused, and a person answers",
    script: inbound({ ais: ["refused"], rings: [{ leavesAfterMs: 100 }] }),
    commands: ["answer", WELCOME, FIRST_AI, "ring: support"],
  },
  {
    name: "they ask for a person again instead of leaving a message",
    script: inbound({
      ais: [{ transferTo: team }, { transferTo: team }],
      rings: ["no_answer"],
    }),
    commands: [
      "answer",
      WELCOME,
      FIRST_AI,
      "ring: support",
      SECOND_AI,
      "say: Sorry, nobody can take your call right now. Please try again later.",
      "hang_up",
    ],
  },
  {
    name: "the AI is gone when it should take a message",
    script: inbound({ ais: [{ transferTo: null }, "refused"], rings: ["no_answer"] }),
    commands: [
      "answer",
      WELCOME,
      FIRST_AI,
      "ring: support",
      SECOND_AI,
      "say: Sorry, nobody can take your call right now. Please try again later.",
      "hang_up",
    ],
  },
].map((it) => ({ app: "ai-assistant", ...it }));

const KITCHEN_AI = "ai: Welcome to Sam's Bistro, authentic Ghanaian cuisine. What would you like to order?";
const KITCHEN_SORRY =
  "say: Sorry, nobody in the kitchen can talk right now. Please call again in a few minutes.";
const kitchen = { name: "The kitchen", to: [{ memberGroupId: "support" }] };

const food: Case[] = [
  {
    name: "the AI takes their order",
    script: inbound({ ais: ["finished"] }),
    commands: ["answer", KITCHEN_AI, "hang_up"],
  },
  {
    name: "it is too late to change, so they ask for the kitchen, who answer",
    script: inbound({ ais: [{ transferTo: kitchen }], rings: [{ leavesAfterMs: 100 }] }),
    commands: ["answer", KITCHEN_AI, "ring: support"],
  },
  {
    name: "they ask for the kitchen, and nobody answers",
    script: inbound({ ais: [{ transferTo: kitchen }], rings: ["no_answer"] }),
    commands: ["answer", KITCHEN_AI, "ring: support", KITCHEN_SORRY, "hang_up"],
  },
  {
    name: "the AI is refused, and the kitchen answers",
    script: inbound({ ais: ["refused"], rings: [{ leavesAfterMs: 100 }] }),
    commands: ["answer", KITCHEN_AI, "ring: support"],
  },
  {
    name: "the AI cannot be reached, and nobody answers",
    script: inbound({ ais: ["failed"], rings: ["no_answer"] }),
    commands: ["answer", KITCHEN_AI, "ring: support", KITCHEN_SORRY, "hang_up"],
  },
].map((it) => ({ app: "food-orders", ...it }));

const QUESTION =
  "gather: Hello Kofi, this is Acme. Your appointment is tomorrow at 10 in the morning. Press 1 to confirm it, or 2 to talk to someone.";
const metadata = { name: "Kofi", time: "tomorrow at 10 in the morning" };

const reminders: Case[] = [
  {
    name: "they confirm",
    script: outbound({ metadata, keys: ["1"] }),
    commands: [QUESTION, "say: Thank you, you are confirmed. Goodbye.", "hang_up"],
  },
  {
    name: "they talk to someone",
    script: outbound({ metadata, keys: ["2"], rings: [{ leavesAfterMs: 100 }] }),
    commands: [QUESTION, "ring: support"],
  },
  {
    name: "they want someone, but nobody is free",
    script: outbound({ metadata, keys: ["2"], rings: ["nobody_available"] }),
    commands: [
      QUESTION,
      "ring: support",
      "say: Sorry, nobody is free. We will call you back. Goodbye.",
      "hang_up",
    ],
  },
  {
    name: "they press nothing",
    script: outbound({ metadata }),
    commands: [
      QUESTION,
      "say: We did not hear from you, so we will call again later. Goodbye.",
      "hang_up",
    ],
  },
].map((it) => ({ app: "outbound-reminders", ...it }));

const announcements: Case[] = [
  {
    app: "announcements",
    name: "they hear the message",
    script: outbound(),
    commands: [
      "say: Hello, this is Acme. The ring road is closed today, so please plan another way. Goodbye.",
      "hang_up",
    ],
  },
];

export const CASES: Case[] = [
  ...delivery,
  ...support,
  ...assistant,
  ...food,
  ...reminders,
  ...announcements,
];
export const APPS: AppName[] = [...new Set(CASES.map((it) => it.app))];
