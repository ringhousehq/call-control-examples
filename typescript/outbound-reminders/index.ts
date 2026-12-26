// Call customers about their appointments. They press 1 to confirm, or 2 to talk to someone.
import type { Call } from "../ringhouse/call.ts";
import { group, placeCall, serve, setting } from "../ringhouse/index.ts";
import type { CallEvent } from "../ringhouse/types.ts";

type Appointment = { name: string; time: string };

const APPOINTMENTS = [
  { name: "Kofi", time: "tomorrow at 10 in the morning", phone: setting("CUSTOMER_NUMBER") },
];

const team = await group(setting("TEAM_GROUP"));

const question = ({ name, time }: Appointment) => ({
  text: `Hello ${name}, this is Acme. Your appointment is ${time}. Press 1 to confirm it, or 2 to talk to someone.`,
});

async function remind(call: Call) {
  const appointment = call.metadata as Appointment;
  await call.answered();

  const { keys } = await call.gather({
    prompt: question(appointment),
    invalidPrompt: { text: "Sorry, that is not a choice." },
    validKeys: "12",
    maxTries: 3,
  });

  if (keys === "1") {
    console.log(`${appointment.name} confirmed`);
    await call.say("Thank you, you are confirmed. Goodbye.");
  } else if (keys === "2") {
    const { reason } = await call.ring({
      to: [team],
      waitingAudio: { text: "Please hold while we find someone for you." },
    });
    // They are talking now, and the call ends when our teammate hangs up.
    if (reason === "answered") return;
    await call.say("Sorry, nobody is free. We will call you back. Goodbye.");
  } else {
    await call.say("We did not hear from you, so we will call again later. Goodbye.");
  }
  await call.hangUp();
}

function logResults(event: CallEvent) {
  if (event.type === "call.ended") console.log(`${event.metadata?.name}: ${event.reason}`);
  if (event.type === "call.recording.completed") console.log(`Recording: ${event.url}`);
  if (event.type === "call.cost") console.log(`Cost: ${event.total} ${event.currency}`);
}

await serve(remind, logResults);

for (const { phone, ...appointment } of APPOINTMENTS) {
  await placeCall({
    to: phone,
    record: true,
    metadata: appointment,
    // Made while the phone rings, so they hear it as soon as they pick up.
    preloadAudio: [question(appointment)],
    // Takes over if this server stops answering.
    failoverUrl: process.env.BACKUP_URL || undefined,
    // Heard if no server answers at all.
    fallback: { text: "Sorry, something went wrong. We will call you again." },
  });
}
