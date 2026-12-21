import {
  BlacklistedStream,
  MediaItem,
} from "@repo/util-plugin-sdk/dto/entities";

import { gql } from "@apollo/client";
import { describe, expect } from "vitest";

import { it } from "#__tests__/test-context.ts";
import { mediaItemActionPermissions } from "#graphql/auth/media-item-action-permissions.ts";
import { enqueueProcessMediaItem } from "#message-queue/flows/process-media-item/enqueue-process-media-item.ts";
import { createQueue } from "#message-queue/utilities/create-queue.ts";

import type {
  BlacklistActiveStreamResolverSpecMutation,
  BlacklistActiveStreamResolverSpecMutationVariables,
  GetMediaItemsQuery,
  GetMediaItemsQueryVariables,
  MediaItemStateChangedSubscription,
  MediaItemStateChangedSubscriptionVariables,
  ResetMediaItemResolverSpecMutation,
  ResetMediaItemResolverSpecMutationVariables,
  PauseMediaItemResolverSpecMutation,
  PauseMediaItemResolverSpecMutationVariables,
  ResumeMediaItemResolverSpecMutation,
  ResumeMediaItemResolverSpecMutationVariables,
  RetryMediaItemResolverSpecMutation,
  RetryMediaItemResolverSpecMutationVariables,
} from "./media-item.resolver.spec.typegen.ts";
import type { TypedDocumentNode } from "@apollo/client";
import type { Permissions } from "@repo/util-auth/access-control";

describe("blacklistActiveStream", () => {
  const BLACKLIST_ACTIVE_STREAM: TypedDocumentNode<
    BlacklistActiveStreamResolverSpecMutation,
    BlacklistActiveStreamResolverSpecMutationVariables
  > = gql`
    mutation BlacklistActiveStreamResolverSpec($mediaItemId: ID!) {
      blacklistActiveStream(mediaItemId: $mediaItemId)
    }
  `;

  it("returns true if the request succeeded", async ({
    gqlContext,
    gqlServer,
    completedMovieContext: { completedMovie },
  }) => {
    createQueue("process-media-item");

    const { body } = await gqlServer.executeOperation<
      BlacklistActiveStreamResolverSpecMutation,
      BlacklistActiveStreamResolverSpecMutationVariables
    >(
      {
        query: BLACKLIST_ACTIVE_STREAM,
        variables: {
          mediaItemId: completedMovie.id,
        },
      },
      { contextValue: gqlContext },
    );

    expect.assert(body.kind === "single");

    expect(body.singleResult.errors).toBeUndefined();
    expect(body.singleResult.data?.blacklistActiveStream).toBe(true);
  });

  it("blacklists the active stream for a media item", async ({
    em,
    gqlContext,
    gqlServer,
    completedMovieContext: { completedMovie },
  }) => {
    expect.assert(completedMovie.activeStream?.infoHash);

    await gqlServer.executeOperation<
      BlacklistActiveStreamResolverSpecMutation,
      BlacklistActiveStreamResolverSpecMutationVariables
    >(
      {
        query: BLACKLIST_ACTIVE_STREAM,
        variables: {
          mediaItemId: completedMovie.id,
        },
      },
      { contextValue: gqlContext },
    );

    await expect(
      em.findOneOrFail(BlacklistedStream, {
        stream: completedMovie.activeStream.infoHash,
      }),
    ).resolves.toBeInstanceOf(BlacklistedStream);
  });
});

describe("mediaItems", () => {
  const GET_MEDIA_ITEMS: TypedDocumentNode<
    GetMediaItemsQuery,
    GetMediaItemsQueryVariables
  > = gql`
    query GetMediaItems($itemsPerPage: Int, $after: String) {
      mediaItems(after: $after, itemsPerPage: $itemsPerPage) {
        items {
          ... on MediaItem {
            id
            fullTitle
          }
        }
      }
    }
  `;

  it("returns a paginated list of media items", async ({
    gqlContext,
    gqlServer,
    seeders: { seedIndexedMovie },
  }) => {
    await seedIndexedMovie(10);

    const { body } = await gqlServer.executeOperation<
      GetMediaItemsQuery,
      GetMediaItemsQueryVariables
    >(
      {
        query: GET_MEDIA_ITEMS,
        variables: {
          itemsPerPage: 10,
        },
      },
      { contextValue: gqlContext },
    );

    expect.assert(body.kind === "single");

    expect(body.singleResult.errors).toBeUndefined();
    expect(body.singleResult.data?.mediaItems.items).toHaveLength(10);
  });

  it("defaults to 25 items per page", async ({
    gqlContext,
    gqlServer,
    seeders: { seedIndexedMovie },
  }) => {
    await seedIndexedMovie(26);

    const { body } = await gqlServer.executeOperation<
      GetMediaItemsQuery,
      GetMediaItemsQueryVariables
    >(
      {
        query: GET_MEDIA_ITEMS,
      },
      { contextValue: gqlContext },
    );

    expect.assert(body.kind === "single");

    expect(body.singleResult.errors).toBeUndefined();
    expect(body.singleResult.data?.mediaItems.items).toHaveLength(25);
  });

  it("defaults to page 1", async ({
    gqlContext,
    gqlServer,
    factories: { movieFactory },
  }) => {
    const movieA = await movieFactory.createOne({ title: "A Movie" });

    // Create a second movie to ensure pagination works correctly
    await movieFactory.createOne({ title: "B Movie" });

    const { body } = await gqlServer.executeOperation<
      GetMediaItemsQuery,
      GetMediaItemsQueryVariables
    >(
      { query: GET_MEDIA_ITEMS, variables: { itemsPerPage: 1 } },
      { contextValue: gqlContext },
    );

    expect.assert(body.kind === "single");

    expect(body.singleResult.errors).toBeUndefined();
    expect(body.singleResult.data?.mediaItems.items[0]?.fullTitle).toBe(
      movieA.fullTitle,
    );
  });
});

describe("mediaItemStateChanged", () => {
  const MEDIA_ITEM_STATE_CHANGED: TypedDocumentNode<
    MediaItemStateChangedSubscription,
    MediaItemStateChangedSubscriptionVariables
  > = gql`
    subscription MediaItemStateChanged($id: ID!) {
      mediaItemStateChanged(id: $id) {
        ... on Movie {
          id
          state
        }
      }
    }
  `;

  it("emits the media item when its state changes", async ({
    em,
    gqlSubscribe,
    indexedMovieContext: { indexedMovie },
    factories: { streamFactory },
  }) => {
    const { nextEvent } = await gqlSubscribe(MEDIA_ITEM_STATE_CHANGED, {
      id: indexedMovie.id,
    });

    indexedMovie.streams.add(await streamFactory.createOne());

    await em.persist(indexedMovie).flush();

    const { data, errors } = await nextEvent;

    expect(errors).toBeUndefined();
    expect(data).toStrictEqual({
      mediaItemStateChanged: {
        id: indexedMovie.id,
        state: "scraped",
      },
    });
  });
});

describe("resetMediaItem", () => {
  const RESET_MEDIA_ITEM: TypedDocumentNode<
    ResetMediaItemResolverSpecMutation,
    ResetMediaItemResolverSpecMutationVariables
  > = gql`
    mutation ResetMediaItemResolverSpec($mediaItemId: ID!) {
      resetMediaItem(mediaItemId: $mediaItemId) {
        __typename
      }
    }
  `;

  it("denies a caller without the reset action's permissions", async ({
    completedMovieContext: { completedMovie },
    gqlExecuteAs,
    userWithout,
  }) => {
    await expect(
      gqlExecuteAs(
        userWithout(mediaItemActionPermissions.reset),
        RESET_MEDIA_ITEM,
        {
          mediaItemId: completedMovie.id,
        },
      ),
    ).resolves.toStrictEqual({
      data: null,
      errors: [{ path: "resetMediaItem", code: "UNAUTHORIZED" }],
    });
  });
});

describe("retryMediaItem, pauseMediaItem and resumeMediaItem", () => {
  const RETRY_MEDIA_ITEM: TypedDocumentNode<
    RetryMediaItemResolverSpecMutation,
    RetryMediaItemResolverSpecMutationVariables
  > = gql`
    mutation RetryMediaItemResolverSpec($mediaItemId: ID!) {
      retryMediaItem(mediaItemId: $mediaItemId) {
        ... on MediaItem {
          id
          state
        }
      }
    }
  `;

  const PAUSE_MEDIA_ITEM: TypedDocumentNode<
    PauseMediaItemResolverSpecMutation,
    PauseMediaItemResolverSpecMutationVariables
  > = gql`
    mutation PauseMediaItemResolverSpec($mediaItemId: ID!) {
      pauseMediaItem(mediaItemId: $mediaItemId) {
        ... on MediaItem {
          id
          state
        }
      }
    }
  `;

  const RESUME_MEDIA_ITEM: TypedDocumentNode<
    ResumeMediaItemResolverSpecMutation,
    ResumeMediaItemResolverSpecMutationVariables
  > = gql`
    mutation ResumeMediaItemResolverSpec($mediaItemId: ID!) {
      resumeMediaItem(mediaItemId: $mediaItemId) {
        ... on MediaItem {
          id
          state
        }
      }
    }
  `;

  it("retries a failed item and enqueues it for processing", async ({
    em,
    gqlContext,
    gqlServer,
    indexedMovieContext: { indexedMovie },
  }) => {
    const queue = createQueue("process-media-item");

    // Bypasses the state subscriber, which would otherwise recompute the state on flush
    await em.nativeUpdate(
      MediaItem,
      { id: indexedMovie.id },
      { state: "failed", failedScrapeAttempts: 10 },
    );

    const { body } = await gqlServer.executeOperation(
      {
        query: RETRY_MEDIA_ITEM,
        variables: { mediaItemId: indexedMovie.id },
      },
      { contextValue: gqlContext },
    );

    expect.assert(body.kind === "single");

    expect(body.singleResult.errors).toBeUndefined();
    expect(body.singleResult.data).toMatchObject({
      retryMediaItem: { id: indexedMovie.id, state: "indexed" },
    });

    await expect(
      queue.getDeduplicationJobId(`process-movie-${indexedMovie.id}`),
    ).resolves.toStrictEqual(expect.any(String));
  });

  it("removes the processing job of a paused item, and enqueues a new one when it resumes", async ({
    gqlContext,
    gqlServer,
    indexedMovieContext: { indexedMovie },
  }) => {
    const queue = createQueue("process-media-item");
    const deduplicationId = `process-movie-${indexedMovie.id}`;

    await enqueueProcessMediaItem({ id: indexedMovie.id });

    await expect(
      queue.getDeduplicationJobId(deduplicationId),
    ).resolves.toStrictEqual(expect.any(String));

    const { body: pauseBody } = await gqlServer.executeOperation(
      {
        query: PAUSE_MEDIA_ITEM,
        variables: { mediaItemId: indexedMovie.id },
      },
      { contextValue: gqlContext },
    );

    expect.assert(pauseBody.kind === "single");

    expect(pauseBody.singleResult.data).toMatchObject({
      pauseMediaItem: { id: indexedMovie.id, state: "paused" },
    });

    await expect(
      queue.getDeduplicationJobId(deduplicationId),
    ).resolves.toBeNull();

    const { body: resumeBody } = await gqlServer.executeOperation(
      {
        query: RESUME_MEDIA_ITEM,
        variables: { mediaItemId: indexedMovie.id },
      },
      { contextValue: gqlContext },
    );

    expect.assert(resumeBody.kind === "single");

    expect(resumeBody.singleResult.data).toMatchObject({
      resumeMediaItem: { id: indexedMovie.id, state: "indexed" },
    });

    await expect(
      queue.getDeduplicationJobId(deduplicationId),
    ).resolves.toStrictEqual(expect.any(String));
  });

  it.for<{
    name: string;
    mutation: TypedDocumentNode<unknown, { mediaItemId: string }>;
    permissions: Permissions;
  }>([
    {
      name: "retryMediaItem",
      mutation: RETRY_MEDIA_ITEM,
      permissions: mediaItemActionPermissions.retry,
    },
    {
      name: "pauseMediaItem",
      mutation: PAUSE_MEDIA_ITEM,
      permissions: mediaItemActionPermissions.pause,
    },
    {
      name: "resumeMediaItem",
      mutation: RESUME_MEDIA_ITEM,
      permissions: mediaItemActionPermissions.resume,
    },
  ])(
    "denies a caller without the permissions for $name",
    async (
      { name, mutation, permissions },
      { indexedMovieContext: { indexedMovie }, gqlExecuteAs, userWithout },
    ) => {
      await expect(
        gqlExecuteAs(userWithout(permissions), mutation, {
          mediaItemId: indexedMovie.id,
        }),
      ).resolves.toStrictEqual({
        data: null,
        errors: [{ path: name, code: "UNAUTHORIZED" }],
      });
    },
  );
});
