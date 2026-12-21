import { MediaItem, Season } from "@repo/util-plugin-sdk/dto/entities";

import { DateTime } from "luxon";
import assert from "node:assert";
import { expect } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { getRuntimeSettings } from "#utilities/runtime-settings.ts";

import type { UUID } from "node:crypto";

const attemptedBefore = DateTime.utc().minus({ weeks: 1 }).toJSDate();
const beforeCutoff = DateTime.utc().minus({ weeks: 2 }).toJSDate();
const afterCutoff = DateTime.utc().minus({ days: 1 }).toJSDate();

const it = baseIt
  // Writes straight to the database, so that the state subscriber doesn't correct the given states.
  .extend(
    "updateItems",
    ({ em }) =>
      async (
        items: MediaItem[],
        data: Partial<
          Pick<
            MediaItem,
            "state" | "failedScrapeAttempts" | "scrapedAt" | "isRequested"
          >
        >,
      ) => {
        await em
          .getRepository(MediaItem)
          .nativeUpdate({ id: { $in: items.map(({ id }) => id) } }, data);
      },
  )
  .extend("failItems", ({ updateItems }) => {
    const { maximumFailedAttempts } = getRuntimeSettings().general.scraping;

    return async (items: MediaItem[], scrapedAt = beforeCutoff) =>
      updateItems(items, {
        state: "failed",
        failedScrapeAttempts: maximumFailedAttempts,
        scrapedAt,
      });
  })
  .extend(
    "getItem",
    ({ em }) =>
      async ({ id }: { id: UUID }) =>
        em
          .fork()
          .getRepository(MediaItem)
          .findOneOrFail(id, { populate: ["itemRequest"] }),
  );

it("gives a failed movie a new set of scrape attempts", async ({
  scrapedMovieContext: { scrapedMovie },
  failItems,
  getItem,
  services: { retryLibraryService },
}) => {
  await failItems([scrapedMovie]);

  const renewedItems =
    await retryLibraryService.renewFailedItems(attemptedBefore);

  expect(renewedItems.map(({ id }) => id)).toStrictEqual([scrapedMovie.id]);

  const movie = await getItem(scrapedMovie);

  expect(movie.failedScrapeAttempts).toBe(0);
  expect(movie.state).toBe("scraped");
  expect(movie.itemRequest.getEntity().state).toBe("processing");
  expect(movie.scrapedAt).toStrictEqual(beforeCutoff);
});

it.for([
  { reason: "was attempted recently", data: { scrapedAt: afterCutoff } },
  { reason: "is paused", data: { state: "paused" as const } },
  { reason: "is completed", data: { state: "completed" as const } },
  { reason: "is not requested", data: { isRequested: false } },
  { reason: "is unreleased", data: { releaseDate: null } },
])(
  "leaves a movie alone when it $reason",
  async (
    { data },
    {
      scrapedMovieContext: { scrapedMovie },
      failItems,
      updateItems,
      getItem,
      services: { retryLibraryService },
    },
  ) => {
    await failItems([scrapedMovie]);
    await updateItems([scrapedMovie], data);

    const { state, failedScrapeAttempts } = await getItem(scrapedMovie);

    await expect(
      retryLibraryService.renewFailedItems(attemptedBefore),
    ).resolves.toStrictEqual([]);

    await expect(getItem(scrapedMovie)).resolves.toMatchObject({
      state,
      failedScrapeAttempts,
    });
  },
);

it.for(["completed", "paused"] as const)(
  "doesn't write to a %s movie",
  async (
    state,
    {
      em,
      scrapedMovieContext: { scrapedMovie },
      failItems,
      updateItems,
      getItem,
      services: { retryLibraryService },
    },
  ) => {
    await failItems([scrapedMovie]);
    await updateItems([scrapedMovie], { state });

    // The column belongs to other item types, so a movie that has a value for it is seen as changed once it is loaded.
    await em
      .getConnection()
      .execute("update media_item set is_special = false");

    const { updatedAt } = await getItem(scrapedMovie);

    await retryLibraryService.renewFailedItems(attemptedBefore);

    await expect(getItem(scrapedMovie)).resolves.toMatchObject({
      state,
      updatedAt,
    });
  },
);

it("handles an unlimited number of scrape attempts", async ({
  overrideRuntimeSettings,
  scrapedMovieContext: { scrapedMovie },
  failItems,
  services: { retryLibraryService },
}) => {
  await failItems([scrapedMovie]);

  overrideRuntimeSettings({
    general: {
      scraping: { maximumFailedAttempts: Number.MAX_SAFE_INTEGER },
    },
  });

  const renewedItems =
    await retryLibraryService.renewFailedItems(attemptedBefore);

  expect(renewedItems.map(({ id }) => id)).toStrictEqual([scrapedMovie.id]);
});

it("renews everything below a failed show", async ({
  scrapedShowContext: {
    scrapedShow,
    seasons: [failedSeason, ...otherSeasons],
  },
  failItems,
  updateItems,
  getItem,
  services: { retryLibraryService },
}) => {
  assert.ok(failedSeason);

  const episodes = failedSeason.episodes.getItems();

  await failItems([scrapedShow, failedSeason]);
  await updateItems(episodes, { failedScrapeAttempts: 3 });

  const renewedItems =
    await retryLibraryService.renewFailedItems(attemptedBefore);

  expect(renewedItems.map(({ id }) => id)).toStrictEqual([scrapedShow.id]);

  for (const item of [
    scrapedShow,
    failedSeason,
    ...otherSeasons,
    ...episodes,
  ]) {
    const { state, failedScrapeAttempts } = await getItem(item);

    expect(state).not.toBe("failed");
    expect(failedScrapeAttempts).toBe(0);
  }
});

it("renews a partially completed season that ran out of attempts, but not its completed episodes", async ({
  seeders: { seedPartiallyCompletedShow },
  updateItems,
  getItem,
  services: { retryLibraryService },
}) => {
  const {
    show,
    seasons: [season] = [],
    episodes: [incompleteEpisode, completedEpisode] = [],
  } = await seedPartiallyCompletedShow();

  assert.ok(season && incompleteEpisode && completedEpisode);

  await updateItems([season, incompleteEpisode, completedEpisode], {
    failedScrapeAttempts: 10,
    scrapedAt: beforeCutoff,
  });

  const renewedItems =
    await retryLibraryService.renewFailedItems(attemptedBefore);

  expect(renewedItems.map(({ id }) => id)).toStrictEqual([show.id]);

  await expect(getItem(season)).resolves.toMatchObject({
    state: "partially_completed",
    failedScrapeAttempts: 0,
  });
  await expect(getItem(incompleteEpisode)).resolves.toMatchObject({
    state: "indexed",
    failedScrapeAttempts: 0,
  });
  await expect(getItem(completedEpisode)).resolves.toMatchObject({
    state: "completed",
    failedScrapeAttempts: 10,
  });
});

it("waits until none of the failed items in a season were attempted recently", async ({
  scrapedShowContext: {
    seasons: [season],
  },
  failItems,
  getItem,
  services: { retryLibraryService },
}) => {
  assert.ok(season);

  await failItems([season, ...season.episodes.getItems()]);
  await failItems(season.episodes.slice(0, 1), afterCutoff);

  await expect(
    retryLibraryService.renewFailedItems(attemptedBefore),
  ).resolves.toStrictEqual([]);

  await expect(getItem(season)).resolves.toMatchObject({ state: "failed" });
});

it("only renews the failed episode when its season still has attempts left", async ({
  scrapedShowContext: {
    seasons: [season],
  },
  failItems,
  updateItems,
  getItem,
  services: { retryLibraryService },
}) => {
  assert.ok(season);

  const [failedEpisode, otherEpisode] = season.episodes.getItems();

  assert.ok(failedEpisode && otherEpisode);

  await failItems([failedEpisode]);
  await updateItems([season, otherEpisode], { failedScrapeAttempts: 4 });

  await retryLibraryService.renewFailedItems(attemptedBefore);

  await expect(getItem(failedEpisode)).resolves.toMatchObject({
    state: "indexed",
    failedScrapeAttempts: 0,
  });
  await expect(getItem(season)).resolves.toMatchObject({
    failedScrapeAttempts: 4,
  });
  await expect(getItem(otherEpisode)).resolves.toMatchObject({
    failedScrapeAttempts: 4,
  });
});

it("doesn't renew anything below a paused season", async ({
  em,
  scrapedShowContext: { scrapedShow, seasons },
  failItems,
  updateItems,
  getItem,
  services: { retryLibraryService },
}) => {
  const [pausedSeason] = seasons;

  assert.ok(pausedSeason);

  const [episode] = pausedSeason.episodes;

  assert.ok(episode);

  await failItems([scrapedShow, episode]);
  await updateItems([pausedSeason], { state: "paused" });

  await retryLibraryService.renewFailedItems(attemptedBefore);

  await expect(getItem(episode)).resolves.toMatchObject({ state: "failed" });
  await expect(
    em.fork().getRepository(Season).findOneOrFail(pausedSeason.id),
  ).resolves.toMatchObject({ state: "paused" });
});
