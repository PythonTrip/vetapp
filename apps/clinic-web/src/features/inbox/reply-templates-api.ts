import type { Schemas } from "@/shared/api/schema";
import { api } from "@/shared/api/client";

export type ReplyTemplate = Schemas["ReplyTemplateRead"];
export type ReplyTemplateFields = Schemas["ReplyTemplateCreate"];

export const replyTemplatesQueryKey = (clinicId: string | undefined) => ["reply-templates", clinicId] as const;

const path = "/reply-templates";

export const replyTemplatesApi = {
  list: () => api.get<ReplyTemplate[]>(path, "Не удалось загрузить шаблоны"),
  create: (body: ReplyTemplateFields) => api.post<ReplyTemplate>(path, body, "Не удалось создать шаблон"),
  update: (id: string, body: ReplyTemplateFields) =>
    api.patch<ReplyTemplate>(`${path}/${id}`, body, "Не удалось сохранить шаблон"),
  delete: (id: string) => api.delete(`${path}/${id}`, "Не удалось удалить шаблон"),
};
