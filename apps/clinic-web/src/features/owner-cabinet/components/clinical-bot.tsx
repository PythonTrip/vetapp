import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, MessageCircle, PawPrint, Utensils } from "lucide-react";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { ClinicBotSettings } from "./clinic-bot-settings";
import { scenarioChange, scenarios, scenarioState, type Scenario } from "./clinical-scenarios";
import { normalize, type Snapshot } from "./dialogue";
import { Simulator } from "./dialogue-simulator";

const icons = { visit: CalendarDays, skin: PawPrint, diet: Utensils, followup: MessageCircle };
const path = "/clinic-bot/builder";

export function ClinicalBot({ clinic, editable, legacy, notifications }: {
  notifications?: React.ReactNode;
  clinic: string; editable: boolean; legacy: () => void;
}) {
  const client = useQueryClient();
  const key = ["builder", clinic];
  const query = useQuery({
    queryKey: key, queryFn: () => apiRequest<Snapshot>(path), gcTime: 0, refetchOnWindowFocus: false,
  });
  const [review, setReview] = useState<{
    scenario: Scenario; snapshot: Snapshot; draft: Snapshot["draft"]; enable: boolean; previewOnly?: boolean;
  } | null>(null);
  const [notice, setNotice] = useState("");
  const publish = useMutation({
    mutationFn: ({ snapshot, draft }: NonNullable<typeof review>) =>
      apiRequest<Snapshot>(path, {
        method: "PUT", body: { revision: snapshot.revision, base: snapshot.base, draft, publish: true },
      }),
    onSuccess: (updated, change) => {
      client.setQueryData(key, updated);
      void client.invalidateQueries({ queryKey: ["clinic-bot-commands", clinic] });
      setNotice("«" + change.scenario.title + "» — " + (change.enable ? "включено" : "выключено"));
      setReview(null);
    },
    retry: false,
  });
  const data = query.data;
  const pendingDraft = data && (data.stale || data.revision !== (data.published ?? 0));
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="workspace-title">Telegram клиники</h1>
        <Button asChild variant="outline"><Link href="/messages"><MessageCircle />Открыть сообщения</Link></Button>
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Сценарии для владельцев</h2>
          <p className="text-sm text-muted-foreground">Выберите, что предложить в меню бота. После подтверждения ответы появятся в «Сообщениях» с пометкой «Требует ответа».</p>
          {query.isPending && <p role="status">Загружаем сценарии…</p>}
          {query.isError && <div role="alert">{apiErrorMessage(query.error)} <Button variant="outline" onClick={() => query.refetch()}>Повторить</Button></div>}
          {notice && <p role="status" className="text-sm font-medium">{notice}</p>}
          {data?.menu_error && <p role="alert" className="text-sm text-destructive">Меню Telegram не обновилось. {data.menu_error}</p>}
          {pendingDraft && <p role="alert" className="rounded-lg bg-muted p-3 text-sm">Есть неопубликованные изменения. Завершите работу с черновиком в прежнем редакторе, чтобы не опубликовать его случайно.</p>}
          {data && !pendingDraft && <div className="divide-y rounded-xl border bg-card">
            {scenarios.map(s => {
              const state = scenarioState(data, s);
              const active = state === "on";
              const Icon = icons[s.name];
              return (
                <article key={s.name} className="flex items-start gap-3 p-4">
                  <Icon aria-hidden className="mt-1 size-5 shrink-0 text-primary" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <h3 className="font-semibold">{s.title}</h3>
                    <p className="text-sm text-muted-foreground">{s.hint}</p>
                    {state === "occupied" ? <p className="text-sm">Вход /{s.name} занят другим сценарием. Его настройки сохранены.</p> :
                      <div className="flex flex-wrap items-center gap-3">
                        <span className={active ? "text-sm font-medium text-primary" : "text-sm text-muted-foreground"}>{active ? "Включено" : "Выключено"}</span>
                        {active && <Button size="sm" variant="outline" onClick={() => {
                          publish.reset();
                          setReview({ scenario: s, snapshot: data, draft: data.draft, enable: true, previewOnly: true });
                        }}>Проверить</Button>}
                        {editable && <Button variant="outline" size="sm" disabled={query.isFetching || query.isError}
                          aria-label={(active ? "Выключить " : "Настроить ") + s.title}
                          onClick={() => {
                            const draft = scenarioChange(data, s, !active);
                            publish.reset();
                            if (draft) setReview({ scenario: s, snapshot: data, draft, enable: !active });
                          }}>{active ? "Выключить" : "Настроить"}</Button>}
                      </div>}
                  </div>
                </article>
              );
            })}
          </div>}
          {!editable && <p className="text-sm text-muted-foreground">Менять сценарии могут владелец и администратор клиники.</p>}
          <Button variant="link" className="px-0" onClick={legacy}>Прежний редактор и черновики</Button>
        </section>
        <aside className="space-y-4">
          <h2 className="text-lg font-semibold">Подключение</h2>
          <ClinicBotSettings />
          {notifications}
        </aside>
      </div>
      <Dialog open={!!review} onOpenChange={open => { if (!open && !publish.isPending) setReview(null); }}>
        {review && <DialogContent className="max-h-[92dvh] overflow-y-auto">
          <DialogTitle>{review.scenario.title}</DialogTitle>
          <DialogDescription>{review.previewOnly ? "Проверка действующего сценария без отправки сообщений." : review.enable
            ? "Проверьте диалог от лица владельца. В меню появится команда /" + review.scenario.name + "."
            : "Команда исчезнет из меню. Начатые диалоги продолжатся на прежней версии."} Остальные сценарии не изменятся.</DialogDescription>
          {review.enable && <div className="h-[min(48dvh,25rem)] overflow-hidden rounded-lg border">
            <Simulator d={normalize(review.draft)} files={review.snapshot.files} start={review.scenario.name}
              show={() => {}} />
          </div>}
          {publish.isError && <div role="alert" className="text-sm text-destructive">{apiErrorMessage(publish.error)}
            <Button variant="link" onClick={() => { setReview(null); void query.refetch(); }}>Обновить настройки</Button>
          </div>}
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" disabled={publish.isPending} onClick={() => setReview(null)}>{review.previewOnly ? "Закрыть" : "Отмена"}</Button>
            {!review.previewOnly && <Button disabled={publish.isPending || publish.isError} onClick={() => publish.mutate(review)}>
              {publish.isPending ? "Публикация…" : review.enable ? "Включить и опубликовать" : "Выключить и опубликовать"}
            </Button>}
          </div>
        </DialogContent>}
      </Dialog>
    </div>
  );
}
