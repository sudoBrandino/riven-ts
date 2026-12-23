import { Buffer } from "node:buffer";

import { withVfsOperationContext } from "#vfs/utilities/vfs-operation-context.ts";

import type { FileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";

interface ReadContextOptions {
  fd?: number;
  fileHandleMetadata?: FileHandleMetadata;
}

/**
 * Runs the callback inside a VFS read operation context for a media file.
 */
export const withReadContext = async <T>(
  callback: () => Promise<T> | T,
  {
    fd = 1,
    fileHandleMetadata = {
      type: "media",
      fileSize: 1024,
      filePath: "/movies/movie.mkv",
      fileBaseName: "movie.mkv",
      mediaEntryId: "3f0f5a0e-6a0f-4c1b-9d5e-0d6f3c1d2a4b",
      url: "http://example.com/movie.mkv",
    },
  }: ReadContextOptions = {},
) =>
  withVfsOperationContext(
    {
      operationName: "read",
      path: fileHandleMetadata.filePath,
      fd,
      buffer: Buffer.alloc(0),
      length: 0,
      position: 0,
      context: {
        fileHandleMetadata,
        previousReadPosition: undefined,
        signal: new AbortController().signal,
      },
    },
    async () => callback(),
  );
