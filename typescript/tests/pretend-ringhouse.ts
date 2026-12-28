// Behaves like Ringhouse, with no phones: it takes commands, and sends signed events in order, one at a time.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { json } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { WebSocket } from "ws";

/** How long a command takes. */
const COMMAND_MS = 20;

export type Person = {
  /** They hang up this long after they answer. */
  leavesAfterMs?: number;
  /** They hang up while the next person is being rung. */
  leavesDuringNextRing?: boolean;
  /** They hang up just before you remove them, and their event comes late. */
  goneWhenRemoved?: boolean;
};

/** What the people on a call do. */
export type Script = {
  direction: "inbound" | "outbound";
  metadata?: object;
  contact?: { firstName: string; lastName: string };
  /** What each ring gets, in order. Nobody answers the ones after. */
  rings?: (Person | "no_answer" | "declined" | "nobody_available")[];
  /** What they press at each menu, in order. Nothing at the ones after. */
  keys?: string[];
  /** How each AI ends, in order. A refused one never starts. */
  ais?: ("finished" | "failed" | "refused" | { transferTo: object | null })[];
  /** Why their stream does not work. */
  stream?: "refused" | "never_opens";
};

/** What goes wrong on a call. */
export type Trouble = {
  /** They hang up as soon as your server has heard this many events. */
  hangUpAfterEvent?: number;
  /** Every event is sent twice. */
  twice?: boolean;
  /** After each event, the one before it comes again. */
  stale?: boolean;
  /** We answer a command only after its ended event. */
  slowReplies?: boolean;
  /** Events your server cannot know about are mixed in. */
  unknownEvents?: boolean;
  /** The connection drops this many times before we hear a request. */
  losesRequests?: number;
  /** We do what a request asks, but the connection drops this many times before we can answer. */
  losesAnswers?: number;
};

type Body = Record<string, any>;

export class PretendRinghouse {
  readonly calls = new Map<string, PretendCall>();
  /** What `POST /v1/calls` was asked for, and the call it made. */
  readonly placed: { body: Body; call: PretendCall; key: string }[] = [];
  /** What the calls your server places do. */
  scriptForPlaced: Script = { direction: "outbound" };
  troubleForPlaced: Trouble = {};
  /** How many calls your plan allows at once. */
  limit: number | null = null;
  /** This often, someone else takes the last line just before your call. */
  linesTakenFirst = 0;
  /** The most calls that were ever up at once. */
  busiest = 0;
  appUrl = "";
  /** How long your server took to answer each event, in milliseconds. */
  readonly answerTimes: number[] = [];

  /** How often each request was sent, by its key. */
  private readonly tries = new Map<string, number>();
  private readonly key = randomBytes(24);
  private readonly server = createServer((request, response) => this.answer(request, response));

  async start(): Promise<string> {
    await new Promise<void>((ready) => this.server.listen(0, "127.0.0.1", ready));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  /** Someone calls, or picks up a call that your server placed. */
  call(script: Script, trouble: Trouble = {}): PretendCall {
    const call = new PretendCall(this, script, trouble);
    this.calls.set(call.id, call);
    return call;
  }

  sign(body: string, id = `msg_${randomUUID()}`): Record<string, string> {
    const at = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", this.key).update(`${id}.${at}.${body}`).digest("base64");
    return {
      "webhook-id": id,
      "webhook-timestamp": String(at),
      "webhook-signature": `v1,${signature}`,
    };
  }

  /** Send an event, and try again twice if your server is away. */
  async deliver(event: object): Promise<number> {
    const body = JSON.stringify(event);
    const headers = { "content-type": "application/json", ...this.sign(body) };
    for (let tries = 1; ; tries++) {
      try {
        const sentAt = performance.now();
        const response = await fetch(this.appUrl, { method: "POST", body, headers });
        this.answerTimes.push(performance.now() - sentAt);
        return response.status;
      } catch (error) {
        if (tries === 3) throw error;
        await sleep(500);
      }
    }
  }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = request.url ?? "";
    const body = request.method === "POST" ? ((await json(request).catch(() => ({}))) as Body) : {};
    const key = String(request.headers["idempotency-key"]);
    const tries = (this.tries.get(key) ?? 0) + 1;
    this.tries.set(key, tries);
    const { losesRequests = 0, losesAnswers = 0 } = this.findTrouble(path);

    if (tries <= losesRequests) return void request.socket.destroy();
    const [status, answer] = await this.route(path, body, key);
    if (tries <= losesAnswers) return void request.socket.destroy();
    response.writeHead(status, { "content-type": "application/json" });
    response.end(answer && JSON.stringify(answer));
  }

  private get running(): number {
    return [...this.calls.values()].filter((call) => !call.isOver).length;
  }

  private findTrouble(path: string): Trouble {
    if (path === "/v1/calls") return this.troubleForPlaced;
    return this.calls.get(path.split("/")[3])?.trouble ?? {};
  }

  private async route(path: string, body: Body, key: string): Promise<[number, object?]> {
    switch (path) {
      case "/v1/call-control/signing-secret":
        return [200, { signingSecret: `whsec_${this.key.toString("base64")}` }];
      case "/v1/users":
        return [200, { data: [{ id: "ama", email: "ama@acme.example" }] }];
      case "/v1/member-groups":
        return [200, { data: [{ id: "support", name: "Support" }] }];
      case "/v1/calls/capacity":
        return [200, { running: this.running, limit: this.limit }];
      case "/v1/calls": {
        const earlier = this.placed.find((placed) => placed.key === key);
        if (earlier) return [201, { callId: earlier.call.id }];
        const lineTaken = this.linesTakenFirst > 0;
        if (lineTaken) this.linesTakenFirst--;
        if (lineTaken || this.running >= (this.limit ?? Infinity)) {
          return refuse(429, "call_limit_reached");
        }
        const script = { ...this.scriptForPlaced, metadata: body.metadata };
        const call = this.call(script, this.troubleForPlaced);
        this.placed.push({ body, call, key });
        this.busiest = Math.max(this.busiest, this.running);
        void call.begin();
        return [201, { callId: call.id }];
      }
    }
    const [, id, command] = path.match(/^\/v1\/calls\/([^/]+)\/(.+)$/) ?? [];
    const call = this.calls.get(id);
    return call ? call.command(command, body, key) : refuse(404, "not_found");
  }
}

const refuse = (status: number, code: string): [number, object] => [
  status,
  { error: { code, message: code } },
];

export class PretendCall {
  readonly id = randomUUID();
  /** Every command that was taken, in words. */
  readonly commands: string[] = [];
  /** The same, exactly as they were sent. */
  readonly requests: { command: string; body: Body }[] = [];
  /** Commands that were refused as the call was over, in words. */
  readonly refused: string[] = [];
  /** Things that must never happen. */
  readonly mistakes: string[] = [];
  /** How many events your server has heard. */
  heard = 0;
  /** Settles once the last event of the call was heard. */
  readonly over: Promise<void>;

  private readonly ringhouse: PretendRinghouse;
  private readonly script: Script;
  readonly trouble: Trouble;
  /** Every request we heard, by its key, and the id of the command it became. */
  private readonly heardRequests = new Map<string, string | undefined>();
  /** Our end of their stream, once it is open. */
  readonly streamOpen: Promise<WebSocket>;
  /** What they sent into the stream. */
  readonly streamed: Body[] = [];
  /** End the stream command, but leave the connection as it is. */
  endStream = (_reason: string) => {};

  private stream?: WebSocket;
  private setStreamOpen: (socket: WebSocket) => void = () => {};
  private setOver = () => {};
  private state: "ringing" | "answered" | "ended" = "ringing";
  private overSince = Infinity;
  private running?: { id: string; name: string };
  private people = new Map<string, Person>();
  private line: Promise<void> = Promise.resolve();
  private previous?: object;
  private sequence = 0;
  /** Everyone who ever answered, by id. */
  private names = new Map<string, string>();
  private readonly rings: NonNullable<Script["rings"]>;
  private readonly keys: string[];
  private readonly ais: NonNullable<Script["ais"]>;

  constructor(ringhouse: PretendRinghouse, script: Script, trouble: Trouble) {
    this.ringhouse = ringhouse;
    this.script = script;
    this.trouble = trouble;
    this.rings = [...(script.rings ?? [])];
    this.keys = [...(script.keys ?? [])];
    this.ais = [...(script.ais ?? [])];
    this.streamOpen = new Promise((resolve) => {
      this.setStreamOpen = resolve;
    });
    this.over = new Promise((resolve) => {
      this.setOver = resolve;
    });
  }

  /** The phone rings, and on a call you placed, they pick up. */
  async begin(): Promise<void> {
    if (this.script.direction === "inbound") {
      await this.tell("call.incoming", { answered: false, contact: this.script.contact ?? null });
    } else {
      await this.tell("call.ringing");
      await this.pickUp();
    }
  }

  get isOver(): boolean {
    return this.state === "ended";
  }

  /** Hang up, as the person on the call. */
  hangUp(): void {
    this.end("they_hung_up");
  }

  /** One request from your server. */
  async command(command: string, body: Body, key: string): Promise<[number, object?]> {
    const words = this.describe(command, body);
    if (this.heardRequests.has(key)) return this.answerAgain(command, key);
    this.heardRequests.set(key, undefined);
    if (this.state === "ended") {
      this.refused.push(words);
      if (Date.now() - this.overSince > 200) this.mistakes.push(`${words}: long after the call`);
      return refuse(409, "call_ended");
    }
    this.commands.push(words);
    this.requests.push({ command: command.replace(/[0-9a-f-]{36}/, "someone"), body });

    if (command === "answer") {
      void this.pickUp();
      return [204];
    }
    // Not a command: nothing is played, and no event follows.
    if (command === "preload") return [204];
    if (command.startsWith("participants/")) return this.remove(command.split("/")[1]);
    if (this.state !== "answered") {
      this.mistakes.push(`${words}: before the call was answered`);
      return refuse(409, "conflict");
    }
    if (this.running) this.mistakes.push(`${words}: while ${this.running.name} was running`);

    if (command === "ai" && this.ais[0] === "refused") {
      this.ais.shift();
      return refuse(403, "forbidden");
    }

    if (command === "stream" && this.script.stream === "refused") return refuse(403, "forbidden");

    const running = { id: randomUUID(), name: command };
    this.running = running;
    this.heardRequests.set(key, running.id);
    const done = this.run(running, body);
    if (this.trouble.slowReplies) await done;
    return [200, { commandId: running.id, status: "started" }];
  }

  /** They missed our first answer to this request. */
  private answerAgain(command: string, key: string): [number, object?] {
    if (this.state === "ended") return refuse(409, "call_ended");
    if (command === "answer" || command === "preload") return [204];
    const commandId = this.heardRequests.get(key);
    // A person we hung up on the first time is no longer there.
    return commandId ? [200, { commandId, status: "started" }] : refuse(404, "not_found");
  }

  private async pickUp(): Promise<void> {
    if (this.state !== "ringing") return;
    this.state = "answered";
    await this.tell("call.answered");
  }

  private async run(running: { id: string; name: string }, body: Body): Promise<void> {
    if (running.name === "ring") this.leaveDuringRing();
    await sleep(COMMAND_MS);
    // The call ended first, and has told your server so.
    if (this.running !== running) return;
    this.running = undefined;

    switch (running.name) {
      case "gather": {
        const keys = this.keys.shift() ?? "";
        await this.ended(running, keys ? "finished" : "timed_out", { keys });
        return;
      }
      case "ring":
        return this.finishRing(running, body);
      case "ai": {
        const ai = this.ais.shift() ?? "finished";
        if (typeof ai === "string") await this.ended(running, ai, { transferTo: null });
        else await this.ended(running, "transfer_requested", { transferTo: ai.transferTo });
        return;
      }
      case "stream":
        if (this.script.stream === "never_opens") return this.ended(running, "failed");
        this.running = running;
        return this.openStream(running, body.url);
      case "hang_up":
        void this.ended(running, "finished");
        this.end("you_hung_up");
        return;
      default:
        await this.ended(running, "finished");
    }
  }

  /** Open their stream, and pass on what they send until it is over. */
  private openStream(running: { id: string; name: string }, url: string): void {
    const socket = new WebSocket(url, { headers: this.ringhouse.sign("") });
    this.stream = socket;
    const finish = (reason: string) => {
      if (this.running !== running) return;
      this.running = undefined;
      void this.ended(running, reason);
    };
    this.endStream = finish;
    socket.on("open", () => this.setStreamOpen(socket));
    socket.on("error", () => finish("failed"));
    socket.on("close", () => finish("failed"));
    socket.on("message", (data) => {
      const message = JSON.parse(data.toString());
      this.streamed.push(message);
      if (message.event === "mark") socket.send(JSON.stringify(message));
      if (message.event === "stop") {
        finish("finished");
        socket.close();
      }
    });
  }

  private async finishRing(running: { id: string; name: string }, body: Body): Promise<void> {
    const person = this.rings.shift() ?? "no_answer";
    if (typeof person === "string") {
      await this.ended(running, person, { answeredBy: null, participantId: null });
      return;
    }
    const participantId = randomUUID();
    this.people.set(participantId, person);
    this.names.set(participantId, nameOf(body.to));
    const endsTheCall = body.whenTheyLeave !== "continue";
    const answeredBy = { type: "app", user: null };
    void this.ended(running, "answered", { answeredBy, participantId });
    await this.tell("participant.joined", { participantId, phone: { type: "app" }, user: null });
    if (person.leavesAfterMs === undefined) return;
    await sleep(person.leavesAfterMs);
    this.leave(participantId, "hung_up");
    if (endsTheCall && this.people.size === 0) this.end("you_hung_up");
  }

  private leaveDuringRing(): void {
    for (const [id, person] of this.people) if (person.leavesDuringNextRing) this.leave(id, "hung_up");
  }

  private remove(participantId: string): [number, object?] {
    const person = this.people.get(participantId);
    if (!person) return refuse(404, "not_found");
    this.leave(participantId, person.goneWhenRemoved ? "hung_up" : "removed");
    return person.goneWhenRemoved ? refuse(404, "not_found") : [204];
  }

  private leave(participantId: string, reason: string): void {
    if (this.people.delete(participantId)) {
      void this.tell("participant.left", { participantId, reason });
    }
  }

  private end(reason: string): void {
    if (this.state === "ended") return;
    this.state = "ended";
    if (this.running) void this.ended(this.running, "call_ended");
    this.running = undefined;
    for (const id of [...this.people.keys()]) this.leave(id, "call_ended");
    this.stream?.close();
    void this.tell("call.ended", { reason });
    void this.tell("call.recording.completed", { url: "https://files.example/call.wav" });
    void this.tell("call.cost", { currency: "USD", total: "0.02", parts: [] });
    void this.line.then(() => this.setOver());
  }

  private ended(command: { id: string; name: string }, reason: string, more = {}): Promise<void> {
    return this.tell(`${command.name}.ended`, { commandId: command.id, reason, ...more });
  }

  /** Send an event once the ones before it were heard, as Ringhouse does. */
  private tell(type: string, more = {}): Promise<void> {
    const sequence = ++this.sequence;
    this.line = this.line.then(async () => {
      const event = this.build(type, sequence, more);
      await this.send(event);
      if (this.trouble.twice) await this.send(event);
      if (this.trouble.stale && this.previous) await this.send(this.previous);
      if (this.trouble.unknownEvents) {
        // Newer than any SDK. It takes no number, so that the rest still counts up by one.
        await this.send(this.build("call.something_new", sequence, { more: [1, { a: null }] }));
      }
      this.previous = event;
      this.heard = sequence;
      if (type === "call.ended") this.overSince = Date.now();
      if (this.trouble.hangUpAfterEvent === sequence) this.hangUp();
    });
    return this.line;
  }

  private build(type: string, sequence: number, more: object): object {
    const [from, to] = [PERSON, OURS];
    const parties = this.script.direction === "inbound" ? { from, to } : { from: to, to: from };
    const { direction, metadata = null } = this.script;
    const sentAt = new Date().toISOString();
    return { type, callId: this.id, direction, ...parties, sequence, sentAt, metadata, ...more };
  }

  private async send(event: object): Promise<void> {
    const status = await this.ringhouse.deliver(event);
    if (status !== 200) this.mistakes.push(`answered ${status} to ${JSON.stringify(event)}`);
  }

  private describe(command: string, body: Body): string {
    const words = (sound?: { text?: string }) => sound?.text ?? "";
    switch (command) {
      case "say":
        return `say: ${body.text}`;
      case "gather":
        return `gather: ${words(body.prompt)}`;
      case "ai":
        return `ai: ${body.greeting}`;
      case "ring":
        return `ring: ${nameOf(body.to)}`;
      case "answer":
      case "hang_up":
        return command;
      default: {
        const id = command.split("/")[1];
        const name = this.names.get(id) ?? "someone unknown";
        return command.startsWith("participants/") ? `remove: ${name}` : command;
      }
    }
  }
}

const PERSON = "+233200000001";
const OURS = "+233300000002";

/** Who a ring is for, such as "support" or "+233200000003". */
const nameOf = (to: object[]) => to.map((person) => Object.values(person)[0]).join(", ");
