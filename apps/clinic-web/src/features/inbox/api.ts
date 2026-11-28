import type { Schemas } from "@/shared/api/schema";
import { api, apiBlob, apiRequest, apiUpload } from "@/shared/api/client";

export type ContactRecord = Schemas["ContactRead"];
export type ConversationMessage = Schemas["ConversationMessageRead"];
export type ConversationMessagePage = Schemas["ConversationMessagePage"];
export type ClinicBotRecord = Schemas["ClinicBotRead"];

export const inboxApi = {
  getContact: (contactId: string) =>
    api.get<ContactRecord>(`/contacts/${contactId}`, "Запись не найдена"),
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
  sendMessage: (contactId: string, body: FormData, idempotencyKey: string) =>
    apiUpload<ConversationMessage>(
      `/contacts/${contactId}/messages`,
      body,
      "Не удалось отправить сообщение",
      true,
      { "Idempotency-Key": idempotencyKey },
    ),
  retryMessage: (messageId: string) =>
    apiRequest<ConversationMessage>(
      `/messages/${messageId}/retry`,
      { method: "POST" },
      "Не удалось повторить отправку",
    ),
  updateMessagePatient: (messageId: string, patientUuid: string | null) =>
    api.patch<ConversationMessage>(
      `/messages/${messageId}`,
      { patient_uuid: patientUuid },
      "Не удалось обновить метку",
    ),
  clinicBot: () => api.get<ClinicBotRecord>("/clinic-bot", "Не удалось проверить бота"),
};
