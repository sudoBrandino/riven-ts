import { MediaItem } from "@repo/util-plugin-sdk/dto/entities";

import { DateTime } from "luxon";
import assert from "node:assert";
import { expect, vi } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { flow } from "#message-queue/flows/producer.ts";

import { retryFailedItems } from "./retry-failed-items.ts";

const it = baseIt
  .extend("addBulkSpy", () => vi.spyOn(flow, "addBulk").mockResolvedValue([]))
  .extend(
    "getEnqueuedJobs",
    ({ addBulkSpy }) =>
      () =>
        addBulkSpy.mock.calls.flatMap(([jobs]) => jobs),
  )
  .extend("failItems", ({ em }) => async (items: MediaItem[]) => {
    await em.getRepository(MediaItem).nativeUpdate(
      { id: { $in: items.map(({ id }) => id) } },
      {
        state: "failed",
        failedScrapeAttempts: 10,
        scrapedAt: DateTime.utc().minus({ days: 8 }).toJSDate(),
      },
    );
  })
  .extend("enableRetries", ({ overrideRuntimeSettings }) => () => {
    overrideRuntimeSettings({
      general: {
        scheduling: { retryFailedItemsIntervalSeconds: 7 * 24 * 60 * 60 },
      },
    });
  });

const scrapeJobFor = ({ id, type }: MediaItem) =>
  expect.objectContaining({
    data: expect.objectContaining({
      step: "scrape",
      mediaItem: expect.objectContaining({ id }),
    }),
    opts: expect.objectContaining({
      deduplication: { id: `process-${type}-${id}` },
    }),
  });

it("does nothing by default", async ({
  scrapedMovieContext: { scrapedMovie },
  failItems,
  getEnqueuedJobs,
  services: { retryLibraryService },
}) => {
  const renewSpy = vi.spyOn(retryLibraryService, "renewFailedItems");

  await failItems([scrapedMovie]);
  await retryFailedItems();

  expect(renewSpy).not.toHaveBeenCalled();
  expect(getEnqueuedJobs()).toStrictEqual([]);
});

it("enqueues every failed movie a minute after the previous one", async ({
  seeders: { seedScrapedMovie },
  enableRetries,
  failItems,
  getEnqueuedJobs,
}) => {
  const contexts = await seedScrapedMovie(3);
  const movies = contexts.map(({ movie }) => movie);

  await failItems(movies);

  enableRetries();

  await retryFailedItems();

  const jobs = getEnqueuedJobs();

  expect(jobs).toHaveLength(movies.length);
  expect(jobs).toStrictEqual(expect.arrayContaining(movies.map(scrapeJobFor)));
  expect(jobs.map(({ opts }) => opts?.delay)).toStrictEqual([
    0, 60_000, 120_000,
  ]);

  // The attempts have been renewed, so another run has nothing left to retry
  await retryFailedItems();

  expect(getEnqueuedJobs()).toHaveLength(movies.length);
});

it("enqueues a failed season once, without its episodes", async ({
  seeders: { seedPartiallyCompletedShow },
  enableRetries,
  failItems,
  getEnqueuedJobs,
}) => {
  const { seasons: [season] = [], episodes: [incompleteEpisode] = [] } =
    await seedPartiallyCompletedShow();

  assert.ok(season && incompleteEpisode);

  await failItems([season, incompleteEpisode]);

  enableRetries();

  await retryFailedItems();

  expect(getEnqueuedJobs()).toStrictEqual([scrapeJobFor(season)]);
});

it("skips the paused seasons of a failed show", async ({
  em,
  scrapedShowContext: {
    scrapedShow,
    seasons: [pausedSeason, ...otherSeasons],
  },
  enableRetries,
  failItems,
  getEnqueuedJobs,
}) => {
  assert.ok(pausedSeason);

  await failItems([scrapedShow]);
  await em
    .getRepository(MediaItem)
    .nativeUpdate(pausedSeason.id, { state: "paused" });

  enableRetries();

  await retryFailedItems();

  const jobs = getEnqueuedJobs();

  expect(jobs).toHaveLength(otherSeasons.length);
  expect(jobs).toStrictEqual(
    expect.arrayContaining(otherSeasons.map(scrapeJobFor)),
  );
});
