import {
  MediaItemDownloadRequestedEvent,
  MediaItemDownloadRequestedResponse,
} from "@repo/util-plugin-sdk/schemas/events/media-item.download-requested.event";

import { flow } from "#message-queue/flows/producer.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";

import { getFailureReuseMinutes } from "./get-failure-reuse-minutes.ts";
import { addReusablePluginJob } from "./reusable-plugin-job.ts";

import type { JobContext } from "#message-queue/utilities/job-context.ts";
import type { ParentOptions } from "bullmq";

/**
 * Requests a download from a plugin, or reuses the result of an earlier request for the same torrent, unless that
 * failed in a way that may have passed.
 *
 * @returns The result, and the job that holds it for later requests
 */
export async function getPluginDownloadResult(
  infoHash: string,
  pluginName: string,
  provider: string | null,
  parent: ParentOptions,
  context: JobContext,
) {
  const job = await addReusablePluginJob(
    async () =>
      flow.addPluginJob(
        MediaItemDownloadRequestedEvent,
        MediaItemDownloadRequestedResponse,
        [
          `Download ${infoHash}`,
          ...(provider ? [`using ${provider}`] : []),
        ].join(" "),
        pluginName,
        { infoHash, provider },
        {
          jobId: [infoHash, pluginName, provider].filter(Boolean).join("-"),
          removeDependencyOnFailure: true,
          parent,
        },
        [],
        context,
      ),
    // A failed job is kept, because it is mostly an answer from the provider that the plugin cannot use
    async (finishedJob) =>
      (await finishedJob.isCompleted()) && !finishedJob.returnvalue.success
        ? getFailureReuseMinutes(finishedJob.returnvalue.statusCode)
        : null,
  );

  return { job, result: await runSingleJob(job) };
}
