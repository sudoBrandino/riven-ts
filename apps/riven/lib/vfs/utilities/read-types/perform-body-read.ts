import { benchmark } from "@repo/util-plugin-sdk/helpers/benchmark";

import Fuse from "@zkochan/fuse-native";
import assert from "node:assert";
import { Buffer } from "node:buffer";

import { logger } from "#utilities/logger/logger.ts";
import { FuseError } from "#vfs/errors/fuse-error.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { fdToFileStreamMap } from "#vfs/utilities/file-handle-map.ts";
import { FileStream } from "#vfs/utilities/file-stream.ts";
import { getVfsOperationContext } from "#vfs/utilities/vfs-operation-context.ts";

import type { ChunkMetadata } from "#vfs/schemas/chunk.schema.ts";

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
    context: { fileHandleMetadata, signal },
  } = getVfsOperationContext("read");

  assert.ok(
    fileHandleMetadata.type !== "subtitle",
    new FuseError(
      Fuse.EIO,
      "Body read should not be performed for subtitle files",
    ),
  );

  let fileStream = fdToFileStreamMap.get(fd);

  if (!fileStream) {
    fileStream = new FileStream(fileHandleMetadata);

    fdToFileStreamMap.set(fd, fileStream);
  }

  // Hold on to the cached chunks, as they can be evicted whilst waiting for the others
  const cachedChunks = chunks.map(({ cacheKey }) => chunkCache.get(cacheKey));

  const { timeTaken, result } = await benchmark(async () => {
    const data: Buffer[] = [];

    for (const [index, chunk] of chunks.entries()) {
      data.push(
        cachedChunks[index] ?? (await fileStream.readChunk(chunk, signal)),
      );
    }

    return Buffer.concat(data);
  });

  const chunkLabels = chunks
    .filter((_chunk, index) => !cachedChunks[index])
    .map((chunk) => chunk.rangeLabel)
    .join(", ");

  logger.verbose(
    `Read chunks ${chunkLabels} for fd ${fd.toString()} in ${timeTaken.toFixed(2)}ms.`,
  );

  return result;
}
