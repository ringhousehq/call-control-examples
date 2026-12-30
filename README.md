# Call Control examples

Control live phone calls from your own server with [Ringhouse](https://ringhouse.ai), in TypeScript or Rust.

```ts
await call.answer();
const { keys } = await call.gather({ prompt: { text: "Press 1 to talk to someone." } });
if (keys === "1") await call.ring({ to: [team] });
```

## Examples

| App | What it does |
|---|---|
| `support-line` | Answers callers with a menu, and finds someone to help |
| `ai-assistant` | An AI talks to callers, and passes them to a person when asked |
| `outbound-reminders` | Calls customers to confirm an appointment |
| `announcements` | Calls a list of people with one message |
| `delivery-dispatch` | Connects a customer with their rider, then asks for a rating |
| `food-orders` | An AI takes food orders, says where an order is, and changes or cancels one |
| `stream-audio` | Sends and hears a call's live sound |

## Run one

You need a Ringhouse number, and Call Control turned on for your workspace.

1. Copy `.env.example` to `.env` and fill it in.
2. Give your computer a public address, and put it in `.env` as `PUBLIC_URL`:

   ```sh
   cloudflared tunnel --url http://localhost:3000
   ```

3. Start an app:

   ```sh
   # TypeScript, with Node.js 22.18 or newer
   cd typescript && npm install && npm run support-line

   # or Rust
   cd rust && cargo run -p support-line
   ```

4. To take incoming calls, add a **Call Control** step with that address to your number's call flow, and publish.

`food-orders` needs a second public address, for the AI's tools: see `TOOLS_URL` in `.env.example`.

`outbound-reminders`, `announcements` and `delivery-dispatch` ring the phones in your `.env` as soon as they start. Calls are billed as usual.

## Build your own

Copy the `ringhouse` folder: it sends commands, waits for events and checks their signatures. Live calls are kept in memory, so save anything you need after a restart.

**With an AI coding agent,** open this folder in it and say what your calls should do. It can set up your number too.

- [`AGENTS.md`](AGENTS.md): how Call Control works, every event, and common mistakes
- [`openapi.yaml`](openapi.yaml): every request, with its fields and limits

## Test

```sh
cd typescript && npm test   # needs Rust too; rings no phones
```
