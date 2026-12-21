import { DateTime, Duration } from "@repo/util-plugin-sdk/helpers/dates";

import type { TorrentStateResponse } from "../schemas/torrent-state-response.schema.ts";
import type { TorrentStatus } from "../schemas/torrent-status.schema.ts";

/**
 * Statuses of a torrent that can't serve its files yet.
 *
 * `invalid` is included because StremThru also reports it while Real-Debrid is converting a magnet.
 */
const unfinishedStatuses = new Set<TorrentStatus>([
  "invalid",
  "queued",
  "downloading",
  "processing",
  "uploading",
]);

/**
 * Riven only keeps torrents that were downloaded when they were added, so an unfinished one was dropped by the store.
 * A store may still be restoring a recently added torrent though, so it gets two days to finish.
 */
const gracePeriod = Duration.fromObject({ days: 2 });

/**
 * Determines whether a torrent's state proves that the store can't serve its files any more.
 */
export function isDeadTorrent({
  status,
  added_at,
}: TorrentStateResponse["data"]) {
  if (status === "failed") {
    return true;
  }

  if (!unfinishedStatuses.has(status)) {
    return false;
  }

  const addedAt = DateTime.fromISO(added_at);

  // StremThru sends the Unix epoch or Go's zero time (year 1) when it doesn't know when the torrent was added
  const hasKnownAge = addedAt.toMillis() > 0;

  return hasKnownAge && addedAt < DateTime.utc().minus(gracePeriod);
}
