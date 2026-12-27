// One live call. Each command waits until it is over, then gives you its ended event.
import { setTimeout as sleep } from "node:timers/promises";
import { CallEnded, EventsById } from "./events.ts";
import { ApiError, api } from "./index.ts";
import { expectStream, type SoundStream } from "./stream.ts";
import type {
  Ai,
  CallEvent,
  Contact,
  EventNamed,
  Gather,
  Nullable,
  Ring,
  Sound,
} from "./types.ts";

type CommandName = "say" | "play" | "gather" | "ring" | "ai" | "stream" | "hang_up";

const ANSWERED = "call.answered";
/** The id we keep a `participant.joined` under: the ring they answered. */
const joinedAfter = (ringId: string) => `joined after ${ringId}`;

export class Call {
  readonly id: string;
  readonly direction: "inbound" | "outbound";
  /** Who is calling. Null on a call you placed. */
  readonly from: Nullable<string> = null;
  /** Your number that they called. Null on a call you placed. */
  readonly to: Nullable<string> = null;
  /** Who `from` is. Null when your team has not saved them. */
  readonly contact: Nullable<Contact> = null;
  /** What you gave `placeCall`. Empty on an incoming call. */
  readonly metadata: Record<string, unknown>;

  private events = new EventsById();
  private lastSequence = 0;
  private answeredRingId = "";

  constructor(first: CallEvent) {
    this.id = first.callId;
    this.direction = first.direction;
    this.metadata = first.metadata ?? {};
    if (first.type === "call.incoming") {
      this.from = first.from;
      this.to = first.to;
      this.contact = first.contact;
    } else if (first.type !== "call.ringing") {
      // A backup server that takes over midway never hears of the answer.
      this.events.add(ANSWERED, first);
    }
  }

  /** Pick up an incoming call, and wait until the line is connected. Before that, nothing can be played. */
  async answer(): Promise<void> {
    await this.post("answer");
    await this.answered();
  }

  /** Wait until they pick up. */
  async answered(): Promise<void> {
    await this.events.wait(ANSWERED);
  }

  say = (text: string) => this.command("say", { text });
  play = (sound: Sound) => this.command("play", sound);
  gather = (options: Gather) => this.command("gather", options);
  ai = (options: Ai) => this.command("ai", options);
  hangUp = () => this.command("hang_up", {});

  /** `participantId` is whoever answered, now talking to the person on the call. Null when nobody did. */
  async ring(
    options: Ring,
  ): Promise<EventNamed<"ring.ended"> & { participantId: Nullable<string> }> {
    const ended = await this.command("ring", options);
    if (ended.reason !== "answered") return { ...ended, participantId: null };
    const { participantId } = await this.events.wait<EventNamed<"participant.joined">>(
      joinedAfter(ended.commandId),
    );
    return { ...ended, participantId };
  }

  /** Wait until this person, whom you rang, has left. */
  async left(participantId: string): Promise<void> {
    await this.events.wait(participantId);
  }

  /** Whether this person leaves within so many seconds. */
  leftWithin(participantId: string, seconds: number): Promise<boolean> {
    return Promise.race([
      this.left(participantId).then(() => true),
      sleep(seconds * 1000, false, { ref: false }),
    ]);
  }

  /** Hang up on one person you rang; the others go on talking. */
  async remove(participantId: string): Promise<void> {
    try {
      await this.post(`participants/${participantId}/remove`);
    } catch (error) {
      // They hung up first.
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
  }

  /**
   * Send and hear the call's live sound yourself, until `onStream` is done.
   * If the stream is lost or the call ends, `onStream` should return too.
   */
  async stream(
    onStream: (sound: SoundStream) => Promise<void>,
  ): Promise<EventNamed<"stream.ended">> {
    let handled: Promise<void> | undefined;
    const { url, forget } = expectStream((sound) => {
      handled = onStream(sound).finally(() => sound.stop());
      // Its errors are thrown below. Without this, Node would stop the program first.
      handled.catch(() => {});
    });
    try {
      return await this.command("stream", { url });
    } finally {
      forget();
      await handled;
    }
  }

  /** Keep an event for whoever waits for it, now or later. */
  hear(event: CallEvent): void {
    // Ringhouse sends an event again if we were slow to answer.
    if (event.sequence <= this.lastSequence) return;
    this.lastSequence = event.sequence;

    if ("commandId" in event) this.events.add(event.commandId, event);
    switch (event.type) {
      case "call.answered":
        return this.events.add(ANSWERED, event);
      case "ring.ended":
        if (event.reason === "answered") this.answeredRingId = event.commandId;
        return;
      case "participant.joined":
        // Phones are rung for one ring at a time, so this is who answered the last one.
        return this.events.add(joinedAfter(this.answeredRingId), event);
      case "participant.left":
        // If the whole call is over, `call.ended` comes next and tells whoever waits.
        if (event.reason !== "call_ended") this.events.add(event.participantId, event);
        return;
      case "call.ended":
        return this.events.end();
    }
  }

  private async command<Name extends CommandName>(
    name: Name,
    options: object,
  ): Promise<EventNamed<`${Name}.ended`>> {
    const { commandId } = await this.post<{ commandId: string }>(name, options);
    type Ended = EventNamed<`${Name}.ended`> & { reason: string };
    const ended = await this.events.wait<Ended>(commandId);
    if (ended.reason === "call_ended") throw new CallEnded();
    return ended;
  }

  private post<Answer = void>(path: string, body?: object): Promise<Answer> {
    return api<Answer>("POST", `/v1/calls/${this.id}/${path}`, body);
  }
}
