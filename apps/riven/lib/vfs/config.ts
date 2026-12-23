export const config = {
  /**
   * Kernel block size; the byte length the OS reads/writes at a time.
   */
  blockSize: 131_072, // 128 KB

  /**
   * Default header size for scanning purposes.
   */
  headerSize: 262_144, // 256 KB

  /**
   * Minimum footer size for scanning purposes.
   */
  minFooterSize: 16_384, // 16 KB

  /**
   * Maximum footer size for scanning purposes.
   */
  maxFooterSize: 10_485_760, // 10 MB

  /**
   * Target footer size as a percentage of the file size.
   */
  targetFooterPercentage: 0.02, // 2%

  /**
   * Chunk size (in bytes) used for streaming calculations.
   */
  chunkSize: 1_048_576, // 1 MB

  /**
   * Timeout for detecting stalled streams.
   */
  activityTimeoutSeconds: 60,

  /**
   * Timeout for establishing a connection to the streaming service.
   */
  connectTimeoutSeconds: 10,

  /**
   * Deadline for serving a single read.
   *
   * This must be shorter than the FUSE deadline (15 seconds by default). Once that has passed, the memory
   * of the read's buffer belongs to someone else, so writing to it could corrupt another read.
   */
  readTimeoutSeconds: 13,

  /**
   * How long a stream may go without sending any data before it is replaced by a new one.
   */
  stallTimeoutSeconds: 5,

  /**
   * How long the streaming service may take to start responding.
   *
   * This can outlast a single read, as later reads keep waiting on the same request.
   */
  responseTimeoutSeconds: 30,

  /**
   * How long to wait after requesting a new stream link before requesting another one for the same file.
   */
  streamLinkRetrySeconds: 10,

  /**
   * How often a stream may be replaced whilst reading a single chunk.
   */
  maxStreamReplacements: 2,

  /**
   * How far ahead of the stream a read may be before the stream is moved, rather than read up to that point.
   *
   * Reads of the same file are made in parallel, so they don't arrive in order.
   */
  maxSkippedBytes: 4_194_304, // 4 MB

  /**
   * How long opening a file may wait for a stream link to be generated and health checked.
   */
  streamLinkTimeoutSeconds: 30,

  /**
   * FUSE deadline for the `open` operation.
   *
   * This must be longer than `streamLinkTimeoutSeconds`, otherwise FUSE gives up on the
   * operation (after 15 seconds by default) while the stream link is still being requested.
   */
  openTimeoutSeconds: 35,

  /**
   * Tolerance for detecting scan reads. Any read that jumps more than this value is considered a scan.
   */
  scanToleranceBlocks: 25,

  /**
   * Reads don't always come in exactly sequentially;
   * they may be interleaved with other reads (e.g. 1 -> 3 -> 2 -> 4).
   *
   * This allows for some tolerance during the calculations.
   */
  sequentialReadToleranceBlocks: 10,

  /**
   * Scan tolerance in bytes.
   */
  get scanToleranceBytes() {
    return this.scanToleranceBlocks * this.blockSize;
  },

  /**
   * Tolerance for sequential reads to account for interleaved reads.
   */
  get sequentialReadTolerance() {
    return this.blockSize * this.sequentialReadToleranceBlocks;
  },
} as const;
