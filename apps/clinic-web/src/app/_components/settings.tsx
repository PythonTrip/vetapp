"use client";

import {
  Building2, Check, ClipboardList, MessageSquareText, Monitor, Moon, Send, Sun,
} from "lucide-react";
import { useTheme } from "next-themes";
import { useAuth } from "@/features/authentication/auth-provider";
import { OrganizationSettings } from "@/features/authentication/organization-settings";
import { ReplyTemplatesSettings } from "@/features/inbox/components/reply-templates-settings";
import { ClinicBotSettings } from "@/features/owner-cabinet/components/clinic-bot-settings";
import { BotCommandsSettings } from "@/features/owner-cabinet/components/bot-commands-settings";
import Link from "next/link";
import { Button } from "@/shared/ui/button";
import { UnknownCommandSettings } from "@/features/owner-cabinet/components/unknown-command-settings";
import { VisitQuestionnaireEditor } from "@/features/owner-cabinet/components/visit-questionnaire-editor";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/shared/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/shared/ui/tabs";

const sections = [
  { id: "account", label: "Аккаунт и клиника", icon: Building2 },
  { id: "bot", label: "Telegram-бот", icon: Send },
  { id: "templates", label: "Шаблоны ответов", icon: MessageSquareText },
  { id: "questionnaire", label: "Анкета перед визитом", icon: ClipboardList },
  { id: "appearance", label: "Оформление", icon: Monitor },
] as const;

const themeOptions = [
  { id: "light", label: "Светлая", icon: Sun },
  { id: "dark", label: "Тёмная", icon: Moon },
  { id: "system", label: "Системная", icon: Monitor },
] as const;

const panelClassName = "m-0 min-w-0 space-y-4 rounded-xl data-[state=inactive]:hidden motion-reduce:animate-none! focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

export function SettingsModule() {
  const { user } = useAuth();
  const organization = user?.organization;
  const canManageTemplates = Boolean(organization?.org_id)
    && (organization?.org_role === "owner" || organization?.org_role === "admin");

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 xl:px-8">
      <header className="mb-6 space-y-1.5 border-b pb-5 sm:mb-8">
        <h1 className="workspace-title">Настройки</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Аккаунт, рабочие инструменты клиники и оформление приложения.
        </p>
      </header>

      <Tabs
        defaultValue="account"
        orientation="vertical"
        className="grid gap-5 lg:grid-cols-[13.5rem_minmax(0,1fr)] lg:items-start lg:gap-8"
      >
        <TabsList
          aria-label="Разделы настроек"
          className="w-full rounded-xl border bg-sidebar p-2 lg:sticky lg:top-4"
        >
          {sections.filter(({ id }) => id !== "templates" || canManageTemplates).map(({ id, label, icon: Icon }) => (
            <TabsTrigger
              key={id}
              value={id}
              className="min-h-11 w-full gap-2.5 whitespace-normal text-left hover:bg-sidebar-accent"
            >
              <Icon aria-hidden="true" />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="account" forceMount className={panelClassName}>
          <Card className="px-4 py-5 shadow-none sm:p-6">
            <OrganizationSettings />
          </Card>
        </TabsContent>

        <TabsContent value="bot" forceMount className={panelClassName}>
          <ClinicBotSettings />
          <BotCommandsSettings />
          <Button asChild variant="outline"><Link href="/settings/bot-builder">Открыть редактор сценария обращения</Link></Button>
          <UnknownCommandSettings />
        </TabsContent>

        {canManageTemplates && (
          <TabsContent value="templates" forceMount className={panelClassName}>
            <ReplyTemplatesSettings />
          </TabsContent>
        )}

        <TabsContent value="questionnaire" forceMount className={panelClassName}>
          <VisitQuestionnaireEditor />
        </TabsContent>

        <TabsContent value="appearance" forceMount className={panelClassName}>
          <AppearanceSettings />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function AppearanceSettings() {
  const { theme, setTheme } = useTheme();

  return (
    <Card className="shadow-none">
      <CardHeader>
        <CardTitle className="text-base"><h2>Оформление</h2></CardTitle>
        <CardDescription id="settings-theme-description">
          Тема сохраняется в этом браузере. Системная тема следует настройкам устройства.
        </CardDescription>
      </CardHeader>
      <CardContent className="@container">
        <fieldset aria-describedby="settings-theme-description" className="grid min-w-0 gap-2 @lg:grid-cols-3">
          <legend className="sr-only">Цветовая тема</legend>
          {themeOptions.map(({ id, label, icon: Icon }) => (
            <label
              key={id}
              className="flex min-h-12 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm font-medium transition-colors hover:bg-muted/60 has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
            >
              <input
                type="radio"
                name="settings-theme"
                className="sr-only"
                value={id}
                checked={theme === id}
                onChange={() => setTheme(id)}
              />
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              {label}
              <Check aria-hidden="true" className={`ml-auto size-4 shrink-0 text-primary ${theme === id ? "" : "invisible"}`} />
            </label>
          ))}
        </fieldset>
      </CardContent>
    </Card>
  );
}
