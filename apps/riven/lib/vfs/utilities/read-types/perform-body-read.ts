import { benchmark } from "@repo/util-plugin-sdk/helpers/benchmark";

import Fuse from "@zkochan/fuse-native";
import assert from "node:assert";
import { Buffer } from "node:buffer";

import { logger } from "#utilities/logger/logger.ts";
import { FuseError } from "#vfs/errors/fuse-error.ts";
import { SeekDetectedError } from "#vfs/errors/seek-detected.ts";
import { StreamLostError } from "#vfs/errors/stream-lost.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { waitForChunk } from "#vfs/utilities/chunks/wait-for-chunk.ts";
import {
  fdToFileHandleMeta,
  fdToResponsePromiseMap,
} from "#vfs/utilities/file-handle-map.ts";
import { createStreamRequest } from "#vfs/utilities/requests/create-stream-request.ts";
import { replaceLostStream } from "#vfs/utilities/requests/replace-lost-stream.ts";
import { seek } from "#vfs/utilities/seek.ts";
import { getVfsOperationContext } from "#vfs/utilities/vfs-operation-context.ts";

import type { ChunkMetadata } from "#vfs/schemas/chunk.schema.ts";
import type { MediaFileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";
import type { Dispatcher } from "undici";

/**
 * Takes a chunk from the stream, unless another read has cached it by now.
 *
 * Chunks that came from the cache are still in the stream, so its position is checked for each chunk.
 */
async function takeChunk(
  body: Dispatcher.ResponseData["body"],
  targetChunk: ChunkMetadata,
) {
  const {
    fd,
    context: { currentStreamPosition },
  } = getVfsOperationContext("read");
  const cachedChunk = chunkCache.get(targetChunk.cacheKey);

  if (cachedChunk) {
    return { chunk: cachedChunk, fetchedFromCache: true };
  }

  const [start] = targetChunk.range;

  if (currentStreamPosition !== undefined && currentStreamPosition !== start) {
    const currentStream = await fdToResponsePromiseMap
      .get(fd)
      ?.catch(() => undefined);

    // Leave the stream alone if another read has already opened a new one
    if (currentStream?.body === body) {
      seek(currentStreamPosition, start);
    }

    throw new SeekDetectedError(
      `Stream is not at chunk ${targetChunk.rangeLabel}`,
    );
  }

  return waitForChunk(body, targetChunk);
}

/**
 * Reads a chunk, continuing on a new stream once if the current one is lost.
 */
async function readChunk(
  fileHandle: MediaFileHandleMetadata,
  body: Dispatcher.ResponseData["body"],
  targetChunk: ChunkMetadata,
) {
  const { fd } = getVfsOperationContext("read");

  try {
    return { ...(await takeChunk(body, targetChunk)), body };
  } catch (error) {
    // A file that was closed in the meantime needs no new stream
    if (!(error instanceof StreamLostError) || !fdToFileHandleMeta.has(fd)) {
      throw error;
    }
  }

  const replacement = await replaceLostStream(
    fileHandle,
    body,
    targetChunk.range[0],
  );

  return {
    ...(await takeChunk(replacement.body, targetChunk)),
    body: replacement.body,
  };
}

/**
 * Performs a body read for the given file descriptor and chunks.
 * This is used when there are missing chunks that need to be fetched
 * from the stream, which are then stitched together with any cached chunks.
 *
 * @param chunks The chunks that form the request
 * @returns The requests chunk data
 */
export async function performBodyRead(chunks: readonly ChunkMetadata[]) {
  const {
    fd,
    context: { fileHandleMetadata, currentStreamPosition, responsePromise },
  } = getVfsOperationContext("read");

  assert.ok(
    fileHandleMetadata.type !== "subtitle",
    new FuseError(
      Fuse.EIO,
      "Body read should not be performed for subtitle files",
    ),
  );

  const cachedChunksMetadata = chunks.filter((chunk) => chunk.isCached);
  const missingChunksMetadata = chunks.filter((chunk) => !chunk.isCached);

  if (!missingChunksMetadata[0]) {
    throw new FuseError(Fuse.EIO, "No missing chunks calculated");
  }

  logger.silly(
    [
      `Cached chunks: ${cachedChunksMetadata.map((chunk) => chunk.rangeLabel).join(", ") || "none"}`,
      `Missing chunks: ${missingChunksMetadata.map((chunk) => chunk.rangeLabel).join(", ")}`,
    ].join(" | "),
  );

  const [chunkAlignedStart] = missingChunksMetadata[0].range;

  if (currentStreamPosition && currentStreamPosition !== chunkAlignedStart) {
    seek(currentStreamPosition, chunkAlignedStart);
  }

  const streamReader =
    (await responsePromise) ??
    (await createStreamRequest(fileHandleMetadata.url, [
      chunkAlignedStart,
      undefined,
    ]));

  const { timeTaken, result } = await benchmark(async () => {
    const fetchedChunks = new Map<string, Buffer>();
    const fetchedChunksMetadata: ChunkMetadata[] = [];

    let bytesFetched = 0;
    let { body } = streamReader;

    for (const targetChunk of missingChunksMetadata) {
      const {
        chunk,
        fetchedFromCache,
        body: currentBody,
      } = await readChunk(fileHandleMetadata, body, targetChunk);

      body = currentBody;

      if (!fetchedFromCache) {
        logger.silly(`Fetched chunk ${targetChunk.rangeLabel}`);

        bytesFetched += chunk.byteLength;

        fetchedChunksMetadata.push(targetChunk);
      }

      fetchedChunks.set(targetChunk.cacheKey, chunk);

      chunkCache.set(targetChunk.cacheKey, chunk);
    }

    return {
      bytesFetched,
      fetchedChunks,
      fetchedChunksMetadata,
    };
  });

  const { bytesFetched, fetchedChunks, fetchedChunksMetadata } = result;

  if (fetchedChunksMetadata.length > 0) {
    const chunkLabels = fetchedChunksMetadata
      .map((chunk) => chunk.rangeLabel)
      .join(", ");

    logger.verbose(
      `Fetched ${bytesFetched.toString()} bytes from stream for chunks ${chunkLabels} in ${timeTaken.toFixed(2)}ms.`,
    );
  } else {
    const chunkLabels = chunks.map((chunk) => chunk.rangeLabel).join(", ");

    logger.silly(
      `Response was read from cache for fd ${fd.toString()} | chunks: ${chunkLabels} in ${timeTaken.toFixed(2)}ms.`,
    );
  }

  // Cached chunks can come before or after the fetched ones, so follow the order in the file
  return Buffer.concat(
    chunks.map(({ cacheKey }) => {
      const chunk = fetchedChunks.get(cacheKey) ?? chunkCache.get(cacheKey);

      if (!chunk) {
        throw new FuseError(
          Fuse.EIO,
          "Expected chunk to be cached after fetch",
        );
      }

      return chunk;
    }),
  );
}
