import { expect, it, vi } from "vitest";
import { createHttpClient } from "./http";

it("sends multipart uploads with the staff CSRF header and caller headers", async () => {
  const calls: { input: RequestInfo | URL; init?: RequestInit }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ input, init });
    return Response.json({ ok: true });
  });
  vi.stubGlobal("fetch", fetch);
  try {
    const { apiUpload } = createHttpClient({ audience: "staff" });
    const body = new FormData();
    body.append("text", "привет");
    await apiUpload("/contacts/contact/messages", body, "Не удалось отправить сообщение", true, {
      "Idempotency-Key": "key-1",
    });
  } finally {
    vi.unstubAllGlobals();
  }

  expect(calls).toHaveLength(1);
  const call = calls[0];
  const headers = new Headers(call?.init?.headers);
  expect(String(call?.input)).toBe("/api/contacts/contact/messages");
  expect(call?.init?.method).toBe("POST");
  expect(call?.init?.credentials).toBe("same-origin");
  expect(headers.get("X-Vetapp-CSRF")).toBe("1");
  expect(headers.get("Idempotency-Key")).toBe("key-1");
  expect(headers.has("Content-Type")).toBe(false);
});
