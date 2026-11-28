import type { Schemas } from "@/shared/api/schema";
import { api } from "@/shared/api/client";

export type ContactRecord = Schemas["ContactRead"];

export const inboxApi = {
  getContact: (contactId: string) =>
    api.get<ContactRecord>(`/contacts/${contactId}`, "Запись не найдена"),
};
