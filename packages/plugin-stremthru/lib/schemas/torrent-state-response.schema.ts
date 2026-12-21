import z from "zod";

import { TorrentStatus } from "./torrent-status.schema.ts";

/**
 * The part of the `GET /v0/store/torz/{torzId}` response that tells whether the store can still serve a torrent.
 *
 * @see {@link https://docs.stremthru.13377001.xyz/api/torz}
 */
export const TorrentStateResponse = z.object({
  data: z.object({
    status: TorrentStatus,
    added_at: z.iso.datetime({ offset: true }),
  }),
});

export type TorrentStateResponse = z.infer<typeof TorrentStateResponse>;
