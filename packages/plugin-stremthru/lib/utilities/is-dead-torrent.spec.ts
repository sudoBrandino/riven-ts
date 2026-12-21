import { DateTime } from "@repo/util-plugin-sdk/helpers/dates";

import { expect, it } from "vitest";

import { TorrentStatus } from "../schemas/torrent-status.schema.ts";
import { isDeadTorrent } from "./is-dead-torrent.ts";

const addedAgo = (hours: number) => DateTime.utc().minus({ hours }).toISO();

it.for([
  "invalid",
  "queued",
  "downloading",
  "processing",
  "uploading",
] as const)(
  "only treats a torrent that is still %s as dead after two days",
  (status) => {
    expect(isDeadTorrent({ status, added_at: addedAgo(49) })).toBe(true);
    expect(isDeadTorrent({ status, added_at: addedAgo(47) })).toBe(false);
  },
);

it("treats a failed torrent as dead straight away", () => {
  expect(isDeadTorrent({ status: "failed", added_at: addedAgo(1) })).toBe(true);
});

it.for(["cached", "downloaded", "unknown"] as const)(
  "never treats a torrent that is %s as dead",
  (status) => {
    expect(isDeadTorrent({ status, added_at: addedAgo(10_000) })).toBe(false);
  },
);

it.for(["1970-01-01T00:00:00Z", "0001-01-01T00:00:00Z"])(
  "does not treat an unfinished torrent as dead if its age is unknown (%s)",
  (added_at) => {
    const statuses = TorrentStatus.exclude(["failed"]).options;

    for (const status of statuses) {
      expect(isDeadTorrent({ status, added_at })).toBe(false);
    }
  },
);
