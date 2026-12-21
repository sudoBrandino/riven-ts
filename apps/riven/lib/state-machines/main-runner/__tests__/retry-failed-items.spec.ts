import { MediaItem } from "@repo/util-plugin-sdk/dto/entities";

import { DateTime } from "luxon";
import { expect, vi } from "vitest";

import { flow } from "#message-queue/flows/producer.ts";

import { it } from "./helpers/test-context.ts";

it("enqueues failed media items for a fresh scrape before the pending ones", async ({
  actor,
  em,
  overrideRuntimeSettings,
  scrapedMovieContext: { scrapedMovie: failedMovie },
  seeders: { seedIndexedMovie },
}) => {
  const flowAddBulkSpy = vi.spyOn(flow, "addBulk").mockResolvedValue([]);

  const { movie: pendingMovie } = await seedIndexedMovie();

  await em.getRepository(MediaItem).nativeUpdate(failedMovie.id, {
    state: "failed",
    scrapedAt: DateTime.utc().minus({ days: 2 }).toJSDate(),
  });

  overrideRuntimeSettings({
    general: { scheduling: { retryFailedItemsIntervalSeconds: 86_400 } },
  });

  actor.start();

  await vi.waitFor(() => {
    const jobs = flowAddBulkSpy.mock.calls
      .flatMap(([flowJobs]) => flowJobs)
      .filter(({ queueName }) => queueName === "process-media-item");

    // The renewed movie is pending again, but its second job is dropped by the deduplication key
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toMatchObject({
      data: { mediaItem: { id: failedMovie.id }, step: "scrape" },
      opts: {
        delay: 0,
        deduplication: { id: `process-movie-${failedMovie.id}` },
      },
    });
    expect(jobs).toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          mediaItem: expect.objectContaining({ id: pendingMovie.id }),
        }),
      }),
    );
  });
});
