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

/** Draining an error body may reject if the connection closes or times out. */
const ignoreError = () => undefined;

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

    // At most two retries: a cached link from another open, then a newly requested link
    for (
      let attempt = 0;
      attempt < 2 && isLinkRejected(response.statusCode);
      attempt += 1
    ) {
      // Error pages can be slow to arrive, so don't hold up the read for them
      void response.body.dump().catch(ignoreError);

      const rejectedUrl = fileHandle.url;

      // Another read of this file may have replaced the link already
      if (attempt === 0 && rejectedUrl !== url) {
        response = await sendRequest(rejectedUrl);
        continue;
      }

      const nextUrl = await refreshStreamLink(fileHandle, rejectedUrl);

      if (nextUrl === rejectedUrl) {
        break;
      }

      fileHandle.url = nextUrl;
      response = await sendRequest(fileHandle.url);
    }

    // Anything else holds something other than the file, e.g. an error page
    if (response.statusCode !== 206) {
      void response.body.dump().catch(ignoreError);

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
