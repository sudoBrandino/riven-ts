import Fuse from "@zkochan/fuse-native";
import { Buffer } from "node:buffer";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, vi } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { enqueueRequestStreamLink } from "#message-queue/flows/request-stream-link/enqueue-request-stream-link.ts";
import { runSingleJob } from "#message-queue/utilities/run-single-job.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { calculateFileChunks } from "#vfs/utilities/chunks/calculate-file-chunks.ts";
import {
  fdToFileHandleMeta,
  fdToPreviousReadPositionMap,
  mediaEntryIdToFileChunkCalculationsMap,
} from "#vfs/utilities/file-handle-map.ts";

import { readSync } from "./read.ts";
import { releaseSync } from "./release.ts";

import type { ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

vi.mock(import("#message-queue/utilities/run-single-job.ts"));
vi.mock(
  import("#message-queue/flows/request-stream-link/enqueue-request-stream-link.ts"),
);
vi.mock(import("#vfs/config.ts"), async (importOriginal) => {
  const { config } = await importOriginal();

  return {
    // The type of the config only allows its actual values
    config: {
      ...config,
      readTimeoutSeconds: 1,
      stallTimeoutSeconds: 0.2,
    } as never,
  };
});

const megabyte = 1024 ** 2;
const readLength = 131_072;
const fileContents = randomBytes(40 * megabyte);

interface RangeRequest {
  /** The link that was used, without the leading slash */
  link: string;
  start: number;
  end: number;
  response: ServerResponse;
  /** Answers with the requested range */
  serve: () => void;
}

/**
 * Serves a file over HTTP to real file descriptors, so that streams can be slow, stall or be refused.
 */
const it = baseIt.extend("file", async ({}, { onCleanup }) => {
  const mediaEntryId = randomUUID();
  const requests: Omit<RangeRequest, "response" | "serve">[] = [];
  const handler = vi.fn<(request: RangeRequest) => Promise<void> | void>(
    ({ serve }) => {
      serve();
    },
  );
  const server = createServer(({ headers, url = "" }, response) => {
    const [, start = "0", end] =
      /^bytes=(\d+)-(\d+)?$/u.exec(headers.range ?? "") ?? [];
    const range = {
      link: url.slice(1),
      start: Number(start),
      end: Math.min(Number(end ?? Infinity), fileContents.length - 1),
    };

    requests.push(range);

    void handler({
      ...range,
      response,
      serve() {
        response
          .writeHead(206)
          .end(fileContents.subarray(range.start, range.end + 1));
      },
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  const { port } = server.address() as AddressInfo;
  const createLink = (link: string) =>
    `http://127.0.0.1:${port.toString()}/${link}`;

  const open = (fd: number) => {
    fdToFileHandleMeta.set(fd, {
      type: "media",
      fileSize: fileContents.length,
      filePath: "/movies/movie.mkv",
      fileBaseName: "movie.mkv",
      mediaEntryId,
      url: createLink("first"),
    });
  };

  const read = async (fd: number, position: number, length = readLength) => {
    const buffer = Buffer.alloc(length);

    // Reads near the previous position are part of playback, which uses the stream
    if (!fdToPreviousReadPositionMap.has(fd)) {
      fdToPreviousReadPositionMap.set(fd, position);
    }

    const result = await new Promise<number | undefined>((resolve) => {
      readSync("/movies/movie.mkv", fd, buffer, length, position, resolve);
    });

    return {
      result,
      buffer,
      isCorrect: buffer.equals(
        fileContents.subarray(position, position + length),
      ),
    };
  };

  mediaEntryIdToFileChunkCalculationsMap.set(
    mediaEntryId,
    calculateFileChunks(mediaEntryId, fileContents.length),
  );
  chunkCache.clear();
  open(1);

  onCleanup(async () => {
    server.closeAllConnections();

    for (const fd of fdToFileHandleMeta.keys()) {
      await new Promise((resolve) => {
        releaseSync("/movies/movie.mkv", fd, resolve);
      });
    }

    fdToPreviousReadPositionMap.clear();
    server.close();
  });

  return { createLink, handler, mediaEntryId, open, read, requests };
});

it.beforeEach(() => {
  vi.mocked(enqueueRequestStreamLink)
    .mockReset()
    .mockResolvedValue({ job: {} } as never);
  vi.mocked(runSingleJob).mockReset();
});

const success = expect.objectContaining({
  result: readLength,
  isCorrect: true,
});

it("serves parallel reads that arrive out of order", async ({ file }) => {
  // Two chunks' worth of reads, as made by the kernel when it reads ahead
  const positions = [9, 2, 14, 0, 7, 12, 5, 1, 15, 3, 10, 6, 13, 4, 11, 8].map(
    (offset) => 5 * megabyte + offset * readLength,
  );

  await expect(
    Promise.all(positions.map(async (position) => file.read(1, position))),
  ).resolves.toStrictEqual(positions.map(() => success));

  expect(file.requests.length).toBeLessThanOrEqual(3);
});

it("serves a read that jumps to another part of the file without failing it", async ({
  file,
}) => {
  await expect(file.read(1, 5 * megabyte)).resolves.toStrictEqual(success);

  fdToPreviousReadPositionMap.set(1, 25 * megabyte);

  await expect(file.read(1, 25 * megabyte)).resolves.toStrictEqual(success);
});

it("does not open a stream for every read when two positions are read in turn", async ({
  file,
}) => {
  for (let step = 0; step < 10; step++) {
    for (const start of [2, 22]) {
      const position = (start + step) * megabyte;

      fdToPreviousReadPositionMap.set(1, position);

      await expect(file.read(1, position)).resolves.toStrictEqual(success);
    }
  }

  const streams = file.requests.filter(
    ({ end }) => end === fileContents.length - 1,
  );

  expect(streams.length).toBeLessThanOrEqual(3);
});

it("replaces a stream that stops sending data", async ({ file }) => {
  file.handler.mockImplementationOnce(({ response, start }) => {
    response
      .writeHead(206)
      .write(fileContents.subarray(start, start + 300_000));
  });

  await expect(file.read(1, 5 * megabyte)).resolves.toStrictEqual(success);
});

it.for([401, 403, 404, 410])(
  "requests a new stream link when the current one is refused with status %i",
  async (statusCode, { file }) => {
    file.handler.mockImplementation(({ link, response, serve }) => {
      if (link === "second") {
        serve();
      } else {
        response.writeHead(statusCode).end("expired");
      }
    });
    vi.mocked(runSingleJob).mockResolvedValue(file.createLink("second"));

    file.open(2);

    // Everyone who has the file open shares the new link
    await expect(
      Promise.all([
        file.read(1, 5 * megabyte),
        file.read(1, 0),
        file.read(2, 15 * megabyte),
        file.read(2, fileContents.length - readLength),
      ]),
    ).resolves.toStrictEqual([success, success, success, success]);

    expect(runSingleJob).toHaveBeenCalledOnce();
    expect(enqueueRequestStreamLink).toHaveBeenCalledWith({
      mediaEntryId: file.mediaEntryId,
      mediaItemTitle: "movie.mkv",
    });
  },
);

it("uses the new stream link of a file that was opened again since", async ({
  file,
  services: { streamService },
}) => {
  await streamService.saveStreamLink(
    file.mediaEntryId,
    file.createLink("second"),
    60,
  );

  file.handler.mockImplementation(({ link, response, serve }) => {
    if (link === "second") {
      serve();
    } else {
      response.writeHead(403).end("expired");
    }
  });

  await expect(file.read(1, 5 * megabyte)).resolves.toStrictEqual(success);

  expect(runSingleJob).not.toHaveBeenCalled();
});

it("requests a fresh link when the cached link from another open has also expired", async ({
  file,
  services: { streamService },
}) => {
  await streamService.saveStreamLink(
    file.mediaEntryId,
    file.createLink("second"),
    60,
  );

  file.handler.mockImplementation(({ link, response, serve }) => {
    if (link === "third") {
      serve();
    } else {
      response.writeHead(403).end("expired");
    }
  });
  vi.mocked(runSingleJob).mockResolvedValue(file.createLink("third"));

  await expect(file.read(1, 5 * megabyte)).resolves.toStrictEqual(success);

  expect(runSingleJob).toHaveBeenCalledOnce();
});

it("does not request a new stream link for every read when that fails", async ({
  file,
}) => {
  file.handler.mockImplementation(({ response }) => {
    response.writeHead(403).end("expired");
  });
  vi.mocked(runSingleJob).mockRejectedValue(new Error("No link"));

  for (let attempt = 0; attempt < 5; attempt++) {
    await expect(file.read(1, 5 * megabyte)).resolves.toMatchObject({
      result: Fuse.EIO,
    });
  }

  expect(runSingleJob).toHaveBeenCalledOnce();
});

it("does not request a new stream link for every read when the new one is refused too", async ({
  file,
}) => {
  file.handler.mockImplementation(({ response }) => {
    response.writeHead(403).end("expired");
  });
  vi.mocked(runSingleJob).mockResolvedValue(file.createLink("second"));

  for (let attempt = 0; attempt < 5; attempt++) {
    await expect(file.read(1, 5 * megabyte)).resolves.toMatchObject({
      result: Fuse.EIO,
    });
  }

  expect(runSingleJob).toHaveBeenCalledOnce();
});

it("finishes a slow download of the footer after the read that needed it has timed out", async ({
  file,
}) => {
  const position = fileContents.length - readLength;

  file.handler.mockImplementationOnce(async ({ response, start, end }) => {
    response.writeHead(206);

    const partSize = Math.ceil((end - start + 1) / 15);

    for (let offset = start; offset <= end; offset += partSize) {
      response.write(
        fileContents.subarray(offset, Math.min(offset + partSize, end + 1)),
      );

      await sleep(100);
    }

    response.end();
  });

  await expect(file.read(1, position)).resolves.toMatchObject({
    result: Fuse.ETIMEDOUT,
  });
  await expect(file.read(1, position)).resolves.toStrictEqual(success);

  expect(file.requests).toHaveLength(1);
});

it("retries the footer when it stops arriving mid-download", async ({
  file,
}) => {
  const position = fileContents.length - readLength;

  file.handler.mockImplementationOnce(({ response, start }) => {
    response.writeHead(206).write(fileContents.subarray(start, start + 1000));
  });

  await expect(file.read(1, position)).resolves.toStrictEqual(success);

  expect(file.requests).toHaveLength(2);
});

it("requests the footer again on a later read when every retry stops arriving", async ({
  file,
}) => {
  const position = fileContents.length - readLength;

  for (let attempt = 0; attempt < 3; attempt++) {
    file.handler.mockImplementationOnce(({ response, start }) => {
      response.writeHead(206).write(fileContents.subarray(start, start + 1000));
    });
  }

  await expect(file.read(1, position)).resolves.toMatchObject({
    result: Fuse.EIO,
  });
  await expect(file.read(1, position)).resolves.toStrictEqual(success);
});

it("retries a discrete scan read when the connection is cut mid-response", async ({
  file,
}) => {
  const position = 10 * megabyte;
  const scanLength = 65_536;

  // Jump far with a sub-block read so detectReadType selects general-scan
  fdToPreviousReadPositionMap.set(1, 0);

  file.handler.mockImplementationOnce(({ response, start }) => {
    response.writeHead(206).end(fileContents.subarray(start, start + 1000));
  });

  await expect(file.read(1, position, scanLength)).resolves.toMatchObject({
    result: scanLength,
    isCorrect: true,
  });

  expect(file.requests).toHaveLength(2);
});

it("leaves the buffer alone when the data arrives after the read has timed out", async ({
  file,
}) => {
  file.handler.mockImplementationOnce(({ serve }) => {
    setTimeout(serve, 1300);
  });

  const { result, buffer } = await file.read(1, 5 * megabyte);

  expect(result).toBe(Fuse.ETIMEDOUT);

  // The next read gets the data of the request that was already on its way
  await expect(file.read(1, 5 * megabyte)).resolves.toStrictEqual(success);

  await sleep(50);

  expect(buffer.every((byte) => byte === 0)).toBe(true);
  expect(file.requests).toHaveLength(1);
});

it("requests the header once when several reads need it at the same time", async ({
  file,
}) => {
  file.open(2);

  await expect(
    Promise.all([file.read(1, 0), file.read(1, readLength), file.read(2, 0)]),
  ).resolves.toStrictEqual([success, success, success]);

  expect(file.requests).toHaveLength(1);
});
