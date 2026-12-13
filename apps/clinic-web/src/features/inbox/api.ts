import type { operations } from "@vetdietderm/api-contract";
import type { Schemas } from "@/shared/api/schema";
import { api, apiBlob, apiRequest, apiUpload } from "@/shared/api/client";

export type ContactRecord = Schemas["ContactRead"];
export type ContactLinkEvent = Schemas["ContactLinkEventRead"];
export type ConversationMessage = Schemas["ConversationMessageRead"];
export type ConversationMessagePage = Schemas["ConversationMessagePage"];
export type ClinicBotRecord = Schemas["ClinicBotRead"];
export const requestStatuses = {
  new: "Новое", in_progress: "В работе", waiting: "Ожидает ответа клиента", closed: "Закрыто",
} satisfies Record<Schemas["ConversationStatus"]["status"], string>;
export type InboxConversation = Schemas["InboxConversationRead"];
export type InboxUnreadCount = Schemas["InboxUnreadCount"];
export type ConversationStaffMember = Schemas["ConversationStaffMember"];
export type MessagingRecipient = Schemas["MessagingRecipient"];
export type MessagingRecipients = Schemas["MessagingRecipientsRead"];
type MessageEncounterLinks = operations["read_message_encounter_links_encounter_message_links_get"]["responses"][200]["content"]["application/json"];

export const inboxUnreadCountQueryKey = ["inbox", "conversations", "unread-count"] as const;

export const inboxApi = {
  getContact: (contactId: string) =>
    api.get<ContactRecord>(`/contacts/${contactId}`, "Запись не найдена"),
  updateLocalName: (contactId: string, localName: string) =>
    api.patch<ContactRecord>(
      `/contacts/${contactId}`,
      { local_name: localName } satisfies Schemas["ContactUpdate"],
      "Не удалось сохранить имя",
    ),
  setClient: (contactId: string, clientUuid: string | null) =>
    api.put<ContactRecord>(
      `/contacts/${contactId}/client`,
      { client_uuid: clientUuid } satisfies Schemas["ContactClientUpdate"],
      "Не удалось изменить связь с клиентом",
    ),
  linkEvents: (contactId: string) =>
    api.get<ContactLinkEvent[]>(`/contacts/${contactId}/link-events`, "Не удалось загрузить историю связи"),
  markConversationRead: (contactId: string, throughMessageUuid: string | null) => {
    const body: Schemas["ConversationReadMark"] = { through_message_uuid: throughMessageUuid };
    return api.post<void>(`/contacts/${contactId}/read`, body, "Не удалось отметить переписку прочитанной");
  },
  messagePage: (contactId: string, options?: { before?: string; limit?: number }) => {
    const params = new URLSearchParams();
    params.set("limit", String(options?.limit ?? 50));
    if (options?.before) params.set("before", options.before);
    return api.get<ConversationMessagePage>(
      `/contacts/${contactId}/messages/page?${params.toString()}`,
      "Не удалось загрузить переписку",
    );
  },
  messageFile: (messageId: string) =>
    apiBlob(`/messages/${messageId}/file`, "Вложение недоступно"),
  listMessages: (contactId: string, signal: AbortSignal) =>
    apiRequest<ConversationMessage[]>(`/contacts/${contactId}/messages`, { signal }, "Не удалось загрузить переписку"),
  messageEncounterLinks: (messageIds: string[]) => {
    const params = new URLSearchParams();
    for (const id of messageIds) params.append("message_ids", id);
    return api.get<MessageEncounterLinks>(`/encounter-message-links?${params}`, "Не удалось загрузить связи с приёмами");
  },
  saveEncounterLinks: (body: Schemas["EncounterMessageLinksWrite"]) =>
    api.put<void>("/encounter-message-links", body, "Не удалось сохранить связи с приёмами"),
  sendMessage: (contactId: string, body: FormData, idempotencyKey: string) =>
    apiUpload<ConversationMessage>(
      `/contacts/${contactId}/messages`,
      body,
      "Не удалось отправить сообщение",
      true,
      { "Idempotency-Key": idempotencyKey },
    ),
  retryMessage: (messageId: string, withoutReply = false) =>
    apiRequest<ConversationMessage>(
      `/messages/${messageId}/retry${withoutReply ? "?without_reply=true" : ""}`,
      { method: "POST" },
      "Не удалось повторить отправку",
    ),
  editMessage: (messageId: string, body: string) =>
    api.patch<ConversationMessage>(`/messages/${messageId}/content`, { body }, "Не удалось изменить сообщение"),
  deleteMessage: (messageId: string) =>
    apiRequest<ConversationMessage>(`/messages/${messageId}`, { method: "DELETE" }, "Не удалось удалить сообщение"),
  addNote: (contactId: string, body: string, key: string) =>
    apiRequest<ConversationMessage>(`/contacts/${contactId}/notes`, {
      method: "POST", headers: { "Idempotency-Key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ body }),
    }, "Не удалось добавить заметку"),
  status: (contactId: string, status: keyof typeof requestStatuses) =>
    api.put<Schemas["ConversationStatus"]>(`/contacts/${contactId}/status`, { status }, "Не удалось изменить статус"),
  telegram: () => api.get<Schemas["TelegramSettings"]>("/inbox/telegram"),
  link: () => api.post<{url:string}>("/inbox/telegram/link", {}),
  confirm: (chat_id: string) => api.post<Schemas["TelegramSettings"]>("/inbox/telegram/confirm", {chat_id}),
  preferences: (body: Schemas["TelegramPreferences"]) => api.put<Schemas["TelegramSettings"]>("/inbox/telegram", body),
  unlink: () => api.delete("/inbox/telegram"),
  staff: () => api.get<ConversationStaffMember[]>("/inbox/staff", "Не удалось загрузить сотрудников клиники"),
  assign: (contactId: string, userId: string | null) =>
    api.put<Schemas["ConversationAssignment"]>(`/contacts/${contactId}/assignee`, { user_id: userId }, "Не удалось назначить ответственного"),
  updateMessagePatient: (messageId: string, patientUuid: string | null) =>
    api.patch<ConversationMessage>(
      `/messages/${messageId}`,
      { patient_uuid: patientUuid },
      "Не удалось обновить метку",
    ),
  clinicBot: () => api.get<ClinicBotRecord>("/clinic-bot", "Не удалось проверить бота"),
  messagingRecipients: (clientId: string) =>
    api.get<MessagingRecipients>(
      `/clients/${clientId}/messaging-recipients`,
      "Не удалось загрузить получателей",
    ),
  listConversations: () =>
    api.get<InboxConversation[]>("/inbox/conversations", "Не удалось загрузить диалоги"),
  unreadCount: () =>
    api.get<InboxUnreadCount>("/inbox/unread-count", "Не удалось загрузить число непрочитанных"),
};
