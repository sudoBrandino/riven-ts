import Undici from "undici";

import { logger } from "#utilities/logger/logger.ts";
import { config } from "#vfs/config.ts";
import { StreamLostError } from "#vfs/errors/stream-lost.ts";
import { chunkCache } from "#vfs/utilities/chunk-cache.ts";
import { calculateChunkRange } from "#vfs/utilities/chunks/calculate-chunk-range.ts";
import { fetchCachedByteRange } from "#vfs/utilities/chunks/fetch-discrete-byte-range.ts";
import { readStreamChunk } from "#vfs/utilities/chunks/read-stream-chunk.ts";
import { assertInTime, waitInTime } from "#vfs/utilities/read-deadline.ts";
import { requestRange } from "#vfs/utilities/requests/request-range.ts";

import type { ChunkMetadata } from "#vfs/schemas/chunk.schema.ts";
import type { MediaFileHandleMetadata } from "#vfs/utilities/file-handle-map.ts";
import type BodyReadable from "undici/types/readable.ts";

interface OpenStream {
  controller: AbortController;
  body: Promise<BodyReadable.default>;
}

/** An aborted stream reports its error to the read that uses it, if there still is one. */
const ignoreError = () => undefined;

/**
 * Serves the body of an open file from one long-lived stream.
 *
 * The kernel reads ahead, so there are often several reads in progress for a file descriptor. They take turns, as each
 * of them moves the stream along. A read never fails because of another read, and streams that are cut short, stall
 * or expire are replaced whilst the read is waiting.
 */
export class FileStream {
  readonly #fileHandle: MediaFileHandleMetadata;

  #stream: OpenStream | null = null;

  /**
   * The position of the next byte in the stream, which is always the start of a chunk.
   */
  #position = 0;

  /**
   * Where the stream was before it moved. Something else may still be reading from there.
   */
  #previousPosition: number | null = null;

  /**
   * Whether the stream was read from since the last read at the previous position.
   */
  #isInUse = false;

  #isClosed = false;

  #lastRead: Promise<unknown> = Promise.resolve();

  public constructor(fileHandle: MediaFileHandleMetadata) {
    this.#fileHandle = fileHandle;
  }

  /**
   * Reads a chunk, waiting for earlier reads to finish first.
   */
  public async readChunk(chunk: ChunkMetadata, signal: AbortSignal) {
    const read = this.#lastRead.then(async () =>
      this.#readChunk(chunk, signal),
    );

    this.#lastRead = read.catch(ignoreError);

    return waitInTime(read, signal);
  }

  /**
   * Closes the stream. Reads that are still in progress are aborted.
   */
  public close() {
    this.#isClosed = true;

    this.#closeStream();
  }

  async #readChunk(chunk: ChunkMetadata, signal: AbortSignal) {
    assertInTime(signal);
    this.#assertOpen();

    // Another read may have fetched it by now
    const cachedChunk = chunkCache.get(chunk.cacheKey);

    if (cachedChunk) {
      return cachedChunk;
    }

    const [start] = chunk.range;

    // Two positions are being read in turn. Moving the stream back and forth would open a new one for every chunk.
    if (this.#isInUse && this.#previousPosition === start) {
      const data = await fetchCachedByteRange(
        this.#fileHandle,
        chunk.range,
        signal,
      );

      this.#previousPosition = start + chunk.size;
      this.#isInUse = false;

      return data;
    }

    const distance = start - this.#position;

    if (!this.#stream || distance < 0 || distance > config.maxSkippedBytes) {
      this.#moveTo(start);
    }

    this.#isInUse = true;

    while (this.#position < start) {
      await this.#takeChunk(this.#getChunkAt(this.#position), signal);
    }

    return this.#takeChunk(chunk, signal);
  }

  #assertOpen() {
    if (this.#isClosed) {
      throw new Undici.errors.RequestAbortedError("The file has been closed");
    }
  }

  #getChunkAt(position: number) {
    const { fileSize, mediaEntryId } = this.#fileHandle;

    return calculateChunkRange({
      chunkSize: config.chunkSize,
      fileSize,
      fileName: mediaEntryId,
      requestRange: [position, position],
    }).firstChunk;
  }

  #moveTo(position: number) {
    if (this.#stream) {
      logger.debug(
        `Moving stream for ${this.#fileHandle.filePath} from ${this.#position.toString()} to ${position.toString()}`,
      );

      this.#previousPosition = this.#position;
    }

    this.#closeStream();

    this.#position = position;
  }

  /**
   * Takes the next chunk from the stream, replacing the stream if it is lost.
   */
  async #takeChunk(chunk: ChunkMetadata, signal: AbortSignal) {
    for (let replacements = 0; ; replacements += 1) {
      try {
        this.#stream ??= this.#openStream();

        const body = await waitInTime(this.#stream.body, signal);
        const data = await readStreamChunk(body, chunk, signal);

        this.#position += data.byteLength;

        chunkCache.set(chunk.cacheKey, data);

        logger.silly(`Fetched chunk ${chunk.rangeLabel}`);

        return data;
      } catch (error) {
        // A file that was closed in the meantime needs no new stream
        this.#assertOpen();

        if (!(error instanceof StreamLostError)) {
          throw error;
        }

        this.#closeStream();

        if (replacements >= config.maxStreamReplacements) {
          throw error;
        }

        logger.warn(
          `Stream for ${this.#fileHandle.filePath} was lost; reopening it at ${this.#position.toString()}`,
        );
      }
    }
  }

  #openStream() {
    const controller = new AbortController();
    const stream = {
      controller,
      body: this.#requestBody(controller),
    } satisfies OpenStream;

    // Forget a failed request, so that the next read makes a new one
    stream.body.catch(() => {
      if (this.#stream === stream) {
        this.#stream = null;
      }
    });

    return stream;
  }

  async #requestBody({ signal }: AbortController) {
    const { body } = await requestRange(
      this.#fileHandle,
      [this.#position, undefined],
      signal,
    );

    return body;
  }

  #closeStream() {
    this.#stream?.controller.abort();
    this.#stream = null;
  }
}
