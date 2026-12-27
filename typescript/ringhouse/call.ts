// One live call: each command waits until it is over, then gives you its ended event.
import { api, setting } from "./index.ts";
import type { SoundStream } from "./stream.ts";
import type {
  Ai,
  CallEvent,
  Contact,
  EventNamed,
  Gather,
  Participant,
  Ring,
  Sound,
} from "./types.ts";

/** Stops a demo when the call is over, wherever it had got to. */
export class CallEnded extends Error {}

type Waiter = {
  wants: (event: CallEvent) => boolean;
  resolve: (event: CallEvent | null) => void;
  reject: (error: Error) => void;
};

export class Call {
  readonly id: string;
  /** What you gave `placeCall`. */
  readonly metadata: Record<string, unknown>;
  /** Who is calling, on an incoming call. */
  readonly from?: string;
  /** Set when your team has them saved. */
  readonly contact?: Contact;

  /** From the start, on a backup server that takes over midway. */
  private isAnswered: boolean;
  private lastSequence = 0;
  private unread: CallEvent[] = [];
  private waiting = new Set<Waiter>();
  private isEnded = false;
  private onStream?: (sound: SoundStream) => Promise<void>;

  constructor(first: CallEvent) {
    this.id = first.callId;
    this.metadata = first.metadata ?? {};
    this.isAnswered = first.type !== "call.incoming" && first.type !== "call.ringing";
    if (first.type === "call.incoming") {
      this.from = first.from;
      this.contact = first.contact ?? undefined;
    }
  }

  say = (text: string) => this.command("say", { text });
  play = (sound: Sound) => this.command("play", sound);
  gather = (options: Gather) => this.command("gather", options);
  ring = (options: Ring) => this.command("ring", options);
  ai = (options: Ai) => this.command("ai", options);
  hangUp = () => this.command("hang_up", {});

  /**
   * Send and hear the call's live sound yourself until `onStream` is done, and get what it returned.
   * Undefined if the stream could not be opened, or was lost.
   */
  async stream<Result>(
    onStream: (sound: SoundStream) => Promise<Result>,
  ): Promise<Result | undefined> {
    let result: Result | undefined;
    this.onStream = async (sound) => {
      try {
        result = await onStream(sound);
      } finally {
        sound.stop();
      }
    };
    await this.command("stream", { url: setting("PUBLIC_URL").replace(/^http/, "ws") });
    return result;
  }

  /** Ringhouse opened the stream we asked for. */
  opened(sound: SoundStream): void {
    this.onStream?.(sound).catch(console.error);
  }

  /** Pick up an incoming call. */
  async answer(): Promise<void> {
    await this.post("answer");
    await this.answered();
  }

  /** Wait until they pick up. */
  async answered(): Promise<void> {
    if (!this.isAnswered) await this.waitFor("call.answered");
    this.isAnswered = true;
  }

  async participants(): Promise<Participant[]> {
    const list = await api<{ participants: Participant[] }>(
      "GET",
      `/v1/calls/${this.id}/participants`,
    );
    return list.participants;
  }

  /** Hang up on one person you rang; the others go on talking. */
  remove(participantId: string): Promise<void> {
    return this.post(`participants/${participantId}/remove`);
  }

  /** The next event of this type, or null if it does not come within `seconds`. */
  waitFor<Type extends CallEvent["type"]>(
    type: Type,
    { seconds }: { seconds?: number } = {},
  ): Promise<EventNamed<Type> | null> {
    const next = this.next((event) => event.type === type, seconds);
    return next as Promise<EventNamed<Type> | null>;
  }

  private async command<
    Name extends "say" | "play" | "gather" | "ring" | "ai" | "stream" | "hang_up",
  >(
    name: Name,
    options: object,
  ): Promise<EventNamed<`${Name}.ended`>> {
    const { commandId } = await this.post<{ commandId: string }>(name, options);
    const ended = await this.next(
      (event) => "commandId" in event && event.commandId === commandId,
    );
    if (ended && "reason" in ended && ended.reason === "call_ended") throw new CallEnded();
    return ended as EventNamed<`${Name}.ended`>;
  }

  private async post<Answer = void>(path: string, body?: object): Promise<Answer> {
    if (this.isEnded) throw new CallEnded();
    return api<Answer>("POST", `/v1/calls/${this.id}/${path}`, body);
  }

  private async next(wants: Waiter["wants"], seconds?: number): Promise<CallEvent | null> {
    const already = this.unread.findIndex(wants);
    if (already >= 0) return this.unread.splice(already, 1)[0];
    if (this.isEnded) throw new CallEnded();
    return new Promise((resolve, reject) => {
      const waiter = { wants, resolve, reject };
      this.waiting.add(waiter);
      if (seconds)
        setTimeout(() => this.waiting.delete(waiter) && resolve(null), seconds * 1000);
    });
  }

  /** Hand an event to whoever waits for it, or keep it until someone asks. */
  hear(event: CallEvent): void {
    // Ringhouse sends an event again if we were slow to answer.
    if (event.sequence <= this.lastSequence) return;
    this.lastSequence = event.sequence;

    if (event.type === "call.ended") {
      this.isEnded = true;
      for (const waiter of this.waiting) waiter.reject(new CallEnded());
      return;
    }
    for (const waiter of this.waiting) {
      if (!waiter.wants(event)) continue;
      this.waiting.delete(waiter);
      waiter.resolve(event);
      return;
    }
    this.unread.push(event);
  }
}
