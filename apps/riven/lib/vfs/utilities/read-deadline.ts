import Fuse from "@zkochan/fuse-native";
import assert from "node:assert";

import { FuseError } from "#vfs/errors/fuse-error.ts";

const createTimeoutError = () =>
  new FuseError(Fuse.ETIMEDOUT, "Timed out waiting for the file's data");

/**
 * Fails the read once it has run out of time.
 */
export const assertInTime = (signal: AbortSignal) => {
  assert.ok(!signal.aborted, createTimeoutError());
};

/**
 * Waits for a promise until the read runs out of time.
 *
 * The promise itself carries on, so that later reads can still use its result.
 */
export async function waitInTime<T>(promise: Promise<T>, signal: AbortSignal) {
  const { promise: timedOut, reject } = Promise.withResolvers<never>();
  const onAbort = () => {
    reject(createTimeoutError());
  };

  assertInTime(signal);
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    return await Promise.race([promise, timedOut]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
