"use client";

import { useState } from "react";
import { ListTree, MessageCircleReply, Plug, SquareMenu } from "lucide-react";
import { useAuth } from "@/features/authentication/auth-provider";
import { BotCommandsSettings } from "@/features/owner-cabinet/components/bot-commands-settings";
import { ClinicBotSettings } from "@/features/owner-cabinet/components/clinic-bot-settings";
import { GuidedIntakeSettings } from "@/features/owner-cabinet/components/guided-intake-settings";
import { UnknownCommandSettings } from "@/features/owner-cabinet/components/unknown-command-settings";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";

const sections = [
  { id: "scenario", label: "Сценарий", icon: ListTree, Content: GuidedIntakeSettings },
  { id: "commands", label: "Команды", icon: SquareMenu, Content: BotCommandsSettings },
  { id: "fallback", label: "Автоответ", icon: MessageCircleReply, Content: UnknownCommandSettings },
  { id: "connection", label: "Подключение", icon: Plug, Content: ClinicBotSettings },
];

export default function BotBuilderPage() {
  const { user } = useAuth();
  const clinic = user?.organization?.org_id;
  return clinic ? <BotWorkspace key={clinic} /> : null;
}

function BotWorkspace() {
  // Load each section on first use, then keep its unsaved edits and scroll position.
  const [visited, setVisited] = useState(["scenario"]);
  return (
    <Tabs data-bot-workspace defaultValue="scenario" className="@container min-h-0 flex-1 gap-0"
      onValueChange={id => setVisited(items => items.includes(id) ? items : [...items, id])}>
      <TabsList aria-label="Telegram-бот" className="grid w-full shrink-0 grid-cols-2 gap-0 border-b bg-card @xl:flex @xl:px-3">
        {sections.map(({ id, label, icon: Icon }) => (
          <TabsTrigger key={id} value={id} className="px-1 @xl:px-3"><Icon aria-hidden />{label}</TabsTrigger>
        ))}
      </TabsList>
      {sections.map(({ id, Content }) => (
        <TabsContent key={id} value={id} forceMount
          className="flex min-h-0 flex-col overflow-y-auto focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-[state=inactive]:hidden">
          {visited.includes(id) && (id === "scenario" ? <Content /> :
            <div className="mx-auto w-full max-w-4xl p-3 @xl:p-6"><Content /></div>)}
        </TabsContent>
      ))}
    </Tabs>
  );
}
