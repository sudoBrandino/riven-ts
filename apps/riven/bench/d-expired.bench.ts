import { afterAll, beforeAll, it } from "vitest";

import { show, start, state } from "./harness.ts";
const MB = 2 ** 20;
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
it("link expires while paused, stream dropped", async () => {
  const f = await b.file(1, 400 * MB);
  const r = b.reader({ kind: "pause", ...f, first: 30 * MB, len: 40 * MB });
  await r.isPaused;
  await b.ctl({ op: "expire", token: b.token(1), cut: true });
  state.links.clear();
  r.resume();
  show("expired link, resume", await r.done);
});
it("link expires, then a seek", async () => {
  const f = await b.file(2, 900 * MB);
  const r = b.reader({
    kind: "pause",
    ...f,
    first: 30 * MB,
    resume: 500 * MB,
    len: 20 * MB,
  });
  await r.isPaused;
  await b.ctl({ op: "expire", token: b.token(2) });
  r.resume();
  show("expired link, seek", await r.done);
});
it("two viewers of one file, link expires", async () => {
  const f = await b.file(3, 900 * MB);
  const r = [40, 60].map((x) =>
    b.reader({ kind: "pause", ...f, first: x * MB, len: 20 * MB }),
  );
  await Promise.all(r.map((x) => x.isPaused));
  await b.ctl({ op: "expire", token: b.token(3), cut: true });
  state.links.clear();
  state.linkRequests = 0;
  r.forEach((x) => x.resume());
  show("expired link, two viewers", await Promise.all(r.map((x) => x.done)));
});
it("stale cached link from another open also expired", async () => {
  const f = await b.file(4, 400 * MB);
  const r1 = b.reader({
    kind: "pause",
    ...f,
    first: 4 * MB,
    resume: 100 * MB,
    len: 10 * MB,
  });
  await r1.isPaused;
  const t1 = b.token(4)!;
  await b.ctl({ op: "expire", token: t1, cut: true });
  state.links.delete("4");
  const r2 = b.reader({
    kind: "pause",
    ...f,
    first: 4 * MB,
    resume: 200 * MB,
    len: 10 * MB,
  });
  await r2.isPaused;
  const t2 = b.token(4)!;
  await b.ctl({ op: "expire", token: t2, cut: true });
  state.linkRequests = 0;
  r1.resume();
  r2.resume();
  show("expired link, stale cache", await Promise.all([r1.done, r2.done]));
});
