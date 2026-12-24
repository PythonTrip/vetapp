import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { DermatologyGallery } from "./dermatology-gallery";
import { clearInboxDrafts, inboxDraftFor, setInboxDraft } from "@/features/inbox/inbox-context";
import { bindStaffSession } from "@/shared/lib/staff-session";

const CLIENT = "33333333-3333-4333-8333-333333333333";
const PATIENT = "44444444-4444-4444-8444-444444444444";
const ANNA = "11111111-1111-4111-8111-111111111111";
const BORIS = "22222222-2222-4222-8222-222222222222";
const PHOTO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01";
const PDF = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02";

const state = vi.hoisted(() => ({ role: "member" }));
const messagingRecipients = vi.hoisted(() => vi.fn());
const sendMessage = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/features/authentication/auth-provider", () => ({
  useAuth: () => ({ user: { organization: { org_role: state.role } } }),
}));
vi.mock("@/features/inbox/api", () => ({
  inboxApi: { messagingRecipients, sendMessage },
}));
vi.mock("@/features/encounters/api", async () => {
  const actual = await vi.importActual<typeof import("@/features/encounters/api")>("@/features/encounters/api");
  return {
    ...actual,
    attachmentsApi: { ...actual.attachmentsApi, file: () => new Promise(() => undefined) },
  };
});
vi.mock("@/features/encounters/hooks", () => ({
  useAttachmentsQuery: () => ({
    isPending: false,
    isError: false,
    error: null,
    data: [
      attachment(PHOTO, "Осмотр", "image/jpeg"),
      attachment(PDF, "Заключение", "application/pdf"),
    ],
  }),
  useEncountersQuery: () => ({ data: [] }),
  useUploadAttachment: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteAttachment: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateAttachment: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

function attachment(uuid: string, caption: string, contentType: string) {
  return {
    uuid,
    patient_uuid: PATIENT,
    encounter_uuid: null,
    kind: contentType === "application/pdf" ? "document" as const : "lesion_photo" as const,
    caption,
    body_region: "холка",
    vas_score: 7,
    content_type: contentType,
    byte_size: 12,
    owner_visible: false,
    uploaded_by_owner: false,
    created_at: "2026-11-28T11:00:00Z",
    updated_at: "2026-11-28T11:00:00Z",
    message_source: null,
  };
}

function renderGallery() {
  render(<DermatologyGallery patientId={PATIENT} clientId={CLIENT} />);
}

beforeEach(() => {
  state.role = "member";
  clearInboxDrafts();
  push.mockReset();
  sendMessage.mockReset();
  messagingRecipients.mockReset();
});

it("hides send from a viewer", () => {
  state.role = "viewer";
  renderGallery();
  expect(screen.queryByRole("button", { name: "Отправить владельцу" })).not.toBeInTheDocument();
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});

it("preselects the only recipient and opens the composer without queueing", async () => {
  messagingRecipients.mockResolvedValue({
    bot_connected: true,
    contacts: [{ contact_uuid: ANNA, local_name: "Анна" }],
  });
  renderGallery();
  fireEvent.click(screen.getAllByRole("button", { name: "Отправить владельцу" })[0]!);
  await waitFor(() => expect(push).toHaveBeenCalledWith(`/messages?contact=${ANNA}`));
  expect(inboxDraftFor(ANNA)).toEqual({
    text: "",
    file: null,
    preparedFiles: [{ name: "Осмотр", contentType: "image/jpeg", source: "gallery", id: PHOTO }],
  });
  expect(sendMessage).not.toHaveBeenCalled();
  expect(screen.getByText("Осмотр")).toBeInTheDocument();
  expect(screen.getAllByText("холка").length).toBeGreaterThan(0);
  expect(screen.getAllByText("VAS 7").length).toBeGreaterThan(0);
});

it("requires a choice when several contacts can receive the selected files", async () => {
  messagingRecipients.mockResolvedValue({
    bot_connected: true,
    contacts: [
      { contact_uuid: ANNA, local_name: "Анна" },
      { contact_uuid: BORIS, local_name: "Борис" },
    ],
  });
  renderGallery();
  fireEvent.click(screen.getByRole("checkbox", { name: "Выбрать Заключение" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Выбрать Осмотр" }));
  fireEvent.click(within(screen.getByRole("group", { name: "Выбранные файлы" })).getByRole("button", { name: "Отправить владельцу" }));
  expect(await screen.findByRole("dialog", { name: "Кому отправить" })).toBeInTheDocument();
  expect(push).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
  expect(inboxDraftFor(BORIS)).toBeUndefined();
  fireEvent.click(screen.getByRole("button", { name: "Борис" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith(`/messages?contact=${BORIS}`));
  expect(inboxDraftFor(BORIS)?.preparedFiles.map((file) => file.id)).toEqual([PHOTO, PDF]);
  expect(inboxDraftFor(BORIS)?.text).toBe("");
  expect(sendMessage).not.toHaveBeenCalled();
});

it("blocks a disconnected bot and a client with no eligible contact", async () => {
  messagingRecipients.mockResolvedValueOnce({ bot_connected: false, contacts: [] });
  renderGallery();
  fireEvent.click(screen.getAllByRole("button", { name: "Отправить владельцу" })[0]!);
  expect(await screen.findByRole("alert")).toHaveTextContent("Подключите бота клиники");
  expect(push).not.toHaveBeenCalled();

  messagingRecipients.mockResolvedValueOnce({ bot_connected: true, contacts: [] });
  fireEvent.click(screen.getAllByRole("button", { name: "Отправить владельцу" })[0]!);
  expect(await screen.findByRole("alert")).toHaveTextContent("Контакт ещё не писал текущему боту клиники");
  expect(push).not.toHaveBeenCalled();
  expect(sendMessage).not.toHaveBeenCalled();
});

const onlyAnna = { bot_connected: true, contacts: [{ contact_uuid: ANNA, local_name: "Анна" }] };
const sendFirst = () => fireEvent.click(screen.getAllByRole("button", { name: "Отправить владельцу" })[0]!);
const photo = { name: "Осмотр", contentType: "image/jpeg", source: "gallery", id: PHOTO };

it("adds the file to a compatible draft without losing its contents", async () => {
  const earlier = { name: "Заключение", contentType: "application/pdf", source: "gallery" as const, id: PDF };
  const draft = {
    text: "Здравствуйте", file: null, preparedFiles: [earlier], noteText: "заметка",
    replyTo: { id: "m1", label: "Анна", preview: "вопрос" },
  };
  setInboxDraft(ANNA, draft);
  messagingRecipients.mockResolvedValue(onlyAnna);
  renderGallery();
  sendFirst();
  await waitFor(() => expect(push).toHaveBeenCalled());
  expect(inboxDraftFor(ANNA)).toEqual({ ...draft, preparedFiles: [earlier, photo] });
});

it("keeps a pending reply and marks the added file as not part of it", async () => {
  setInboxDraft(ANNA, { text: "Ответ", file: null, preparedFiles: [], pendingReplyIds: ["m2"] });
  messagingRecipients.mockResolvedValue(onlyAnna);
  renderGallery();
  sendFirst();
  await waitFor(() => expect(push).toHaveBeenCalled());
  expect(inboxDraftFor(ANNA)).toEqual({
    text: "Ответ", file: null, preparedFiles: [{ ...photo, afterSend: true }], pendingReplyIds: ["m2"],
  });
});

it("asks before replacing a conflicting attachment", async () => {
  const draft = { text: "Текст", file: new File(["x"], "old.pdf"), preparedFiles: [], noteText: "заметка" };
  setInboxDraft(ANNA, draft);
  messagingRecipients.mockResolvedValue(onlyAnna);
  renderGallery();
  sendFirst();
  fireEvent.click(await screen.findByRole("button", { name: "Отмена" }));
  expect(inboxDraftFor(ANNA)).toBe(draft);
  expect(push).not.toHaveBeenCalled();

  sendFirst();
  fireEvent.click(await screen.findByRole("button", { name: "Заменить вложение" }));
  expect(inboxDraftFor(ANNA)).toEqual({ ...draft, file: null, preparedFiles: [photo] });
  expect(push).toHaveBeenCalledWith(`/messages?contact=${ANNA}`);
});

it("does not replace an attachment that a pending reply still needs", async () => {
  const draft = { text: "Текст", file: new File(["x"], "old.pdf"), preparedFiles: [], pendingReplyIds: ["m3"] };
  setInboxDraft(ANNA, draft);
  messagingRecipients.mockResolvedValue(onlyAnna);
  renderGallery();
  sendFirst();
  expect(await screen.findByRole("alert")).toHaveTextContent("ещё ожидает доставки");
  expect(inboxDraftFor(ANNA)).toBe(draft);
  expect(push).not.toHaveBeenCalled();
});

it("drops a recipient lookup that finishes after the staff member changed", async () => {
  let answer: (value: typeof onlyAnna) => void = () => undefined;
  messagingRecipients.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
  bindStaffSession("doctor-a:clinic");
  renderGallery();
  sendFirst();
  bindStaffSession("doctor-b:clinic");
  answer(onlyAnna);
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Отправить владельцу" })[0]).toBeEnabled());
  expect(inboxDraftFor(ANNA)).toBeUndefined();
  expect(push).not.toHaveBeenCalled();
});
