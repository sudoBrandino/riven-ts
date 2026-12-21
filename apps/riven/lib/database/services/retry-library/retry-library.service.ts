import { ItemRequest, MediaItem } from "@repo/util-plugin-sdk/dto/entities";

import {
  CreateRequestContext,
  Transactional,
} from "@mikro-orm/decorators/legacy";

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
    return this.em.getRepository(ItemRequest).find({
      state: {
        $nin: ["completed", "paused"],
      },
    });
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
