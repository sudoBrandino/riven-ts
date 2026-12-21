import assert from "node:assert";

import { getAncestors, getDescendants } from "./get-related-items.ts";

import type { EntityManager } from "@mikro-orm/core";
import type { MediaItem } from "@repo/util-plugin-sdk/dto/entities";

/**
 * Resumes an item and its paused descendants.
 *
 * Paused ancestors are resumed too, as nothing is processed for a paused show or season.
 * Their other paused children stay paused.
 *
 * @returns The items that were changed
 */
export async function resumeMediaItem(em: EntityManager, target: MediaItem) {
  assert.ok(
    target.state === "paused",
    `${target.fullTitle} is ${target.state} and cannot be resumed`,
  );

  const resumedItems = new Set<MediaItem>();

  const items = [
    ...(await getDescendants(target)),
    target,
    ...(await getAncestors(target)),
  ];

  for (const item of items) {
    if (item.state === "paused") {
      // The state subscriber works out the correct state from here,
      // e.g. an item that already has a file becomes completed.
      item.state = "indexed";

      em.persist(item);
      resumedItems.add(item);
    }
  }

  return resumedItems;
}
