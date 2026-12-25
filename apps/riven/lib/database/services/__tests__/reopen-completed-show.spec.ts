import {
  Episode,
  ItemRequest,
  MediaEntry,
  Season,
  Show,
} from "@repo/util-plugin-sdk/dto/entities";
import { MediaItemIndexErrorIncorrectState } from "@repo/util-plugin-sdk/schemas/events/media-item.index.incorrect-state.event";

import { DateTime } from "luxon";
import { expect } from "vitest";

import { it } from "#__tests__/test-context.ts";

import type { ShowIndexData } from "../indexer/utilities/persist-show-indexer-data.ts";
import type { EntityManager } from "@mikro-orm/core";

/** The rows as they are live: request completed, show indexed, a new season without dates. */
async function arrange(
  em: EntityManager,
  {
    completedShow,
    seasons,
    episodes,
  }: { completedShow: Show; seasons: Season[]; episodes: Episode[] },
  status: "continuing" | "ended",
) {
  const next = Math.max(...seasons.map((season) => season.number)) + 1;

  await em.nativeUpdate(
    ItemRequest,
    { id: completedShow.itemRequest.id },
    {
      state: "completed",
      tvdbId: completedShow.tvdbId,
      seasons: [...seasons.map((season) => season.number), next],
    },
  );
  await em.nativeUpdate(
    Show,
    { id: completedShow.id },
    { state: "indexed", status },
  );

  const data: ShowIndexData = {
    id: completedShow.itemRequest.id,
    title: completedShow.title,
    imdbId: null,
    contentRating: "tv-14" as const,
    genres: [],
    type: "show" as const,
    network: null,
    status,
    seasons: Object.fromEntries([
      ...seasons.map((season) => [
        season.number,
        {
          number: season.number,
          title: null,
          episodes: episodes
            .filter((episode) => episode.season.id === season.id)
            .map((episode) => ({
              absoluteNumber: episode.absoluteNumber,
              contentRating: "tv-14" as const,
              number: episode.number,
              airedAt: DateTime.utc(2020, 1, 1).toISO(),
              title: episode.title,
              runtime: 30,
            })),
        },
      ]),
      [
        next,
        {
          number: next,
          title: null,
          episodes: [
            {
              absoluteNumber: null,
              contentRating: "tv-14" as const,
              number: 1,
              airedAt: DateTime.utc(2021, 1, 1).toISO(),
              title: "New",
              runtime: 30,
            },
          ],
        },
      ],
    ]),
  };

  return { data, next };
}

it("indexes a completed request of a running show", async ({
  em,
  completedShowContext,
  services: { indexerService },
}) => {
  const { completedShow } = completedShowContext;
  const { data, next } = await arrange(em, completedShowContext, "continuing");
  const files = async () => {
    const show = await em.fork().findOneOrFail(Show, completedShow.id);
    const entries = await show.getMediaEntries();

    return entries.map(({ id }) => id).toSorted();
  };
  const before = await files();

  expect(before).toHaveLength(completedShowContext.episodes.length);

  await expect(indexerService.indexItem(data)).resolves.toMatchObject({
    isReindex: true,
  });
  await expect(
    em.fork().findOneOrFail(Season, { show: completedShow.id, number: next }),
  ).resolves.toMatchObject({ isRequested: true, state: "indexed" });
  await expect(files()).resolves.toStrictEqual(before);
  await expect(
    em.fork().findOneOrFail(ItemRequest, completedShow.itemRequest.id),
  ).resolves.toMatchObject({ state: "ongoing" });
});

it("still refuses a completed request of an ended show", async ({
  em,
  completedShowContext,
  services: { indexerService },
}) => {
  const { data } = await arrange(em, completedShowContext, "ended");

  await expect(indexerService.indexItem(data)).rejects.toThrow(
    MediaItemIndexErrorIncorrectState,
  );
});

it("the library retry picks up completed requests of running shows only", async ({
  em,
  completedShowContext,
  services: { retryLibraryService },
}) => {
  const { completedShow } = completedShowContext;
  const ids = async () => {
    const requests = await retryLibraryService.getItemRequestsToRetry();

    return requests.map(({ id }) => id);
  };

  await arrange(em, completedShowContext, "continuing");
  await expect(ids()).resolves.toContain(completedShow.itemRequest.id);

  await em.nativeUpdate(Show, { id: completedShow.id }, { status: "ended" });
  await expect(ids()).resolves.not.toContain(completedShow.itemRequest.id);
});

it("a show that has ended since is looked up once and keeps its files", async ({
  em,
  completedShowContext,
  services: { indexerService, retryLibraryService },
}) => {
  const { completedShow, episodes } = completedShowContext;
  const { data } = await arrange(em, completedShowContext, "continuing");

  await indexerService.indexItem({ ...data, status: "ended" });

  const show = await em.fork().findOneOrFail(Show, completedShow.id);

  expect(show.status).toBe("ended");

  await expect(show.getMediaEntries()).resolves.toHaveLength(episodes.length);

  const { state } = await em
    .fork()
    .findOneOrFail(ItemRequest, completedShow.itemRequest.id);

  // The new season still has to come, so the request must stay open.
  expect(state).not.toBe("completed");

  const requests = await retryLibraryService.getItemRequestsToRetry();

  expect(requests.map(({ id }) => id)).toContain(completedShow.itemRequest.id);
});

it("only retries requested gaps, including undated placeholders", async ({
  em,
  completedShowContext,
  services: { retryLibraryService },
}) => {
  const { completedShow, episodes, seasons } = completedShowContext;
  const { id } = completedShow.itemRequest;
  const selected = async () => {
    const requests = await retryLibraryService.getItemRequestsToRetry();

    return requests.some((request) => request.id === id);
  };

  await arrange(em, completedShowContext, "continuing");
  await em.nativeUpdate(
    ItemRequest,
    { id },
    { seasons: seasons.map((season) => season.number) },
  );
  await expect(selected()).resolves.toBe(false);

  const [episode] = episodes;

  expect.assert(episode);

  await em.nativeDelete(MediaEntry, { mediaItem: episode.id });
  await em.nativeUpdate(
    Episode,
    { id: episode.id },
    { releaseDate: DateTime.utc().plus({ days: 1 }).toJSDate() },
  );
  await expect(selected()).resolves.toBe(false);
  await em.nativeUpdate(Episode, { id: episode.id }, { releaseDate: null });
  await expect(selected()).resolves.toBe(true);
  await em.nativeUpdate(
    Episode,
    { id: episode.id },
    { releaseDate: DateTime.utc(2020, 1, 1).toJSDate() },
  );
  await expect(selected()).resolves.toBe(true);
  await em.nativeUpdate(
    ItemRequest,
    { id },
    {
      seasons: seasons
        .filter((season) => season.id !== episode.season.id)
        .map((season) => season.number),
    },
  );
  await expect(selected()).resolves.toBe(false);
});
