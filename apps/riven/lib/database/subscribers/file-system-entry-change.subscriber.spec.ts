import { Movie } from "@repo/util-plugin-sdk/dto/entities";

import { expect } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { attrCache } from "#vfs/utilities/attr-cache.ts";

const path = "/movies/Movie (2020) {tmdb-1}/Movie (2020) {tmdb-1}.mkv";

const it = baseIt.extend("cacheAttributes", () => () => {
  attrCache.set(path, { size: 1 });
});

it("clears cached attributes when a media entry is created", async ({
  cacheAttributes,
  em,
  factories: { mediaEntryFactory },
  scrapedMovieContext: { scrapedMovie },
}) => {
  cacheAttributes();

  scrapedMovie.filesystemEntries.add(
    mediaEntryFactory.makeOne({ mediaItem: scrapedMovie }),
  );

  await em.persist(scrapedMovie).flush();

  expect(attrCache.has(path)).toBe(false);
});

it("clears cached attributes when a subtitle is created", async ({
  cacheAttributes,
  completedMovieContext: { completedMovie },
  services: { subtitlesService },
}) => {
  cacheAttributes();

  await subtitlesService.saveSubtitles(
    completedMovie.id,
    new Map([
      [
        "en",
        {
          language: "en",
          content: "Hello",
          fileHash: "hash",
          fileSize: 5,
          sourceProvider: "test-provider",
        },
      ],
    ]),
  );

  expect(attrCache.has(path)).toBe(false);
});

it.for([
  { entries: "loaded", populate: ["filesystemEntries"] },
  { entries: "referenced", populate: ["filesystemEntries:ref"] },
  { entries: "unloaded", populate: [] },
] as const)(
  "clears cached attributes when $entries entries are removed",
  async (
    { populate },
    { cacheAttributes, completedMovieContext: { completedMovie }, orm },
  ) => {
    const em = orm.em.fork();
    const movie = await em.findOneOrFail(Movie, completedMovie.id, {
      populate,
    });

    cacheAttributes();

    movie.filesystemEntries.removeAll();

    await em.flush();

    expect(attrCache.has(path)).toBe(false);
  },
);

it("keeps cached attributes until the transaction has committed", async ({
  cacheAttributes,
  completedMovieContext: { completedMovie },
  em,
}) => {
  cacheAttributes();

  await em.fork().transactional(async (transactionEm) => {
    const movie = await transactionEm.findOneOrFail(Movie, completedMovie.id, {
      populate: ["filesystemEntries:ref"],
    });

    movie.filesystemEntries.removeAll();

    await transactionEm.flush();

    expect(attrCache.has(path)).toBe(true);
  });

  expect(attrCache.has(path)).toBe(false);
});

it("keeps cached attributes when the transaction is rolled back", async ({
  cacheAttributes,
  completedMovieContext: { completedMovie },
  em,
}) => {
  cacheAttributes();

  await expect(
    em.fork().transactional(async (transactionEm) => {
      const movie = await transactionEm.findOneOrFail(
        Movie,
        completedMovie.id,
        { populate: ["filesystemEntries:ref"] },
      );

      movie.filesystemEntries.removeAll();

      await transactionEm.flush();

      throw new Error("Rollback");
    }),
  ).rejects.toThrow("Rollback");

  expect(attrCache.has(path)).toBe(true);
});

it("keeps cached attributes when only the media item changes", async ({
  cacheAttributes,
  completedMovieContext: { completedMovie },
  em,
}) => {
  cacheAttributes();

  em.persist(completedMovie).assign(completedMovie, { title: "New title" });

  await em.flush();

  expect(attrCache.has(path)).toBe(true);
});
