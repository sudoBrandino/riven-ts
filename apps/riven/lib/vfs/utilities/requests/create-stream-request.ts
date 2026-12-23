import Fuse from "@zkochan/fuse-native";
import { request } from "undici";

import { logger } from "#utilities/logger/logger.ts";
import { config } from "#vfs/config.ts";
import { FuseError } from "#vfs/errors/fuse-error.ts";
import {
  fdToCurrentStreamPositionMap,
  fdToResponsePromiseMap,
} from "#vfs/utilities/file-handle-map.ts";
import { getVfsOperationContext } from "#vfs/utilities/vfs-operation-context.ts";

/**
 * Requests a byte range, rejecting responses that hold something else (e.g. the error page of an expired link).
 */
async function requestRange(url: string, range: string) {
  const response = await request(url, {
    highWaterMark: config.chunkSize,
    headers: {
      "accept-encoding": "identity",
      connection: "keep-alive",
      range,
    },
  });

  if (response.statusCode !== 206) {
    // Error pages can be slow to arrive, so don't hold up the read for them
    void response.body.dump();

    throw new FuseError(
      Fuse.EIO,
      `Request for ${range} failed with status code ${response.statusCode.toString()}`,
    );
  }

  return response;
}

export async function createStreamRequest(
  url: string,
  [requestStart, requestEnd]: readonly [number, number | undefined],
) {
  const { fd } = getVfsOperationContext("read");
  const streamReaderPromise = requestRange(
    url,
    `bytes=${[requestStart, requestEnd].join("-")}`,
  );

  // If the request end is undefined, it means this is the main stream request.
  // Cache the promise to prevent multiple requests being made.
  if (requestEnd === undefined) {
    logger.silly(
      `Storing stream reader promise for fd ${fd.toString()} from position: ${requestStart.toString()}`,
    );

    fdToCurrentStreamPositionMap.set(fd, requestStart);
    fdToResponsePromiseMap.set(fd, streamReaderPromise);

    // Forget a failed request, so that the next read makes a new one
    streamReaderPromise.catch(() => {
      if (fdToResponsePromiseMap.get(fd) === streamReaderPromise) {
        fdToResponsePromiseMap.delete(fd);
        fdToCurrentStreamPositionMap.delete(fd);
      }
    });
  }

  return streamReaderPromise;
}
