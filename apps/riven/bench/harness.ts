// Real FUSE mount of this checkout's VFS over a fake CDN. No database, no Redis, no network beyond loopback.
import Fuse from "@zkochan/fuse-native";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { vi } from "vitest";

const S = vi.hoisted(() => ({
  entries: new Map<string, any>(),
  links: new Map<string, string>(),
  issuedAt: new Map<string, number>(),
  issue: null as any,
  log: [] as string[],
  linkRequests: 0,
}));
export const state = S;
const rec = (l: string) => (m: string, x?: any) => {
  if (l !== "silly" && l !== "verbose" && l !== "debug")
    S.log.push(`${l}: ${m} ${x?.err?.message ?? ""}`);
};
vi.mock("#utilities/logger/logger.ts", () => ({
  logger: Object.fromEntries(
    ["error", "warn", "info", "http", "verbose", "debug", "silly"].map((l) => [
      l,
      rec(l),
    ]),
  ),
}));
vi.mock("#utilities/logger/log-context.ts", () => ({
  withLogContext: async (_: any, cb: any) => cb(),
}));
vi.mock(
  "#message-queue/flows/request-stream-link/enqueue-request-stream-link.ts",
  () => ({ enqueueRequestStreamLink: async (p: any) => ({ job: p }) }),
);
vi.mock("#message-queue/utilities/run-single-job.ts", () => ({
  runSingleJob: async (job: any) => {
    S.linkRequests++;
    const l = await S.issue(job.mediaEntryId);
    S.links.set(job.mediaEntryId, l);
    return l;
  },
}));
vi.mock("#database/database.ts", () => ({
  services: {
    streamService: {
      getStreamLink: async (id: string) => S.links.get(id) ?? null,
      clearStreamLink: async (id: string) => void S.links.delete(id),
    },
    vfsService: {
      parsePath: (p: string) => ({
        pathType: "file",
        rawPath: p,
        base: path.basename(p),
      }),
      getMediaEntry: async (i: any) => S.entries.get(i.rawPath),
      getEntryStat: async (p: string) => {
        const e = S.entries.get(p);
        const d = new Date(1e12);
        return {
          ctime: d,
          mtime: d,
          atime: d,
          nlink: 1,
          uid: process.getuid!(),
          gid: process.getgid!(),
          size: e?.fileSize ?? 0,
          mode: e ? 0o100444 : 0o40755,
        };
      },
      getDirectoryEntryPaths: async () =>
        [...S.entries.keys()].map((x) => x.slice(1)),
    },
  },
}));

export async function start() {
  const { fuseOperations } = await import("#vfs/index.ts");
  const { config } = await import("#vfs/config.ts");
  const cdn = spawn("node", [path.join(import.meta.dirname, "cdn.mjs")], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise<string>((r) =>
    createInterface({ input: cdn.stdout }).once("line", r),
  );
  const mnt = await mkdtemp("/tmp/riven-bench-");
  const vfs = new Fuse(
    mnt,
    fuseOperations as any,
    {
      defaultPermissions: true as never,
      entryTimeout: 0,
      attrTimeout: 0,
      timeout: { open: config.openTimeoutSeconds * 1000 } as never,
    } as any,
  );
  await new Promise<void>((r, j) => vfs.mount((e: any) => (e ? j(e) : r())));
  const ctl = async (m: any): Promise<any> =>
    (
      await fetch(`http://127.0.0.1:${port}/ctl`, {
        method: "POST",
        body: JSON.stringify(m),
      })
    ).json();
  let n = 0;
  S.issue = async (id: string) => {
    const t = `t${++n}`;
    await ctl({ op: "token", token: t, valid: true });
    S.issuedAt.set(id, Date.now());
    return `http://127.0.0.1:${port}/f/${id}/${t}`;
  };
  return {
    ctl,
    mnt,
    async file(id: number, size: number, servedSize = size) {
      await ctl({ op: "file", id, size: servedSize });
      S.entries.set(`/v${id}.mkv`, {
        id: String(id),
        fileSize: size,
        mediaItem: { $: { fullTitle: `v${id}` } },
      });
      return { path: `${mnt}/v${id}.mkv`, fid: id };
    },
    reader(a: any) {
      const p = spawn(
        "python3",
        [path.join(import.meta.dirname, "reader.py"), JSON.stringify(a)],
        { stdio: ["pipe", "pipe", "inherit"] },
      );
      let paused!: () => void;
      const isPaused = new Promise<void>((r) => (paused = r));
      let last = "";
      createInterface({ input: p.stdout }).on("line", (l) =>
        l === "PAUSED" ? paused() : (last = l),
      );
      return {
        isPaused,
        resume: () => p.stdin.write("\n"),
        done: new Promise<any[]>((r) =>
          p.on("close", () => r(JSON.parse(last || "[]"))),
        ),
      };
    },
    token: (id: number) => S.links.get(String(id))?.split("/").pop(),
    async stop() {
      await new Promise<void>((r) => vfs.unmount(() => r()));
      cdn.kill();
      await rm(mnt, { recursive: true, force: true }).catch(() => {});
    },
  };
}
export const show = (name: string, r: any, extra: any = {}) => {
  process.stdout.write(
    `\n#### ${name}\n  ${JSON.stringify(r)}\n  ${JSON.stringify({ ...extra, linkRequests: S.linkRequests, log: S.log.slice(0, 5), logs: S.log.length })}\n`,
  );
  S.log.length = 0;
};
