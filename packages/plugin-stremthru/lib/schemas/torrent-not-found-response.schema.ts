import z from "zod";

/**
 * The error body StremThru sends when a store doesn't have a torrent.
 */
export const TorrentNotFoundResponse = z.object({
  error: z.object({
    code: z.literal("NOT_FOUND"),
  }),
});

export type TorrentNotFoundResponse = z.infer<typeof TorrentNotFoundResponse>;
