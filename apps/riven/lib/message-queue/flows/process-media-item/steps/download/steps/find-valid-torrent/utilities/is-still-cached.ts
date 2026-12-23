import {
  MediaItemDownloadCacheCheckRequestedEvent,
  MediaItemDownloadCacheCheckRequestedResponse,
} from "@repo/util-plugin-sdk/schemas/events/media-item.download.cache-check-requested.event";

import { flow } from "#message-queue/flows/producer.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";
import { logger } from "#utilities/logger/logger.ts";

import type { JobContext } from "#message-queue/utilities/job-context.ts";

/**
 * Asks a provider again whether it has a torrent ready, after it could not find the torrent.
 *
 * The earlier cache check is no use here, because its result is kept for hours, both by the queue and by the HTTP cache.
 * This job has no ID of its own and skips the HTTP cache, so that it always asks the provider.
 *
 * @returns Whether the provider lists the torrent, or true if it cannot tell
 */
export async function isStillCached(
  infoHash: string,
  pluginName: string,
  provider: string | null,
  context: JobContext,
) {
  try {
    const node = await flow.addPluginJob(
      MediaItemDownloadCacheCheckRequestedEvent,
      MediaItemDownloadCacheCheckRequestedResponse,
      `Check again if ${infoHash} is cached`,
      pluginName,
      { infoHashes: [infoHash], provider, skipCache: true },
      { removeOnComplete: { age: 60 } },
      [],
      context,
    );
    const cachedFiles = await runSingleJob(node.job);

    return Boolean(cachedFiles[infoHash]?.length);
  } catch (error) {
    logger.debug(
      `Unable to check again if ${infoHash} is cached on ${pluginName}: ${String(error)}`,
    );

    return true;
  }
}
