import { getAncestors, getDescendants } from "./get-related-items.ts";

import type { EntityManager } from "@mikro-orm/core";
import type { MediaItem } from "@repo/util-plugin-sdk/dto/entities";
import type { MediaItemState } from "@repo/util-plugin-sdk/dto/enums/media-item-state.enum";

const skippedStates = new Set<MediaItemState>(["completed", "paused"]);

/**
 * Gives an item and its descendants a fresh set of scrape attempts.
 *
 * Unlike a reset, this keeps all streams, blacklisted streams and files.
 *
 * @returns The items that were changed
 */
export async function retryMediaItem(em: EntityManager, target: MediaItem) {
  const retriedItems = new Set<MediaItem>();

  const retry = (item: MediaItem) => {
    item.failedScrapeAttempts = 0;

    if (item.state === "failed") {
      // The state subscriber never moves an item out of the failed state by itself.
      // It works out the correct state from here.
      item.state = "indexed";
    }

    em.persist(item);
    retriedItems.add(item);
  };

  for (const item of [...(await getDescendants(target)), target]) {
    const hasFailed = item.state === "failed" || item.failedScrapeAttempts > 0;

    if (hasFailed && !skippedStates.has(item.state)) {
      retry(item);
    }
  }

  for (const ancestor of await getAncestors(target)) {
    if (ancestor.state === "failed") {
      retry(ancestor);
    }
  }

  return retriedItems;
}
