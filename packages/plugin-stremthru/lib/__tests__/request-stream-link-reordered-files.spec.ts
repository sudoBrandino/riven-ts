import { MediaEntry } from "@repo/util-plugin-sdk/dto/entities";
import { createMockPluginSettings } from "@repo/util-plugin-testing/create-mock-plugin-settings";

import { HttpResponse, http } from "msw/http";
import { expect, vi } from "vitest";

import { StremThruSettings } from "../stremthru-settings.schema.ts";
import { it as baseIt } from "./stremthru.test-context.ts";

import type { PathParams } from "msw";

const createFile = (episode: number, index: number, size = 1000 + episode) => ({
  name: `Show.S01E0${episode.toString()}.mkv`,
  path: `/Show.S01/Show.S01E0${episode.toString()}.mkv`,
  link: `stremthru://store/torbox/${btoa(["123", index].join(":"))}`,
  size,
});

const episode2 = createFile(2, 1);

const it = baseIt
  .override(
    "settings",
    createMockPluginSettings(StremThruSettings, {
      torboxApiKey: "test-torbox-api-key",
      realdebridApiKey: "test-realdebrid-api-key",
    }),
  )
  .extend("torrentLookup", () => vi.fn<() => Response>())
  .extend(
    "requestStreamLink",
    ({ plugin, dataSourceMap, logger, settings, server, torrentLookup }) =>
      async (provider = "torbox") => {
        const hook = plugin.hooks["riven.media-item.stream-link.requested"];

        expect.assert(hook);

        server.use(
          http.get("**/v0/store/torz/123", torrentLookup),
          http.post<PathParams, { link: string }>(
            "**/v0/store/torz/link/generate",
            async ({ request }) => {
              const { link } = await request.json();

              return HttpResponse.json({
                data: { link: `https://example.com/?file=${link}` },
              });
            },
          ),
        );

        return hook({
          dataSources: dataSourceMap,
          event: {
            item: Object.assign(new MediaEntry(), {
              provider,
              providerDownloadId: "123",
              originalFilename: episode2.name,
              fileSize: episode2.size,
              downloadUrl: episode2.link,
            }),
          },
          logger,
          settings,
        });
      },
  );

const linkTo = ({ link }: typeof episode2) =>
  expect.objectContaining({
    success: true,
    data: expect.objectContaining({
      link: `https://example.com/?file=${link}`,
    }),
  });

it("links to the entry's own file after the store reordered the torrent's files", async ({
  requestStreamLink,
  torrentLookup,
}) => {
  const movedEpisode2 = createFile(2, 0);

  torrentLookup.mockReturnValue(
    HttpResponse.json({
      data: { id: "123", files: [createFile(1, 1), movedEpisode2] },
    }),
  );

  await expect(requestStreamLink()).resolves.toStrictEqual(
    linkTo(movedEpisode2),
  );
});

it.for([
  {
    scenario: "the files are still in the same order",
    respond: () =>
      HttpResponse.json({
        data: { id: "123", files: [createFile(1, 0), episode2] },
      }),
  },
  {
    scenario: "a file with the same name has another size",
    respond: () =>
      HttpResponse.json({
        data: { id: "123", files: [createFile(2, 0, 5)] },
      }),
  },
  {
    scenario: "several files match",
    respond: () =>
      HttpResponse.json({
        data: { id: "123", files: [createFile(2, 0), createFile(2, 3)] },
      }),
  },
  {
    scenario: "the torrent has no files",
    respond: () => HttpResponse.json({ data: null }),
  },
  {
    scenario: "the files can't be looked up",
    respond: () => HttpResponse.json(null, { status: 500 }),
  },
])(
  "uses the saved download URL if $scenario",
  async ({ respond }, { requestStreamLink, torrentLookup }) => {
    torrentLookup.mockImplementation(respond);

    await expect(requestStreamLink()).resolves.toStrictEqual(linkTo(episode2));
  },
);

it("does not look up the files of stores whose links don't depend on their order", async ({
  requestStreamLink,
  torrentLookup,
}) => {
  await expect(requestStreamLink("realdebrid")).resolves.toStrictEqual(
    linkTo(episode2),
  );

  expect(torrentLookup).not.toHaveBeenCalled();
});
