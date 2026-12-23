import chalk from "chalk";
import { DateTime } from "luxon";
import { z, ZodError } from "zod";

import { InvalidTorrentError } from "#message-queue/sandboxed-jobs/jobs/validate-torrent-files/utilities/validate-torrent-files.ts";
import { logger } from "#utilities/logger/logger.ts";

import { checkCachedFiles } from "./check-cached-files.ts";
import { describeProvider } from "./describe-provider.ts";
import { getPluginDownloadResult } from "./get-plugin-download-result.ts";
import { getValidTorrentFiles } from "./get-valid-torrent-files.ts";
import { isStillCached } from "./is-still-cached.ts";
import { removeCompletedJob } from "./reusable-plugin-job.ts";

import type { FindValidTorrentContext } from "#message-queue/flows/process-media-item/steps/download/steps/find-valid-torrent/find-valid-torrent.processor.ts";
import type { ValidTorrent } from "#message-queue/flows/process-media-item/steps/download/steps/find-valid-torrent/find-valid-torrent.schema.ts";
import type { RivenPlugin } from "@repo/util-plugin-sdk";

/**
 * How long to leave a torrent alone after a provider could not find it.
 */
const FAILED_DOWNLOAD_BLACKLIST_HOURS = 24;

/**
 * Attempts to download and validate a torrent from a single plugin provider.
 *
 * @returns The valid torrent, or `null` if the provider could not provide it
 * @throws {InvalidTorrentError} If the torrent's files failed validation
 */
export async function attemptProviderDownload(
  context: FindValidTorrentContext,
  infoHash: string,
  plugin: RivenPlugin,
  pluginName: string,
  provider: string | null,
): Promise<ValidTorrent | null> {
  const { job, scope, mediaItem, parent, rivenContext, streamService } =
    context;

  const isBlacklisted = await streamService.isStreamBlacklisted({
    mediaItem,
    stream: infoHash,
    plugin: pluginName,
    provider,
  });

  if (isBlacklisted) {
    logger.debug(
      `Skipping blacklisted stream ${infoHash} on ${pluginName}${describeProvider("via", provider)} for ${chalk.bold(mediaItem.fullTitle)}`,
    );

    return null;
  }

  scope.setTag("riven.downloader-provider", provider);

  await job.log(
    `Checking ${infoHash} on ${pluginName}${describeProvider("via", provider)}`,
  );

  try {
    const hasCacheCheckHook = Boolean(
      plugin.hooks["riven.media-item.download.cache-check-requested"],
    );

    if (
      hasCacheCheckHook &&
      !(await checkCachedFiles(context, infoHash, pluginName, provider))
    ) {
      return null;
    }

    const { job: downloadJob, result } = await getPluginDownloadResult(
      infoHash,
      pluginName,
      provider,
      parent,
      rivenContext,
    );

    if (!result.success) {
      const isDeadTorrent = streamService.isFatalStatusCode(result.statusCode);

      if (
        isDeadTorrent &&
        hasCacheCheckHook &&
        (await isStillCached(infoHash, pluginName, provider, rivenContext))
      ) {
        // The provider contradicts itself, so the torrent is worth another attempt later. That attempt must reach the
        // provider, instead of reusing this result for as long as the queue keeps it.
        await removeCompletedJob(downloadJob);

        logger.info(
          `${pluginName} could not find ${infoHash}${describeProvider("via", provider)} for ${mediaItem.fullTitle}, but may still have it ready; not blacklisting it`,
        );

        await job.log(
          `${infoHash}:${pluginName}${describeProvider("via", provider)} Download attempt failed, but the torrent may still be ready`,
        );

        return null;
      }

      if (isDeadTorrent) {
        await streamService.blacklistStreamByInfoHash(
          mediaItem.id,
          infoHash,
          pluginName,
          provider,
          DateTime.utc()
            .plus({ hours: FAILED_DOWNLOAD_BLACKLIST_HOURS })
            .toJSDate(),
        );

        logger.info(
          `Blacklisted ${infoHash} on ${pluginName}${describeProvider("via", provider)} for ${mediaItem.fullTitle} due to failed download attempt`,
        );

        await job.log(
          `${infoHash}:${pluginName}${describeProvider("via", provider)} Download attempt failed; stream blacklisted`,
        );
      }

      return null;
    }

    await job.log(`${infoHash}: Downloaded torrent metadata`);

    const validatedFiles = await getValidTorrentFiles(
      mediaItem,
      infoHash,
      result.data.files,
      false,
      parent,
    );

    await job.log(`${infoHash}: Downloaded files are valid`);

    return {
      torrentId: result.data.torrentId,
      infoHash,
      files: validatedFiles,
      provider,
    };
  } catch (error) {
    if (error instanceof InvalidTorrentError) {
      throw error;
    }

    const errorMessage =
      error instanceof ZodError ? z.prettifyError(error) : String(error);

    logger.debug(`${mediaItem.type} ${mediaItem.fullTitle} - ${errorMessage}`);

    return null;
  }
}
