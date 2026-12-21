import { Episode, Season, Show } from "@repo/util-plugin-sdk/dto/entities";

import type { MediaItem } from "@repo/util-plugin-sdk/dto/entities";

/**
 * Gets the seasons and episodes that belong to an item, with children listed before their parents.
 */
export async function getDescendants(item: MediaItem): Promise<MediaItem[]> {
  if (item instanceof Show) {
    const descendants: MediaItem[] = [];

    for (const season of await item.seasons.loadItems()) {
      descendants.push(...(await getDescendants(season)), season);
    }

    return descendants;
  }

  if (item instanceof Season) {
    return item.episodes.loadItems();
  }

  return [];
}

/**
 * Gets the season and show that an item belongs to, with the closest parent first.
 */
export async function getAncestors(item: MediaItem): Promise<MediaItem[]> {
  if (item instanceof Episode) {
    const season = await item.season.loadOrFail();

    return [season, await season.show.loadOrFail()];
  }

  if (item instanceof Season) {
    return [await item.show.loadOrFail()];
  }

  return [];
}
