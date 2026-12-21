import type { ProcessMediaItemJob } from "#message-queue/flows/process-media-item/process-media-item.processor.ts";

/**
 * Counts the children that have failed since the job was enqueued.
 *
 * BullMQ keeps counting the children of earlier steps, so a step has to compare this
 * with the count from before it enqueued its own children.
 */
export async function countFailedChildren(
  job: Pick<ProcessMediaItemJob, "getDependenciesCount">,
) {
  const { ignored = 0 } = await job.getDependenciesCount({
    ignored: true,
  });

  return ignored;
}
