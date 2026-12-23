import {
  MediaItemDownloadRequestedEvent,
  MediaItemDownloadRequestedResponse,
} from "@repo/util-plugin-sdk/schemas/events/media-item.download-requested.event";

import { flow } from "#message-queue/flows/producer.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";

import { isTemporaryStatusCode } from "./is-temporary-status-code.ts";
import { requestAgainAfterFailure } from "./request-again-after-failure.ts";

import type { JobContext } from "#message-queue/utilities/job-context.ts";
import type { ParentOptions } from "bullmq";

/**
 * Requests a download from a plugin, or reuses the result of an earlier request for the same torrent, unless that
 * failed temporarily.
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
  const job = await requestAgainAfterFailure(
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
    // A plugin that fails, instead of returning a status code, had an answer that says the torrent is of no use
    async (finishedJob) =>
      (await finishedJob.isCompleted()) &&
      !finishedJob.returnvalue.success &&
      isTemporaryStatusCode(finishedJob.returnvalue.statusCode),
  );

  return { job, result: await runSingleJob(job) };
}
