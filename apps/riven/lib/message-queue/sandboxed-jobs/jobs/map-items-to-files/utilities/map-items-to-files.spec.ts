import { expect, it } from "vitest";

import { mapItemsToFiles } from "./map-items-to-files.ts";

it("maps movie files correctly", () => {
  const result = mapItemsToFiles([
    {
      name: "The Matrix 1999.mkv",
      path: "/The Matrix 1999.mkv",
      size: 1024,
    },
    {
      name: "Inception 2010.mkv",
      path: "/Inception 2010.mkv",
      size: 2048,
    },
  ]);

  expect(result).toStrictEqual({
    movies: {
      "0": {
        name: "The Matrix 1999.mkv",
        path: "/The Matrix 1999.mkv",
        size: 1024,
      },
      "1": {
        name: "Inception 2010.mkv",
        path: "/Inception 2010.mkv",
        size: 2048,
      },
    },
    episodes: {},
  });
});

it("maps episode files correctly", () => {
  const result = mapItemsToFiles([
    {
      name: "Breaking Bad S01E01.mkv",
      path: "/Breaking Bad S01E01.mkv",
      size: 1024,
    },
    {
      name: "Breaking Bad S01E02.mkv",
      path: "/Breaking Bad S01E02.mkv",
      size: 2048,
    },
  ]);

  expect(result).toStrictEqual({
    movies: {},
    episodes: {
      "1:1": {
        name: "Breaking Bad S01E01.mkv",
        path: "/Breaking Bad S01E01.mkv",
        size: 1024,
      },
      "1:2": {
        name: "Breaking Bad S01E02.mkv",
        path: "/Breaking Bad S01E02.mkv",
        size: 2048,
      },
    },
  });
});

it("handles mixed movie and episode files", () => {
  const result = mapItemsToFiles([
    {
      name: "The Matrix 1999.mkv",
      path: "/The Matrix 1999.mkv",
      size: 1024,
    },
    {
      name: "Breaking Bad S01E01.mkv",
      path: "/Breaking Bad S01E01.mkv",
      size: 1024,
    },
    {
      name: "Inception 2010.mkv",
      path: "/Inception 2010.mkv",
      size: 2048,
    },
  ]);

  expect(result).toStrictEqual({
    movies: {
      "0": {
        name: "The Matrix 1999.mkv",
        path: "/The Matrix 1999.mkv",
        size: 1024,
      },
      "1": {
        name: "Inception 2010.mkv",
        path: "/Inception 2010.mkv",
        size: 2048,
      },
    },
    episodes: {
      "1:1": {
        name: "Breaking Bad S01E01.mkv",
        path: "/Breaking Bad S01E01.mkv",
        size: 1024,
      },
    },
  });
});

it("skips files that fail to parse", () => {
  const result = mapItemsToFiles([
    {
      name: "The Matrix 1999.mkv",
      path: "/The Matrix 1999.mkv",
      size: 1024,
    },
    {
      name: '!"£$%^&(',
      path: '/!"£$%^&(',
      size: 1024,
    },
    {
      name: "Breaking Bad S01E01.mkv",
      path: "/Breaking Bad S01E01.mkv",
      size: 1024,
    },
  ]);

  expect(result).toStrictEqual({
    movies: {
      "0": {
        name: "The Matrix 1999.mkv",
        path: "/The Matrix 1999.mkv",
        size: 1024,
      },
    },
    episodes: {
      "1:1": {
        name: "Breaking Bad S01E01.mkv",
        path: "/Breaking Bad S01E01.mkv",
        size: 1024,
      },
    },
  });
});

it("handles absolute season numbering", () => {
  const result = mapItemsToFiles([
    {
      name: "Naruto 1025.mkv",
      path: "/Naruto 1025.mkv",
      size: 1024,
    },
  ]);

  expect(result).toStrictEqual({
    movies: {},
    episodes: {
      "abs:1025": {
        name: "Naruto 1025.mkv",
        path: "/Naruto 1025.mkv",
        size: 1024,
      },
    },
  });
});

it("returns empty result for empty input", () => {
  const result = mapItemsToFiles([]);

  expect(result).toStrictEqual({
    movies: {},
    episodes: {},
  });
});

it("maps MPEG files", () => {
  const file = {
    name: "Good Eats S01E01 Steak Your Claim.mpg",
    path: "/Good Eats S01E01 Steak Your Claim.mpg",
    size: 1024,
  };

  expect(mapItemsToFiles([file]).episodes).toStrictEqual({ "1:1": file });
});

it.for([
  ["survivor.s29E11E12.720p.HDTV.x264-W4F.mkv", ["29:11", "29:12"]],
  ["SpongeBob.SquarePants.S15E13-E14.A.Taste.mkv", ["15:13", "15:14"]],
  ["SpongeBob SquarePants S13E63-64 Big Top Flop.mkv", ["13:63", "13:64"]],
  ["Show.7x05-06.avi", ["7:5", "7:6"]],
  // Not two episodes
  ["Good Eats S02E04-5.1 audio.mkv", ["2:4"]],
  ["Show S01E05 - 06 Feet Under.mkv", ["1:5"]],
  ["Show.S01E01-E10.mkv", ["1:1"]],
  ["Show.S01E01-02-03.mkv", ["1:1"]],
  ["tvr-at-amfuj-s06e02-1080p.mkv", ["6:2"]],
] as const)("maps %s to its episodes", ([name, keys]) => {
  const { episodes } = mapItemsToFiles([{ name, path: `/${name}`, size: 1 }]);

  expect(Object.keys(episodes).toSorted()).toStrictEqual(keys);
});

it("does not take the range in a folder name for the episodes of a file", () => {
  const name = "Show S01E01.mkv";
  const { episodes } = mapItemsToFiles([
    { name, path: `/Show S01E01-E02/${name}`, size: 1 },
  ]);

  expect(Object.keys(episodes)).toStrictEqual(["1:1"]);
});

it("prefers an episode's own file over one that holds two episodes", () => {
  const own = { name: "Show S01E02.mkv", path: "/Show S01E02.mkv", size: 1 };
  const shared = {
    name: "Show S01E01E02.mkv",
    path: "/Show S01E01E02.mkv",
    size: 2,
  };

  const expected = { "1:1": shared, "1:2": own };

  expect(mapItemsToFiles([own, shared]).episodes).toStrictEqual(expected);
  expect(mapItemsToFiles([shared, own]).episodes).toStrictEqual(expected);
});
