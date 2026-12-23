import {
  MediaItemDownloadRequestedEvent,
  MediaItemDownloadRequestedResponse,
} from "@repo/util-plugin-sdk/schemas/events/media-item.download-requested.event";

import { Job } from "bullmq";
import { expect, vi } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";

import {
  addReusablePluginJob,
  removeCompletedJob,
} from "./reusable-plugin-job.ts";

const it = baseIt.extend("setup", async ({ createPluginWorker }) => {
  const { flow } = await import("#message-queue/flows/producer.ts");

  const download = vi
    .fn<() => Promise<unknown>>()
    .mockResolvedValue({ success: false, statusCode: 503 });

  const { worker } = createPluginWorker(
    "riven.media-item.download.requested",
    "@repo/plugin-test",
    download,
  );

  const request = async () =>
    addReusablePluginJob(
      async () =>
        flow.addPluginJob(
          MediaItemDownloadRequestedEvent,
          MediaItemDownloadRequestedResponse,
          "Download",
          "@repo/plugin-test",
          { infoHash: "a".repeat(40), provider: null },
          { jobId: "download" },
        ),
      async () => Promise.resolve(0),
    );

  return { download, request, worker };
});

it("replaces an outdated failure once when two requests find it at the same time", async ({
  setup: { download, request, worker },
}) => {
  await runSingleJob(await request());
  await worker.pause();

  const removeSpy = vi.spyOn(Job.prototype, "remove");
  const jobs = await Promise.all([request(), request()]);

  expect(removeSpy).toHaveBeenCalledOnce();

  worker.resume();

  await Promise.all(jobs.map(async (job) => runSingleJob(job)));

  expect(download).toHaveBeenCalledTimes(2);
});

it("does not remove a job that was added in place of the completed one", async ({
  setup: { request, worker },
}) => {
  const completedJob = await request();

  await runSingleJob(completedJob);
  await worker.pause();
  await removeCompletedJob(completedJob);

  const newJob = await request();

  await removeCompletedJob(completedJob);

  await expect(newJob.getState()).resolves.toBe("waiting");
});
