import { DataSourceHTTPError } from "@repo/util-plugin-sdk";
import { DateTime } from "@repo/util-plugin-sdk/helpers/dates";
import { StatusCodes } from "@repo/util-plugin-sdk/utilities/status-codes";

import { ZodError } from "zod";

import packageJson from "../package.json" with { type: "json" };
import {
  StremThruTorzAPI,
  StremThruTorzAPIError,
} from "./datasource/stremthru-torz.datasource.ts";
import { StremThruTorznabAPI } from "./datasource/stremthru-torznab.datasource.ts";
import { StremThruResolver } from "./schema/stremthru.resolver.ts";
import { Store } from "./schemas/store.schema.ts";
import { pluginConfig } from "./stremthru-plugin.config.ts";
import { StremThruSettings } from "./stremthru-settings.schema.ts";
import { fetchLinkHealth } from "./utilities/fetch-link-health.ts";
import { storeExpiredLinkStatusCodes } from "./utilities/store-expired-link-status-codes.ts";

import type { RivenPlugin } from "@repo/util-plugin-sdk";

/**
 * Stores answer with the same server error for a dead torrent as they do in an outage,
 * so a server error is only reported as permanent once the store confirms that the torrent is gone.
 */
async function getLinkErrorStatusCode(
  api: StremThruTorzAPI,
  store: Store,
  torrentId: string | null | undefined,
  statusCode: number,
) {
  if (statusCode < 500 || !torrentId) {
    return statusCode;
  }

  const isGone = await api.isTorrentGone(torrentId, store);

  return isGone ? StatusCodes.GONE : statusCode;
}

export const plugin: RivenPlugin = {
  name: pluginConfig.name,
  version: packageJson.version,
  dataSources: [StremThruTorzAPI, StremThruTorznabAPI],
  resolvers: [StremThruResolver],
  hooks: {
    "riven.media-item.download.requested": async ({
      dataSources,
      event: { infoHash, provider: rawStore },
      logger,
    }) => {
      const api = dataSources.get(StremThruTorzAPI);
      const store = Store.parse(rawStore);

      try {
        const { files, id } = await api.addTorrent(infoHash, store);

        return {
          success: true,
          data: {
            torrentId: id,
            files,
          },
        };
      } catch (error) {
        if (error instanceof DataSourceHTTPError) {
          return {
            success: false,
            statusCode: error.response.status,
          };
        }

        if (
          !(error instanceof StremThruTorzAPIError) &&
          !(error instanceof ZodError)
        ) {
          // The store gave no answer, e.g. because of a timeout, so this says nothing about the torrent
          logger.warn(
            `No answer from ${store} for ${infoHash}: ${String(error)}`,
          );

          return {
            success: false,
            statusCode: StatusCodes.GATEWAY_TIMEOUT,
          };
        }

        throw new Error(
          `Failed to get instant availability for ${infoHash} from ${store}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
    },
    "riven.media-item.download.cache-check-requested": async ({
      dataSources,
      event: { infoHashes, provider: rawStore, skipCache },
    }) => {
      const api = dataSources.get(StremThruTorzAPI);
      const store = Store.parse(rawStore);

      try {
        return await api.getCachedTorrents(infoHashes, store, skipCache);
      } catch (error) {
        throw new Error(
          `Failed to get cache torrent status: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
    },
    "riven.media-item.download.provider-list-requested": async ({
      dataSources,
      settings,
    }) => {
      const { validStores, rateLimitedStores } =
        dataSources.get(StremThruTorzAPI);
      const { storePriority } = settings.get(StremThruSettings);

      const providers = new Set(storePriority)
        .intersection(validStores)
        .difference(new Set(rateLimitedStores.keys()));

      return Promise.resolve({
        providers: [...providers],
        rateLimitedProviders: Object.fromEntries(rateLimitedStores),
      });
    },
    "riven.media-item.scrape.requested": async ({ dataSources, event }) => {
      const api = dataSources.get(StremThruTorznabAPI);
      const results = await api.scrape(event);

      return {
        id: event.item.id,
        results,
      };
    },
    "riven.media-item.stream-link.requested": async ({
      dataSources,
      event,
      settings,
    }) => {
      const parsedStore = Store.safeParse(event.item.provider);

      if (!parsedStore.success) {
        throw new Error(parsedStore.error.message);
      }

      const api = dataSources.get(StremThruTorzAPI);
      const pluginSettings = settings.get(StremThruSettings);

      const { data: store } = parsedStore;

      if (!pluginSettings[`${store}ApiKey`]) {
        // If an item is requested with a since-removed provider,
        // return a fatal status code so the core can re-process the item.
        return {
          success: false,
          statusCode: StatusCodes.GONE,
        };
      }

      try {
        const link = await api.getStreamLink(event.item, store);

        return {
          success: true,
          data: {
            link,
            isPermalink: false,
            expiresAt: DateTime.utc().plus({ hours: 3 }).toISO(),
          },
        };
      } catch (error) {
        if (error instanceof DataSourceHTTPError) {
          return {
            success: false,
            statusCode: await getLinkErrorStatusCode(
              api,
              store,
              event.item.providerDownloadId,
              error.response.status,
            ),
          };
        }

        throw new Error(
          `Failed to generate link from ${store}: ${
            error instanceof Error ? error.message : String(error)
          }`,
          { cause: error },
        );
      }
    },
    "riven.media-item.stream-link.health-check.requested": async ({
      event: { link, item },
    }) => {
      const response = await fetchLinkHealth(
        link,
        `Riven StremThru/${packageJson.version}`,
      );

      const deadStatusCodes = new Set<StatusCodes>([
        StatusCodes.NOT_FOUND,
        StatusCodes.GONE,
        StatusCodes.UNAVAILABLE_FOR_LEGAL_REASONS,
      ]);

      const expiredStatusCodes = storeExpiredLinkStatusCodes(
        item.provider as Store,
      );

      const state =
        (deadStatusCodes.has(response.status) ? "dead" : null) ??
        (expiredStatusCodes.has(response.status) ? "expired" : null) ??
        (response.ok ? "healthy" : "failed");

      if (state === "failed") {
        throw new Error(
          `Failed to check stream link health: Received status code ${response.status.toString()}`,
        );
      }

      return {
        state,
        statusCode: response.status,
      };
    },
  },
  settingsSchema: StremThruSettings,
  async validator({ dataSources }) {
    const results = await Promise.all([
      dataSources.get(StremThruTorzAPI).validate(),
      dataSources.get(StremThruTorznabAPI).validate(),
    ]);

    return results.every(Boolean);
  },
};
