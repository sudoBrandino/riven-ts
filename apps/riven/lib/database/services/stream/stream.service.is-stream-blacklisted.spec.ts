import { DateTime } from "luxon";
import { expect } from "vitest";

import { it } from "#__tests__/test-context.ts";

it("returns true if the stream is blacklisted for the media item/plugin/provider combination", async ({
  services: { streamService },
  completedMovieContext: {
    completedMovie,
    streams: [stream],
  },
}) => {
  expect.assert(stream);

  await streamService.blacklistActiveStream({
    mediaItem: completedMovie,
    provider: "test-provider",
    plugin: "test-plugin",
  });

  const isBlacklisted = await streamService.isStreamBlacklisted({
    mediaItem: completedMovie,
    stream: stream.infoHash,
    plugin: "test-plugin",
    provider: "test-provider",
  });

  expect(isBlacklisted).toBe(true);
});

it("returns false if the stream is not blacklisted for the media item/plugin/provider combination", async ({
  services: { streamService },
  completedMovieContext: {
    completedMovie,
    streams: [stream],
  },
}) => {
  expect.assert(stream);

  await streamService.blacklistActiveStream({
    mediaItem: completedMovie,
    provider: "test-provider",
    plugin: "test-plugin",
  });

  const isBlacklisted = await streamService.isStreamBlacklisted({
    mediaItem: completedMovie,
    stream: stream.infoHash,
    plugin: "another-plugin",
    provider: "another-provider",
  });

  expect(isBlacklisted).toBe(false);
});

it("returns false once the blacklisting has expired", async ({
  services: { streamService },
  completedMovieContext: {
    completedMovie,
    streams: [stream],
  },
}) => {
  expect.assert(stream);

  const query = {
    mediaItem: completedMovie.id,
    stream: stream.infoHash,
    plugin: "test-plugin",
    provider: "test-provider",
  };
  const blacklist = async (hours: number | null) =>
    streamService.blacklistStreamByInfoHash(
      completedMovie.id,
      stream.infoHash,
      "test-plugin",
      "test-provider",
      hours === null ? null : DateTime.utc().plus({ hours }).toJSDate(),
    );

  await blacklist(-1);

  await expect(streamService.isStreamBlacklisted(query)).resolves.toBe(false);

  // Failing again starts a new period
  await blacklist(1);

  await expect(streamService.isStreamBlacklisted(query)).resolves.toBe(true);

  // A permanent blacklisting is never shortened by a failed download
  await blacklist(null);
  await blacklist(-1);

  await expect(streamService.isStreamBlacklisted(query)).resolves.toBe(true);
});
