// Everything the demos share: sending commands, and hearing what happens on a call.
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { Webhook } from "standardwebhooks";
import { WebSocketServer } from "ws";
import { Call } from "./call.ts";
import { CallEnded } from "./events.ts";
import { streamOpened } from "./stream.ts";
import type { CallEvent, Capacity, Nullable, PlaceCall, Recipient } from "./types.ts";

const API = process.env.RINGHOUSE_API_URL ?? "https://api.ringhouse.app";
const PORT = Number(process.env.PORT ?? 3000);
/** Longer than Ringhouse ever needs to answer. */
const ANSWER_WITHIN_MS = 8_000;
/** How long to wait before each new try. All tries fit in the 30 seconds Ringhouse waits for a command. */
const TRY_AGAIN_AFTER_MS = [250, 1_000];
/** Longer than any event of a call can be late. */
const KEEP_ENDED_MS = 60 * 60 * 1000;

/** A setting from your .env file. */
export function setting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} in your .env file`);
  return value;
}

/** Ringhouse refused a request. */
export class ApiError extends Error {
  /** Such as `call_ended` or `call_limit_reached`. Branch on this, not on the message. */
  readonly code?: string;

  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

/** Send a request to Ringhouse, and again if the connection drops. */
export async function api<Answer>(
  method: "GET" | "POST",
  path: string,
  body?: object,
): Promise<Answer> {
  const request = {
    method,
    headers: {
      authorization: `Bearer ${setting("RINGHOUSE_API_KEY")}`,
      "content-type": "application/json",
      // The same on every try, so Ringhouse does it once even if it was only the answer that got lost.
      "idempotency-key": randomUUID(),
    },
    body: body && JSON.stringify(body),
  };
  const { status, answer } = await sendUntilAnswered(API + path, request);
  if (status >= 400) {
    throw new ApiError(`${method} ${path}: ${status} ${answer}`, readErrorCode(answer));
  }
  return (answer ? JSON.parse(answer) : undefined) as Answer;
}

/** Try until Ringhouse answers, whatever the answer is, or we are out of tries. */
async function sendUntilAnswered(url: string, request: RequestInit) {
  for (const wait of TRY_AGAIN_AFTER_MS) {
    // No answer at all is what we are here for.
    const answered = await send(url, request).catch(() => null);
    if (answered && answered.status < 500) return answered;
    await sleep(wait);
  }
  return send(url, request);
}

async function send(url: string, request: RequestInit) {
  const signal = AbortSignal.timeout(ANSWER_WITHIN_MS);
  const response = await fetch(url, { ...request, signal });
  return { status: response.status, answer: await response.text() };
}

function readErrorCode(answer: string): string | undefined {
  try {
    return JSON.parse(answer).error.code;
  } catch {
    // Something on the way answered, and not Ringhouse.
    return undefined;
  }
}

/** Call someone from your number. `serve` hears how it goes. */
export function placeCall(call: PlaceCall): Promise<{ callId: string }> {
  return api("POST", "/v1/calls", {
    from: setting("RINGHOUSE_NUMBER"),
    controlUrl: setting("PUBLIC_URL"),
    ...call,
  });
}

/** How many calls you are on now, and how many you may be. */
export function getCapacity(): Promise<Capacity> {
  return api("GET", "/v1/calls/capacity");
}

type Page<Item> = { data: Item[] };

/** A teammate, as someone to ring. */
export async function teammate(email: string): Promise<Recipient> {
  const { data } = await api<Page<{ id: string; email: string }>>("GET", "/v1/users");
  const user = data.find((user) => user.email === email);
  if (!user) throw new Error(`No teammate has the email ${email}`);
  return { userId: user.id };
}

/** A group of teammates, as someone to ring. */
export async function group(name: string): Promise<Recipient> {
  const { data } = await api<Page<{ id: string; name: string }>>("GET", "/v1/member-groups");
  const group = data.find((group) => group.name === name);
  if (!group) throw new Error(`No group is called ${name}`);
  return { memberGroupId: group.id };
}

/** Listen for calls. `onCall` runs once for each one, and `onEvent` hears everything. */
export async function serve(
  onCall: (call: Call) => Promise<void>,
  onEvent: (event: CallEvent) => void = () => {},
): Promise<void> {
  // A command that fails before you wait for it must not stop everyone else's calls.
  process.on("unhandledRejection", (error) => logError("unhandled", error));

  const { signingSecret } = await api<{ signingSecret: string }>(
    "GET",
    "/v1/call-control/signing-secret",
  );
  const webhook = new Webhook(signingSecret);
  /** Null once a call has ended. */
  const calls = new Map<string, Nullable<Call>>();

  /** Give an event to its call, starting your code if this is the first we hear of it. */
  function passOn(event: CallEvent) {
    const call = calls.get(event.callId);
    switch (event.type) {
      case "call.ended":
        // Whoever still waits for something on this call is told it is over.
        call?.hear(event);
        // Its id is kept a while, so that an event that comes late does not start your code again.
        calls.set(event.callId, null);
        setTimeout((id) => calls.delete(id), KEEP_ENDED_MS, event.callId).unref();
        return;
      // These come after the call is over.
      case "call.recording.completed":
      case "call.cost":
        return;
      default:
        if (call === null) return;
        (call ?? start(event)).hear(event);
    }
  }

  function start(first: CallEvent): Call {
    const call = new Call(first);
    calls.set(call.id, call);
    run(onCall, call);
    return call;
  }

  const server = createServer(async (request, response) => {
    const event = await verify(webhook, request);
    // Answer before doing anything: a slow answer looks like a server that is down.
    response.writeHead(event ? 200 : 401).end();
    if (!event) return;
    console.log(event.callId.slice(0, 8), event.type, "reason" in event ? event.reason : "");
    passOn(event);
    onEvent(event);
  });

  // Ringhouse opens a socket here for each `call.stream`.
  const sockets = new WebSocketServer({
    server,
    verifyClient: ({ req }: { req: IncomingMessage }) => isSigned(webhook, "", req),
  });
  sockets.on("connection", (socket, request) => streamOpened(socket, request.url ?? ""));

  await new Promise<void>((ready) => server.listen(PORT, ready));
  console.log(`Listening on port ${PORT}`);
}

/** The event in this request, or null if Ringhouse did not send it. */
async function verify(webhook: Webhook, request: IncomingMessage): Promise<Nullable<CallEvent>> {
  // Someone who drops halfway sent nothing we can use.
  const body = await text(request).catch(() => "");
  return isSigned(webhook, body, request) ? JSON.parse(body) : null;
}

function isSigned(webhook: Webhook, body: string, request: IncomingMessage): boolean {
  try {
    const headers = request.headers as Record<string, string>;
    webhook.verify(body, headers, { jsonParse: false });
    return true;
  } catch {
    return false;
  }
}

async function run(onCall: (call: Call) => Promise<void>, call: Call) {
  try {
    await onCall(call);
  } catch (error) {
    logError(call.id.slice(0, 8), error);
  }
}

/** A call that ended is not an error. */
function logError(where: string, error: unknown) {
  if (!(error instanceof CallEnded)) console.error(where, error);
}
