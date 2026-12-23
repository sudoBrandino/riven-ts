import { setTimeout as sleep } from "node:timers/promises";

import { config } from "#vfs/config.ts";
import { StreamLostError } from "#vfs/errors/stream-lost.ts";
import { waitInTime } from "#vfs/utilities/read-deadline.ts";

import type { ChunkMetadata } from "#vfs/schemas/chunk.schema.ts";
import type { Buffer } from "node:buffer";
import type BodyReadable from "undici/types/readable.ts";

/**
 * Waits for the stream to receive more data or come to an end.
 *
 * @returns Whether anything happened before the stream was considered stalled
 */
async function waitForActivity(
  body: BodyReadable.default,
  signal?: AbortSignal,
) {
  const { promise: activity, resolve } = Promise.withResolvers<true>();
  const onActivity = () => {
    resolve(true);
  };
  const timer = new AbortController();
  const events = ["readable", "end", "error", "close"];

  for (const event of events) {
    body.on(event, onActivity);
  }

  const result = Promise.race([
    activity,
    sleep(config.stallTimeoutSeconds * 1000, false, { signal: timer.signal }),
  ]);

  try {
    return await (signal ? waitInTime(result, signal) : result);
  } finally {
    timer.abort();

    for (const event of events) {
      body.off(event, onActivity);
    }
  }
}

/**
 * Reads the next chunk from a stream that is positioned at the start of it.
 *
 * If the read runs out of time, the data received so far stays in the stream for the next read.
 */
export async function readStreamChunk(
  body: BodyReadable.default,
  { size, rangeLabel }: Pick<ChunkMetadata, "size" | "rangeLabel">,
  signal?: AbortSignal,
) {
  let chunk: Buffer | null = null;

  while ((chunk = body.read(size) as Buffer | null) === null) {
    if (body.destroyed || body.readableEnded) {
      throw new StreamLostError(
        `Stream was lost before chunk could be read ${rangeLabel}`,
      );
    }

    if (!(await waitForActivity(body, signal))) {
      throw new StreamLostError(
        `Stream stopped sending data before chunk could be read ${rangeLabel}`,
      );
    }
  }

  // A stream that has ended returns whatever it has left, however little that is
  if (chunk.byteLength < size) {
    throw new StreamLostError(
      `Stream ended after ${chunk.byteLength.toString()} of ${size.toString()} bytes of chunk ${rangeLabel}`,
    );
  }

  return chunk;
}
