import { defineConfig } from "vitest/config";
const M = `/tmp/riven-bench-unused`;
export default defineConfig({
  test: {
    root: import.meta.dirname + "/..",
    include: ["bench/*.bench.ts"],
    testTimeout: 100_000,
    hookTimeout: 30_000,
    pool: "forks",
    fileParallelism: true,
    maxWorkers: 5,
    env: {
      RIVEN_SETTING__redisUrl: "redis://127.0.0.1:1",
      RIVEN_SETTING__databaseUrl: "postgres://x:x@127.0.0.1:1/x",
      RIVEN_SETTING__vfsMountPath: M,
      RIVEN_SETTING__adminUserCredentials: "a:b",
    },
  },
});
