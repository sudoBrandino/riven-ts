import { StatusCodes } from "@repo/util-plugin-sdk/utilities/status-codes";

const OUTAGE_REUSE_MINUTES = 1;

/**
 * A rate limit can last an hour without the provider saying so, and a plain server error can also mean that there is
 * something wrong with the torrent. Asking for either again soon would only use up more of the limit.
 */
const SLOW_RETRY_REUSE_MINUTES = 60;

/**
 * Gets how long the failure of a download can be shared with other requests for the same torrent.
 *
 * @returns The time in minutes, or null if the failure says something about the torrent and won't pass by itself
 */
export function getFailureReuseMinutes(statusCode: number) {
  if (
    statusCode === StatusCodes.TOO_MANY_REQUESTS.valueOf() ||
    statusCode === StatusCodes.INTERNAL_SERVER_ERROR.valueOf()
  ) {
    return SLOW_RETRY_REUSE_MINUTES;
  }

  if (
    statusCode > 500 ||
    statusCode === StatusCodes.REQUEST_TIMEOUT.valueOf()
  ) {
    return OUTAGE_REUSE_MINUTES;
  }

  return null;
}
