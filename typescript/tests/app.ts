// Runs one of the example apps, in TypeScript or in Rust, against the pretend Ringhouse.
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PretendRinghouse, type Script, type Trouble } from "./pretend-ringhouse.ts";

/** What the pretend Ringhouse sends with each question from an AI. */
export const TOOLS_SECRET = "pretend-tools-secret";

export const LANGUAGES = ["TypeScript", "Rust"] as const;
export type Language = (typeof LANGUAGES)[number];
export type AppName =
  | "announcements"
  | "outbound-reminders"
  | "support-line"
  | "ai-assistant"
  | "delivery-dispatch"
  | "stream-audio"
  | "food-orders"
  | "tests/unawaited";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

export class App {
  /** Everything it printed. */
  output = "";
  readonly language: Language;
  readonly name: AppName;
  readonly ringhouse: PretendRinghouse;
  private readonly env: Record<string, string>;
  private process?: ChildProcess;

  /** Where the app answers an AI's tools. */
  get toolsUrl(): string {
    return `http://127.0.0.1:${this.env.TOOLS_PORT}`;
  }

  private constructor(
    language: Language,
    name: AppName,
    ringhouse: PretendRinghouse,
    env: Record<string, string>,
  ) {
    this.language = language;
    this.name = name;
    this.ringhouse = ringhouse;
    this.env = env;
  }

  /** Start the app, and wait until it listens. */
  static async start(
    language: Language,
    name: AppName,
    placed?: Script,
    troubleForPlaced: Trouble = {},
    lines: { limit?: number; linesTakenFirst?: number; env?: Record<string, string> } = {},
  ): Promise<App> {
    const ringhouse = new PretendRinghouse();
    ringhouse.limit = lines.limit ?? null;
    ringhouse.linesTakenFirst = lines.linesTakenFirst ?? 0;
    if (placed) ringhouse.scriptForPlaced = placed;
    ringhouse.troubleForPlaced = troubleForPlaced;
    const api = await ringhouse.start();
    const port = await freePort();
    const toolsPort = await freePort();
    ringhouse.appUrl = `http://127.0.0.1:${port}`;
    const app = new App(language, name, ringhouse, {
      PATH: process.env.PATH ?? "",
      PORT: String(port),
      PUBLIC_URL: ringhouse.appUrl,
      RINGHOUSE_API_URL: api,
      RINGHOUSE_API_KEY: "pretend",
      RINGHOUSE_NUMBER: "+233300000002",
      CUSTOMER_NUMBER: "+233200000001",
      CUSTOMER_NUMBERS: "+233200000001",
      CHECK_EVERY_SECONDS: "0.05",
      RIDER_NUMBER: "+233200000003",
      SUPERVISOR_NUMBER: "+233200000004",
      SUPERVISOR_AFTER_SECONDS: "1",
      TEAMMATE_EMAIL: "ama@acme.example",
      TEAM_GROUP: "Support",
      BACKUP_URL: "",
      TOOLS_PORT: String(toolsPort),
      TOOLS_URL: "https://tools.acme.example",
      RINGHOUSE_TOOLS_SECRET: TOOLS_SECRET,
      NODE_OPTIONS: `--expose-gc --import ${ROOT}typescript/tests/report-memory.ts`,
      ...lines.env,
    });
    await app.run();
    return app;
  }

  /** Start it again, after `kill`. */
  async run(): Promise<void> {
    const [program, file] =
      this.language === "Rust"
        ? [`${ROOT}rust/target/debug/${this.name}`]
        : [process.execPath, `${ROOT}typescript/${this.name}/index.ts`];
    const running = spawn(program, file ? [file] : [], { env: this.env, cwd: ROOT });
    this.process = running;
    await new Promise<void>((ready, failed) => {
      const hear = (data: Buffer) => {
        this.output += data;
        if (this.output.includes("Listening on port")) ready();
      };
      running.stdout.on("data", hear);
      running.stderr.on("data", hear);
      running.on("error", failed);
      running.on("exit", (code) => failed(new Error(`${this.name} stopped (${code}): ${this.output}`)));
    });
  }

  get isRunning(): boolean {
    return this.process?.exitCode === null && this.process.signalCode === null;
  }

  get pid(): number {
    return this.process?.pid ?? 0;
  }

  /** What a TypeScript app still holds in memory, in MB, once everything it can free is freed. */
  async readMemory(): Promise<number> {
    this.output = "";
    this.process?.kill("SIGUSR2");
    while (true) {
      const [, megabytes] = this.output.match(/Memory in use: (\S+) MB/) ?? [];
      if (megabytes) return Number(megabytes);
      await sleep(20);
    }
  }

  async kill(): Promise<void> {
    if (!this.isRunning) return;
    const gone = new Promise((resolve) => this.process?.once("exit", resolve));
    this.process?.kill("SIGKILL");
    await gone;
  }

  async stop(): Promise<void> {
    await this.kill();
    this.ringhouse.stop();
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const { port } = server.address() as AddressInfo;
  await new Promise((closed) => server.close(closed));
  return port;
}
