import {
  MediaItemDownloadCacheCheckRequestedEvent,
  MediaItemDownloadCacheCheckRequestedResponse,
} from "@repo/util-plugin-sdk/schemas/events/media-item.download.cache-check-requested.event";

import { flow } from "#message-queue/flows/producer.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";

import { requestAgainAfterFailure } from "./request-again-after-failure.ts";

import type { JobContext } from "#message-queue/utilities/job-context.ts";
import type { ParentOptions } from "bullmq";

export async function getCachedTorrentFiles(
  pluginName: string,
  infoHashes: string[],
  parent: ParentOptions,
  provider: string | null,
  context: JobContext,
) {
  const providerLabel = provider ? ` on ${provider}` : "";
  const job = await requestAgainAfterFailure(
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
    // A plugin only fails when it got no answer from the provider
    async (failedJob) => failedJob.isFailed(),
  );

  return runSingleJob(job);
}
