import { afterAll, beforeAll, it } from "vitest";

import { show, start, state } from "./harness.ts";
const MB = 2 ** 20;
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
it("whole file, one viewer", async () => {
  const f = await b.file(1, 200 * MB + 12345);
  show("sequential 200 MB", await b.reader({ kind: "seq", ...f }).done);
});
it("file whose footer starts just before a chunk boundary", async () => {
  // footerStart lands 40 kB below header + n * 1 MiB
  let size = 300 * MB;
  const fs = (s: number) =>
    s -
    Math.floor(Math.min(Math.max(s * 0.02, 16384), 10485760) / 131072) * 131072;
  while (262144 + Math.ceil((fs(size) - 262144) / MB) * MB - fs(size) !== 40000)
    size++;
  const f = await b.file(2, size);
  show(
    "end of file, 12% case",
    await b.reader({ kind: "seq", ...f, start: fs(size) - 60000, bs: 131072 })
      .done,
  );
});
it("tail by two viewers at once", async () => {
  const f = await b.file(3, 900 * MB);
  await b.ctl({ op: "reset" });
  const r = await b.reader({ kind: "tail", ...f, n: 3, len: 2 * MB }).done;
  show("three tails", r, {
    cdnMB: Math.round((await b.ctl({ op: "x" })).stats.bytes / MB),
  });
});
