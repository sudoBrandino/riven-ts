import Fuse from "@zkochan/fuse-native";
import assert from "node:assert";
import { setTimeout as sleep } from "node:timers/promises";

import { config } from "#vfs/config.ts";
import { FuseError } from "#vfs/errors/fuse-error.ts";
import { SeekDetectedError } from "#vfs/errors/seek-detected.ts";
import { StreamLostError } from "#vfs/errors/stream-lost.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { fdToCurrentStreamPositionMap } from "#vfs/utilities/file-handle-map.ts";
import { isClosedBySeek } from "#vfs/utilities/seek.ts";
import { getVfsOperationContext } from "#vfs/utilities/vfs-operation-context.ts";

import type { ChunkMetadata } from "#vfs/schemas/chunk.schema.ts";
import type { Buffer } from "node:buffer";
import type BodyReadable from "undici/types/readable.ts";

interface WaitForChunkResponse {
  chunk: Buffer;
  fetchedFromCache: boolean;
}

export const waitForChunk = async (
  reader: BodyReadable.default,
  targetChunk: ChunkMetadata,
): Promise<WaitForChunkResponse> => {
  const { fd, context } = getVfsOperationContext("read");

  let chunk: Buffer | null = null;
  let fetchedFromCache = false;

  const timeoutSignal = AbortSignal.timeout(config.chunkTimeoutSeconds * 1000);

  const assertNoSeekDetected = () => {
    if (context.seekController.signal.aborted) {
      throw new SeekDetectedError(
        `Seek detected; aborting chunk request for chunk ${targetChunk.rangeLabel}`,
      );
    }
  };

  // Another read on this file descriptor may seek whilst this one waits on the shared stream
  const assertNotClosedBySeek = () => {
    if (isClosedBySeek(reader)) {
      throw new SeekDetectedError(
        `Stream closed by a seek; aborting chunk request for chunk ${targetChunk.rangeLabel}`,
      );
    }
  };

  // Check for a seek before reading, so that stream data is left for the retried read
  assertNoSeekDetected();

  while ((chunk = reader.read(targetChunk.size) as Buffer | null) === null) {
    assertNoSeekDetected();

    assertNotClosedBySeek();

    if (timeoutSignal.aborted) {
      throw new FuseError(
        Fuse.ETIMEDOUT,
        `Timed out waiting for chunk ${targetChunk.rangeLabel}`,
      );
    }

    // Wait a tick before trying to read again to prevent event loop blockages
    await sleep();

    // Check if the chunk got cached by another read whilst waiting
    // to prevent fetching the next chunk and returning it as the previous one
    const maybeCachedChunk = chunkCache.get(targetChunk.cacheKey);

    if (maybeCachedChunk) {
      chunk = maybeCachedChunk;
      fetchedFromCache = true;

      break;
    }

    assertNotClosedBySeek();

    if (reader.readableAborted || reader.readableEnded) {
      throw new StreamLostError(
        `Stream was lost before chunk could be read ${targetChunk.rangeLabel}`,
      );
    }
  }

  // Check for a seek again in case one was detected whilst waiting for the chunk
  assertNoSeekDetected();

  if (!fetchedFromCache) {
    assertNotClosedBySeek();

    // A stream that has ended returns whatever it has left, however little that is
    if (chunk.byteLength < targetChunk.size) {
      throw new StreamLostError(
        `Stream ended after ${chunk.byteLength.toString()} of ${targetChunk.size.toString()} bytes of chunk ${targetChunk.rangeLabel}`,
      );
    }

    assert.ok(
      context.currentStreamPosition !== undefined,
      "Current stream position should be defined when waiting for chunk",
    );

    fdToCurrentStreamPositionMap.set(
      fd,
      context.currentStreamPosition + chunk.byteLength,
    );
  }

  return {
    chunk,
    fetchedFromCache,
  };
};
