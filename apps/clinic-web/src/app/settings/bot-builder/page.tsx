"use client";

import { useState } from "react";
import { Maximize2, Minimize2, Network, Plug } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import { ClinicBotSettings } from "@/features/owner-cabinet/components/clinic-bot-settings";
import { DialogueBuilder } from "@/features/owner-cabinet/components/dialogue-builder";
import { Button } from "@/shared/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";

export default function BotBuilderPage() {
  const { user } = useAuth();
  const org = user?.organization;
  const [expanded, setExpanded] = useState(false);
  if (!org) return null;
  return (
    <Tabs
      key={org.org_id}
      data-bot-workspace
      data-expanded={expanded}
      defaultValue="builder"
      className="@container min-h-0 flex-1 gap-0 overflow-hidden text-sm"
    >
      <div className="flex items-center gap-3 border-b bg-card px-3">
        <h1 className="hidden font-semibold @xl:block">Telegram-бот</h1>
        <TabsList className="mr-auto">
          <TabsTrigger value="builder">
            <Network />
            Конструктор
          </TabsTrigger>
          <TabsTrigger value="connection">
            <Plug />
            Подключение
          </TabsTrigger>
        </TabsList>
        <Button
          variant="ghost"
          size="icon"
          aria-label={expanded ? "Вернуть навигацию" : "На весь экран"}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </Button>
      </div>
      <TabsContent
        forceMount
        value="builder"
        className="flex min-h-0 flex-1 flex-col data-[state=inactive]:hidden"
      >
        <DialogueBuilder
          clinic={org.org_id}
          editable={org.org_role === "owner" || org.org_role === "admin"}
        />
      </TabsContent>
      <TabsContent value="connection" className="overflow-auto p-4">
        <div className="mx-auto max-w-3xl">
          <ClinicBotSettings />
        </div>
      </TabsContent>
    </Tabs>
  );
}
