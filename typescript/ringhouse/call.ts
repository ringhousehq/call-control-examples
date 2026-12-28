// One live call. Each command waits until it is over, then gives you its ended event.
import { setTimeout as sleep } from "node:timers/promises";
import { CallEnded, EventsById } from "./events.ts";
import { ApiError, api } from "./index.ts";
import { type CallStream, expectStream } from "./stream.ts";
import type {
  Ai,
  CallEvent,
  Contact,
  EventNamed,
  Gather,
  Nullable,
  Ring,
  Sound,
  Voice,
} from "./types.ts";

type CommandName = "say" | "play" | "gather" | "ring" | "ai" | "stream" | "hang_up";

const ANSWERED = "call.answered";

export class Call {
  readonly id: string;
  readonly direction: "inbound" | "outbound";
  /** Your number on a call you placed, the person's on one they made. `to` is the other. */
  readonly from: string;
  readonly to: string;
  /** Who is calling. Null when your team has not saved them, or you placed the call. */
  readonly contact: Nullable<Contact> = null;
  /** What you gave `placeCall`. Empty on an incoming call. */
  readonly metadata: Record<string, unknown>;

  private events = new EventsById();
  private lastSequence = 0;

  constructor(first: CallEvent) {
    this.id = first.callId;
    this.direction = first.direction;
    this.from = first.from;
    this.to = first.to;
    this.metadata = first.metadata ?? {};
    if (first.type === "call.incoming") {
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

  /**
   * Get sounds ready, so they start without a wait when you use the same ones later. Works before you answer too.
   * If it fails, they are made when you use them, as usual.
   */
  async preload(sounds: Sound[]): Promise<void> {
    try {
      await this.post("preload", { audio: sounds });
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      console.error(error.message);
    }
  }

  say = (text: string, voice?: Voice) => this.command("say", { text, voice });
  play = (sound: Sound) => this.command("play", sound);
  gather = (options: Gather) => this.command("gather", options);
  ring = (options: Ring) => this.command("ring", options);
  ai = (options: Ai) => this.command("ai", options);

  /** End the call. Fine if it is over already: that is what you asked for. */
  async hangUp(): Promise<void> {
    try {
      await this.command("hang_up", {});
    } catch (error) {
      if (!(error instanceof CallEnded)) throw error;
    }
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
      if (!(error instanceof ApiError && error.code === "not_found")) throw error;
    }
  }

  /**
   * Send and hear the call's live sound yourself, until `onStream` is done.
   * If the stream is lost or the call ends, `onStream` should return too.
   */
  async stream(
    onStream: (stream: CallStream) => Promise<void>,
  ): Promise<EventNamed<"stream.ended">> {
    let handled: Promise<void> | undefined;
    const { url, close } = expectStream((stream) => {
      handled = onStream(stream).finally(() => stream.stop());
      // Its errors are thrown below. Without this, Node would stop the program first.
      handled.catch(() => {});
    });
    try {
      return await this.command("stream", { url });
    } finally {
      // Also when the line dropped without a word, so `onClose` always runs.
      close();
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

  private async post<Answer = void>(path: string, body?: object): Promise<Answer> {
    try {
      return await api<Answer>("POST", `/v1/calls/${this.id}/${path}`, body);
    } catch (error) {
      // They hung up just before we asked.
      if (error instanceof ApiError && error.code === "call_ended") throw new CallEnded();
      throw error;
    }
  }
}
