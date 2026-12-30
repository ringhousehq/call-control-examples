// What you send to Ringhouse, and what it sends you. Only the parts the demos use.

export type Nullable<T> = T | null;

/** Anything a person can hear: words we speak, a file on your server, or a sound you uploaded. */
export type Sound = { text: string; voice?: Voice } | { audioUrl: string } | { soundId: string };

/** From `GET /v1/voices`. Leave it out for the call's own voice. */
export type Voice = {
  id: string;
  speed?: "slower" | "a_little_slower" | "normal" | "a_little_faster" | "faster";
};

/** Someone to ring. */
export type Recipient =
  | { userId: string }
  | { memberGroupId: string }
  | { deskPhoneId: string }
  | { number: string };

export type Gather = {
  prompt?: Sound;
  /** Heard before the prompt when we ask again after a wrong key. */
  invalidPrompt?: Sound;
  /** The keys that may be pressed, such as "123". */
  validKeys?: string;
  minKeys?: number;
  maxKeys?: number;
  /** Stops early on this key. It is not part of the keys you get. */
  finishOnKey?: string;
  timeoutSeconds?: number;
  nextKeySeconds?: number;
  maxTries?: number;
};

export type Ring = {
  /** All rung at once. The first to answer talks to the person on the call. */
  to: Recipient[];
  ringSeconds?: number;
  /** Heard until someone picks up. */
  waitingAudio?: Sound;
  /** Once nobody you rang is left: end the call, or give you the person back. */
  whenTheyLeave?: "hang_up" | "continue";
};

export type Ai = {
  /** Leave out to let them speak first. */
  greeting?: string;
  instructions?: string;
  /** Leave out to use the AI receptionist set up on the number. */
  agent?: Agent;
};

/** An AI for one call. Nothing about it is saved. */
export type Agent = {
  /** From `GET /v1/voices?for=agent`. */
  voice?: { id: string };
  knowledge?: ({ type: "text"; content: string } | { type: "saved"; id: string })[];
  tools?: (TransferTool | WebhookTool)[];
};

/** Someone they can ask the AI for. */
export type TransferTool = { type: "transfer"; name: string; to: Recipient[] };

/** Something the AI looks up or does on your server while they talk. */
export type WebhookTool = {
  type: "webhook";
  name: string;
  /** When the AI should use it. */
  description: string;
  url: string;
  /** What the AI fills in. */
  parameters?: ToolParameter[];
};

/** One value a tool takes: text unless it says otherwise. A list has entries, each with its own fields. */
export type ToolParameter = ToolField | (Omit<ToolField, "kind"> & { kind: "list"; fields: ToolField[] });
export type ToolField = { name: string; description: string; kind?: "string" | "number" | "boolean"; required?: boolean };

export type PlaceCall = {
  to: string;
  record?: boolean;
  /** Comes back with every event. */
  metadata?: Record<string, unknown>;
  /** Made while the phone rings, so they start without a wait. */
  preloadAudio?: Sound[];
  /** For all speech on this call that names no other. */
  voice?: Voice;
  failoverUrl?: string;
  fallback?: Sound;
};

export type Capacity = {
  /** Calls up right now, both ways, ringing ones included. */
  running: number;
  /** Null when there is no limit. */
  limit: Nullable<number>;
};

export type Contact = { firstName: string; lastName: string };

type EventOf<Type extends string, Fields = {}> = {
  type: Type;
  callId: string;
  direction: "inbound" | "outbound";
  from: string;
  to: string;
  /** Counts up from 1 within a call. */
  sequence: number;
  metadata?: Record<string, unknown>;
} & Fields;

/** Sent when a command is over. */
type Ended<Name extends string, Reason extends string, Fields = {}> = EventOf<
  `${Name}.ended`,
  { commandId: string; reason: Reason | "interrupted" | "failed" | "call_ended" } & Fields
>;

export type CallEvent =
  | EventOf<"call.incoming", { contact: Nullable<Contact> }>
  | EventOf<"call.ringing">
  | EventOf<"call.answered">
  | EventOf<"participant.joined", { participantId: string }>
  | EventOf<"participant.left", { participantId: string; reason: string }>
  | EventOf<"call.ended", { reason: string }>
  | EventOf<"call.recording.completed", { url: string }>
  | EventOf<"call.cost", { currency: string; total: string }>
  | Ended<"say", "finished">
  | Ended<"play", "finished">
  | Ended<"gather", "finished" | "timed_out" | "invalid", { keys: string }>
  | Ended<
      "ring",
      "answered" | "no_answer" | "declined" | "nobody_available",
      /** Whoever answered, now talking to the person on the call. */
      { participantId: Nullable<string> }
    >
  | Ended<
      "ai",
      "finished" | "transfer_requested",
      { transferTo: Nullable<{ name: string; to: Recipient[] }> }
    >
  | Ended<"stream", "finished">
  | Ended<"hang_up", "finished">;

/** The event with this type. */
export type EventNamed<Type extends CallEvent["type"]> = Extract<CallEvent, { type: Type }>;
