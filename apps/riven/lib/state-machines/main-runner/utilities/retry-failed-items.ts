import { Movie } from "@repo/util-plugin-sdk/dto/entities";

import { DateTime, Duration } from "luxon";

import { services } from "#database/database.ts";
import { enqueueProcessMediaItem } from "#message-queue/flows/process-media-item/enqueue-process-media-item.ts";
import { logger } from "#utilities/logger/logger.ts";
import { getRuntimeSettings } from "#utilities/runtime-settings.ts";

import type { MediaItemState } from "@repo/util-plugin-sdk/dto/enums/media-item-state.enum";

const DELAY_BETWEEN_ITEMS_MS = Duration.fromObject({ minutes: 1 }).as(
  "milliseconds",
);

const scrapableStates = new Set<MediaItemState>([
  "indexed",
  "scraped",
  "partially_completed",
]);

/**
 * Gives items that ran out of scrape attempts another chance once the configured time has passed.
 *
 * The items are enqueued one by one, so that a large backlog doesn't reach the scrapers all at once.
 */
export async function retryFailedItems() {
  const { retryFailedItemsIntervalSeconds } =
    getRuntimeSettings().general.scheduling;

  if (retryFailedItemsIntervalSeconds === 0) {
    return;
  }

  try {
    const renewedItems = await services.retryLibraryService.renewFailedItems(
      DateTime.utc()
        .minus({ seconds: retryFailedItemsIntervalSeconds })
        .toJSDate(),
    );

    let enqueuedItemsCount = 0;

    for (const item of renewedItems) {
      const itemsToProcess =
        item instanceof Movie ? [item] : await item.getIncompleteItems();

      for (const { id, state } of itemsToProcess) {
        if (!scrapableStates.has(state)) {
          continue;
        }

        await enqueueProcessMediaItem(
          { id, fanOut: false },
          { delay: enqueuedItemsCount * DELAY_BETWEEN_ITEMS_MS },
        );

        enqueuedItemsCount += 1;
      }
    }

    if (enqueuedItemsCount > 0) {
      logger.info(
        `Retrying ${enqueuedItemsCount.toString()} failed library item(s)`,
      );
    }
  } catch (error) {
    logger.error("Error retrying failed library items", { err: error });
  }
}
