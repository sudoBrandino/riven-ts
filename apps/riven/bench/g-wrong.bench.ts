import { afterAll, beforeAll, it } from "vitest";

import { show, start } from "./harness.ts";
const MB = 2 ** 20;
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
it("real file shorter than stored", async () => {
  const f = await b.file(1, 300 * MB, 250 * MB + 777);
  show(
    "real file 50 MB shorter, read across its end",
    await b.reader({
      kind: "seq",
      ...f,
      start: 245 * MB,
      end: 252 * MB,
      bs: 131072,
    }).done,
  );
});
it("real file longer than stored", async () => {
  const f = await b.file(2, 300 * MB, 350 * MB);
  show(
    "real file 50 MB longer, read to stored end",
    await b.reader({ kind: "seq", ...f, start: 285 * MB, bs: 131072 }).done,
  );
});
