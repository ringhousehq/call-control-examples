// Lets you wait for one exact event, whether it has come already or not.
import type { CallEvent } from "./types.ts";

/** Stops a demo when the call is over, wherever it had got to. */
export class CallEnded extends Error {}

/** A call's events, each under an id that only it has. */
export class EventsById {
  private events = new Map<string, PromiseWithResolvers<CallEvent>>();
  private callEnded = false;

  add(id: string, event: CallEvent): void {
    this.find(id).resolve(event);
  }

  /** Throws `CallEnded` if the call ends without it. */
  wait<Event extends CallEvent>(id: string): Promise<Event> {
    const { promise, reject } = this.find(id);
    // Does nothing if the event has come.
    if (this.callEnded) reject(new CallEnded());
    return promise as Promise<Event>;
  }

  /** The call is over, so whoever still waits, waits for nothing. */
  end(): void {
    this.callEnded = true;
    for (const { reject } of this.events.values()) reject(new CallEnded());
  }

  private find(id: string): PromiseWithResolvers<CallEvent> {
    const found = this.events.get(id) ?? Promise.withResolvers<CallEvent>();
    this.events.set(id, found);
    return found;
  }
}
