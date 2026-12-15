"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Maximize2, Minimize2 } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import { TelegramNotifications } from "@/features/inbox/components/telegram-notifications";
import { ClinicalBot } from "@/features/owner-cabinet/components/clinical-bot";
import { Button } from "@/shared/ui/button";

const DialogueBuilder = dynamic(() => import("@/features/owner-cabinet/components/dialogue-builder").then(m => m.DialogueBuilder));

export default function BotBuilderPage() {
  const { user } = useAuth();
  const org = user?.organization;
  const [expanded, setExpanded] = useState(false);
  const [builderClinic, setBuilderClinic] = useState<string>();
  if (!org) return null;
  const editable = org.org_role === "owner" || org.org_role === "admin";
  if (builderClinic !== org.org_id) {
    return <ClinicalBot key={org.org_id} clinic={org.org_id} editable={editable}
      notifications={<TelegramNotifications labeled />} openBuilder={() => setBuilderClinic(org.org_id)} />;
  }
  return (
    <div data-bot-workspace data-expanded={expanded} className="@container flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex items-center gap-3 border-b bg-card px-3">
        <span className="text-sm font-medium">Bot Builder</span>
        <Button variant="ghost" size="icon" className="ml-auto" onClick={() => setExpanded(!expanded)}
          aria-label={expanded ? "Вернуть навигацию" : "На весь экран"}>
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </div>
      <DialogueBuilder clinic={org.org_id} editable={editable} onExit={() => setBuilderClinic(undefined)} />
    </div>
  );
}
