import { afterAll, beforeAll, it } from "vitest";

import { show, start, state } from "./harness.ts";
const MB = 2 ** 20;
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
it("random seeks on one descriptor", async () => {
  const f = await b.file(1, 900 * MB);
  show("120 seeks", await b.reader({ kind: "seek", ...f, seeks: 120 }).done);
});
it("two readers far apart on one descriptor", async () => {
  const f = await b.file(2, 900 * MB);
  await b.ctl({ op: "reset" });
  show(
    "two positions, one descriptor",
    await b.reader({ kind: "two", ...f, len: 24 * MB }).done,
    { requests: (await b.ctl({ op: "x" })).stats.requests },
  );
});
