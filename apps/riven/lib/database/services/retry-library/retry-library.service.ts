import {
  ItemRequest,
  MediaItem,
  Show,
} from "@repo/util-plugin-sdk/dto/entities";

import {
  CreateRequestContext,
  Transactional,
} from "@mikro-orm/decorators/legacy";
import { DateTime } from "luxon";

import { BaseService } from "#database/services/core/base-service.ts";

import { renewFailedItems } from "./utilities/renew-failed-items.ts";

export class RetryLibraryService extends BaseService {
  @CreateRequestContext()
  public async getMediaItemsToRetry() {
    return this.em.getRepository(MediaItem).find(
      {
        isRequested: true,
        state: {
          $in: ["indexed", "scraped", "partially_completed"],
        },
        type: {
          // Only retry movies and shows, as shows will fan out their seasons and episodes on failure
          $in: ["movie", "show"],
        },
      },
      {
        populate: ["activeStream", "streams"],
      },
    );
  }

  @CreateRequestContext()
  public async getItemRequestsToRetry() {
    const pendingRequests = await this.em.getRepository(ItemRequest).find({
      state: {
        $nin: ["completed", "paused"],
      },
    });

    // Legacy requests can be completed even though an explicitly requested
    // season is absent or only has undated placeholders. Leave full shows alone.
    const runningShows = await this.em.getRepository(Show).find(
      {
        status: "continuing",
        state: { $ne: "paused" },
        itemRequest: { state: "completed" },
      },
      { populate: ["itemRequest", "seasons.episodes.filesystemEntries"] },
    );
    const now = DateTime.utc().toMillis();

    for (const show of runningShows) {
      const request = show.itemRequest.getEntity();
      const requested =
        request.seasons ??
        show.seasons
          .filter((season) => season.isRequested)
          .map((season) => season.number);
      const missing = requested.some((number) => {
        const season = show.seasons.find((entry) => entry.number === number);

        if (!season) {
          return true;
        }

        if (season.state === "paused") {
          return false;
        }

        return (
          season.episodes.length === 0 ||
          season.episodes.exists(
            (episode) =>
              episode.state !== "paused" &&
              (!episode.releaseDate || episode.releaseDate.getTime() <= now) &&
              !episode.filesystemEntries.exists(
                (entry) => entry.type === "media",
              ),
          )
        );
      });

      if (missing) {
        pendingRequests.push(request);
      }
    }

    return pendingRequests;
  }

  /**
   * Gives requested items that ran out of scrape attempts a new set,
   * provided that their last attempt was before the given date.
   *
   * @returns The movies and shows that have something to retry
   */
  @CreateRequestContext()
  @Transactional()
  public async renewFailedItems(attemptedBefore: Date) {
    return renewFailedItems(this.em, attemptedBefore);
  }
}
