# Call Control examples

Control live phone calls from your own server with [Ringhouse](https://ringhouse.app). Your server hears what happens on a call, and sends back what to do next: speak, ask for a key press, ring your team, or bring in an AI.

There are six small apps, written in **TypeScript** and in **Rust** (`stream-audio` is only in TypeScript for now):

| App | What it does | What it shows |
|---|---|---|
| `outbound-reminders` | Calls customers about an appointment. They press 1 to confirm, or 2 to talk to someone | Placing calls, key presses, ringing a group, recording, cost, a backup server |
| `announcements` | Calls a list of people with one message | Staying within your plan's calls at once, waiting for a free line, keeping lines free for people calling in |
| `support-line` | Answers customers, greets them by name, and finds someone to help | Incoming calls, menus, waiting messages, trying one person and then a group |
| `ai-assistant` | An AI talks to callers, and passes them to a person when asked | An AI described in code, with its voice, knowledge and tools; handing over; what to do when nobody is free |
| `delivery-dispatch` | Connects a customer with their rider, brings in a supervisor, then asks for a rating | Outside phones, several people on one call, removing someone, keeping the customer on |
| `stream-audio` | Streams a sound file to the caller, piece by piece, and saves what they say | Sending and hearing a call's live sound, key presses during it, stopping it early |

## Building with an AI coding agent

Open this folder in your agent and tell it what your calls should do. `AGENTS.md` teaches it how Call Control works and what to watch out for, and `openapi.yaml` lists every request with its fields and limits. Most agents read `AGENTS.md` by themselves; if yours does not, ask it to.

With your API key in `.env`, it can also set up your number and undo it again. It should ask you before it changes what callers hear.

## Before you start

You need a Ringhouse workspace with Call Control turned on, and a phone number in it.

1. Copy `.env.example` to `.env` and fill it in.
2. Ringhouse has to reach your computer. A tunnel gives it a public address, for example:

   ```sh
   cloudflared tunnel --url http://localhost:3000
   ```

   Put the `https://` address it prints in `.env` as `PUBLIC_URL`.
3. For `support-line`, `ai-assistant` and `stream-audio`, open your number's call flow in Ringhouse, add a **Call Control** step, give it the same address, and publish.

`outbound-reminders`, `announcements` and `delivery-dispatch` call the phones in your `.env` as soon as they start. Calls are billed as usual.

## Run one

TypeScript, with Node.js 22.18 or newer:

```sh
cd typescript
npm install
npm run outbound-reminders
```

Rust:

```sh
cd rust
cargo run -p outbound-reminders
```

## Live sound

`stream-audio` sends a file so that you can try it, but the sound can come from anywhere: a radio show, a microphone, or speech your own software makes. For a finished recording, `call.play` is simpler.

Sound goes both ways in the format phones use: G.711 μ-law, 8,000 bytes a second. To hear a file of your own, convert it first:

```sh
ffmpeg -i song.mp3 -ar 8000 -ac 1 -c:a pcm_mulaw typescript/stream-audio/sound.wav
```

What the caller said is saved next to it, as `caller-<call id>.wav`. Tell people before you record them.

## How it works

Each app reads from top to bottom, like the call itself:

```ts
await call.answer();
const { keys } = await call.gather({ prompt: { text: "Press 1 to talk to someone." } });
if (keys === "1") await call.ring({ to: [team] });
```

The `ringhouse` folder makes that work. It is short, and yours to copy:

- It sends each command, then waits for the event that says the command is over.
- It checks that every event really came from Ringhouse, with the [Standard Webhooks](https://www.standardwebhooks.com) library.
- It waits for one exact event: this command ending, or this person leaving. Events that come early are kept until you ask.
- If the connection drops, it sends the command again. Each command has an `Idempotency-Key`, so Ringhouse does it once and nobody hears the same words twice.
- It ignores an event it has already heard, since Ringhouse sends one again if your server was slow to answer.

## Calls at once

Your plan sets how many calls you can be on at the same time. Calls in both directions count, from the moment they ring.

- `getCapacity()` tells you how many are `running`, and your `limit`.
- If you place one too many, nobody is rung and you get the error `call_limit_reached`. Try again when a call ends.
- While you are at the limit, people who call you hear a busy tone. So leave some lines free, as `announcements` does.

## Before you use this for real

- **Live calls are kept in memory.** If you restart the server, it forgets the calls it was on. Save what you need in a database, or put it in `metadata`, which comes back with every event.
- **Send a command within 30 seconds** of the last one ending, or Ringhouse decides your server is gone.
- **A backup server starts the call's flow again,** because it has not heard the earlier events.

## Test it

With Node.js and Rust installed:

```sh
cd typescript
npm test                    # every app, in each language it has, through everything that can happen on a call
npm run test:load -- 150 30 # 150 new calls a second for 30 seconds, with the CPU and memory they take
```

No phone rings and nothing is billed: `tests/pretend-ringhouse.ts` takes the place of Ringhouse. To add a case, add it to `tests/cases.ts`. It then also runs with repeated, late and unknown events, with lost requests and answers, and with a hang-up after every single event.
