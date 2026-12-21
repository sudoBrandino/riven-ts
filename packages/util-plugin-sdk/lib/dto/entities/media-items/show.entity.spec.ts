import { DateTime } from "luxon";
import { expect } from "vitest";

import { it as baseIt } from "../../../__tests__/test-context.ts";
import { Episode, ItemRequest, Season, Show } from "../index.ts";

import type { MediaItemState } from "../../enums/media-item-state.enum.ts";

const test = baseIt
  .extend("itemRequest", ({ em }) =>
    em.create(ItemRequest, {
      requestedBy: "@repo/plugin-test",
      state: "completed",
      type: "show",
    }),
  )
  .extend("show", async ({ em, itemRequest }) => {
    const show = em.create(Show, {
      title: "Test Show",
      fullTitle: "Test Show",
      contentRating: "tv-14",
      status: "ended",
      tvdbId: "1",
      itemRequest,
      isRequested: true,
      indexedAt: DateTime.utc().toJSDate(),
    });

    await em.flush();

    return show;
  });

test("getEpisodes() orders episodes by season number and then episode number", async ({
  em,
  show,
  itemRequest,
}) => {
  for (let seasonNumber = 1; seasonNumber <= 3; seasonNumber++) {
    const season = em.create(Season, {
      title: "Test Season",
      fullTitle: `Test Show - Season ${seasonNumber.toString()}`,
      isRequested: true,
      number: seasonNumber,
      show,
      itemRequest,
      tvdbId: "1",
      indexedAt: DateTime.utc().toJSDate(),
    });

    await em.flush();

    for (let episodeNumber = 1; episodeNumber <= 3; episodeNumber++) {
      const episode = em.create(Episode, {
        title: "Test Episode",
        number: episodeNumber,
        absoluteNumber: (seasonNumber - 1) * 3 + episodeNumber,
        fullTitle: `Test Show - Season ${seasonNumber.toString()} - Episode ${episodeNumber.toString()}`,
        isRequested: true,
        isSpecial: false,
        contentRating: "tv-14",
        indexedAt: DateTime.utc().toJSDate(),
        itemRequest,
        show,
        tvdbId: "1",
      });

      season.episodes.add(episode);
      show.episodes.add(episode);
    }

    show.seasons.add(season);
  }

  await em.flush();

  const episodes = await show.getEpisodes();

  expect(episodes).toStrictEqual([
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 1 - Episode 1"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 1 - Episode 2"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 1 - Episode 3"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 2 - Episode 1"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 2 - Episode 2"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 2 - Episode 3"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 3 - Episode 1"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 3 - Episode 2"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 3 - Episode 3"),
    }),
  ]);
});

test("getUnreleasedEpisodes() returns all unreleased episodes", async ({
  em,
  show,
  itemRequest,
}) => {
  const episodesPerSeason = 3;

  const season = em.create(Season, {
    title: "Test Season",
    fullTitle: `Test Show - Season 1`,
    isRequested: true,
    number: 1,
    show,
    itemRequest,
    tvdbId: "1",
    indexedAt: DateTime.utc().toJSDate(),
  });

  await em.flush();

  const seasonReleaseDate = DateTime.utc().minus({ weeks: 1 });

  for (
    let episodeNumber = 1;
    episodeNumber <= episodesPerSeason;
    episodeNumber++
  ) {
    const episode = em.create(Episode, {
      title: "Test Episode",
      number: episodeNumber,
      absoluteNumber: episodeNumber,
      fullTitle: `Test Show - Season 1 - Episode ${episodeNumber.toString()}`,
      isRequested: true,
      isSpecial: false,
      contentRating: "tv-14",
      indexedAt: DateTime.utc().toJSDate(),
      itemRequest,
      show,
      tvdbId: "1",
      releaseDate: seasonReleaseDate
        .plus({ weeks: episodeNumber - 1 })
        .toJSDate(),
      state: episodeNumber === 1 ? "indexed" : "unreleased",
    });

    season.episodes.add(episode);
    show.episodes.add(episode);
  }

  show.seasons.add(season);

  await em.flush();

  const unreleasedEpisodes = await show.getUnreleasedEpisodes();

  expect(unreleasedEpisodes).toStrictEqual([
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 1 - Episode 2"),
    }),
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 1 - Episode 3"),
    }),
  ]);
});

test("getNextAiringEpisode() returns the next airing episode", async ({
  em,
  show,
  itemRequest,
}) => {
  const episodesPerSeason = 3;

  const season = em.create(Season, {
    title: "Test Season",
    fullTitle: `Test Show - Season 1`,
    isRequested: true,
    number: 1,
    show,
    itemRequest,
    tvdbId: "1",
    indexedAt: DateTime.utc().toJSDate(),
  });

  await em.flush();

  const seasonReleaseDate = DateTime.utc().minus({ weeks: 1 });

  for (
    let episodeNumber = 1;
    episodeNumber <= episodesPerSeason;
    episodeNumber++
  ) {
    const episode = em.create(Episode, {
      title: "Test Episode",
      number: episodeNumber,
      absoluteNumber: episodeNumber,
      fullTitle: `Test Show - Season 1 - Episode ${episodeNumber.toString()}`,
      isRequested: true,
      isSpecial: false,
      contentRating: "tv-14",
      indexedAt: DateTime.utc().toJSDate(),
      itemRequest,
      show,
      tvdbId: "1",
      releaseDate: seasonReleaseDate
        .plus({ weeks: episodeNumber - 1 })
        .toJSDate(),
      state: episodeNumber === 1 ? "indexed" : "unreleased",
    });

    season.episodes.add(episode);
    show.episodes.add(episode);
  }

  show.seasons.add(season);

  await em.flush();

  const nextAiringEpisode = await show.getNextAiringEpisode();

  expect(nextAiringEpisode).toStrictEqual(
    expect.objectContaining({
      fullTitle: expect.stringContaining("Season 1 - Episode 2"),
    }),
  );
});

test("getNextAiringEpisode() returns null if there are no upcoming episodes", async ({
  em,
  show,
  itemRequest,
}) => {
  const episodesPerSeason = 3;

  const season = em.create(Season, {
    title: "Test Season",
    fullTitle: `Test Show - Season 1`,
    isRequested: true,
    number: 1,
    show,
    itemRequest,
    tvdbId: "1",
    indexedAt: DateTime.utc().toJSDate(),
  });

  await em.flush();

  const seasonReleaseDate = DateTime.utc().minus({ years: 1 });

  for (
    let episodeNumber = 1;
    episodeNumber <= episodesPerSeason;
    episodeNumber++
  ) {
    const episode = em.create(Episode, {
      title: "Test Episode",
      number: episodeNumber,
      absoluteNumber: episodeNumber,
      fullTitle: `Test Show - Season 1 - Episode ${episodeNumber.toString()}`,
      isRequested: true,
      isSpecial: false,
      contentRating: "tv-14",
      indexedAt: DateTime.utc().toJSDate(),
      itemRequest,
      show,
      tvdbId: "1",
      releaseDate: seasonReleaseDate
        .plus({ weeks: episodeNumber - 1 })
        .toJSDate(),
      state: "indexed",
    });

    season.episodes.add(episode);
    show.episodes.add(episode);
  }

  show.seasons.add(season);

  await em.flush();

  const nextAiringEpisode = await show.getNextAiringEpisode();

  expect(nextAiringEpisode).toBeNull();
});

test.for<{
  name: string;
  seasonState: MediaItemState;
  episodeStates: MediaItemState[];
  expected: string[];
}>([
  {
    name: "the season when all of its episodes are released",
    seasonState: "indexed",
    episodeStates: ["completed", "indexed", "scraped"],
    expected: ["Test Show - Season 1"],
  },
  {
    name: "the pending episodes of a season that is still airing",
    seasonState: "indexed",
    episodeStates: [
      "completed",
      "failed",
      "paused",
      "indexed",
      "scraped",
      "unreleased",
    ],
    expected: [
      "Test Show - Season 1 - Episode 4",
      "Test Show - Season 1 - Episode 5",
    ],
  },
  {
    name: "the pending episodes of a failed season",
    seasonState: "failed",
    episodeStates: ["failed", "indexed"],
    expected: ["Test Show - Season 1 - Episode 2"],
  },
  {
    name: "nothing for a paused season",
    seasonState: "paused",
    episodeStates: ["paused", "indexed"],
    expected: [],
  },
])(
  "getIncompleteItems() returns $name",
  async (
    { seasonState, episodeStates, expected },
    { em, show, itemRequest },
  ) => {
    const season = em.create(Season, {
      title: "Test Season",
      fullTitle: "Test Show - Season 1",
      isRequested: true,
      number: 1,
      show,
      itemRequest,
      tvdbId: "1",
      indexedAt: DateTime.utc().toJSDate(),
      state: seasonState,
    });

    await em.flush();

    for (const [index, state] of episodeStates.entries()) {
      const episode = em.create(Episode, {
        title: "Test Episode",
        number: index + 1,
        absoluteNumber: index + 1,
        fullTitle: `Test Show - Season 1 - Episode ${(index + 1).toString()}`,
        isRequested: true,
        isSpecial: false,
        contentRating: "tv-14",
        indexedAt: DateTime.utc().toJSDate(),
        itemRequest,
        show,
        tvdbId: "1",
        releaseDate: DateTime.utc()
          .minus({ weeks: episodeStates.length - index })
          .toJSDate(),
        state,
      });

      season.episodes.add(episode);
      show.episodes.add(episode);
    }

    show.seasons.add(season);

    await em.flush();

    const incompleteItems = await show.getIncompleteItems();

    expect(incompleteItems.map(({ fullTitle }) => fullTitle)).toStrictEqual(
      expected,
    );
  },
);
