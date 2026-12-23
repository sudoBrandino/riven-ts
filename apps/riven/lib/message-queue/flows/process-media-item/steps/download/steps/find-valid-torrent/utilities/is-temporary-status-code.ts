import { StatusCodes } from "@repo/util-plugin-sdk/utilities/status-codes";

const temporaryStatusCodes = new Set<number>([
  StatusCodes.REQUEST_TIMEOUT,
  StatusCodes.TOO_MANY_REQUESTS,
]);

/**
 * Checks if a status code describes the state of the provider, rather than that of the torrent.
 */
export function isTemporaryStatusCode(statusCode: number) {
  return statusCode >= 500 || temporaryStatusCodes.has(statusCode);
}
