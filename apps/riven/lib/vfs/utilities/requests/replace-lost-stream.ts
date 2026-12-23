import { logger } from "#utilities/logger/logger.ts";

import { createStreamRequest } from "./create-stream-request.ts";

import type { MediaFileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";
import type { Dispatcher } from "undici";

const replacementStreams = new WeakMap<
  object,
  Promise<Dispatcher.ResponseData>
>();

/**
 * Opens a new stream in place of one that was lost before the end of the file.
 *
 * Reads waiting on the same stream all notice that it was lost, so they share its replacement.
 *
 * @param fileHandle The file being read
 * @param lostStream The body of the stream that was lost
 * @param start The position to continue from
 */
export async function replaceLostStream(
  fileHandle: MediaFileHandleMetadata,
  lostStream: object,
  start: number,
) {
  let replacement = replacementStreams.get(lostStream);

  if (!replacement) {
    logger.warn(
      `Stream for ${fileHandle.filePath} was lost; reopening it at ${start.toString()}`,
    );

    replacement = createStreamRequest(fileHandle.url, [start, undefined]);

    replacementStreams.set(lostStream, replacement);
  }

  return replacement;
}
