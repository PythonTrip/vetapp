import { afterEach, expect, it, vi } from "vitest";
import { inboxApi } from "@/features/inbox/api";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("sends a chat note as one JSON object with its idempotency key", async () => {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json({ uuid: "message-1" }, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);

  await inboxApi.addNote("contact-1", "Позвонить вечером", "note-key-1");

  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, init] = fetchMock.mock.calls[0];
  const headers = new Headers(init?.headers);
  expect(url).toBe("/api/contacts/contact-1/notes");
  expect(init?.method).toBe("POST");
  expect(headers.get("Idempotency-Key")).toBe("note-key-1");
  expect(headers.get("Content-Type")).toBe("application/json");
  expect(JSON.parse(init?.body as string)).toEqual({ body: "Позвонить вечером" });
});
