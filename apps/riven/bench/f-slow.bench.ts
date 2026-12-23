import { afterAll, beforeAll, it } from "vitest";

import { show, start, state } from "./harness.ts";
const MB = 2 ** 20;
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
it("provider errors for 4 s", async () => {
  const f = await b.file(1, 400 * MB);
  await b.ctl({
    op: "fault",
    kind: "status",
    status: 503,
    until: Date.now() + 4000,
  });
  show("503 for 4 s", await b.reader({ kind: "seq", ...f, end: 20 * MB }).done);
});
it("answer slower than FUSE waits, with another viewer", async () => {
  const f = await b.file(2, 400 * MB),
    g = await b.file(3, 400 * MB);
  await b.ctl({
    op: "fault",
    kind: "headerDelay",
    id: 2,
    minStart: MB / 8,
    ms: 17000,
    times: 3,
  });
  const [slow, ok] = await Promise.all([
    b.reader({ kind: "seq", ...f, end: 8 * MB, bs: 131072 }).done,
    b.reader({ kind: "seq", ...g, end: 120 * MB, bps: 5e6, bs: 131072 }).done,
  ]);
  show("slow answer (17 s)", { slow, ok });
});
