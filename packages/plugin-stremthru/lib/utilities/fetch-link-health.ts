import { StatusCodes } from "@repo/util-plugin-sdk/utilities/status-codes";

const HEAD_TIMEOUT_MS = 5000;

const RANGE_REQUEST_TIMEOUT_MS = 10_000;

/**
 * Statuses that mean the server doesn't support HEAD requests,
 * rather than anything about the health of the link.
 */
const headUnsupportedStatusCodes = new Set<StatusCodes>([
  StatusCodes.METHOD_NOT_ALLOWED,
  StatusCodes.NOT_IMPLEMENTED,
]);

async function requestHead(link: string, headers: Record<string, string>) {
  try {
    return await fetch(link, {
      method: "HEAD",
      headers,
      signal: AbortSignal.timeout(HEAD_TIMEOUT_MS),
    });
  } catch {
    // Some CDNs never answer a HEAD request, but still serve range requests.
    return null;
  }
}

async function requestRange(link: string, headers: Record<string, string>) {
  try {
    return await fetch(link, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(RANGE_REQUEST_TIMEOUT_MS),
    });
  } catch {
    // The original error is dropped on purpose, as it can contain the link,
    // which grants access to the file.
    throw new Error("Stream link health check timed out or failed to connect");
  }
}

/**
 * Requests a stream link to find out its status, within a bounded time.
 *
 * Tries a HEAD request first, and falls back to requesting the first two bytes
 * when the server doesn't answer it or doesn't support it.
 *
 * @param link The stream link to check
 * @param userAgent The user agent to send with the requests
 * @returns The response, with its body already cancelled
 */
export async function fetchLinkHealth(link: string, userAgent: string) {
  const headers = { "user-agent": userAgent, range: "bytes=0-1" };
  const headResponse = await requestHead(link, headers);

  const response =
    headResponse && !headUnsupportedStatusCodes.has(headResponse.status)
      ? headResponse
      : await requestRange(link, headers);

  // Servers that ignore the range header respond with the entire file
  await response.body?.cancel();

  return response;
}
