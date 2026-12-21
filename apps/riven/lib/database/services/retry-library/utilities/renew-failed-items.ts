import { Movie, Season, Show } from "@repo/util-plugin-sdk/dto/entities";

import { getRuntimeSettings } from "#utilities/runtime-settings.ts";

import type { EntityManager } from "@mikro-orm/core";
import type { MediaItem } from "@repo/util-plugin-sdk/dto/entities";
import type { MediaItemState } from "@repo/util-plugin-sdk/dto/enums/media-item-state.enum";

// Unlimited attempts are stored as Number.MAX_SAFE_INTEGER, which doesn't fit in an integer column.
const MAX_INTEGER_COLUMN_VALUE = 2 ** 31 - 1;

const untouchedStates = new Set<MediaItemState>(["paused", "completed"]);

function getChildren(item: MediaItem): MediaItem[] {
  if (item instanceof Show) {
    return item.seasons.getItems();
  }

  if (item instanceof Season) {
    return item.episodes.getItems();
  }

  return [];
}

function isRenewable(item: MediaItem) {
  return (
    item.isRequested && item.isReleased && !untouchedStates.has(item.state)
  );
}

/**
 * A season with a completed episode stays partially completed when it runs out of attempts,
 * so the state alone doesn't tell whether an item has been given up on.
 */
function hasRunOutOfAttempts(item: MediaItem, maximumFailedAttempts: number) {
  return (
    item.state === "failed" ||
    item.failedScrapeAttempts >= maximumFailedAttempts
  );
}

/**
 * Lists an item with its descendants, leaving out anything below an item that can't be renewed.
 */
function getRenewableItems(item: MediaItem): MediaItem[] {
  if (!isRenewable(item)) {
    return [];
  }

  return [item, ...getChildren(item).flatMap(getRenewableItems)];
}

/**
 * Renews the highest items in the tree that ran out of attempts. Their descendants are renewed with them,
 * because an item can't be processed properly while one of its ancestors has failed.
 *
 * @returns A boolean indicating whether anything in the tree was renewed
 */
function renewTree(
  item: MediaItem,
  attemptedBefore: Date,
  maximumFailedAttempts: number,
): boolean {
  if (!isRenewable(item)) {
    return false;
  }

  if (!hasRunOutOfAttempts(item, maximumFailedAttempts)) {
    return getChildren(item)
      .map((child) => renewTree(child, attemptedBefore, maximumFailedAttempts))
      .includes(true);
  }

  const items = getRenewableItems(item);

  const wasAttemptedRecently = items.some(
    (renewableItem) =>
      hasRunOutOfAttempts(renewableItem, maximumFailedAttempts) &&
      renewableItem.scrapedAt &&
      renewableItem.scrapedAt >= attemptedBefore,
  );

  if (wasAttemptedRecently) {
    return false;
  }

  for (const renewableItem of items) {
    renewableItem.failedScrapeAttempts = 0;

    if (renewableItem.state === "failed") {
      renewableItem.state = "indexed";
    }
  }

  return true;
}

export async function renewFailedItems(
  em: EntityManager,
  attemptedBefore: Date,
) {
  const { maximumFailedAttempts } = getRuntimeSettings().general.scraping;

  // Saving an item recalculates its state, so items that won't be renewed shouldn't be loaded.
  const renewable = {
    isRequested: true,
    state: { $nin: [...untouchedStates] },
  };

  const ranOutOfAttempts = {
    $or: [
      { state: "failed" as const },
      {
        failedScrapeAttempts: {
          $gte: Math.min(maximumFailedAttempts, MAX_INTEGER_COLUMN_VALUE),
        },
      },
    ],
  };

  const movies = await em
    .getRepository(Movie)
    .find({ ...renewable, ...ranOutOfAttempts });

  const shows = await em.getRepository(Show).find(
    {
      ...renewable,
      $or: [
        ...ranOutOfAttempts.$or,
        { seasons: ranOutOfAttempts },
        { seasons: { episodes: ranOutOfAttempts } },
      ],
    },
    { populate: ["seasons.episodes"] },
  );

  return [...movies, ...shows].filter((item) =>
    renewTree(item, attemptedBefore, maximumFailedAttempts),
  );
}
