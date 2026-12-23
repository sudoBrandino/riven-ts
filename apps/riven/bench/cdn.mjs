// Fake CDN: deterministic bytes, switchable faults. POST /ctl {op,...}
import http from "node:http";
const PAGE = 4096;
const base = Buffer.alloc(PAGE);
for (let i = 0; i < PAGE; i++) base[i] = (i * 131 + 17) & 255;
function bytes(id, start, len) {
  const first = Math.floor(start / PAGE),
    last = Math.floor((start + len - 1) / PAGE);
  const b = Buffer.allocUnsafe((last - first + 1) * PAGE);
  for (let p = first; p <= last; p++) {
    const o = (p - first) * PAGE;
    base.copy(b, o);
    b.writeBigUInt64LE(BigInt(id), o);
    b.writeBigUInt64LE(BigInt(p), o + 8);
  }
  return b.subarray(start - first * PAGE, start - first * PAGE + len);
}
const files = new Map(); // id -> size (as served)
let tokens = new Map(); // token -> valid
let faults = []; // {kind, id?, minStart?, times, ...}
let stats = { requests: 0, bytes: 0, ranges: [] };
const live = new Set();
const take = (kind, id, start, open) => {
  const f = faults.find(
    (x) =>
      x.kind === kind &&
      x.times > 0 &&
      (x.id ?? id) === id &&
      start >= (x.minStart ?? 0) &&
      (!x.openOnly || open),
  );
  if (f) f.times--;
  return f;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
http
  .createServer(async (req, res) => {
    if (req.method === "POST") {
      let s = "";
      for await (const c of req) s += c;
      const m = JSON.parse(s);
      if (m.op === "file") files.set(m.id, m.size);
      if (m.op === "token") tokens.set(m.token, m.valid);
      if (m.op === "fault") faults.push({ times: 1, ...m });
      if (m.op === "reset") {
        faults = [];
        stats = { requests: 0, bytes: 0, ranges: [] };
      }
      if (m.op === "expire") {
        tokens.set(m.token, false);
        if (m.cut) for (const r of live) if (r.tok === m.token) r.res.destroy();
      }
      res.end(JSON.stringify({ stats, live: live.size, faults }));
      return;
    }
    const [, , ids, tok] = req.url.split("/");
    const id = Number(ids);
    const size = files.get(id);
    const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
    const start = m ? Number(m[1]) : 0;
    const open = !m?.[2];
    const end = m?.[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    stats.requests++;
    stats.ranges.push([id, start, open ? null : end]);
    await sleep(15);
    const d = take("headerDelay", id, start, open);
    if (d) await sleep(d.ms);
    const e = faults.find(
      (x) => x.kind === "status" && x.until > Date.now() && (x.id ?? id) === id,
    );
    if (e) {
      res.writeHead(e.status);
      res.end("unavailable");
      return;
    }
    if (!tokens.get(tok)) {
      res.writeHead(403, { "content-type": "text/html" });
      res.end("<h1>expired</h1>");
      return;
    }
    if (start >= size) {
      res.writeHead(416, { "content-range": `bytes */${size}` });
      res.end();
      return;
    }
    const cut = take("cut", id, start, open),
      stall = take("stall", id, start, open),
      thr = faults.find((x) => x.kind === "rate" && (x.id ?? id) === id);
    const h = {
      "content-range": `bytes ${start}-${end}/${size}`,
      "accept-ranges": "bytes",
    };
    if (cut?.clean) h.connection = "close";
    else h["content-length"] = end - start + 1;
    res.writeHead(206, h);
    const rec = { tok, res };
    live.add(rec);
    res.on("close", () => live.delete(rec));
    let p = start;
    const sent0 = Date.now();
    while (p <= end && !res.destroyed) {
      let n = Math.min(65536, end - p + 1);
      if (cut && p - start + n > cut.after) {
        n = cut.after - (p - start);
        if (n > 0) res.write(bytes(id, p, n));
        cut.clean ? res.end() : res.destroy();
        return;
      }
      if (stall && p - start >= stall.after) {
        await sleep(stall.ms);
        if (res.destroyed) return;
        stall.after = Infinity;
      }
      if (!res.write(bytes(id, p, n)))
        await new Promise((r) => {
          const f = () => {
            res.off("drain", f);
            res.off("close", f);
            r();
          };
          res.once("drain", f);
          res.once("close", f);
        });
      p += n;
      stats.bytes += n;
      if (thr) {
        const due = ((p - start) / thr.bps) * 1000 - (Date.now() - sent0);
        if (due > 5) await sleep(due);
      }
    }
    res.end();
  })
  .listen(0, "127.0.0.1", function () {
    console.log(this.address().port);
  });
