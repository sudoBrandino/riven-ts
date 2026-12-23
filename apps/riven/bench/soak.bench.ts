// Long random run: SOAK_MINUTES (default 1) of viewers that play, seek and read tails while the CDN misbehaves.
import { appendFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";

import { show, start, state } from "./harness.ts";
const MB = 2 ** 20;
const minutes = Number(process.env.SOAK_MINUTES ?? 1);
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
it("soak", { timeout: (minutes + 3) * 60_000 }, async () => {
  let seed = Number(process.env.SOAK_SEED ?? Date.now() % 1e6);
  const first = seed;
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const files = await Promise.all(
    [1, 2, 3, 4].map((id) => b.file(id, (300 + id * 137) * MB + id * 4321)),
  );
  const until = Date.now() + minutes * 60_000;
  const total = {
    runs: 0,
    reads: 0,
    mb: 0,
    errors: 0,
    wrong: 0,
    short: 0,
    slowest: 0,
  };
  const samples: any[] = [];
  // One line per minute, and one at once per failed run, so a long soak shows an error when it happens.
  const progress = (kind: string, more: object = {}) => {
    if (process.env.SOAK_PROGRESS)
      appendFileSync(
        process.env.SOAK_PROGRESS,
        JSON.stringify({
          at: new Date().toISOString(),
          kind,
          ...total,
          mb: Math.round(total.mb),
          rssMB: Math.round(process.memoryUsage().rss / MB),
          ...more,
        }) + "\n",
      );
  };
  const ticker = setInterval(() => progress("minute"), 60_000);
  const viewer = async () => {
    while (Date.now() < until) {
      const f = files[rnd(files.length)]!;
      const at = rnd(200) * MB;
      const a = [
        { kind: "seq", start: at, end: at + (10 + rnd(60)) * MB, bs: 131072 },
        { kind: "seq", start: at, end: at + 20 * MB, bps: 6e6, bs: 131072 },
        { kind: "seek", seeks: 40, run: 1 + rnd(16) },
        { kind: "two", len: 15 * MB },
        { kind: "tail", n: 2, len: 12 * MB },
      ][rnd(5)]!;
      for (const r of await b.reader({ ...f, ...a, seed: rnd(1e6) }).done) {
        total.runs++;
        total.reads += r.reads;
        total.mb += r.mb;
        total.errors += r.nerr;
        total.slowest = Math.max(total.slowest, r.max);
        total.wrong += r.bad.filter((x: any) => x[3] === "WRONG").length;
        total.short += r.bad.filter((x: any) => x[3] === "short").length;
        if (r.nerr || r.nbad) {
          if (samples.length < 10) samples.push({ a, r });
          progress("ERROR", { a, r, log: state.log.slice(-20) });
        }
      }
    }
  };
  const trouble = async () => {
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 1500 + rnd(4000)));
      const id = 1 + rnd(4);
      const k = rnd(4);
      if (k === 0)
        await b.ctl({
          op: "fault",
          kind: "cut",
          id,
          openOnly: true,
          after: rnd(20 * MB),
          clean: rnd(2) === 1,
          times: 1,
        });
      if (k === 1)
        await b.ctl({
          op: "fault",
          kind: "stall",
          id,
          openOnly: true,
          after: rnd(10 * MB),
          ms: 60_000,
          times: 1,
        });
      // Stay outside config.streamLinkRetrySeconds (10 s) from link issue so soak tests real expirations, not the anti-flood cooldown
      if (
        k === 2 &&
        b.token(id) &&
        Date.now() - (state.issuedAt.get(String(id)) ?? 0) >= 12_000
      ) {
        await b.ctl({ op: "expire", token: b.token(id), cut: rnd(2) === 1 });
        if (rnd(2)) state.links.delete(String(id));
      }
      if (k === 3)
        await b.ctl({
          op: "fault",
          kind: "headerDelay",
          id,
          ms: rnd(3000),
          times: 2,
        });
    }
  };
  await Promise.all([...Array.from({ length: 6 }, viewer), trouble()]);
  clearInterval(ticker);
  progress("end", { seed: first });
  const errSummary: Record<string, number> = {};
  for (const l of state.log) {
    if (l.startsWith("error:")) {
      const k = l
        .replace(/\[.*?\]/g, "")
        .replace(/bytes=\d+-\d*/g, "bytes=X")
        .replace(/\d+/g, "N");
      errSummary[k] = (errSummary[k] ?? 0) + 1;
    }
  }
  show("soak", {
    seed: first,
    minutes,
    ...total,
    mb: Math.round(total.mb),
    rssMB: Math.round(process.memoryUsage().rss / MB),
    errSummary,
    samples,
  });
  expect(total.reads).toBeGreaterThan(0);
  expect({
    errors: total.errors,
    wrong: total.wrong,
    short: total.short,
  }).toStrictEqual({ errors: 0, wrong: 0, short: 0 });
});
