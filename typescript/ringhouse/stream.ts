// A call's live sound, both ways. Pieces of sound are base64, in the format phones use: G.711 μ-law, 8,000 bytes a second.
import type { WebSocket } from "ws";

type FromRinghouse =
  | { event: "media"; media: { payload: string } }
  | { event: "dtmf"; dtmf: { digit: string } }
  | { event: "mark"; mark: { name: string } }
  | { event: "error"; error: { message: string } }
  | { event: "stop"; stop: { reason: string } };

export class SoundStream {
  /** Set these to hear the person on the call. */
  onSound = (_sound: string) => {};
  onKey = (_key: string) => {};
  onClose = () => {};

  private socket: WebSocket;
  /** Who waits for their sound to have been played, by the name of the mark after it. */
  private waiting = new Map<string, (heard: boolean) => void>();
  private marks = 0;

  constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on("message", (data) => this.hear(JSON.parse(data.toString())));
    socket.on("close", () => {
      this.forgetWaiting();
      this.onClose();
    });
  }

  /** Play this after everything you sent before it. */
  play(sound: string): void {
    this.send({ event: "media", media: { payload: sound } });
  }

  /** Stop playing, and forget what has not been played. */
  clear(): void {
    this.forgetWaiting();
    this.send({ event: "clear" });
  }

  /** Wait until they have heard everything you sent. False if it was cut off. */
  async played(): Promise<boolean> {
    if (this.socket.readyState !== this.socket.OPEN) return false;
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
        return this.onSound(message.media.payload);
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
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(JSON.stringify(message));
  }
}
