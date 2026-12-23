import { services } from "#database/database.ts";
import { enqueueRequestStreamLink } from "#message-queue/flows/request-stream-link/enqueue-request-stream-link.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";
import { logger } from "#utilities/logger/logger.ts";
import { config } from "#vfs/config.ts";

import type { MediaFileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";

/**
 * Maps media entry ID to the latest request for a new stream link, which is shared by everyone reading that file.
 */
const pendingLinks = new Map<string, Promise<string>>();

async function requestNewLink({
  mediaEntryId,
  fileBaseName,
}: MediaFileHandleMetadata) {
  await services.streamService.clearStreamLink(mediaEntryId);

  logger.verbose(
    `Stream link for ${fileBaseName} is no longer accepted; requesting a new one`,
  );

  const { job } = await enqueueRequestStreamLink({
    mediaEntryId,
    mediaItemTitle: fileBaseName,
  });

  return runSingleJob(job, config.streamLinkTimeoutSeconds * 1000);
}

/**
 * Gets a new stream link for a file that is already open, as links expire during long playback sessions.
 *
 * @param fileHandle The file being read
 * @param rejectedUrl The link that the streaming service no longer accepts
 * @returns The new stream link
 */
export async function refreshStreamLink(
  fileHandle: MediaFileHandleMetadata,
  rejectedUrl: string,
) {
  const { mediaEntryId } = fileHandle;
  const pendingLink = pendingLinks.get(mediaEntryId);

  if (pendingLink) {
    return pendingLink;
  }

  const cachedLink = await services.streamService.getStreamLink(mediaEntryId);

  // The file was opened again since the link expired; try that link before requesting a new one
  // and without starting the retry cooldown in case it has expired too
  if (cachedLink && cachedLink !== rejectedUrl) {
    return cachedLink;
  }

  const concurrentLink = pendingLinks.get(mediaEntryId);

  if (concurrentLink) {
    return concurrentLink;
  }

  const newLink = requestNewLink(fileHandle);

  pendingLinks.set(mediaEntryId, newLink);

  // Players keep reading after an error, so don't request a link for each of those reads,
  // whether there is no new link or the new one is refused too
  const forgetLater = () => {
    setTimeout(() => {
      pendingLinks.delete(mediaEntryId);
    }, config.streamLinkRetrySeconds * 1000).unref();
  };

  newLink.then(forgetLater, forgetLater);

  return newLink;
}
