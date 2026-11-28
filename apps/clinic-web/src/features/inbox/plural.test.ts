import { expect, it } from "vitest";
import { unreadDialogLabel } from "@/features/inbox/plural";

it("formats the unread conversation count in Russian", () => {
  expect(unreadDialogLabel(0)).toBe("Нет непрочитанных диалогов");
  expect(unreadDialogLabel(1)).toBe("1 непрочитанный диалог");
  expect(unreadDialogLabel(2)).toBe("2 непрочитанных диалога");
  expect(unreadDialogLabel(5)).toBe("5 непрочитанных диалогов");
  expect(unreadDialogLabel(11)).toBe("11 непрочитанных диалогов");
  expect(unreadDialogLabel(12)).toBe("12 непрочитанных диалогов");
  expect(unreadDialogLabel(14)).toBe("14 непрочитанных диалогов");
  expect(unreadDialogLabel(21)).toBe("21 непрочитанный диалог");
  expect(unreadDialogLabel(22)).toBe("22 непрочитанных диалога");
  expect(unreadDialogLabel(25)).toBe("25 непрочитанных диалогов");
});
