import Fuse from "@zkochan/fuse-native";

import { logger } from "#utilities/logger/logger.ts";
import { isFuseError } from "#vfs/errors/fuse-error.ts";
import {
  fdToFileHandleMeta,
  fdToFileStreamMap,
  fdToPreviousReadPositionMap,
  mediaEntryIdToFdCountMap,
  mediaEntryIdToFileChunkCalculationsMap,
} from "#vfs/utilities/file-handle-map.ts";
import {
  getVfsOperationContext,
  withVfsOperationContext,
} from "#vfs/utilities/vfs-operation-context.ts";
import { withVfsScope } from "#vfs/utilities/with-vfs-scope.ts";

import type { OPERATIONS } from "@zkochan/fuse-native";

/**
 * Decrements the file descriptor count for a file,
 * cleaning up the media entry based mappings once no file descriptors reference it.
 */
function releaseMediaEntry(mediaEntryId: string) {
  const nextFdCount = (mediaEntryIdToFdCountMap.get(mediaEntryId) ?? 1) - 1;

  if (nextFdCount > 0) {
    mediaEntryIdToFdCountMap.set(mediaEntryId, nextFdCount);

    return;
  }

  mediaEntryIdToFdCountMap.delete(mediaEntryId);

  // If there are no more file descriptors referencing this file,
  // we can clean up the media entry based mapping as well to free up memory.
  mediaEntryIdToFileChunkCalculationsMap.delete(mediaEntryId);
}

function release() {
  const { fd } = getVfsOperationContext("release");

  fdToFileStreamMap.get(fd)?.close();

  const fileHandleMeta = fdToFileHandleMeta.get(fd);

  // Clean up all fd-related mappings related to this file descriptor.
  // The chunk calculations map is intentionally omitted, as it can be reused by other
  // file descriptors opening the same file.
  for (const map of [
    fdToFileHandleMeta,
    fdToFileStreamMap,
    fdToPreviousReadPositionMap,
  ]) {
    map.delete(fd);
  }

  if (!fileHandleMeta) {
    logger.warn(
      `Released unknown file for fd ${fd.toString()}. It may have been already released or never opened successfully.`,
    );

    return;
  }

  // Subtitle file handles don't use the media entry based maps
  if (fileHandleMeta.type === "media") {
    releaseMediaEntry(fileHandleMeta.mediaEntryId);
  }

  logger.verbose(
    `Released "${fileHandleMeta.fileBaseName}" [fd=${fd.toString()}] successfully.`,
  );
}

export const releaseSync = function releaseSync(path, fd, callback) {
  void withVfsScope(async () =>
    withVfsOperationContext(
      { operationName: "release", path, fd },
      // eslint-disable-next-line typescript/require-await -- the context only accepts async callbacks
      async () => {
        release();

        process.nextTick(callback, 0);
      },
    ).catch((error: unknown) => {
      if (isFuseError(error)) {
        logger.error("VFS release FuseError", { err: error });

        process.nextTick(callback, error.errorCode);

        return;
      }

      logger.error(`Unexpected VFS release error for path: ${path}`, {
        err: error,
      });

      process.nextTick(callback, Fuse.EIO);
    }),
  );
} satisfies OPERATIONS["release"];
