import { Episode, MediaItem, Season } from "@repo/util-plugin-sdk/dto/entities";

import { describe, expect } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";

import type { MediaItemState } from "@repo/util-plugin-sdk/dto/enums/media-item-state.enum";
import type { UUID } from "node:crypto";

const it = baseIt
  .extend(
    "setState",
    ({ em }) =>
      async (item: MediaItem, state: MediaItemState, failedAttempts = 0) => {
        // Bypasses the state subscriber, which would otherwise recompute the state on flush
        await em.nativeUpdate(
          MediaItem,
          { id: item.id },
          { state, failedScrapeAttempts: failedAttempts },
        );
      },
  )
  .extend("load", ({ em }) => {
    const fork = em.fork();

    return async (id: UUID) =>
      fork.findOneOrFail(MediaItem, id, { refresh: true });
  });

describe("retryMediaItem", () => {
  it("gives a failed season and its failed episodes a fresh set of attempts", async ({
    services: { mediaItemService },
    indexedShowContext: { indexedShow, seasons },
    setState,
    load,
  }) => {
    const [season] = seasons;

    expect.assert(season);

    const [failed, paused, untouched] = season.episodes;

    expect.assert(failed);
    expect.assert(paused);
    expect.assert(untouched);

    await setState(indexedShow, "failed", 10);
    await setState(season, "failed", 10);
    await setState(failed, "failed", 10);
    await setState(paused, "paused", 3);

    const retriedItems = await mediaItemService.retryMediaItem(
      await mediaItemService.getMediaItemById(season.id),
    );

    expect(new Set([...retriedItems].map(({ id }) => id))).toStrictEqual(
      new Set([failed.id, season.id, indexedShow.id]),
    );

    for (const { id } of [failed, season, indexedShow]) {
      await expect(load(id)).resolves.toMatchObject({
        state: "indexed",
        failedScrapeAttempts: 0,
      });
    }

    await expect(load(paused.id)).resolves.toMatchObject({
      state: "paused",
      failedScrapeAttempts: 3,
    });
  });

  it("keeps the streams of a failed movie", async ({
    services: { mediaItemService },
    scrapedMovieContext: { scrapedMovie },
    setState,
    load,
  }) => {
    await setState(scrapedMovie, "failed", 10);

    await mediaItemService.retryMediaItem(
      await mediaItemService.getMediaItemById(scrapedMovie.id),
    );

    const movie = await load(scrapedMovie.id);

    expect(movie.state).toBe("scraped");
    expect(movie.failedScrapeAttempts).toBe(0);

    await expect(movie.streams.loadCount()).resolves.toBe(
      scrapedMovie.streams.length,
    );
  });
});

describe("pauseMediaItem", () => {
  it("pauses the unfinished parts of a show, and keeps its files", async ({
    services: { mediaItemService },
    seeders: { seedPartiallyCompletedShow },
    em,
    load,
  }) => {
    const { show } = await seedPartiallyCompletedShow();
    const completedEpisodes = await em.count(Episode, {
      show,
      state: "completed",
    });

    await mediaItemService.pauseMediaItem(
      await mediaItemService.getMediaItemById(show.id),
    );

    await expect(load(show.id)).resolves.toMatchObject({ state: "paused" });

    const fork = em.fork();

    await expect(
      fork.count(Episode, { show: show.id, state: "completed" }),
    ).resolves.toBe(completedEpisodes);

    await expect(
      fork.count(Episode, {
        show: show.id,
        state: { $in: ["indexed", "scraped"] },
      }),
    ).resolves.toBe(0);

    await expect(
      mediaItemService.getItemsToProcess(show.id),
    ).resolves.toStrictEqual([]);
  });

  it("does not pause seasons that have not been requested", async ({
    services: { mediaItemService },
    seeders: { seedPartiallyRequestedShow },
    em,
  }) => {
    const { show } = await seedPartiallyRequestedShow();

    await em.nativeUpdate(
      MediaItem,
      { id: show.id },
      { state: "partially_completed" },
    );

    await mediaItemService.pauseMediaItem(
      await mediaItemService.getMediaItemById(show.id),
    );

    await expect(
      em
        .fork()
        .count(Season, { show: show.id, isRequested: false, state: "paused" }),
    ).resolves.toBe(0);
  });

  it("rejects an item that is already completed", async ({
    services: { mediaItemService },
    completedMovieContext: { completedMovie },
  }) => {
    await expect(
      mediaItemService.pauseMediaItem(completedMovie),
    ).rejects.toThrow("is completed and cannot be paused");
  });
});

describe("resumeMediaItem", () => {
  it("restores the states of a paused show", async ({
    services: { mediaItemService },
    seeders: { seedPartiallyCompletedShow },
    em,
  }) => {
    const { show } = await seedPartiallyCompletedShow();

    const getStates = async () => {
      const items = await em
        .fork()
        .find(
          MediaItem,
          { itemRequest: show.itemRequest.id },
          { orderBy: { fullTitle: "asc", id: "asc" } },
        );

      return items.map(({ id, state }) => ({ id, state }));
    };

    const originalStates = await getStates();

    await mediaItemService.pauseMediaItem(
      await mediaItemService.getMediaItemById(show.id),
    );

    await expect(getStates()).resolves.not.toStrictEqual(originalStates);

    await mediaItemService.resumeMediaItem(
      await mediaItemService.getMediaItemById(show.id),
    );

    await expect(getStates()).resolves.toStrictEqual(originalStates);
  });

  it("completes a paused movie that already has a file", async ({
    services: { mediaItemService },
    completedMovieContext: { completedMovie },
    setState,
    load,
  }) => {
    await setState(completedMovie, "paused");

    await mediaItemService.resumeMediaItem(
      await mediaItemService.getMediaItemById(completedMovie.id),
    );

    await expect(load(completedMovie.id)).resolves.toMatchObject({
      state: "completed",
    });
  });

  it("resumes the paused parents of an episode, but not its siblings", async ({
    services: { mediaItemService },
    indexedShowContext: { indexedShow, seasons },
    load,
  }) => {
    const [season] = seasons;

    expect.assert(season);

    const [episode, sibling] = season.episodes;

    expect.assert(episode);
    expect.assert(sibling);

    await mediaItemService.pauseMediaItem(
      await mediaItemService.getMediaItemById(indexedShow.id),
    );
    await mediaItemService.resumeMediaItem(
      await mediaItemService.getMediaItemById(episode.id),
    );

    for (const { id } of [episode, season, indexedShow]) {
      await expect(load(id)).resolves.toMatchObject({ state: "indexed" });
    }

    await expect(load(sibling.id)).resolves.toMatchObject({ state: "paused" });
  });

  it("rejects an item that is not paused", async ({
    services: { mediaItemService },
    indexedMovieContext: { indexedMovie },
  }) => {
    await expect(
      mediaItemService.resumeMediaItem(indexedMovie),
    ).rejects.toThrow("is indexed and cannot be resumed");
  });
});
