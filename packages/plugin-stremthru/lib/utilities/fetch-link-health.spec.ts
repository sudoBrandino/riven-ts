import { StatusCodes } from "@repo/util-plugin-sdk/utilities/status-codes";

import { delay } from "msw";
import { HttpResponse, http } from "msw/http";
import { expect, vi } from "vitest";

import { it } from "../__tests__/stremthru.test-context.ts";
import { fetchLinkHealth } from "./fetch-link-health.ts";

const link = "https://example.com/stream-link?token=signed-secret";

it("only sends a HEAD request when it succeeds", async ({ server }) => {
  const onRangeRequest = vi.fn<() => void>();

  server.use(
    http.head(link, () => new HttpResponse(null, { status: 200 })),
    http.get(link, () => {
      onRangeRequest();

      return new HttpResponse("ab", { status: 206 });
    }),
  );

  await expect(fetchLinkHealth(link, "test")).resolves.toMatchObject({
    status: 200,
  });

  expect(onRangeRequest).not.toHaveBeenCalled();
});

it.for([StatusCodes.METHOD_NOT_ALLOWED, StatusCodes.NOT_IMPLEMENTED])(
  "requests the first two bytes when a HEAD request responds with %s",
  async (statusCode, { server }) => {
    server.use(
      http.head(link, () => new HttpResponse(null, { status: statusCode })),
      http.get(link, ({ request }) =>
        request.headers.get("range") === "bytes=0-1"
          ? new HttpResponse("ab", { status: 206 })
          : new HttpResponse(null, { status: 400 }),
      ),
    );

    await expect(fetchLinkHealth(link, "test")).resolves.toMatchObject({
      status: 206,
    });
  },
);

it("requests the first two bytes when a HEAD request fails to connect", async ({
  server,
}) => {
  server.use(
    http.head(link, () => HttpResponse.error()),
    http.get(link, () => new HttpResponse("ab", { status: 206 })),
  );

  await expect(fetchLinkHealth(link, "test")).resolves.toMatchObject({
    status: 206,
  });
});

it.for([
  StatusCodes.BAD_REQUEST,
  StatusCodes.FORBIDDEN,
  StatusCodes.NOT_FOUND,
  StatusCodes.TOO_MANY_REQUESTS,
  StatusCodes.INTERNAL_SERVER_ERROR,
  StatusCodes.SERVICE_UNAVAILABLE,
])(
  "returns a %s response without sending a range request",
  async (statusCode, { server }) => {
    const onRangeRequest = vi.fn<() => void>();

    server.use(
      http.head(link, () => new HttpResponse(null, { status: statusCode })),
      http.get(link, () => {
        onRangeRequest();

        return new HttpResponse("ab", { status: 206 });
      }),
    );

    await expect(fetchLinkHealth(link, "test")).resolves.toMatchObject({
      status: statusCode,
    });

    expect(onRangeRequest).not.toHaveBeenCalled();
  },
);

it("gives up on both requests within their timeouts, without exposing the link", async ({
  server,
}) => {
  // Shorten the timeouts, keeping track of which were asked for
  const headSignal = AbortSignal.timeout(20);
  const rangeRequestSignal = AbortSignal.timeout(40);
  const timeoutSpy = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValueOnce(headSignal)
    .mockReturnValueOnce(rangeRequestSignal);

  server.use(
    http.all(link, async () => {
      await delay("infinite");
    }),
  );

  const error = await fetchLinkHealth(link, "test").catch(
    (error_: unknown) => error_,
  );

  expect.assert(error instanceof Error);

  expect(error.message).toBe(
    "Stream link health check timed out or failed to connect",
  );
  expect(error.cause).toBeUndefined();
  expect(timeoutSpy.mock.calls).toStrictEqual([[5000], [10_000]]);
});

it("cancels the body when the server ignores the range header", async ({
  server,
}) => {
  server.use(
    http.head(link, () => new HttpResponse(null, { status: 405 })),
    http.get(link, () => new HttpResponse("the entire file", { status: 200 })),
  );

  const response = await fetchLinkHealth(link, "test");

  expect(response.status).toBe(200);
  expect(response.bodyUsed).toBe(true);
});
