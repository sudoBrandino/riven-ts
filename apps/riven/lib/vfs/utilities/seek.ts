import { logger } from "#utilities/logger/logger.ts";

import {
  fdToCurrentStreamPositionMap,
  fdToResponsePromiseMap,
} from "./file-handle-map.ts";
import { getVfsOperationContext } from "./vfs-operation-context.ts";

const streamsClosedBySeek = new WeakSet();

/**
 * Whether a stream was closed because a read on the same file descriptor moved to a new position.
 */
export const isClosedBySeek = (stream: object) =>
  streamsClosedBySeek.has(stream);

/**
 * A request that failed has no stream to close, and the read that made it reports the error.
 */
const ignoreFailedRequest = () => undefined;

/**
 * Handles a stream seek when reusing an existing file descriptor.
 *
 * Closes the existing stream and opens a new one from the new position.
 *
 * @param from The previous stream position
 * @param to The new stream position
 */
export function seek(from: number, to: number) {
  const {
    fd,
    context: { responsePromise: initialResponsePromise, seekController },
  } = getVfsOperationContext("read");

  // The stream may have been replaced since the read started
  const responsePromise =
    fdToResponsePromiseMap.get(fd) ?? initialResponsePromise;

  logger.debug(
    `Seeking to new start position for fd ${fd.toString()} (${from.toString()} -> ${to.toString()})`,
  );

  // Drain without blocking. We don't want a slow or large stream to delay the reconnect.
  void responsePromise?.then(async ({ body }) => {
    // Other reads may still be waiting on this stream, and only this read has the seek controller
    streamsClosedBySeek.add(body);

    await body.dump();
  }, ignoreFailedRequest);

  fdToResponsePromiseMap.delete(fd);
  fdToCurrentStreamPositionMap.delete(fd);

  seekController.abort();
}
