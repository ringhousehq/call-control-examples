# Guide for AI coding agents

This repo shows how a server controls live phone calls with Ringhouse. Read this before you write code that uses it.

## Where to look

| File | What it tells you |
|---|---|
| `openapi.yaml` | Every request you can send: its path, fields, limits, errors and the scope it needs. Search it, such as for `/ring:`. Never guess a field: unknown ones are refused |
| `typescript/tests/ringhouse-events.json` | A sample of every event you can receive. The fields are real, but the ids, `from` and `to` are made up |
| `typescript/ringhouse/`, `rust/ringhouse/` | A small library that does the hard parts. Copy it rather than write your own |
| The app folders, listed in `README.md` | Whole call flows to start from |

`openapi.yaml` does not describe the events. They are below.

## Set it up for someone

You can do most of this with their API key. Check first, and only do what is missing.

**Only a person can do these.** Tell them exactly where to click:

- Get Call Control turned on for the workspace, by asking Ringhouse. Live sound (`stream`) is asked for separately.
- Get a phone number in Ringhouse, if they have none.
- Create the key in **Settings > API**, and put it in `.env` as `RINGHOUSE_API_KEY`. Ask them to paste it there and not into the chat. Load `.env` in the command that uses it, and never print it.

| The key needs | For |
|---|---|
| `calls:read`, `calls:write` | Placing and controlling calls |
| `users:read`, `call_flows:read` | Finding teammates, groups and sounds to ring or play |
| `numbers:read`, `call_flows:write` | Setting up the number for them, as below |
| `receptionist:write` | Only for an AI's webhook tools |

**You can do the rest:**

1. `GET /v1/me` shows the workspace and the key's scopes. Check that it is the right workspace, and ask for any missing scope.
2. `GET /v1/call-control/signing-secret` tells you whether Call Control is on. If it says `forbidden`, the message says why. The answer is a secret, so do not print it: look at the status only.
3. `GET /v1/numbers` gives the number and its id. If there are several, ask which one.
4. `GET /v1/member-groups` and `GET /v1/users` show who can be rung. `POST /v1/member-groups` makes a group. Check that the group has people in it, or nobody will answer.
5. Fill in the rest of `.env`. Start a tunnel for `PUBLIC_URL`, as in `README.md`, or use their server's https address.
6. Change what the app says: the examples answer as "Acme", with made-up opening hours and prices. Some only log what a real business must act on, such as a number to call back.
7. Start the app **before** you connect the number, so no caller reaches a server that is not there. It listens on port 3000, or on `PORT`. Check that the public address reaches it: a POST with no signature must get `401`.
8. For incoming calls, connect the number. Outgoing calls do not need this step.

### Connect a number to your server

This changes what real callers hear, from the next call. Say which number and what will change, and **ask before you publish**.

1. `GET /v1/numbers/{number_id}/call-flow`, and save the answer in a file, so that you can put it back.
2. `PUT` the same path. It **replaces the whole flow**, so send every old step again, unchanged, and add yours:

```json
{
  "expectedVersion": 7,
  "firstStepId": "my-server",
  "steps": [
    {
      "id": "my-server",
      "config": {
        "node_type": "call_control",
        "control_url": "https://calls.example.com",
        "unreachable_node_id": "<the old firstStepId>"
      }
    },
    "<every old step, as you read it>"
  ]
}
```

- `expectedVersion` is the `version` you read. `conflict` means someone published since: read it again.
- With `unreachable_node_id`, callers get the old flow if your server is down. With `null`, the caller hears an apology and the call ends.
- If `firstStepId` was null, the flow was **off**, and calls ring as the number's own settings say. Your flow replaces that. So add a `ring` step as the backup, such as for their group, and ask who it should ring.
- If the flow already has a `call_control` step, change its `control_url` instead of adding another.
- These fields are in `snake_case`, unlike the rest of the API.

Then read the flow again to check it, and ask the person to call the number.

**To undo it,** `PUT` the steps and `firstStepId` you saved, with the current `version`. The version still goes up by one. Do this before you stop a tunnel for good. A tunnel's address often changes when it restarts, so then update `control_url` and `PUBLIC_URL`.

### If it does not work

| What you see | Look at |
|---|---|
| No event arrives | The tunnel is up, `control_url` is its current address, the app is running, and the flow was published |
| Your server answers `401` | The signature is checked on the raw body, with this workspace's secret |
| `unauthorized` | The key is wrong or was deleted |
| `forbidden` | A scope is missing, or Call Control is off. `stream` is turned on separately, so ask Ringhouse for it too |
| `call.ended` with `no_commands` | Your server failed to answer an event, or sent no command for 30 seconds |
| They hear nothing | You sent `say` before `call.answered`, or a file could not be loaded: look for `failed` |

`GET /v1/calls` lists recent calls, and `GET /v1/calls/{call_id}/journey` shows what happened on one, step by step.

## How a call works

1. A call starts. Either you place it with `POST /v1/calls`, or someone calls a number whose call flow has a **Call Control** step.
2. Ringhouse POSTs each event of the call to your server. You answer `200` straight away, with no body.
3. You send commands to `POST /v1/calls/{call_id}/…`. The answer only says that the command was accepted, with its `commandId`.
4. When the command is over you get its ended event, such as `say.ended`, with the same `commandId` and a `reason`. Then send the next one.

The answer to an event is **not** where commands go. What you put in its body is ignored.

## Rules that matter

- **Check every event's signature** with a [Standard Webhooks](https://www.standardwebhooks.com) library, on the raw body. The secret comes from `GET /v1/call-control/signing-secret`. The headers are `webhook-id`, `webhook-timestamp` and `webhook-signature`.
- **Answer an event within 5 seconds, before you do any work.** After three failed tries Ringhouse decides your server is gone. With a `failoverUrl`, the second server gets the call after the first failed try, and keeps it.
- **Wait for `call.answered`** before you say or play anything. Until then only `hang_up` works, and on an incoming call `answer` and `ring`.
- **Send a command within 30 seconds** of the last one ending, or the call is taken away from you: `call.ended` says `no_commands`. An incoming call then goes on to its `unreachable_node_id` step; one you placed plays its `fallback` and ends.
- **Commands wait in line.** To cut in, send `"interrupt": true`. To end one early, use `/stop`.
- **Send an `Idempotency-Key`** with each command, new each time, and the same one if you try again. Then it is done only once.
- **Ignore an event you have had before.** One that was slow to be answered comes again. `sequence` counts up from 1 within a call.
- **Keep each call apart by `callId`.** Many calls run at once, all in one program. The library gives each its own flow, so waiting in one holds up no other. Heavy work would hold up all of them, `onEvent` included: use async libraries, and move slow work elsewhere.
- **Branch on `error.code` and `reason`**, never on a message. Expect `call_ended` at any moment, since people hang up. New reasons and events may be added, so ignore the ones you do not know.
- **Always decide what happens** when nobody answers, no key is pressed, or the AI cannot be reached. Then say something, and hang up.
- **Phone numbers are in E.164**, such as `+233201234567`.
- **Keep the API key on the server**, in an environment variable. Never print it or commit it.

## Events

Every event has `type`, `callId`, `direction` (`inbound` or `outbound`), `from`, `to`, `sequence` and `sentAt`, and your `metadata` if you gave any.

| Event | When | Also has |
|---|---|---|
| `call.incoming` | Someone is calling. Answer, or hang up to turn them away | `contact` (or null), `answered`: true if an earlier step already picked up |
| `call.ringing` | The phone you called is ringing. Not every call has it | |
| `call.answered` | They, or their voicemail, picked up. Commands work from here | |
| `participant.joined` | Someone you rang is now talking to them | `participantId`, `phone`, `user` |
| `participant.left` | Someone you rang has left | `participantId`, `reason`: `hung_up`, `removed`, `call_ended`, `failed` |
| `call.ended` | The call is over | `reason`: `they_hung_up`, `you_hung_up`, `no_answer`, `busy`, `declined`, `time_limit`, `failed`, `no_commands`, `ringhouse_error` |
| `call.recording.completed` | After the call, if it was recorded | `url` |
| `call.cost` | After the call, if call costs are on | `currency` (US dollars), `total` and `parts`, with amounts as text |

The ended events all have `commandId` and `reason`. Any of them can be `interrupted`, `failed` or `call_ended`. Otherwise:

| Event | `reason` | Also has |
|---|---|---|
| `say.ended`, `play.ended`, `stream.ended`, `hang_up.ended` | `finished` | |
| `gather.ended` | `finished`, `timed_out`, `invalid` | `keys`: what they pressed, or empty. Wrong keys are there too, so check `reason` first |
| `ring.ended` | `answered`, `no_answer`, `declined`, `nobody_available` | `answeredBy` and `participantId`, or null |
| `ai.ended` | `finished`, `transfer_requested` | `transferTo`: send its `to` as the `to` of a `ring`. Null means anyone will do |

## Easy to get wrong

- `ring` rings everyone in `to` at once. To try people one after another, send one `ring` for each.
- After `ring.ended` with `answered`, the call is still yours. By default it ends when the last person you rang leaves; `whenTheyLeave: "continue"` gives you the caller back.
- An AI needs a few seconds to join, so `say` something short first. `ai.ended` does not end the call: `ring` someone or hang up.
- An `agent` you describe in the request needs `instructions`. Its voices come from `GET /v1/voices?for=agent`, which are not the ones `say` uses.
- A `gather` asks again by itself with `maxTries`. Do not write that loop.
- `call_limit_reached` means nobody was rung. Try again when a call ends, as `announcements` does.
- A call you place costs money and rings a real phone. Ask the person you work for before you run one.
- `openapi.yaml` gives no defaults for these: `gather` takes `maxKeys` 1, `maxTries` 1 and `timeoutSeconds` 10; `ring` rings for 30 seconds, and a call you place for 45.
- A command can be **refused** when you send it, with an error and no ended event. In the library it throws. Catch it where the caller would be left in silence, above all for `ai`.
- Voicemail counts as an answer, and nothing tells you it was one. Before you say anything private, ask for a key press.
- `interrupt` goes next to the command's own fields, though a strict validator may refuse it. The API takes it.

### Sounds and voices

Speech takes a moment to make the first time, and the caller hears silence meanwhile. To avoid that:

- **Preload it.** On a call you place, put what you will say in `preloadAudio`, and it is made while the phone rings. On an incoming call, send `/preload` before you answer. `support-line` and `outbound-reminders` show both. At most 10 sounds a request and 50 a call.
- **Repeat it exactly.** Speech is kept for an hour and shared by all your calls, but only for the same words in the same voice. So say what changes, such as a name, on its own, and keep the rest the same: "Hello Kofi." and then the menu.
- A file from your own server is kept for ten minutes. After you change it, give it a new address.
- For words that never change, `POST /v1/sounds/speech` with `"saved": true` makes a sound you keep (scope `call_flows:write`). Play it by its `soundId`.

`GET /v1/voices` lists the voices you can pass, with each one's `id`, `name`, `gender`, `accent` and `description`. Show the person a few and let them choose. Send `"voice": { "id": "…" }`:

- in `POST /v1/calls`, for all speech on a call you place
- in a `say`, or next to `text` in a `prompt` or `waitingAudio`, for those words only. An incoming call has no voice of its own, so send it each time, in the `preload` too.

An unknown `id` is not an error: you get the default voice. So check it against the list.

### Webhook tools for an AI

The AI calls your `url` while it talks. This is not an event: it has no signature, and `serve()` in the library answers it `401`. Give it its own small server on another port or address.

- We POST JSON: the tool's own parameters, with `caller_number`, `called_number` and `call_id`, which is the event's `callId`.
- A parameter is text unless its `kind` says `number`, `boolean` or `list`. A list has `fields`, and each entry arrives as an object with those fields: `"items": [{ "dish": "Kelewele", "count": 2 }]`. A list cannot hold another list.
- Check that the `X-Ringhouse-Secret` header matches the custom tools secret. A person copies it from the app.
- Answer `200` with text or JSON of up to 2,000 characters. We wait 10 seconds at most, but be quick, since the caller is waiting too. The AI reads it and says it in its own words. On an error it is told that your system failed.

## Before you finish

From `typescript/`, run `npm run typecheck` and `npm test`. The tests need Node.js 22.18 and Rust, and ring no phones. If you change one of these apps, change it in both languages and add its case to `tests/cases.ts`.

A new app of your own can be in one language. To test it, add its name to `AppName` and its settings to `tests/app.ts`, and start it against `tests/pretend-ringhouse.ts`, as `tests/stream.test.ts` does.
