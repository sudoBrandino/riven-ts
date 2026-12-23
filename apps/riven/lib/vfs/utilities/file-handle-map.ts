import type { FileChunkCalculations } from "#vfs/schemas/file-chunk-calculations.schema.ts";
import type { FileStream } from "#vfs/utilities/file-stream.ts";
import type { UUID } from "node:crypto";

interface FileHandleMetadataBase {
  fileSize: number;
  filePath: string;
  fileBaseName: string;
}

export interface MediaFileHandleMetadata extends FileHandleMetadataBase {
  type: "media";
  /**
   * Identifies the file in the maps below and in the chunk cache.
   *
   * File names can't be used for this, as different torrents can have different files with the same name.
   */
  mediaEntryId: UUID;
  /**
   * The current stream link. Links expire, so this is replaced during long playback sessions.
   */
  url: string;
}

interface SubtitleFileHandleMetadata extends FileHandleMetadataBase {
  type: "subtitle";
  contentBuffer: Buffer;
}

export type FileHandleMetadata =
  | MediaFileHandleMetadata
  | SubtitleFileHandleMetadata;

/**
 * Maps file descriptor (fd) to the corresponding `FileHandleMetadata`.
 */
export const fdToFileHandleMeta = new Map<number, FileHandleMetadata>();

/**
 * Maps file descriptor (fd) to the stream that serves its body reads.
 */
export const fdToFileStreamMap = new Map<number, FileStream>();

/**
 * Maps file descriptor (fd) to the previous read position.
 */
export const fdToPreviousReadPositionMap = new Map<number, number>();

/**
 * Maps media entry ID to its corresponding `FileChunkCalculations`.
 */
export const mediaEntryIdToFileChunkCalculationsMap = new Map<
  string,
  FileChunkCalculations
>();

/**
 * Maps media entry ID to its corresponding file descriptor (fd) count.
 *
 * This helps track how many active file descriptors are associated with each file,
 * which is useful for resource management and cleanup when files are closed.
 */
export const mediaEntryIdToFdCountMap = new Map<string, number>();
