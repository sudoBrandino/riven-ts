import Fuse from "@zkochan/fuse-native";
import { request } from "undici";

import { config } from "#vfs/config.ts";
import { FuseError } from "#vfs/errors/fuse-error.ts";

import { refreshStreamLink } from "./refresh-stream-link.ts";

import type { MediaFileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";

/**
 * Client errors that say nothing about the link itself.
 */
const unrelatedClientErrors = new Set([408, 416, 429]);

const isLinkRejected = (statusCode: number) =>
  statusCode >= 400 &&
  statusCode < 500 &&
  !unrelatedClientErrors.has(statusCode);

/**
 * Requests a byte range of a file, getting a new stream link if the current one has expired.
 *
 * @param fileHandle The file to read from
 * @param range The range to request, without an end to request the rest of the file
 * @param signal Closes the response when aborted, even after this function has returned it
 */
export async function requestRange(
  fileHandle: MediaFileHandleMetadata,
  range: readonly [number, number | undefined],
  signal: AbortSignal,
) {
  const rangeHeader = `bytes=${range.join("-")}`;
  const responseTimeout = new AbortController();
  const timer = setTimeout(() => {
    responseTimeout.abort(
      new FuseError(Fuse.ETIMEDOUT, "The streaming service did not respond"),
    );
  }, config.responseTimeoutSeconds * 1000);

  const sendRequest = async (url: string) =>
    request(url, {
      highWaterMark: config.chunkSize,
      headers: {
        "accept-encoding": "identity",
        connection: "keep-alive",
        range: rangeHeader,
      },
      signal: AbortSignal.any([signal, responseTimeout.signal]),
    });

  try {
    const { url } = fileHandle;
    let response = await sendRequest(url);

    if (isLinkRejected(response.statusCode)) {
      // Error pages can be slow to arrive, so don't hold up the read for them
      void response.body.dump();

      // Another read of this file may have replaced the link already
      if (fileHandle.url === url) {
        fileHandle.url = await refreshStreamLink(fileHandle, url);
      }

      response = await sendRequest(fileHandle.url);
    }

    // Anything else holds something other than the file, e.g. an error page
    if (response.statusCode !== 206) {
      void response.body.dump();

      throw new FuseError(
        Fuse.EIO,
        `Request for ${rangeHeader} failed with status code ${response.statusCode.toString()}`,
      );
    }

    return response;
  } finally {
    clearTimeout(timer);
  }
}
