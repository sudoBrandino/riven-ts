import { ItemRequest } from "@repo/util-plugin-sdk/dto/entities";
import { ItemRequestCreateErrorConflict } from "@repo/util-plugin-sdk/schemas/events/item-request.create.error.conflict.event";
import { ItemRequestCreateError } from "@repo/util-plugin-sdk/schemas/events/item-request.create.error.event";

import { validateOrReject } from "class-validator";

import { getValidationErrorMessage } from "#database/services/core/utilities/get-validation-error-message.ts";
import { RequestType } from "#message-queue/flows/request-content-service/request-content-service.schema.ts";

import type { EntityManager } from "@mikro-orm/core";
import type { ContentServiceRequestedResponse } from "@repo/util-plugin-sdk/schemas/events/content-service-requested.event";

function mergeRequestedSeasons(
  existingSeasons: number[] | null | undefined,
  requestedSeasons: number[] | null | undefined,
) {
  if (existingSeasons?.length && requestedSeasons) {
    return new Set([...existingSeasons, ...requestedSeasons])
      .values()
      .toArray()
      .toSorted((a, b) => a - b);
  }

  return requestedSeasons ?? existingSeasons ?? null;
}

/**
 * Seasons the existing request covers already.
 *
 * Indexing clears the season list of a request once it holds as many seasons as
 * the show has. The seasons themselves then say which were requested.
 */
async function getCoveredSeasons(existingItem: ItemRequest | null) {
  if (!existingItem || existingItem.seasons) {
    return existingItem?.seasons;
  }

  const seasons = await existingItem.seasonItems.loadItems();

  return seasons
    .filter(({ isRequested }) => isRequested)
    .map(({ number }) => number);
}

/**
 * Seasons in the request that the existing request does not cover yet.
 *
 * Without a season list, that can only be a season Riven knows and nobody
 * requested, or the specials of a show that is not indexed yet.
 */
async function getUncoveredSeasons(
  existingItem: ItemRequest | null,
  requestedSeasons: number[] | null | undefined,
) {
  const requestedSeasonsSet = new Set(requestedSeasons);

  if (!existingItem || existingItem.seasons) {
    return requestedSeasonsSet.difference(new Set(existingItem?.seasons));
  }

  const seasons = await existingItem.seasonItems.loadItems();

  return requestedSeasonsSet.intersection(
    new Set(
      seasons.length > 0
        ? seasons
            .filter(({ isRequested }) => !isRequested)
            .map(({ number }) => number)
        : [0],
    ),
  );
}

async function markSeasonsAsRequested(
  em: EntityManager,
  itemRequest: ItemRequest,
  seasonNumbers: number[],
) {
  const linkedItemsToProcess = await itemRequest.seasonItems.matching({
    where: {
      isRequested: false,
      number: {
        $in: seasonNumbers,
      },
    },
  });

  for (const linkedItem of linkedItemsToProcess) {
    em.assign(linkedItem, { isRequested: true });

    const episodes = await linkedItem.episodes.loadItems();

    for (const episode of episodes) {
      em.assign(episode, { isRequested: true });
    }
  }
}

export async function persistRequestedShow(
  em: EntityManager,
  item: ContentServiceRequestedResponse["shows"][number],
) {
  const existingItem = await em.findOne(ItemRequest, {
    $or: [
      ...(item.imdbId ? [{ imdbId: item.imdbId }] : []),
      ...(item.tvdbId ? [{ tvdbId: item.tvdbId }] : []),
      ...(item.tmdbId ? [{ tmdbId: item.tmdbId }] : []),
    ],
  });

  const uncoveredSeasons = await getUncoveredSeasons(
    existingItem,
    item.seasons,
  );

  const isAlreadyRequested = Boolean(
    existingItem &&
    uncoveredSeasons.size === 0 &&
    (item.seasons ?? !existingItem.seasons),
  );

  if (existingItem && isAlreadyRequested) {
    throw new ItemRequestCreateErrorConflict({
      item: existingItem,
    });
  }

  const itemRequest =
    existingItem ??
    em.create(ItemRequest, {
      state: "requested",
      requestedBy: item.requestedBy ?? null,
      type: "show",
      imdbId: item.imdbId ?? null,
      tvdbId: item.tvdbId ?? null,
      tmdbId: item.tmdbId ?? null,
      externalRequestId: item.externalRequestId ?? null,
    });

  itemRequest.seasons = mergeRequestedSeasons(
    await getCoveredSeasons(existingItem),
    item.seasons,
  );

  if (existingItem && itemRequest.seasons && uncoveredSeasons.size > 0) {
    await markSeasonsAsRequested(em, existingItem, itemRequest.seasons);
  }

  em.persist(itemRequest);

  try {
    await validateOrReject(itemRequest);

    return {
      requestType: existingItem
        ? RequestType.enum.update
        : RequestType.enum.create,
      item: itemRequest,
    };
  } catch (error) {
    throw new ItemRequestCreateError({
      item: itemRequest,
      error: getValidationErrorMessage(error),
    });
  }
}
