import { logger } from "#utilities/logger/logger.ts";
import { config } from "#vfs/config.ts";
import { StreamLostError } from "#vfs/errors/stream-lost.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { waitInTime } from "#vfs/utilities/read-deadline.ts";
import { requestRange } from "#vfs/utilities/requests/request-range.ts";

import { createChunkCacheKey } from "./create-chunk-cache-key.ts";
import { createChunkRangeLabel } from "./create-chunk-range-label.ts";
import { readStreamChunk } from "./read-stream-chunk.ts";

import type { MediaFileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";
import type { Buffer } from "node:buffer";

/**
 * Requests that are in progress for ranges that will be cached, by cache key.
 */
const pendingRanges = new Map<string, Promise<Buffer>>();

async function fetchRange(
  fileHandle: MediaFileHandleMetadata,
  [start, end]: readonly [number, number],
  signal?: AbortSignal,
) {
  // Reads may ask for more than the file has left
  const size = Math.min(end, fileHandle.fileSize - 1) - start + 1;
  const rangeLabel = createChunkRangeLabel([start, end]);

  for (let replacements = 0; ; replacements += 1) {
    const controller = new AbortController();

    try {
      const { body } = await requestRange(
        fileHandle,
        [start, end],
        AbortSignal.any([controller.signal, ...(signal ? [signal] : [])]),
      );

      return await readStreamChunk(body, { size, rangeLabel }, signal);
    } catch (error) {
      if (
        !(error instanceof StreamLostError) ||
        signal?.aborted ||
        replacements >= config.maxStreamReplacements
      ) {
        throw error;
      }

      logger.warn(
        `Range ${rangeLabel} for ${fileHandle.filePath} was lost; retrying`,
      );
    } finally {
      // Closes the connection if there is any data left
      controller.abort();
    }
  }
}

/**
 * Fetches a byte range without caching it.
 */
export const fetchDiscreteByteRange = async (
  fileHandle: MediaFileHandleMetadata,
  range: readonly [number, number],
  signal: AbortSignal,
) => waitInTime(fetchRange(fileHandle, range, signal), signal);

/**
 * Fetches a byte range and adds it to the chunk cache.
 *
 * Reads that need the same range at the same time share a single request, which carries on if one of them times out.
 */
export const fetchCachedByteRange = async (
  fileHandle: MediaFileHandleMetadata,
  range: readonly [number, number],
  signal: AbortSignal,
) => {
  const [start, end] = range;
  const cacheKey = createChunkCacheKey(fileHandle.mediaEntryId, start, end);
  let pendingRange = pendingRanges.get(cacheKey);

  if (!pendingRange) {
    pendingRange = fetchRange(fileHandle, range)
      .then((buffer) => {
        logger.silly(
          `Caching discrete byte range ${start.toString()}-${end.toString()} (${buffer.byteLength.toString()} bytes) for file ${fileHandle.filePath}`,
        );

        chunkCache.set(cacheKey, buffer);

        return buffer;
      })
      .finally(() => {
        pendingRanges.delete(cacheKey);
      });

    pendingRanges.set(cacheKey, pendingRange);
  }

  return waitInTime(pendingRange, signal);
};
