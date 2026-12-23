import { parseFilePath } from "@repo/util-rank-torrent-name";

import { gql } from "@apollo/client";
import chalk from "chalk";
import assert, { AssertionError } from "node:assert";

import { client } from "#graphql/apollo-client.ts";
import { MatchedFile } from "#message-queue/flows/process-media-item/steps/download/steps/find-valid-torrent/find-valid-torrent.schema.ts";
import { getSecondEpisodeNumber } from "#message-queue/sandboxed-jobs/jobs/map-items-to-files/utilities/get-second-episode-number.ts";
import { logger } from "#utilities/logger/logger.ts";
import { getRuntimeSettings } from "#utilities/runtime-settings.ts";

import { findTitledEpisodes, mayHaveTitles } from "./find-titled-episode.ts";

import type { MapItemsToFilesSandboxedJob } from "#message-queue/sandboxed-jobs/jobs/map-items-to-files/map-items-to-files.schema.ts";
import type {
  GetValidateTorrentFilesEpisodeQuery,
  GetValidateTorrentFilesEpisodeQueryVariables,
  GetValidateTorrentFilesItemQuery,
  GetValidateTorrentFilesItemQueryVariables,
  GetValidateTorrentFilesShowEpisodesQuery,
  GetValidateTorrentFilesShowEpisodesQueryVariables,
} from "./validate-torrent-files.typegen.ts";
import type { TypedDocumentNode } from "@apollo/client";
import type { UUID } from "node:crypto";

export class InvalidTorrentError extends Error {
  public override name = "InvalidTorrentError";
}

/**
 * Calculates the average bitrate of a file in kbps.
 *
 * @param fileSize The file size in bytes
 * @param runtime The runtime in minutes
 */
function calculateAverageBitrate(fileSize: number, runtime: number) {
  return (fileSize * 8) / (runtime * 60) / 1000;
}

const GET_VALIDATE_TORRENT_FILES_ITEM_QUERY: TypedDocumentNode<
  GetValidateTorrentFilesItemQuery,
  GetValidateTorrentFilesItemQueryVariables
> = gql`
  query GetValidateTorrentFilesItem($id: ID!) {
    mediaItemById(id: $id) {
      ... on MediaItem {
        fullTitle
        type
        expectedFileCount
        year
      }

      ... on ShowLikeMediaItem {
        tvdbId
      }

      ... on Movie {
        runtime
      }

      ... on Episode {
        id
        runtime
        imdbSeasonNumber
        imdbEpisodeNumber
        lookupKeys
        number
        season {
          number
          show {
            id
          }
        }
      }

      ... on Season {
        number
        show {
          id
        }
        episodes {
          id
          runtime
          imdbSeasonNumber
          imdbEpisodeNumber
          lookupKeys
        }
      }

      ... on Show {
        id
        status
        seasons {
          totalEpisodes
          episodes {
            id
            runtime
            imdbSeasonNumber
            imdbEpisodeNumber
            lookupKeys
          }
        }
      }
    }
  }
`;

const GET_VALIDATE_TORRENT_FILES_EPISODE_QUERY: TypedDocumentNode<
  GetValidateTorrentFilesEpisodeQuery,
  GetValidateTorrentFilesEpisodeQueryVariables
> = gql`
  query GetValidateTorrentFilesEpisode(
    $tvdbId: String!
    $episodeNumber: Int!
    $seasonNumber: Int
  ) {
    episode(
      tvdbId: $tvdbId
      episodeNumber: $episodeNumber
      seasonNumber: $seasonNumber
    ) {
      id
      number
      season {
        number
      }
      runtime
    }
  }
`;

const GET_VALIDATE_TORRENT_FILES_SHOW_EPISODES_QUERY: TypedDocumentNode<
  GetValidateTorrentFilesShowEpisodesQuery,
  GetValidateTorrentFilesShowEpisodesQueryVariables
> = gql`
  query GetValidateTorrentFilesShowEpisodes($id: ID!) {
    mediaItemById(id: $id) {
      ... on Show {
        id
        seasons(includeSpecials: true, includeUnrequestedSeasons: true) {
          id
          number
          episodes {
            id
            title
            number
            absoluteNumber
            imdbSeasonNumber
            imdbEpisodeNumber
            runtime
          }
        }
      }
    }
  }
`;

type ValidateTorrentFilesItem = NonNullable<
  GetValidateTorrentFilesItemQuery["mediaItemById"]
>;

type ShowLikeValidateTorrentFilesItem = Extract<
  ValidateTorrentFilesItem,
  { __typename: "Episode" | "Season" | "Show" }
>;

type TorrentFile = MapItemsToFilesSandboxedJob["output"]["movies"][string];

function logFileValidationFailure(file: TorrentFile, error: unknown) {
  const errorMessage = error instanceof Error ? error.message : String(error);

  logger.debug(
    `File ${chalk.bold(file.name)} failed validation: ${errorMessage}`,
  );
}

function getYears(value: string) {
  return [
    ...value.matchAll(/(?<![\da-z])(?:19|20)\d{2}(?![\da-z]| x \d)/giu),
  ].map(([year]) => Number(year));
}

/**
 * Returns the years in a movie's file name, without those in its title (e.g. 1917).
 */
function getFileYears(fileName: string, title: string) {
  const titleYears = new Set(getYears(title));

  return getYears(fileName).filter((year) => !titleYears.has(year));
}

/**
 * Compares the years in a file name with the movie's release year.
 *
 * @returns The years between the release and the closest year, or null if there is nothing to compare
 */
function getYearDifference(
  item: Extract<ValidateTorrentFilesItem, { __typename: "Movie" }>,
  file: TorrentFile,
) {
  const { year: releaseYear } = item;
  const fileYears = getFileYears(file.name, item.fullTitle);

  if (releaseYear == null || fileYears.length === 0) {
    return null;
  }

  return Math.min(...fileYears.map((year) => Math.abs(year - releaseYear)));
}

function getValidMovieFiles(
  item: Extract<ValidateTorrentFilesItem, { __typename: "Movie" }>,
  itemId: UUID,
  groupMap: Map<string, TorrentFile>,
  isCacheCheck: boolean,
): MatchedFile[] {
  const { scraping } = getRuntimeSettings().general;
  const files = groupMap
    .values()
    .toArray()
    .toSorted(
      (a, b) =>
        (getYearDifference(item, a) ?? Number.MAX_SAFE_INTEGER) -
          (getYearDifference(item, b) ?? Number.MAX_SAFE_INTEGER) ||
        b.size - a.size,
    );

  for (const file of files) {
    try {
      const parseData = parseFilePath(file.path);

      assert.ok(parseData.type === "movie", "File must be a movie");

      // Collection packs hold several movies, and the largest is often another one.
      // Release years can differ by one between countries.
      assert.ok(
        (getYearDifference(item, file) ?? 0) <= 1,
        `File must be from ${String(item.year)}`,
      );

      if (
        item.runtime &&
        (scraping.minimumAverageBitrateMovies ||
          scraping.maximumAverageBitrateMovies)
      ) {
        const bitrate = calculateAverageBitrate(file.size, item.runtime);

        if (scraping.minimumAverageBitrateMovies) {
          assert.ok(
            bitrate >= scraping.minimumAverageBitrateMovies,
            `File bitrate is ${bitrate.toString()}, under the configured minimum bitrate of ${scraping.minimumAverageBitrateMovies.toString()} for movies`,
          );
        }

        if (scraping.maximumAverageBitrateMovies) {
          assert.ok(
            bitrate <= scraping.maximumAverageBitrateMovies,
            `File bitrate is ${bitrate.toString()}, over the configured maximum bitrate of ${scraping.maximumAverageBitrateMovies.toString()} for movies`,
          );
        }
      }

      return [
        MatchedFile.parse({
          ...file,
          matchedMediaItemId: itemId,
          isCachedFile: isCacheCheck,
        }),
      ];
    } catch (error) {
      logFileValidationFailure(file, error);
    }
  }

  return [];
}

function getEpisodes(item: ShowLikeValidateTorrentFilesItem) {
  switch (item.__typename) {
    case "Episode": {
      return [item];
    }
    case "Season": {
      return item.episodes;
    }
    case "Show": {
      return item.seasons.flatMap((season) => season.episodes);
    }
  }
}

function getLookupKeys(item: ShowLikeValidateTorrentFilesItem) {
  return new Set(getEpisodes(item).flatMap((episode) => episode.lookupKeys));
}

/**
 * Finds the item's episode whose IMDb numbering matches a file's season and episode.
 *
 * Files named with IMDb numbering (e.g. S00E64 for an episode the indexer files as
 * S25E01) cannot be found by the indexer's numbering, and may even match a different
 * episode there.
 */
function findImdbNumberedEpisode(
  item: ShowLikeValidateTorrentFilesItem,
  seasonNumber: number | undefined,
  episodeNumber: number,
) {
  return getEpisodes(item).find(
    (episode) =>
      episode.imdbSeasonNumber != null &&
      episode.imdbSeasonNumber === seasonNumber &&
      episode.imdbEpisodeNumber === episodeNumber,
  );
}

/**
 * Looks up the episode with a file's season and episode in the indexer's numbering,
 * and checks that it belongs to the item.
 */
async function getIndexerNumberedEpisode(
  item: ShowLikeValidateTorrentFilesItem,
  seasonNumber: number | undefined,
  episodeNumber: number,
) {
  const episodeResult = await client.query({
    query: GET_VALIDATE_TORRENT_FILES_EPISODE_QUERY,
    variables: {
      tvdbId: item.tvdbId,
      episodeNumber,
      seasonNumber: seasonNumber ?? null,
    },
  });

  assert.ok(
    episodeResult.data?.episode,
    `File must correspond to a valid episode in ${item.fullTitle}`,
  );

  const { episode } = episodeResult.data;

  if (item.__typename === "Season") {
    assert.ok(
      episode.season.number === item.number,
      `File must correspond to a valid episode in ${item.fullTitle}`,
    );
  }

  if (item.__typename === "Episode") {
    assert.ok(
      episode.number === item.number &&
        episode.season.number === item.season.number,
      `Incorrect episode for ${item.fullTitle}`,
    );
  }

  return episode;
}

/**
 * Checks a file's bitrate against the configured limits for episodes.
 *
 * @param runtime The runtime of one episode in minutes
 */
function assertEpisodeBitrate(
  file: TorrentFile,
  runtime: number | null | undefined,
) {
  const { scraping } = getRuntimeSettings().general;

  if (
    !runtime ||
    (!scraping.minimumAverageBitrateEpisodes &&
      !scraping.maximumAverageBitrateEpisodes)
  ) {
    return;
  }

  const episodeCount = getSecondEpisodeNumber(file.path) === null ? 1 : 2;
  const bitrate = calculateAverageBitrate(file.size, runtime * episodeCount);

  if (scraping.minimumAverageBitrateEpisodes) {
    assert.ok(
      bitrate >= scraping.minimumAverageBitrateEpisodes,
      `File bitrate is ${bitrate.toString()}, under the configured minimum bitrate of ${scraping.minimumAverageBitrateEpisodes.toString()} for episodes`,
    );
  }

  if (scraping.maximumAverageBitrateEpisodes) {
    assert.ok(
      bitrate <= scraping.maximumAverageBitrateEpisodes,
      `File bitrate is ${bitrate.toString()}, over the configured maximum bitrate of ${scraping.maximumAverageBitrateEpisodes.toString()} for episodes`,
    );
  }
}

/**
 * Validates that a file corresponds to the expected episode of the item.
 *
 * @param lookupKey The season and episode that the file was found with
 * @returns The ID of the episode that the file matches
 */
async function getMatchedEpisodeId(
  item: ShowLikeValidateTorrentFilesItem,
  file: TorrentFile,
  lookupKey: string,
) {
  const parseData = parseFilePath(file.path);

  assert.ok(
    parseData.type === "show",
    "Expected an episode, but found a movie",
  );

  assert.ok(
    parseData.episodes[0] != null,
    "File must have at least one episode number",
  );

  const secondEpisodeNumber = getSecondEpisodeNumber(file.path);
  const episodeNumber =
    secondEpisodeNumber !== null &&
    lookupKey.endsWith(`:${secondEpisodeNumber.toString()}`)
      ? secondEpisodeNumber
      : parseData.episodes[0];

  const episode =
    findImdbNumberedEpisode(item, parseData.seasons[0], episodeNumber) ??
    (await getIndexerNumberedEpisode(
      item,
      parseData.seasons[0],
      episodeNumber,
    ));

  assertEpisodeBitrate(file, episode.runtime);

  return episode.id;
}

function getShowId(item: ShowLikeValidateTorrentFilesItem) {
  switch (item.__typename) {
    case "Episode": {
      return item.season.show.id;
    }
    case "Season": {
      return item.show.id;
    }
    case "Show": {
      return item.id;
    }
  }
}

/**
 * Gets every episode of a show, or null if they cannot be read, so that the files are matched by their number.
 */
async function getShowEpisodes(id: string) {
  try {
    const { data } = await client.query({
      query: GET_VALIDATE_TORRENT_FILES_SHOW_EPISODES_QUERY,
      variables: { id },
      // The client lives as long as its worker thread, and titles can change in the meantime
      fetchPolicy: "network-only",
    });

    return data?.mediaItemById ?? null;
  } catch (error) {
    logger.warn(
      `Unable to get the episode titles of show ${id}; matching its files by number: ${String(error)}`,
    );

    return null;
  }
}

/**
 * Finds the files whose title belongs to another episode than their number.
 *
 * @returns The episode of each of those files, by the season and episode number in the file name, or null if no file
 * can be matched by its title
 */
async function getTitledEpisodes(
  item: ShowLikeValidateTorrentFilesItem,
  groupMap: Map<string, TorrentFile>,
) {
  const fileNames = groupMap
    .values()
    .map(({ name }) => name)
    .toArray();

  if (!mayHaveTitles(fileNames)) {
    return null;
  }

  const show = await getShowEpisodes(getShowId(item));

  if (show?.__typename !== "Show") {
    return null;
  }

  const episodes = show.seasons.flatMap((season) =>
    season.episodes.map((episode) => ({
      id: episode.id,
      title: episode.title,
      runtime: episode.runtime,
      lookupKeys: [
        `abs:${episode.absoluteNumber.toString()}`,
        `${season.number.toString()}:${episode.number.toString()}`,
        `${String(episode.imdbSeasonNumber)}:${String(episode.imdbEpisodeNumber)}`,
      ],
    })),
  );

  return findTitledEpisodes(groupMap, episodes);
}

async function getValidEpisodeFiles(
  item: ShowLikeValidateTorrentFilesItem,
  groupMap: Map<string, TorrentFile>,
  isCacheCheck: boolean,
) {
  const validFiles: MatchedFile[] = [];
  const fileSource = isCacheCheck ? "cached files" : "torrent files";
  const titledEpisodes = await getTitledEpisodes(item, groupMap);
  const titledEpisodeIds = new Set(
    titledEpisodes?.values().map((episode) => episode.id),
  );
  const itemEpisodeIds = new Set(getEpisodes(item).map(({ id }) => id));

  for (const lookupKey of getLookupKeys(item)) {
    const file = groupMap.get(lookupKey);

    if (!file || titledEpisodes?.has(lookupKey)) {
      continue;
    }

    logger.debug(
      `Found match in ${fileSource}: ${chalk.bold(file.name)} for item ${chalk.bold(item.fullTitle)} using lookup key '${chalk.bold(lookupKey)}'`,
    );

    try {
      const matchedEpisodeId = await getMatchedEpisodeId(item, file, lookupKey);

      assert.ok(
        !titledEpisodeIds.has(matchedEpisodeId),
        "Another file has the title of this episode",
      );

      validFiles.push(
        MatchedFile.parse({
          ...file,
          matchedMediaItemId: matchedEpisodeId,
          isCachedFile: isCacheCheck,
        }),
      );
    } catch (error) {
      logFileValidationFailure(file, error);
    }
  }

  for (const [lookupKey, episode] of titledEpisodes ?? []) {
    const file = groupMap.get(lookupKey);

    if (!file || !itemEpisodeIds.has(episode.id)) {
      continue;
    }

    logger.debug(
      `Matching ${chalk.bold(file.name)} by its title to "${episode.title}" instead of by its number for ${chalk.bold(item.fullTitle)}`,
    );

    try {
      assertEpisodeBitrate(file, episode.runtime);

      validFiles.push(
        MatchedFile.parse({
          ...file,
          matchedMediaItemId: episode.id,
          isCachedFile: isCacheCheck,
        }),
      );
    } catch (error) {
      logFileValidationFailure(file, error);
    }
  }

  return validFiles;
}

export const validateTorrentFiles = async (
  itemId: UUID,
  infoHash: string,
  { episodes, movies }: MapItemsToFilesSandboxedJob["output"],
  isCacheCheck: boolean,
): Promise<MatchedFile[]> => {
  try {
    const itemResult = await client.query({
      query: GET_VALIDATE_TORRENT_FILES_ITEM_QUERY,
      variables: { id: itemId },
    });

    if (!itemResult.data?.mediaItemById) {
      throw new Error(`Media item with ID ${itemId} not found`);
    }

    const item = itemResult.data.mediaItemById;
    const isMovie = item.__typename === "Movie";

    logger.verbose(
      `Validating torrent files for item ${chalk.bold(item.fullTitle)}: ${chalk.bold(infoHash)}`,
    );

    const groupMap = new Map(Object.entries(isMovie ? movies : episodes));

    const itemTypeLabel =
      item.type.slice(0, 1).toUpperCase() + item.type.slice(1);
    const fileTypeLabel = isMovie ? "movies" : "episodes";

    assert.ok(
      groupMap.size >= item.expectedFileCount,
      `${itemTypeLabel} torrent must have at least ${item.expectedFileCount.toString()} ${fileTypeLabel}, but has ${groupMap.size.toString()}`,
    );

    const validFiles =
      item.__typename === "Movie"
        ? getValidMovieFiles(item, itemId, groupMap, isCacheCheck)
        : await getValidEpisodeFiles(item, groupMap, isCacheCheck);

    assert.ok(
      item.expectedFileCount <= validFiles.length,
      `Expected at least ${item.expectedFileCount.toString()} valid files, but found ${validFiles.length.toString()}`,
    );

    return validFiles;
  } catch (error) {
    logger.verbose(`Torrent files are invalid for ${chalk.bold(infoHash)}`);

    if (error instanceof AssertionError) {
      throw new InvalidTorrentError(error.message);
    }

    throw error;
  }
};
