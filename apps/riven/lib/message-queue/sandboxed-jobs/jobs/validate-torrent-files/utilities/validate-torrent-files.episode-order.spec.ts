import { expect } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { mapItemsToFiles } from "#message-queue/sandboxed-jobs/jobs/map-items-to-files/utilities/map-items-to-files.ts";

import { validateTorrentFiles } from "./validate-torrent-files.ts";

const TITLES = [
  "It's a Wonderful Cake",
  "For Whom the Cheese Melts",
  "Apple Family Values",
  "Crustacean Nation",
  "The Fungal Gourmet",
  "Crust Never Sleeps",
  "True Brew",
  "A Grind is a Terrible Thing to Waste",
  "Fry Hard",
  "Urban Preservation I: Jam Session",
];

const it = baseIt
  .extend("titledSeason", async ({ em, season }) => {
    const episodes = season.episodes
      .getItems()
      .toSorted((a, b) => a.number - b.number);

    em.persist(season);

    for (const [index, episode] of episodes.entries()) {
      em.assign(episode, { title: TITLES[index] ?? `Title ${String(index)}` });
    }

    await em.flush();

    return { season, episodes };
  })
  .extend(
    "match",
    ({ stream, titledSeason: { episodes } }) =>
      async (itemId: (typeof episodes)[number]["id"], names: string[]) => {
        const files = names.map((name) => ({
          name,
          path: `/${name}`,
          size: 1_000_000_000,
          link: "http://example.com/file",
        }));
        const matches = await validateTorrentFiles(
          itemId,
          stream.infoHash,
          mapItemsToFiles(files),
          false,
        );

        return Object.fromEntries(
          matches.map(({ matchedMediaItemId, name }) => [
            episodes.find(({ id }) => id === matchedMediaItemId)?.number,
            name,
          ]),
        );
      },
  );

it.beforeAll(({ gqlServer: _gqlServer }) => undefined);

const fileName = (number: number, title: string) =>
  `Good Eats S1E${number.toString()} ${title}.avi`;

const PACK_IN_OTHER_ORDER = [
  fileName(1, "It's A Wonderful Cake"),
  fileName(2, "For Whom The Cheese Melts"),
  fileName(3, "Apple Family Values"),
  fileName(4, "Crust Never Sleeps"),
  fileName(5, "Fry Hard"),
  fileName(6, "Urban Preservation I Jam Session"),
  fileName(7, "Crustacean Nation"),
  fileName(8, "True Brew"),
  fileName(9, "The Fungal Gourmet"),
  fileName(10, "A Grind Is A Terrible Thing To Waste"),
];

it("matches the files of a season by title when the pack follows another order", async ({
  match,
  titledSeason: { season },
}) => {
  await expect(match(season.id, PACK_IN_OTHER_ORDER)).resolves.toStrictEqual({
    1: fileName(1, "It's A Wonderful Cake"),
    2: fileName(2, "For Whom The Cheese Melts"),
    3: fileName(3, "Apple Family Values"),
    4: fileName(7, "Crustacean Nation"),
    5: fileName(9, "The Fungal Gourmet"),
    6: fileName(4, "Crust Never Sleeps"),
    7: fileName(8, "True Brew"),
    8: fileName(10, "A Grind Is A Terrible Thing To Waste"),
    9: fileName(5, "Fry Hard"),
    10: fileName(6, "Urban Preservation I Jam Session"),
  });
});

it("finds a single episode by title in a pack that follows another order", async ({
  match,
  titledSeason: { episodes },
}) => {
  expect.assert(episodes[8]);

  await expect(
    match(episodes[8].id, PACK_IN_OTHER_ORDER),
  ).resolves.toStrictEqual({ 9: fileName(5, "Fry Hard") });
});

it("does not take a file whose title belongs to another episode", async ({
  match,
  titledSeason: { episodes },
}) => {
  expect.assert(episodes[3]);

  await expect(
    match(
      episodes[3].id,
      PACK_IN_OTHER_ORDER.filter((name) => !name.includes("Crustacean")),
    ),
  ).rejects.toThrow("Expected at least 1 valid files, but found 0");
});

it.for([
  {
    reason: "only one file has another title",
    names: [fileName(4, "Fry Hard"), fileName(7, "True Brew")],
  },
  {
    reason: "the names hold more than the title",
    names: [
      fileName(4, "Fry Hard and True Brew"),
      fileName(5, "The True Brew Story"),
    ],
  },
  {
    reason: "the titles resemble those of the numbered episodes",
    names: [fileName(4, "Crust Never Sleeps"), fileName(4, "Nation True Brew")],
  },
  {
    reason: "two files have the same title",
    names: [fileName(4, "Fry Hard"), fileName(5, "Fry Hard")],
  },
  {
    reason: "there are no titles",
    names: ["Good.Eats.S01E04.1080p.WEB.mkv", "Good.Eats.S01E05.1080p.WEB.mkv"],
  },
])(
  "goes by number when $reason",
  async ({ names }, { match, titledSeason }) => {
    const [, , , episode] = titledSeason.episodes;

    expect.assert(episode);

    await expect(match(episode.id, names)).resolves.toStrictEqual({
      4: expect.stringMatching(/S0?1E0?4/u) as unknown,
    });
  },
);

it("goes by number when two episodes of the show have the title", async ({
  em,
  match,
  titledSeason: { episodes },
}) => {
  expect.assert(episodes[3] && episodes[4]);

  em.persist(episodes[4]);
  em.assign(episodes[4], { title: "Fry Hard" });

  await em.flush();

  await expect(
    match(episodes[3].id, [fileName(4, "Fry Hard"), fileName(6, "True Brew")]),
  ).resolves.toStrictEqual({ 4: fileName(4, "Fry Hard") });
});

it("gives a file with two episodes to both", async ({
  match,
  titledSeason: { episodes, season },
}) => {
  const shared = "Survivor.S01E04E05.720p.HDTV.x264-W4F.mkv";
  const names = [1, 2, 3, 6, 7, 8, 9, 10].map(
    (number) => `Survivor.S01E${number.toString().padStart(2, "0")}.720p.mkv`,
  );

  expect.assert(episodes[4]);

  await expect(match(episodes[4].id, [shared])).resolves.toStrictEqual({
    5: shared,
  });
  await expect(match(season.id, [...names, shared])).resolves.toMatchObject({
    4: shared,
    5: shared,
  });
});
