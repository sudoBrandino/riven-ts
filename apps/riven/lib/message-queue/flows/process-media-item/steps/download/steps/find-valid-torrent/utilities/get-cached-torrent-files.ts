import {
  MediaItemDownloadCacheCheckRequestedEvent,
  MediaItemDownloadCacheCheckRequestedResponse,
} from "@repo/util-plugin-sdk/schemas/events/media-item.download.cache-check-requested.event";

import { flow } from "#message-queue/flows/producer.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";

import { addReusablePluginJob } from "./reusable-plugin-job.ts";

import type { JobContext } from "#message-queue/utilities/job-context.ts";
import type { ParentOptions } from "bullmq";

/**
 * How long a failed check is shared with other requests for the same torrents.
 */
const FAILED_CHECK_REUSE_MINUTES = 1;

export async function getCachedTorrentFiles(
  pluginName: string,
  infoHashes: string[],
  parent: ParentOptions,
  provider: string | null,
  context: JobContext,
) {
  const providerLabel = provider ? ` on ${provider}` : "";
  const job = await addReusablePluginJob(
    async () =>
      flow.addPluginJob(
        MediaItemDownloadCacheCheckRequestedEvent,
        MediaItemDownloadCacheCheckRequestedResponse,
        `Find cached torrents for ${pluginName}${providerLabel}`,
        pluginName,
        { infoHashes, provider },
        {
          jobId: `${infoHashes.join(",")}-cache-check-${pluginName}-${provider ?? ""}`,
          removeDependencyOnFailure: true,
          parent,
        },
        [],
        context,
      ),
    async (finishedJob) =>
      (await finishedJob.isFailed()) ? FAILED_CHECK_REUSE_MINUTES : null,
  );

  return runSingleJob(job);
}
