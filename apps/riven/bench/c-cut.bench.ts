import { afterAll, beforeAll, it } from "vitest";

import { show, start, state } from "./harness.ts";
const MB = 2 ** 20;
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
for (const [i, clean] of [false, true].entries())
  it("cut " + clean, async () => {
    const f = await b.file(i + 1, 400 * MB);
    for (const [k, at] of [3.3, 7.01, 12.6, 20, 31.9].entries())
      await b.ctl({
        op: "fault",
        kind: "cut",
        id: i + 1,
        openOnly: true,
        after: Math.round(at * MB),
        clean,
        times: 1,
      });
    show(
      "stream cut 5 times, " + (clean ? "clean end" : "connection reset"),
      await b.reader({ kind: "seq", ...f, end: 120 * MB }).done,
    );
  });
it("stall", async () => {
  const f = await b.file(5, 400 * MB);
  await b.ctl({
    op: "fault",
    kind: "stall",
    id: 5,
    openOnly: true,
    after: 20 * MB,
    ms: 60000,
    times: 1,
  });
  show(
    "stream goes silent once",
    await b.reader({ kind: "seq", ...f, end: 60 * MB, bs: 131072 }).done,
  );
});
