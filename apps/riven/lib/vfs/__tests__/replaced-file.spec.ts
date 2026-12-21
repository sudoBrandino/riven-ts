import { Movie } from "@repo/util-plugin-sdk/dto/entities";

import Fuse from "@zkochan/fuse-native";
import { Buffer } from "node:buffer";
import Undici from "undici";
import { expect, vi } from "vitest";

import { it as baseIt } from "#__tests__/test-context.ts";
import { getattrSync } from "#vfs/operations/getattr.ts";
import { openSync } from "#vfs/operations/open.ts";
import { readSync } from "#vfs/operations/read.ts";

import type { MediaEntry } from "@repo/util-plugin-sdk/dto/entities";

const oldFile = { name: "movie.mkv", size: 50 * 1024 ** 2, content: "a" };
const newFile = { name: "movie.mkv", size: 80 * 1024 ** 2, content: "b" };

const getAttributes = async (path: string) => {
  const callback = vi.fn<Parameters<typeof getattrSync>[1]>();

  getattrSync(path, callback);

  await vi.waitFor(() => {
    expect(callback).toHaveBeenCalledOnce();
  });

  const [error, stats] = callback.mock.calls[0] ?? [];

  return { error, stats };
};

const openFile = async (path: string) => {
  const callback = vi.fn<Parameters<typeof openSync>[2]>();

  openSync(path, 0, callback);

  await vi.waitFor(() => {
    expect(callback).toHaveBeenCalledOnce();
  });

  const fd = callback.mock.calls[0]?.[1];

  expect.assert(fd !== undefined);

  return fd;
};

const readStart = async (path: string, fd: number) => {
  const buffer = Buffer.alloc(3);
  const callback = vi.fn<Parameters<typeof readSync>[5]>();

  readSync(path, fd, buffer, buffer.length, 0, callback);

  await vi.waitFor(() => {
    expect(callback).toHaveBeenCalledOnce();
  });

  return buffer.toString();
};

const it = baseIt
  .extend(
    "serveFile",
    ({ mockAgent, services: { streamService } }) =>
      async (entry: MediaEntry, { content }: typeof oldFile) => {
        await streamService.saveStreamLink(
          entry.id,
          `http://example.com/${content}`,
          60,
        );

        mockAgent
          .get("http://example.com")
          .intercept({ path: `/${content}` })
          .reply(206, ({ headers }) => {
            const range = new Undici.Headers(headers)
              .get("range")
              ?.match(/^bytes=(?<start>\d+)-(?<end>\d+)$/u)?.groups;
            const start = Number(range?.["start"]);
            const end = Number(range?.["end"]);

            return Buffer.alloc(end - start + 1, content);
          })
          .persist();
      },
  )
  .extend(
    "movie",
    async ({ em, completedMovieContext: { completedMovie }, serveFile }) => {
      const [mediaEntry] = await completedMovie.getMediaEntries();

      expect.assert(mediaEntry);

      em.persist(mediaEntry).assign(mediaEntry, {
        fileSize: oldFile.size,
        originalFilename: oldFile.name,
      });

      await em.flush();
      await serveFile(mediaEntry, oldFile);

      return {
        id: completedMovie.id,
        path: `/${mediaEntry.baseDirectory}/${mediaEntry.path}`,
      };
    },
  )
  .extend(
    "removeFile",
    ({ em, movie, services: { streamService } }) =>
      async () => {
        const mediaItem = await em.fork().findOneOrFail(Movie, movie.id, {
          populate: ["activeStream", "filesystemEntries:ref"],
        });

        await streamService.blacklistActiveStream({
          mediaItem,
          provider: null,
          plugin: "@repo/plugin-test",
        });
      },
  )
  .extend(
    "replaceFile",
    ({
      factories: { streamFactory },
      movie,
      orm,
      removeFile,
      serveFile,
      services: { downloaderService },
    }) =>
      async () => {
        await removeFile();

        const em = orm.em.fork();
        const stream = streamFactory.makeOne();
        const mediaItem = await em.findOneOrFail(Movie, movie.id);

        mediaItem.streams.add(stream);

        await em.flush();

        const updatedItem = await downloaderService.downloadItem(
          movie.id,
          {
            torrentId: "new-torrent",
            infoHash: stream.infoHash,
            provider: null,
            files: [
              {
                name: newFile.name,
                path: `/${newFile.name}`,
                size: newFile.size,
                link: `http://example.com/${newFile.content}`,
                matchedMediaItemId: movie.id,
                isCachedFile: false,
              },
            ],
          },
          "@repo/plugin-test",
        );

        const [mediaEntry] = await updatedItem.getMediaEntries();

        expect.assert(mediaEntry);

        await serveFile(mediaEntry, newFile);
      },
  );

it("shows the size and modification time of the new file straight away", async ({
  movie,
  replaceFile,
}) => {
  const before = await getAttributes(movie.path);

  expect(before.stats).toMatchObject({ size: oldFile.size });

  await replaceFile();

  const after = await getAttributes(movie.path);

  expect(after.stats).toMatchObject({ size: newFile.size });
  expect(after.stats?.mtime.getTime()).toBeGreaterThan(
    Number(before.stats?.mtime.getTime()),
  );
});

it("stops showing a file as soon as it is removed", async ({
  movie,
  removeFile,
}) => {
  await getAttributes(movie.path);
  await removeFile();

  const { error } = await getAttributes(movie.path);

  expect(error).toBe(Fuse.ENOENT);
});

it("does not serve cached content of the old file for a new file with the same name", async ({
  movie,
  replaceFile,
}) => {
  const oldFd = await openFile(movie.path);

  await expect(readStart(movie.path, oldFd)).resolves.toBe("aaa");

  await replaceFile();

  const newFd = await openFile(movie.path);

  await expect(readStart(movie.path, newFd)).resolves.toBe("bbb");
});

it("keeps reading the old file through a handle that was opened before the swap", async ({
  movie,
  replaceFile,
}) => {
  const oldFd = await openFile(movie.path);

  await replaceFile();

  const newFd = await openFile(movie.path);

  await expect(readStart(movie.path, newFd)).resolves.toBe("bbb");
  await expect(readStart(movie.path, oldFd)).resolves.toBe("aaa");
});
