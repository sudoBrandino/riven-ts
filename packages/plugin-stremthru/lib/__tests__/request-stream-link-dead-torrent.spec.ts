import { MediaEntry } from "@repo/util-plugin-sdk/dto/entities";
import { DateTime } from "@repo/util-plugin-sdk/helpers/dates";
import { StatusCodes } from "@repo/util-plugin-sdk/utilities/status-codes";

import { delay } from "msw";
import { HttpResponse, http } from "msw/http";
import { expect, vi } from "vitest";

import { it as baseIt } from "./stremthru.test-context.ts";

const oldTorrent = {
  id: "torrent-id",
  files: [],
  added_at: DateTime.utc().minus({ days: 60 }).toISO(),
};

const it = baseIt
  .extend("torrentLookup", () => vi.fn<() => Response | Promise<Response>>())
  .extend(
    "requestStreamLink",
    ({ plugin, dataSourceMap, logger, settings, server, torrentLookup }) =>
      async (linkStatus: number, entry: Partial<MediaEntry> = {}) => {
        const hook = plugin.hooks["riven.media-item.stream-link.requested"];

        expect.assert(hook);

        server.use(
          http.post("**/v0/store/torz/link/generate", () =>
            HttpResponse.json(null, { status: linkStatus }),
          ),
          http.get("**/v0/store/torz/:torrentId", torrentLookup),
        );

        return hook({
          dataSources: dataSourceMap,
          event: {
            item: Object.assign(new MediaEntry(), {
              provider: "realdebrid",
              providerDownloadId: "torrent-id",
              downloadUrl: "https://example.com/download-link",
              ...entry,
            }),
          },
          logger,
          settings,
        });
      },
  );

it.for([
  {
    scenario: "does not have the torrent",
    status: 404,
    body: { error: { code: "NOT_FOUND", message: "not found", errors: [] } },
  },
  {
    scenario: "failed to download the torrent",
    status: 200,
    body: { data: { ...oldTorrent, status: "failed" } },
  },
  {
    scenario: "has been downloading the torrent for months",
    status: 200,
    body: { data: { ...oldTorrent, status: "downloading" } },
  },
])(
  "reports the torrent as gone if the store $scenario",
  async ({ status, body }, { requestStreamLink, torrentLookup }) => {
    torrentLookup.mockReturnValue(HttpResponse.json(body, { status }));

    await expect(
      requestStreamLink(StatusCodes.INTERNAL_SERVER_ERROR),
    ).resolves.toStrictEqual({
      success: false,
      statusCode: StatusCodes.GONE,
    });
  },
);

it.for([
  {
    scenario: "has the torrent",
    response: () =>
      HttpResponse.json({ data: { ...oldTorrent, status: "downloaded" } }),
  },
  {
    scenario: "does not know the torrent's status",
    response: () =>
      HttpResponse.json({ data: { ...oldTorrent, status: "unknown" } }),
  },
  {
    scenario: "only just started downloading the torrent",
    response: () =>
      HttpResponse.json({
        data: {
          ...oldTorrent,
          status: "downloading",
          added_at: DateTime.utc().minus({ hours: 1 }).toISO(),
        },
      }),
  },
  {
    scenario: "sends a status Riven does not know",
    response: () =>
      HttpResponse.json({ data: { ...oldTorrent, status: "paused" } }),
  },
  {
    scenario: "does not say when the torrent was added",
    response: () =>
      HttpResponse.json({ data: { id: "torrent-id", status: "downloading" } }),
  },
  {
    scenario: "sends no data",
    response: () => HttpResponse.json({ data: null }),
  },
  {
    scenario: "sends a page instead of JSON",
    response: () => HttpResponse.html("<h1>Maintenance</h1>"),
  },
  {
    scenario: "cannot be reached through its proxy",
    response: () =>
      HttpResponse.text("404 page not found", {
        status: StatusCodes.NOT_FOUND,
      }),
  },
  {
    scenario: "sends another error with a not found status",
    response: () =>
      HttpResponse.json(
        { error: { code: "UNKNOWN", message: "unknown" } },
        { status: StatusCodes.NOT_FOUND },
      ),
  },
  {
    scenario: "is down",
    response: () =>
      HttpResponse.json(
        { error: { code: "INTERNAL_SERVER_ERROR", message: "down" } },
        { status: StatusCodes.INTERNAL_SERVER_ERROR },
      ),
  },
  {
    scenario: "is rate limited",
    response: () =>
      HttpResponse.json(
        { error: { code: "TOO_MANY_REQUESTS", message: "slow down" } },
        { status: StatusCodes.TOO_MANY_REQUESTS },
      ),
  },
  {
    scenario: "drops the connection",
    response: () => HttpResponse.error(),
  },
])(
  "keeps the original status code if the store $scenario",
  async ({ response }, { requestStreamLink, torrentLookup }) => {
    torrentLookup.mockImplementation(response);

    await expect(
      requestStreamLink(StatusCodes.SERVICE_UNAVAILABLE),
    ).resolves.toStrictEqual({
      success: false,
      statusCode: StatusCodes.SERVICE_UNAVAILABLE,
    });

    expect(torrentLookup).toHaveBeenCalledOnce();
  },
);

it("keeps the original status code if the store takes too long to answer", async ({
  requestStreamLink,
  torrentLookup,
}) => {
  const createTimeoutSignal = AbortSignal.timeout.bind(AbortSignal);
  const timeoutSpy = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => createTimeoutSignal(ms / 100));

  torrentLookup.mockImplementation(async () => {
    await delay("infinite");

    return HttpResponse.json({ data: { ...oldTorrent, status: "failed" } });
  });

  await expect(
    requestStreamLink(StatusCodes.INTERNAL_SERVER_ERROR),
  ).resolves.toStrictEqual({
    success: false,
    statusCode: StatusCodes.INTERNAL_SERVER_ERROR,
  });

  expect(timeoutSpy).toHaveBeenCalledWith(5000);
});

it.for([
  {
    scenario: "the entry has no provider download ID",
    linkStatus: StatusCodes.INTERNAL_SERVER_ERROR,
    entry: { providerDownloadId: null },
  },
  {
    scenario: "the link request was refused",
    linkStatus: StatusCodes.FORBIDDEN,
    entry: {},
  },
])(
  "does not look the torrent up if $scenario",
  async ({ linkStatus, entry }, { requestStreamLink, torrentLookup }) => {
    await expect(
      requestStreamLink(linkStatus, entry as unknown as Partial<MediaEntry>),
    ).resolves.toStrictEqual({ success: false, statusCode: linkStatus });

    expect(torrentLookup).not.toHaveBeenCalled();
  },
);
