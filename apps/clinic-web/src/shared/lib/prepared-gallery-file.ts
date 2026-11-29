import type { Schemas } from "@/shared/api/schema";

export function preparedGalleryFile(item: Schemas["AttachmentRead"]) {
  const caption = item.caption?.trim() ?? "";
  const pdf = item.content_type === "application/pdf";
  const subtype = item.content_type.split("/")[1]?.split("+")[0] || "bin";
  const extension = item.content_type === "image/jpeg" ? "jpg" : subtype;
  return {
    name: caption || (pdf ? "document.pdf" : `image.${extension}`),
    contentType: item.content_type,
    source: "gallery" as const,
    id: item.uuid,
  };
}
