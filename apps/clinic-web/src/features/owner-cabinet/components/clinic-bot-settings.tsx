"use client";

import * as React from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { components } from "@vetdietderm/api-contract";
import { useAuth } from "@/features/authentication/auth-provider";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Bot, ExternalLink, Unplug } from "lucide-react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/shared/ui/dialog";
import { Card, CardContent } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";

type ClinicBot = components["schemas"]["ClinicBotRead"];

const statusLabels = {
  connected: "Подключён",
  error: "Ошибка",
  disconnected: "Отключён",
} as const;

const webhookLabels = {
  not_configured: "Приём сообщений не настроен",
  active: "Приём сообщений включён",
  error: "Ошибка приёма сообщений",
} as const;

export function ClinicBotSettings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const role = user?.organization?.org_role;
  const canManage = role === "owner" || role === "admin";
  const [bot, setBot] = React.useState<ClinicBot | null>(null);
  const [token, setToken] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [loadError, setLoadError] = React.useState("");
  const [formError, setFormError] = React.useState("");

  const load = React.useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      setBot(await apiRequest<ClinicBot>("/clinic-bot"));
    } catch (cause) {
      setLoadError(apiErrorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  async function updateBot(action: () => Promise<ClinicBot>) {
    setBusy(true);
    setFormError("");
    try {
      setBot(await action());
      await queryClient.invalidateQueries({ queryKey: ["clinic-bot-commands"] });
    } catch (cause) {
      setFormError(apiErrorMessage(cause));
    } finally {
      await load();
      setBusy(false);
    }
  }

  function connect(event: React.FormEvent) {
    event.preventDefault();
    const next = token.trim();
    if (!next || busy || loading) return;
    void updateBot(async () => {
      const saved = await apiRequest<ClinicBot>("/clinic-bot", { method: "PUT", body: { token: next } });
      setToken("");
      return saved;
    });
  }

  const status = bot?.status ? statusLabels[bot.status] : "Не подключён";
  const webhookStatus = webhookLabels[bot?.webhook_status ?? "not_configured"];
  const shownError = formError || bot?.last_error;
  const canCheckBot = bot?.status === "connected" || bot?.status === "error";

  return (
    <Card>
      <CardContent className="space-y-4">
        {loading && <p role="status">Загрузка бота…</p>}
        {!loading && (bot || !loadError) && (
          <div className="flex items-center gap-3 rounded-lg bg-muted p-4">
            <Bot className="size-7 shrink-0 text-primary" />
            <div className="min-w-0 space-y-1 text-sm">
              {bot?.username && bot.public_url && <a href={bot.public_url} target="_blank" rel="noreferrer"
                className="flex items-center gap-1 font-semibold text-primary underline-offset-4 hover:underline">
                <span className="truncate">{bot.username}</span><ExternalLink className="size-3.5" />
              </a>}
              <p className="font-medium">{status}</p>
              <p className="text-muted-foreground">{webhookStatus}</p>
            </div>
          </div>
        )}
        {shownError && <p role="alert" className="text-sm text-destructive">{shownError}</p>}
        {canManage && (
          <details className="border-y py-3" open={!canCheckBot}>
            <summary className="cursor-pointer font-medium">{canCheckBot ? "Изменить подключение" : "Подключить Telegram-бота"}</summary>
          <form className="mt-3 space-y-3" onSubmit={connect}>
            <p className="text-sm text-muted-foreground">Скопируйте токен бота клиники в <a className="text-primary underline" href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a>. Не передавайте его посторонним.</p>
            <Label htmlFor="clinic-bot-token">Токен бота</Label>
            <div className="flex flex-wrap gap-2">
              <Input
                id="clinic-bot-token"
                className="min-w-0 flex-1"
                type="password"
                autoComplete="off"
                spellCheck={false}
                maxLength={256}
                disabled={busy}
                value={token}
                onChange={event => setToken(event.target.value)}
              />
              <Button disabled={busy || loading || token.trim().length === 0}>
                {bot?.bot_id == null ? "Подключить" : "Заменить"}
              </Button>
            </div>
          </form>
          </details>
        )}
        {canManage && canCheckBot && (
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy || loading}
              onClick={() => void updateBot(() => apiRequest<ClinicBot>("/clinic-bot/verify", { method: "POST" }))}
            >
              Проверить
            </Button>
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="ghost" className="text-destructive" disabled={busy || loading}><Unplug />Отключить</Button>
              </DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>Отключить бота клиники?</DialogTitle>
                  <DialogDescription>Клиника перестанет получать сообщения через этого бота до повторного подключения.</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <DialogClose asChild><Button variant="outline">Отмена</Button></DialogClose>
                  <DialogClose asChild>
                    <Button variant="destructive" disabled={busy || loading}
                      onClick={() => void updateBot(() => apiRequest<ClinicBot>("/clinic-bot/disconnect", { method: "POST" }))}>
                      Отключить бота
                    </Button>
                  </DialogClose>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        )}
        {loadError && (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-destructive">{loadError}</p>
            <Button type="button" variant="outline" disabled={busy || loading} onClick={() => void load()}>
              Повторить загрузку
            </Button>
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          Статус подключения показывает, принял ли Telegram токен. Статус приёма сообщений показывает, настроена ли доставка на этот сервер.
        </p>
      </CardContent>
    </Card>
  );
}
