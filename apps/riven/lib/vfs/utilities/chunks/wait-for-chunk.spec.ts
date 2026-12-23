import Fuse from "@zkochan/fuse-native";
import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import { expect, it as baseIt, vi } from "vitest";

import { withReadContext } from "#vfs/__tests__/with-read-context.ts";
import { ChunkMetadata } from "#vfs/schemas/chunk.schema.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { fdToCurrentStreamPositionMap } from "#vfs/utilities/file-handle-map.ts";
import { seek } from "#vfs/utilities/seek.ts";

import { waitForChunk } from "./wait-for-chunk.ts";

import type { Dispatcher } from "undici";
import type BodyReadable from "undici/types/readable.ts";

const chunk = ChunkMetadata.parse({
  fileName: "movie.mkv",
  index: 0,
  start: 0,
  end: 7,
});

const it = baseIt
  .extend(
    "spyOnAbortSignalTimeout",
    () => () => vi.spyOn(AbortSignal, "timeout"),
  )
  .extend(
    "createFinishedReader",
    () => (data: string) =>
      Readable.from([Buffer.from(data)], {
        objectMode: false,
      }) as unknown as BodyReadable.default,
  )
  .extend(
    "createReader",
    () => () =>
      new Readable({
        read() {
          /* data is pushed by each test */
        },
      }) as unknown as BodyReadable.default & Readable,
  );

it.beforeEach(() => {
  chunkCache.clear();
  fdToCurrentStreamPositionMap.clear();
  fdToCurrentStreamPositionMap.set(1, 100);
});

it("reads the chunk once enough data arrives and advances the stream position", async ({
  createReader,
}) => {
  const reader = createReader();
  const data = Buffer.from("abcdefghij");

  const result = withReadContext(async () => waitForChunk(reader, chunk));

  setImmediate(() => {
    reader.push(data);
  });

  await expect(result).resolves.toStrictEqual({
    chunk: data.subarray(0, chunk.size),
    fetchedFromCache: false,
  });

  expect(fdToCurrentStreamPositionMap.get(1)).toBe(100 + chunk.size);
});

it("returns the chunk cached by another read whilst waiting without advancing the stream position", async ({
  createReader,
}) => {
  const reader = createReader();
  const cached = Buffer.from("cached!!");

  const result = withReadContext(async () => waitForChunk(reader, chunk));

  chunkCache.set(chunk.cacheKey, cached);

  await expect(result).resolves.toStrictEqual({
    chunk: cached,
    fetchedFromCache: true,
  });

  expect(fdToCurrentStreamPositionMap.get(1)).toBe(100);
});

it("returns the chunk cached by another read when a third read's seek has cleared the stream position", async ({
  createReader,
}) => {
  const cached = Buffer.from("cached!!");

  const result = withReadContext(async () =>
    waitForChunk(createReader(), chunk),
  );

  chunkCache.set(chunk.cacheKey, cached);
  fdToCurrentStreamPositionMap.delete(1);

  await expect(result).resolves.toStrictEqual({
    chunk: cached,
    fetchedFromCache: true,
  });
});

it("aborts waiting for the chunk when a seek is detected", async ({
  createReader,
}) => {
  const reader = createReader();
  const seekController = new AbortController();

  const result = withReadContext(async () => waitForChunk(reader, chunk), {
    seekController,
  });

  seekController.abort();

  await expect(result).rejects.toMatchObject({
    name: "SeekDetectedError",
    errorCode: Fuse.EIO,
  });
});

it("leaves the stream data unread once a seek has been detected", async ({
  createReader,
}) => {
  const reader = createReader();
  const seekController = new AbortController();

  reader.push(Buffer.from("abcdefgh"));
  seekController.abort();

  await expect(
    withReadContext(async () => waitForChunk(reader, chunk), {
      seekController,
    }),
  ).rejects.toMatchObject({ name: "SeekDetectedError" });

  // The retried read must receive this data from the same stream position
  expect(reader.readableLength).toBe(chunk.size);
  expect(fdToCurrentStreamPositionMap.get(1)).toBe(100);
});

it("discards a chunk cached by another read when a seek is detected whilst waiting", async ({
  createReader,
}) => {
  const reader = createReader();
  const seekController = new AbortController();

  const result = withReadContext(async () => waitForChunk(reader, chunk), {
    seekController,
  });

  chunkCache.set(chunk.cacheKey, Buffer.from("cached!!"));
  seekController.abort();

  await expect(result).rejects.toMatchObject({ name: "SeekDetectedError" });
});

it("stops waiting as for its own seek when another read's seek closes the stream", async ({
  createReader,
}) => {
  const reader = Object.assign(createReader(), {
    dump: vi.fn<() => Promise<void>>(async () => {
      reader.destroy();

      return Promise.resolve();
    }),
  });

  const waitingRead = withReadContext(async () => waitForChunk(reader, chunk));

  await withReadContext(
    () => {
      seek(100, 5000);
    },
    {
      responsePromise: Promise.resolve({
        body: reader,
      } as unknown as Dispatcher.ResponseData),
    },
  );

  await expect(waitingRead).rejects.toMatchObject({
    name: "SeekDetectedError",
    errorCode: Fuse.EIO,
  });
});

it("fails with EIO when the stream is aborted before the chunk arrives", async ({
  createReader,
}) => {
  const reader = createReader();

  reader.destroy();

  await expect(
    withReadContext(async () => waitForChunk(reader, chunk)),
  ).rejects.toMatchObject({
    name: "StreamLostError",
    errorCode: Fuse.EIO,
    message: expect.stringContaining(
      `Stream was lost before chunk could be read ${chunk.rangeLabel}`,
    ),
  });
});

it("rejects the end of a stream that stopped partway through the chunk", async ({
  createFinishedReader,
}) => {
  const reader = createFinishedReader("abc");

  await expect(
    withReadContext(async () => waitForChunk(reader, chunk)),
  ).rejects.toMatchObject({
    name: "StreamLostError",
    errorCode: Fuse.EIO,
    message: expect.stringContaining("Stream ended after 3 of 8 bytes"),
  });

  expect(fdToCurrentStreamPositionMap.get(1)).toBe(100);
});

it("stops waiting when the stream has ended right before the chunk", async ({
  createFinishedReader,
}) => {
  const reader = createFinishedReader("abcdefgh");

  await withReadContext(async () => waitForChunk(reader, chunk));

  await expect(
    withReadContext(async () => waitForChunk(reader, chunk)),
  ).rejects.toMatchObject({ name: "StreamLostError" });
});

it("fails with ETIMEDOUT when the chunk does not arrive in time", async ({
  spyOnAbortSignalTimeout,
  createReader,
}) => {
  spyOnAbortSignalTimeout().mockReturnValue(AbortSignal.abort());

  const reader = createReader();

  await expect(
    withReadContext(async () => waitForChunk(reader, chunk)),
  ).rejects.toMatchObject({
    name: "FuseError",
    errorCode: Fuse.ETIMEDOUT,
    message: expect.stringContaining(
      `Timed out waiting for chunk ${chunk.rangeLabel}`,
    ),
  });
});
