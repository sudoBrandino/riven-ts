import { BaseDataSource } from "@repo/util-plugin-sdk";
import { Duration } from "@repo/util-plugin-sdk/helpers/dates";
import { StatusCodes } from "@repo/util-plugin-sdk/utilities/status-codes";

import { TTLCache } from "@isaacs/ttlcache";
import { URL } from "node:url";

import packageJson from "../../package.json" with { type: "json" };
import { AddTorrentResponse } from "../schemas/add-torrent-response.schema.ts";
import { CacheCheckResponse } from "../schemas/cache-check-response.schema.ts";
import { DeleteTorrentResponse } from "../schemas/delete-torrent-response.schema.ts";
import { GenerateLinkResponse } from "../schemas/generate-link-response.schema.ts";
import { GetTorrentResponse } from "../schemas/get-torrent-response.schema.ts";
import { ItemStatus } from "../schemas/item-status.schema.ts";
import { StoreUserResponse } from "../schemas/store-user-response.schema.ts";
import { Store } from "../schemas/store.schema.ts";
import { TorrentNotFoundResponse } from "../schemas/torrent-not-found-response.schema.ts";
import { TorrentStateResponse } from "../schemas/torrent-state-response.schema.ts";
import { isDeadTorrent } from "../utilities/is-dead-torrent.ts";

import type { StremThruSettings } from "../stremthru-settings.schema.ts";
import type { AugmentedRequest } from "@apollo/datasource-rest";
import type {
  DataSourceFetchResult,
  RequestOptions,
  ValueOrPromise,
} from "@apollo/datasource-rest/dist/RESTDataSource.js";
import type { MediaEntry } from "@repo/util-plugin-sdk/dto/entities";
import type { DebridFile } from "@repo/util-plugin-sdk/schemas/torrents/debrid-file";

const storeNameHeader = "x-stremthru-store-name";

/**
 * The store answered, but not with something that can be used, or it cannot be asked at all.
 */
export class StremThruTorzAPIError extends Error {
  public override name = "StremThruTorzAPIError";
}

export class StremThruTorzAPI extends BaseDataSource<StremThruSettings> {
  public override baseURL = this.settings.stremThruUrl;

  public override serviceName = "StremThru [Torz]";

  protected override concurrency = 1; // Lower the concurrency to prevent queue build-ups, as this API aggressively rate-limits itself

  #validStores: Store[] = [];

  public get validStores() {
    return new Set(this.#validStores);
  }

  readonly #rateLimitedStores = new TTLCache<Store, true>();

  public get rateLimitedStores() {
    return new Map(
      this.#rateLimitedStores
        .keys()
        .map(
          (store) =>
            [store, this.#rateLimitedStores.getRemainingTTL(store)] as const,
        )
        .toArray(),
    );
  }

  /**
   * Stores that provide stream links directly from the torrent file,
   * rather than requiring a separate link generation step.
   */
  readonly #directLinkStores = new Set<Store>(["premiumize", "debridlink"]);

  /**
   * Stores whose links point to a file by its position in the torrent.
   *
   * The files of a torrent can be reordered after it was downloaded, which makes a saved link point to another file.
   */
  readonly #positionalLinkStores = new Set<Store>(["torbox"]);

  /**
   * How long to wait for a store to say whether it still has a torrent.
   */
  readonly #torrentLookupTimeoutMs = 5000;

  /**
   * How long to wait for the current files of a torrent. Someone is waiting for the file to open.
   */
  readonly #torrentFilesTimeoutMs = 3000;

  #buildCommonHeaders(store: Store) {
    return {
      [storeNameHeader]: store,
    };
  }

  #buildAuthorizationHeader(store: Store) {
    const apiKey = this.settings[`${store}ApiKey`];

    if (!apiKey) {
      throw new StremThruTorzAPIError(`Missing API key for ${store}`);
    }

    return { "x-stremthru-store-authorization": `Bearer ${apiKey}` };
  }

  protected override willSendRequest(
    _path: string,
    requestOpts: AugmentedRequest,
  ): ValueOrPromise<void> {
    const { data: store } = Store.safeParse(
      requestOpts.headers[storeNameHeader],
    );

    if (!store) {
      throw new StremThruTorzAPIError("Store is required");
    }

    Object.assign(requestOpts.headers, this.#buildAuthorizationHeader(store));
  }

  protected override cacheKeyFor(url: URL, request: RequestOptions): string {
    const baseKey = super.cacheKeyFor(url, request);
    const store = request.headers?.[storeNameHeader];

    if (!store) {
      return baseKey;
    }

    return `${baseKey}:${store}`;
  }

  /**
   * As this datasource is designed to interact with multiple stores
   * that share the same API but have different rate limits,
   * we need to track rate limits on a per-store basis.
   *
   * When a rate limit is hit, we add the store to the `rateLimitedStores` set
   * and prevent any requests to that store until the TTL expires.
   */
  protected override didEncounterRateLimit(
    request: RequestOptions,
    _response: DataSourceFetchResult<unknown>["response"],
    waitMs: number,
  ): void {
    const store = Store.parse(request.headers?.[storeNameHeader]);
    const hasExistingRateLimitForStore = this.#rateLimitedStores.has(store);

    this.#rateLimitedStores.set(store, true, { ttl: waitMs });

    if (!hasExistingRateLimitForStore) {
      const formattedWaitTime = Duration.fromMillis(waitMs).rescale().toHuman();

      this.logger.warn(
        `[${this.serviceName}] Store ${store} is being rate limited. Requests will resume after ${formattedWaitTime}.`,
      );
    }
  }

  public override async validate(): Promise<boolean> {
    this.#validStores = [];

    const configuredStores = Store.options.filter(
      (storeName) => this.settings[`${storeName}ApiKey`],
    );

    if (configuredStores.length === 0) {
      this.logger.warn("No store API keys configured for StremThru Torz.");

      return false;
    }

    const results = await Promise.all(
      configuredStores.map(async (store) => {
        try {
          const response = await this.get<unknown>("v0/store/user", {
            headers: this.#buildCommonHeaders(store),
          });

          const parsed = StoreUserResponse.safeParse(response);

          if (!parsed.success) {
            this.logger.warn(
              `StremThru Torz unexpected response for store: ${store}`,
            );

            return false;
          }

          const { data } = parsed.data;

          switch (data.subscription_status) {
            case "premium": {
              this.logger.info(
                `Valid premium subscription for store: ${store}`,
              );

              return true;
            }
            case "expired": {
              this.logger.warn(`Subscription expired for store: ${store}`);

              return false;
            }
            case "trial": {
              this.logger.info(`Trial subscription for store: ${store}`);

              return true;
            }
          }
        } catch {
          this.logger.warn(
            `StremThru Torz validation failed for store: ${store}`,
          );

          return false;
        }
      }),
    );

    this.#validStores = configuredStores.filter((_, index) => results[index]);

    if (this.#validStores.length === 0) {
      this.logger.warn("No valid stores found for StremThru Torz.");

      return false;
    }

    return true;
  }

  public async addTorrent(infoHash: string, store: Store) {
    const response = await this.post<unknown>("v0/store/torz", {
      headers: this.#buildCommonHeaders(store),
      body: JSON.stringify({
        link: infoHash,
      }),
    });

    const { data } = AddTorrentResponse.parse(response);

    if (!data) {
      throw new StremThruTorzAPIError(
        `No data returned from ${store} for ${infoHash}`,
      );
    }

    if (data.status !== "downloaded") {
      try {
        await this.removeTorrent(data.id, store);
      } catch (removeError) {
        this.logger.warn(
          `Failed to remove torrent ${data.id} for ${infoHash} on ${store}: ${String(removeError)}`,
        );
      }

      throw new StremThruTorzAPIError(
        `${infoHash} was in the ${data.status} state on ${store}; the torrent will not be downloaded.`,
      );
    }

    return data;
  }

  public async getTorrent(id: string, store: Store) {
    const response = await this.get<unknown>(
      `v0/store/torz/${encodeURIComponent(id)}`,
      {
        headers: this.#buildCommonHeaders(store),
      },
    );

    const { data } = GetTorrentResponse.parse(response);

    if (!data) {
      throw new StremThruTorzAPIError(
        `No data returned from ${store} for torrent ${id}`,
      );
    }

    return data;
  }

  /**
   * Requests a torrent without using the queue, which would retry the request for up to 30 seconds
   * and hold up other requests to StremThru.
   */
  async #lookUpTorrent(id: string, store: Store, timeoutMs: number) {
    return fetch(
      new URL(`v0/store/torz/${encodeURIComponent(id)}`, this.baseURL),
      {
        headers: {
          ...this.#buildCommonHeaders(store),
          ...this.#buildAuthorizationHeader(store),
          "user-agent": `Riven StremThru/${packageJson.version}`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  }

  /**
   * Asks a store whether it can no longer serve a torrent.
   *
   * Only a definite answer from the store counts. If the lookup fails in any way, the torrent is assumed to be fine,
   * so that an outage is never mistaken for a dead torrent.
   *
   * The queue would drop the error body that tells a missing torrent apart from a missing route.
   */
  public async isTorrentGone(id: string, store: Store) {
    try {
      const response = await this.#lookUpTorrent(
        id,
        store,
        this.#torrentLookupTimeoutMs,
      );
      const body: unknown = await response.json();

      const { data: state } = TorrentStateResponse.safeParse(body);
      const isGone = response.ok
        ? state !== undefined && isDeadTorrent(state.data)
        : response.status === StatusCodes.NOT_FOUND.valueOf() &&
          TorrentNotFoundResponse.safeParse(body).success;

      if (isGone) {
        this.logger.warn(
          `[${this.serviceName}] ${store} can no longer serve torrent ${id}`,
        );
      }

      return isGone;
    } catch (error) {
      this.logger.debug(
        `[${this.serviceName}] Unable to look up torrent ${id} on ${store}: ${String(error)}`,
      );

      return false;
    }
  }

  public async removeTorrent(id: string, store: Store) {
    const response = await this.delete<unknown>(`v0/store/torz/${id}`, {
      headers: this.#buildCommonHeaders(store),
    });

    return DeleteTorrentResponse.parse(response).data;
  }

  async #processCacheCheckChunk(
    chunk: string[],
    store: Store,
    skipCache: boolean,
  ) {
    const response = await this.get<unknown>("v0/store/torz/check", {
      headers: this.#buildCommonHeaders(store),
      params: {
        hash: chunk.join(","),
      },
      cacheOptions: {
        ttl: 60 * 60 * 24,
      },
      skipCache,
    });

    const {
      data: { items },
    } = CacheCheckResponse.parse(response);

    const allowedStatuses = ItemStatus.extract([
      "cached",
      "downloaded",
      "unknown",
    ]);

    const result: Record<string, DebridFile[]> = {};

    for (const item of items) {
      if (!allowedStatuses.safeParse(item.status).success) {
        continue;
      }

      result[item.hash] = item.files;
    }

    return result;
  }

  /**
   * @param skipCache Whether to ask the store itself, instead of using an answer from the last 24 hours
   */
  public async getCachedTorrents(
    infoHashes: string[],
    store: Store,
    skipCache = false,
  ) {
    const chunkSize = 500;
    const infoHashSet = new Set(infoHashes);
    const requests: Promise<Record<string, DebridFile[]>>[] = [];

    for (let i = 0; i < infoHashSet.size; i += chunkSize) {
      const chunk = infoHashSet.values().drop(i).take(chunkSize).toArray();

      requests.push(this.#processCacheCheckChunk(chunk, store, skipCache));
    }

    const results = await Promise.all(requests);

    const combined: Record<string, DebridFile[]> = {};

    for (const result of results) {
      Object.assign(combined, result);
    }

    return combined;
  }

  async #getStreamLinkFromTorrentFile(mediaEntry: MediaEntry, store: Store) {
    if (!mediaEntry.providerDownloadId) {
      throw new Error(
        `Media entry ${mediaEntry.id} does not have a provider download ID`,
      );
    }

    const { files } = await this.getTorrent(
      mediaEntry.providerDownloadId,
      store,
    );

    const file = files.find(({ name }) => name === mediaEntry.originalFilename);

    if (!file) {
      throw new Error(
        `File ${mediaEntry.originalFilename} not found in torrent ${mediaEntry.providerDownloadId} on store ${store}`,
      );
    }

    if (!file.link) {
      throw new Error(
        `File ${mediaEntry.originalFilename} in torrent ${mediaEntry.providerDownloadId} on store ${store} does not have a download link`,
      );
    }

    return file.link;
  }

  /**
   * Finds the current download URL of an entry's file, in case the store has reordered the torrent's files.
   *
   * The saved download URL is used if the file can't be identified with certainty.
   */
  async #getCurrentDownloadUrl(mediaEntry: MediaEntry, store: Store) {
    const { downloadUrl, fileSize, originalFilename, providerDownloadId } =
      mediaEntry;

    if (!providerDownloadId || !this.#positionalLinkStores.has(store)) {
      return downloadUrl;
    }

    try {
      const response = await this.#lookUpTorrent(
        providerDownloadId,
        store,
        this.#torrentFilesTimeoutMs,
      );
      const { data } = GetTorrentResponse.parse(await response.json());
      const links = (data?.files ?? [])
        .filter(
          ({ name, size }) => name === originalFilename && size === fileSize,
        )
        .map(({ link }) => link);

      const [currentLink] = links;

      if (!currentLink || links.length > 1 || currentLink === downloadUrl) {
        return downloadUrl;
      }

      this.logger.warn(
        `[${this.serviceName}] ${store} has reordered the files of torrent ${providerDownloadId}; using the current position of ${originalFilename}`,
      );

      return currentLink;
    } catch (error) {
      this.logger.debug(
        `[${this.serviceName}] Unable to look up the files of torrent ${providerDownloadId} on ${store}: ${String(error)}`,
      );

      return downloadUrl;
    }
  }

  async #generateStreamLinkFromDownloadUrl(
    mediaEntry: MediaEntry,
    store: Store,
  ) {
    const downloadUrl = await this.#getCurrentDownloadUrl(mediaEntry, store);

    if (!downloadUrl) {
      throw new Error(
        `Media entry ${mediaEntry.id} does not have a download URL`,
      );
    }

    const response = await this.post<unknown>("v0/store/torz/link/generate", {
      body: JSON.stringify({ link: downloadUrl }),
      headers: this.#buildCommonHeaders(store),
    });

    const { data } = GenerateLinkResponse.parse(response);

    return data.link;
  }

  public async getStreamLink(mediaEntry: MediaEntry, store: Store) {
    const storeProvidesDownloadLink = this.#directLinkStores.has(store);

    return storeProvidesDownloadLink
      ? this.#getStreamLinkFromTorrentFile(mediaEntry, store)
      : this.#generateStreamLinkFromDownloadUrl(mediaEntry, store);
  }
}
