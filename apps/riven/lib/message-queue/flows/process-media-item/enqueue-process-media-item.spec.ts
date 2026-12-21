import { expect, vi } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { flow } from "#message-queue/flows/producer.ts";

import { enqueueProcessMediaItem } from "./enqueue-process-media-item.ts";

const it = baseIt.extend(
  "spyOnAddBulk",
  () => () => vi.spyOn(flow, "addBulk").mockResolvedValue([]),
);

it("enqueues an item that is not completed", async ({
  spyOnAddBulk,
  scrapedMovieContext: { scrapedMovie },
}) => {
  const addBulkSpy = spyOnAddBulk();

  await enqueueProcessMediaItem({ id: scrapedMovie.id });

  expect(addBulkSpy).toHaveBeenCalledExactlyOnceWith([
    expect.objectContaining({
      queueName: "process-media-item",
      opts: expect.objectContaining({
        deduplication: { id: `process-movie-${scrapedMovie.id}` },
      }),
    }),
  ]);
});

it("does not enqueue an item that is already completed", async ({
  spyOnAddBulk,
  completedMovieContext: { completedMovie },
}) => {
  const addBulkSpy = spyOnAddBulk();

  await enqueueProcessMediaItem({ id: completedMovie.id });

  expect(addBulkSpy).not.toHaveBeenCalled();
});
