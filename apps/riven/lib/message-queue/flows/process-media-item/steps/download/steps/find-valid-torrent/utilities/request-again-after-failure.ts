import { DateTime } from "luxon";

import { logger } from "#utilities/logger/logger.ts";

import type { Job, PluginJobNode } from "bullmq";

/**
 * How long a temporary failure is shared with other requests for the same thing, e.g. by the episodes of a season.
 */
const TEMPORARY_FAILURE_REUSE_MINUTES = 1;

/**
 * Adds a plugin job with a fixed ID, whose result is kept for hours and reused by later requests.
 *
 * A temporary failure is only reused for a minute. After that the kept job is replaced, so that a short outage of the
 * provider doesn't last for as long as the queue keeps the result.
 *
 * @param addJob Adds the job, or returns the existing one with the same ID
 * @param isTemporaryFailure Whether a finished job failed in a way that may not happen again
 */
export async function requestAgainAfterFailure<D, R>(
  addJob: () => Promise<PluginJobNode<D, R>>,
  isTemporaryFailure: (job: Job<D, R>) => boolean | Promise<boolean>,
) {
  const { job } = await addJob();

  if (
    job.finishedOn === undefined ||
    DateTime.fromMillis(job.finishedOn).plus({
      minutes: TEMPORARY_FAILURE_REUSE_MINUTES,
    }) > DateTime.utc() ||
    !(await isTemporaryFailure(job))
  ) {
    return job;
  }

  try {
    await job.remove();
  } catch (error) {
    // Another request has replaced the job in the meantime, so its result can be shared
    logger.debug(`Unable to replace ${job.name}: ${String(error)}`);
  }

  const { job: newJob } = await addJob();

  return newJob;
}
