import { UnrecoverableError } from "bullmq";
import chalk from "chalk";

import type { DownloaderService } from "#database/services/downloader/downloader.service.ts";
import type { MainRunnerMachineIntake } from "#state-machines/main-runner/index.ts";
import type { UUID } from "node:crypto";

/**
 * Checks that a show or season still has a stream that is not blacklisted.
 *
 * If there is none, it is handled like a failed download, which looks for its seasons or episodes one by one.
 */
export async function assertHasStreams(
  id: UUID,
  downloaderService: DownloaderService,
  sendEvent: MainRunnerMachineIntake,
) {
  const item = await downloaderService.getItemWithoutStreams(id);

  if (!item) {
    return;
  }

  const error = new Error("Every stream found is blacklisted");

  sendEvent({ type: "riven.media-item.download.error", item, error });

  throw new UnrecoverableError(
    `Failed to download ${chalk.bold(item.fullTitle)}: ${error.message}`,
  );
}
