// Many calls for a while, in both languages: npm run test:load [calls a second] [seconds]
// Says how fast events were answered, how much CPU and memory the server used, and whether anything was missed.
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { App, type AppName, LANGUAGES, type Language } from "./app.ts";
import { APPS, CASES } from "./cases.ts";

const CALLS_A_SECOND = Number(process.argv[2] ?? 50);
const SECONDS = Number(process.argv[3] ?? 20);

type Usage = { cpuSeconds: number; memoryMb: number };

/** What the server has used so far. */
function readUsage(pid: number): Usage {
  const [time, kilobytes] = execFileSync("ps", ["-o", "time=,rss=", "-p", String(pid)])
    .toString()
    .trim()
    .split(/\s+/);
  const cpuSeconds = time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return { cpuSeconds, memoryMb: Number(kilobytes) / 1024 };
}

const at = (sorted: number[], share: number) => sorted[Math.floor((sorted.length - 1) * share)] ?? 0;

async function load(language: Language, name: AppName) {
  const app = await App.start(language, name, { direction: "outbound" });
  const cases = CASES.filter((it) => it.app === name);
  const pid = app.pid;
  const wrong: string[] = [];
  let calls = 0;

  const play = async (n: number) => {
    const it = cases[n % cases.length];
    const call = app.ringhouse.call(it.script);
    await call.begin();
    await Promise.race([call.over, sleep(15_000)]);
    calls++;
    if (call.commands.join() !== it.commands.join()) wrong.push(`${it.name}: ${call.commands}`);
    wrong.push(...call.mistakes);
  };

  // The first calls load code and open connections, which is not what we measure.
  await Promise.all(Array.from({ length: 50 }, (_, n) => sleep(n * 10).then(() => play(n))));
  const before = readUsage(pid);
  const startedAt = Date.now();
  app.ringhouse.answerTimes.length = 0;
  const playing: Promise<void>[] = [];
  let halfway = before;
  for (let n = 0; n < CALLS_A_SECOND * SECONDS; n++) {
    await sleep(startedAt + (n * 1000) / CALLS_A_SECOND - Date.now());
    playing.push(play(n));
    if (n === Math.floor((CALLS_A_SECOND * SECONDS) / 2)) halfway = readUsage(pid);
  }
  await Promise.all(playing);
  const seconds = (Date.now() - startedAt) / 1000;
  const after = readUsage(pid);
  const times = app.ringhouse.answerTimes.sort((a, b) => a - b);
  await app.stop();

  console.log(
    `${language.padEnd(10)} ${name.padEnd(18)} ${calls} calls, ${times.length} events, ${wrong.length} wrong.`,
    `Events answered in ${at(times, 0.5).toFixed(1)} ms, 99% in ${at(times, 0.99).toFixed(1)} ms.`,
    `CPU ${(((after.cpuSeconds - before.cpuSeconds) / seconds) * 100).toFixed(0)}% of one core.`,
    `Memory ${before.memoryMb.toFixed(0)} → ${halfway.memoryMb.toFixed(0)} → ${after.memoryMb.toFixed(0)} MB`,
  );
  for (const line of wrong.slice(0, 5)) console.log("  ", line);
  return wrong.length;
}

let wrong = 0;
for (const name of APPS) for (const language of LANGUAGES) wrong += await load(language, name);
process.exit(wrong ? 1 : 0);
