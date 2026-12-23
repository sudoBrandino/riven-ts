import Fuse from "@zkochan/fuse-native";
import assert from "node:assert";
import { Buffer } from "node:buffer";

import { logger } from "#utilities/logger/logger.ts";
import { FuseError } from "#vfs/errors/fuse-error.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { createStreamRequest } from "#vfs/utilities/requests/create-stream-request.ts";

import { createChunkCacheKey } from "./create-chunk-cache-key.ts";

import type { MediaFileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";

export const fetchDiscreteByteRange = async (
  fileHandle: MediaFileHandleMetadata,
  [start, end]: readonly [number, number],
  shouldCache = true,
) => {
  const response = await createStreamRequest(fileHandle.url, [start, end]);
  const data = await response.body.arrayBuffer();
  const buffer = Buffer.from(data);

  // Reads may ask for more than the file has left
  const expectedBytes = Math.min(end, fileHandle.fileSize - 1) - start + 1;

  assert.ok(
    buffer.byteLength >= expectedBytes,
    new FuseError(
      Fuse.EIO,
      `Received ${buffer.byteLength.toString()} of ${expectedBytes.toString()} bytes for range ${start.toString()}-${end.toString()}`,
    ),
  );

  if (shouldCache) {
    logger.silly(
      `Caching discrete byte range ${start.toString()}-${end.toString()} (${buffer.byteLength.toString()} bytes) for file ${fileHandle.filePath}`,
    );

    chunkCache.set(
      createChunkCacheKey(fileHandle.originalFileName, start, end),
      buffer,
    );
  }

  return buffer;
};
