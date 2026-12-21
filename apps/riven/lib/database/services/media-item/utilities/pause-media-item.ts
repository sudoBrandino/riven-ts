import { MediaItemState } from "@repo/util-plugin-sdk/dto/enums/media-item-state.enum";

import assert from "node:assert";

import { getDescendants } from "./get-related-items.ts";

import type { EntityManager } from "@mikro-orm/core";
import type { MediaItem } from "@repo/util-plugin-sdk/dto/entities";

const pausableStates = MediaItemState.exclude([
  "failed",
  "completed",
  "paused",
  "unreleased",
]);

export function isPausable(item: MediaItem) {
  return pausableStates.safeParse(item.state).success;
}

/**
 * Pauses an item and its unfinished descendants, so that nothing new is scraped or downloaded for them.
 *
 * Files that already exist are left alone, and can still be played.
 *
 * @returns The items that were changed
 */
export async function pauseMediaItem(em: EntityManager, target: MediaItem) {
  assert.ok(
    isPausable(target),
    `${target.fullTitle} is ${target.state} and cannot be paused`,
  );

  const pausedItems = new Set<MediaItem>();

  for (const item of [...(await getDescendants(target)), target]) {
    if (item.isRequested && isPausable(item)) {
      item.state = "paused";

      em.persist(item);
      pausedItems.add(item);
    }
  }

  return pausedItems;
}
