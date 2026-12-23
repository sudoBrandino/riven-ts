import { Mutex } from "es-toolkit";
import { DateTime } from "luxon";

import { logger } from "#utilities/logger/logger.ts";

import type { Job, PluginJobNode } from "bullmq";

/**
 * Jobs are removed by their ID, so without a lock one request could remove the job that another has just added in place
 * of a finished one. All of these requests are made by this process.
 */
const mutex = new Mutex();

async function withLock<T>(callback: () => Promise<T>) {
  await mutex.acquire();

  try {
    return await callback();
  } finally {
    mutex.release();
  }
}

/**
 * Adds a plugin job with a fixed ID, whose result is kept for hours and reused by later requests.
 *
 * A failure that may pass is only reused for a while. After that the kept job is replaced, so that a short outage of the
 * provider doesn't last for as long as the queue keeps the result.
 *
 * @param addJob Adds the job, or returns the existing one with the same ID
 * @param getReuseMinutes Gets how long a finished job can be reused, or null for as long as the queue keeps it
 */
export async function addReusablePluginJob<D, R>(
  addJob: () => Promise<PluginJobNode<D, R>>,
  getReuseMinutes: (job: Job<D, R>) => Promise<number | null>,
) {
  return withLock(async () => {
    const { job } = await addJob();

    if (job.finishedOn === undefined) {
      return job;
    }

    const reuseMinutes = await getReuseMinutes(job);

    if (
      reuseMinutes === null ||
      DateTime.fromMillis(job.finishedOn).plus({ minutes: reuseMinutes }) >
        DateTime.utc()
    ) {
      return job;
    }

    try {
      await job.remove();
    } catch (error) {
      logger.warn(
        `Unable to remove the failed job ${job.name}, so its result is used again: ${String(error)}`,
      );

      return job;
    }

    const { job: newJob } = await addJob();

    return newJob;
  });
}

/**
 * Removes a completed job, so that the next request for it reaches the plugin. A job that has already been added in its
 * place is left alone.
 */
export async function removeCompletedJob(job: Job) {
  await withLock(async () => {
    if (await job.isCompleted()) {
      await job.remove();
    }
  });
}
