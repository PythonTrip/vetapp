import { useState } from "react";
import { Bell } from "lucide-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useAuth } from "@/features/authentication/auth-provider";
import { inboxApi } from "../api";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";

const labels = { new: "Новые обращения", assigned: "Назначения мне", reply: "Сообщения, требующие ответа" };

export function TelegramNotifications({ labeled = false }: { labeled?: boolean }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  if (!user?.organization || user.organization.org_role === "viewer") return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button
        size={labeled ? "default" : "icon"}
        variant={labeled ? "outline" : "ghost"}
        title="Уведомления Telegram"
        aria-label="Уведомления Telegram"
        onClick={() => setOpen(true)}
      >
        <Bell />{labeled && "Личные уведомления"}
      </Button>
      {open && (
        <Settings
          key={user.organization.org_id + user.user_id}
          account={user.organization.org_id + user.user_id}
        />
      )}
    </Dialog>
  );
}

function Settings({ account }: { account: string }) {
  const [url, setUrl] = useState("");
  const query = useQuery({
    queryKey: ["inbox", "telegram", account],
    queryFn: inboxApi.telegram,
    refetchInterval: url ? 2500 : false,
    gcTime: 0,
  });
  const data = query.data;
  const action = useMutation({
    mutationFn: async (fn: () => Promise<unknown>) => {
      await fn();
    },
    onSuccess: async () => {
      await query.refetch();
    },
  });
  const pending = data?.pending_chat;
  const busy = action.isPending;
  const error = action.error ?? query.error;
  return (
    <DialogContent>
      <DialogTitle>Уведомления Telegram</DialogTitle>
      <DialogDescription>
        В личный чат придут сообщения клиентов с вложениями. Свободное обращение можно взять кнопкой, а ответить
        клиенту — через «Ответить» на его сообщении. Пока аккаунт подключён, бот не принимает от него обращения
        клиентов.
      </DialogDescription>
      {error != null && (
        <p role="alert" className="text-sm text-destructive">
          {apiErrorMessage(error)}
        </p>
      )}
      {query.isPending && <p>Загрузка…</p>}
      {data?.connected ? (
        <>
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
            <label className="flex gap-2 text-sm" key={key}>
              <input
                type="checkbox"
                disabled={busy}
                checked={!!data.preferences?.[key]}
                onChange={(e) => {
                  const value = e.target.checked;
                  action.mutate(() => inboxApi.preferences({ ...data.preferences, [key]: value }));
                }}
              />
              {labels[key]}
            </label>
          ))}
        </>
      ) : pending ? (
        <>
          <p className="text-sm">
            Подтвердите свой Telegram ID {pending}, только если вы сами открыли ссылку в личном чате.
          </p>
          <Button
            disabled={busy}
            onClick={() =>
              action.mutate(async () => {
                await inboxApi.confirm(pending);
                setUrl("");
              })
            }
          >
            Подтвердить подключение
          </Button>
        </>
      ) : (
        data && (
          <>
            {url && (
              <p className="text-sm">
                Ссылка действует 5 минут.{" "}
                <a className="underline" href={url} target="_blank" rel="noreferrer">
                  Откройте Telegram
                </a>
                , нажмите «Запустить» и вернитесь сюда.
              </p>
            )}
            <Button
              disabled={busy}
              onClick={() => action.mutate(async () => setUrl((await inboxApi.link()).url))}
            >
              {url ? "Обновить ссылку" : "Подключить Telegram"}
            </Button>
          </>
        )
      )}
      {(data?.connected || pending || url) && (
        <Button
          disabled={busy}
          variant="outline"
          onClick={() =>
            action.mutate(async () => {
              await inboxApi.unlink();
              setUrl("");
            })
          }
        >
          {data?.connected ? "Отключить Telegram" : "Отменить подключение"}
        </Button>
      )}
    </DialogContent>
  );
}
