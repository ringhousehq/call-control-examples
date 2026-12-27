// A call's live sound, both ways, in the format phones use: G.711 μ-law.
import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import { setting } from "./index.ts";

export const BYTES_PER_MS = 8;

/** The streams we asked for, by the id we put in the address of each. */
const expected = new Map<string, (socket: WebSocket) => void>();

/** An address for one new stream, so that we know which one it is when it opens. Always `close` it. */
export function expectStream(onOpen: (stream: CallStream) => void) {
  const id = randomUUID();
  let socket: WebSocket | undefined;
  expected.set(id, (opened) => {
    socket = opened;
    onOpen(new CallStream(opened));
  });

  const url = new URL(setting("PUBLIC_URL").replace(/^http/, "ws"));
  url.searchParams.set("stream", id);
  const close = () => {
    expected.delete(id);
    socket?.close();
  };
  return { url: url.href, close };
}

/** Ringhouse opened the stream with this address. */
export function streamOpened(socket: WebSocket, path: string): void {
  socket.on("error", (error) => console.error("stream:", error.message));
  const id = new URL(path, "ws://any").searchParams.get("stream") ?? "";
  const onOpen = expected.get(id);
  // Each address opens once.
  expected.delete(id);
  if (onOpen) onOpen(socket);
  else socket.close();
}

type FromRinghouse =
  | { event: "media"; media: { payload: string } }
  | { event: "dtmf"; dtmf: { digit: string } }
  | { event: "mark"; mark: { name: string } }
  | { event: "error"; error: { message: string } }
  | { event: "stop"; stop: { reason: string } };

export class CallStream {
  /** Set these to hear the person on the call. */
  onSound = (_sound: Buffer) => {};
  onKey = (_key: string) => {};
  onClose = () => {};

  private socket: WebSocket;
  /** Who waits for their sound to have been played, by the name of the mark after it. */
  private waiting = new Map<string, (heard: boolean) => void>();
  private marks = 0;

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (data) => {
      try {
        this.hear(JSON.parse(data.toString()));
      } catch (error) {
        // A mistake in your `onSound` ends this stream, and not the whole program.
        console.error("stream:", error);
        socket.close();
      }
    });
    socket.on("close", () => {
      this.forgetWaiting();
      this.onClose();
    });
  }

  get isOpen(): boolean {
    return this.socket.readyState === this.socket.OPEN;
  }

  /** Play this after everything you sent before it. */
  play(sound: Buffer): void {
    this.send({ event: "media", media: { payload: sound.toString("base64") } });
  }

  /** Stop playing, and forget what has not been played. */
  clear(): void {
    this.forgetWaiting();
    this.send({ event: "clear" });
  }

  /** Wait until they have heard everything you sent. False if it was cut off. */
  async played(): Promise<boolean> {
    if (!this.isOpen) return false;
    const name = String(++this.marks);
    return new Promise((resolve) => {
      this.waiting.set(name, resolve);
      this.send({ event: "mark", mark: { name } });
    });
  }

  /** End the stream. The call goes on. */
  stop(): void {
    this.send({ event: "stop" });
  }

  private hear(message: FromRinghouse): void {
    switch (message.event) {
      case "media":
        return this.onSound(Buffer.from(message.media.payload, "base64"));
      case "dtmf":
        return this.onKey(message.dtmf.digit);
      case "mark":
        this.waiting.get(message.mark.name)?.(true);
        this.waiting.delete(message.mark.name);
        return;
      case "error":
        console.error("stream:", message.error.message);
    }
  }

  private forgetWaiting(): void {
    for (const resolve of this.waiting.values()) resolve(false);
    this.waiting.clear();
  }

  private send(message: object): void {
    if (this.isOpen) this.socket.send(JSON.stringify(message));
  }
}
