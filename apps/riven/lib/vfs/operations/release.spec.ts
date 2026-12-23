import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";

import { calculateFileChunks } from "#vfs/utilities/chunks/calculate-file-chunks.ts";
import {
  fdToFileHandleMeta,
  fdToFileStreamMap,
  fdToPreviousReadPositionMap,
  mediaEntryIdToFdCountMap,
  mediaEntryIdToFileChunkCalculationsMap,
} from "#vfs/utilities/file-handle-map.ts";
import { FileStream } from "#vfs/utilities/file-stream.ts";

import { releaseSync } from "./release.ts";

type ReleaseCallback = Parameters<typeof releaseSync>[2];

const fileName = "movie.mkv";
const mediaEntryId = randomUUID();
const fileSize = 1024 * 1024 * 1024;

const releaseFd = async (fd: number) => {
  const callback = vi.fn<ReleaseCallback>();

  releaseSync(`/movies/${fileName}`, fd, callback);

  await vi.waitFor(() => {
    expect(callback).toHaveBeenCalledOnce();
  });

  return callback.mock.calls[0]?.[0];
};

const openMediaFd = (fd: number) => {
  const fileHandle = {
    type: "media",
    fileSize,
    filePath: `/movies/${fileName}`,
    fileBaseName: fileName,
    mediaEntryId,
    url: `http://example.com/${fileName}`,
  } as const;

  fdToFileHandleMeta.set(fd, fileHandle);
  fdToFileStreamMap.set(fd, new FileStream(fileHandle));
  fdToPreviousReadPositionMap.set(fd, 512);
  mediaEntryIdToFdCountMap.set(
    mediaEntryId,
    (mediaEntryIdToFdCountMap.get(mediaEntryId) ?? 0) + 1,
  );
};

const expectFdReleased = (fd: number) => {
  for (const map of [
    fdToFileHandleMeta,
    fdToFileStreamMap,
    fdToPreviousReadPositionMap,
  ]) {
    expect(map.has(fd)).toBe(false);
  }
};

it.beforeEach(() => {
  for (const map of [
    fdToFileHandleMeta,
    fdToFileStreamMap,
    fdToPreviousReadPositionMap,
    mediaEntryIdToFdCountMap,
    mediaEntryIdToFileChunkCalculationsMap,
  ]) {
    map.clear();
  }

  mediaEntryIdToFileChunkCalculationsMap.set(
    mediaEntryId,
    calculateFileChunks(mediaEntryId, fileSize),
  );
});

it("clears the file name mappings when the last file descriptor is released", async () => {
  openMediaFd(1);

  await expect(releaseFd(1)).resolves.toBe(0);

  expectFdReleased(1);
  expect(mediaEntryIdToFdCountMap.has(mediaEntryId)).toBe(false);
  expect(mediaEntryIdToFileChunkCalculationsMap.has(mediaEntryId)).toBe(false);
});

it("keeps the file name mappings while other file descriptors reference the file", async () => {
  openMediaFd(1);
  openMediaFd(2);

  await expect(releaseFd(1)).resolves.toBe(0);

  expectFdReleased(1);
  expect(fdToFileHandleMeta.has(2)).toBe(true);
  expect(fdToFileStreamMap.has(2)).toBe(true);
  expect(mediaEntryIdToFdCountMap.get(mediaEntryId)).toBe(1);
  expect(mediaEntryIdToFileChunkCalculationsMap.has(mediaEntryId)).toBe(true);
});

it("leaves the file name mappings alone when releasing a subtitle", async () => {
  openMediaFd(1);

  fdToFileHandleMeta.set(2, {
    type: "subtitle",
    fileSize: 5,
    filePath: "/movies/movie.en.srt",
    fileBaseName: "movie.en.srt",
    contentBuffer: Buffer.from("hello"),
  });

  await expect(releaseFd(2)).resolves.toBe(0);

  expect(fdToFileHandleMeta.has(2)).toBe(false);
  expect(mediaEntryIdToFdCountMap.get(mediaEntryId)).toBe(1);
  expect(mediaEntryIdToFileChunkCalculationsMap.has(mediaEntryId)).toBe(true);
});

it("succeeds when releasing an unknown file descriptor", async () => {
  openMediaFd(1);

  await expect(releaseFd(99)).resolves.toBe(0);

  expect(fdToFileHandleMeta.has(1)).toBe(true);
  expect(mediaEntryIdToFdCountMap.get(mediaEntryId)).toBe(1);
});

it("closes the stream of the file descriptor", async () => {
  openMediaFd(1);
  openMediaFd(2);

  const releasedStream = fdToFileStreamMap.get(1);
  const otherStream = fdToFileStreamMap.get(2);

  expect.assert(releasedStream && otherStream);

  const closeReleased = vi.spyOn(releasedStream, "close");
  const closeOther = vi.spyOn(otherStream, "close");

  await expect(releaseFd(1)).resolves.toBe(0);

  expect(closeReleased).toHaveBeenCalledOnce();
  expect(closeOther).not.toHaveBeenCalled();
});

it("clears the file name mappings when the file has no tracked descriptor count", async () => {
  openMediaFd(1);
  mediaEntryIdToFdCountMap.delete(mediaEntryId);

  await expect(releaseFd(1)).resolves.toBe(0);

  expect(mediaEntryIdToFdCountMap.has(mediaEntryId)).toBe(false);
  expect(mediaEntryIdToFileChunkCalculationsMap.has(mediaEntryId)).toBe(false);
});
