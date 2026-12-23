import { afterAll, beforeAll, it } from "vitest";

import { show, start, state } from "./harness.ts";
const MB = 2 ** 20;
let b: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  b = await start();
});
afterAll(async () => b.stop());
it("eight viewers", async () => {
  const rs = [];
  for (let i = 1; i <= 6; i++)
    rs.push(
      b.reader({
        kind: "seq",
        ...(await b.file(i, 900 * MB)),
        start: i * 7 * MB,
        end: i * 7 * MB + 60 * MB,
        bps: 5e6,
        bs: 131072,
      }),
    );
  const f = await b.file(1, 900 * MB);
  rs.push(
    b.reader({ kind: "seq", ...f, start: 9 * MB, end: 60 * MB, bps: 5e6 }),
    b.reader({ kind: "seek", ...f, seeks: 40 }),
  );
  show("eight viewers", await Promise.all(rs.map((r) => r.done)));
});
