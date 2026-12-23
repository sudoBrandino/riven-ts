import { expect } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";

import { validateTorrentFiles } from "./validate-torrent-files.ts";

const it = baseIt.extend(
  "getMatchedFile",
  ({ em, indexedMovieContext: { indexedMovie }, stream }) =>
    async (
      movie: { title: string; year: number },
      files: Record<string, number>,
    ) => {
      indexedMovie.title = movie.title;
      indexedMovie.fullTitle = movie.title;
      indexedMovie.year = movie.year;

      await em.persist(indexedMovie).flush();

      const movies = Object.fromEntries(
        Object.entries(files).map(([name, gigabytes], index) => [
          index.toString(),
          {
            name,
            path: `/Complete Collection (1977-2021)/${name}`,
            size: gigabytes * 1_000_000_000,
            link: "http://example.com/file.mkv",
          },
        ]),
      );

      const [file] = await validateTorrentFiles(
        indexedMovie.id,
        stream.infoHash,
        { movies, episodes: {} },
        false,
      );

      return file?.name;
    },
);

it.beforeAll(({ gqlServer: _gqlServer }) => undefined);

it("picks the movie with the right year from a pack, not the largest", async ({
  getMatchedFile,
}) => {
  await expect(
    getMatchedFile(
      { title: "The Fast and the Furious", year: 2001 },
      {
        "2015. Fast & Furious 7 [Extended.Cut].mkv": 17,
        "2001. The Fast and the Furious.mkv": 11,
        "Bonus disc.mkv": 14,
      },
    ),
  ).resolves.toBe("2001. The Fast and the Furious.mkv");
});

it("picks the right movie from a pack with one from every year", async ({
  getMatchedFile,
}) => {
  await expect(
    getMatchedFile(
      { title: "The Lord of the Rings: The Two Towers", year: 2002 },
      {
        "The.Fellowship.of.the.Ring.2001.2160p.mkv": 30,
        "The.Two.Towers.2002.2160p.mkv": 32,
        "The.Return.of.the.King.2003.2160p.mkv": 36,
      },
    ),
  ).resolves.toBe("The.Two.Towers.2002.2160p.mkv");
});

it("rejects a torrent that only holds movies from other years", async ({
  getMatchedFile,
}) => {
  await expect(
    getMatchedFile(
      { title: "Star Wars", year: 1977 },
      { "Star Wars Episode VIII 2017 2160p HDR BluRay x265.mkv": 20 },
    ),
  ).rejects.toThrow("Expected at least 1 valid files, but found 0");
});

it.for([
  ["no year", "Star Wars", 1977, "Star.Wars.1080p.BluRay.x264.mkv"],
  ["a year either side", "Hit Man", 2024, "Hit.Man.2023.1080p.NF.WEB-DL.mkv"],
  [
    "only the year in its title",
    "Blade Runner 2049",
    2017,
    "Blade.Runner.2049.1080p.BluRay.mkv",
  ],
  [
    "a second year next to the right one",
    "Star Wars",
    1977,
    "Star.Wars.1977.Remastered.2019.1080p.mkv",
  ],
  [
    "a frame size that looks like a year",
    "Heat",
    1995,
    "Heat.1920x1080.BluRay.mkv",
  ],
  [
    "a spaced frame size that looks like a year",
    "Heat",
    1995,
    "Heat 1920 x 1080 BluRay.mkv",
  ],
  [
    "a checksum that starts like a year",
    "Akira",
    1988,
    "[Grp] Akira (BD 1080p) [2019F3A1].mkv",
  ],
] as const)(
  "accepts a file name with %s",
  async ([, title, year, fileName], { getMatchedFile }) => {
    await expect(
      getMatchedFile({ title, year }, { [fileName]: 8 }),
    ).resolves.toBe(fileName);
  },
);

it("still takes the largest file when no name has a year", async ({
  getMatchedFile,
}) => {
  await expect(
    getMatchedFile(
      { title: "Heat", year: 1995 },
      { "Heat sample.mkv": 1, "Heat.mkv": 9 },
    ),
  ).resolves.toBe("Heat.mkv");
});
