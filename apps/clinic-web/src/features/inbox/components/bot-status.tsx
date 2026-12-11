import { useQuery } from "@tanstack/react-query";
import { inboxApi } from "@/features/inbox/api";
import { retryUnlessClientError } from "@/shared/api/query";
import { Button } from "@/shared/ui/button";

export function useInboxBot() {
  const query = useQuery({
    queryKey: ["inbox", "clinic-bot"],
    queryFn: inboxApi.clinicBot,
    retry: retryUnlessClientError,
  });
  return {
    botId: query.data?.bot_id,
    connected: query.isSuccess && query.data.status === "connected",
    connectionError: query.isSuccess && query.data.status === "error",
    pending: query.isPending,
    failed: query.isError,
    fetching: query.isFetching,
    recheck: query.refetch,
  };
}

export function BotStatus({ bot, showConnected = false }: { bot: ReturnType<typeof useInboxBot>; showConnected?: boolean }) {
  if (bot.connected) {
    return showConnected ? <p className="text-xs text-muted-foreground">Бот подключён</p> : null;
  }
  if (bot.pending) return <p role="status" className="text-xs text-muted-foreground">Проверка бота…</p>;
  let message = "Бот отключён";
  if (bot.connectionError) message = "Ошибка подключения бота";
  if (bot.failed) message = "Не удалось проверить подключение";
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <p>{message}</p>
      <p>Отправка сообщений недоступна</p>
      {bot.failed ? (
        <Button type="button" variant="link" size="sm" disabled={bot.fetching} onClick={() => void bot.recheck()}>
          Проверить снова
        </Button>
      ) : null}
    </div>
  );
}
