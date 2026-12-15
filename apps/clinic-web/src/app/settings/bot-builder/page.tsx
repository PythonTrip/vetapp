"use client";

import { useAuth } from "@/features/authentication/auth-provider";
import { TelegramNotifications } from "@/features/inbox/components/telegram-notifications";
import { BotWorkspace } from "@/features/owner-cabinet/components/bot-workspace";

export default function BotBuilderPage() {
  const org = useAuth().user?.organization;
  if (!org) return null;
  return <BotWorkspace key={org.org_id} clinic={org.org_id}
    notifications={<TelegramNotifications labeled />}
    editable={org.org_role === "owner" || org.org_role === "admin"} />;
}
