import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, MessageCircle, Workflow } from "lucide-react";
import { apiRequest } from "@/shared/api/client";
import { apiErrorMessage } from "@/shared/api/error-message";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import { ClinicBotSettings } from "./clinic-bot-settings";
import { applyVisitSettings, scenarioChange, scenarios, scenarioState, visitFields, visitScenario, visitSettings, type Scenario, type VisitSettings } from "./clinical-scenarios";
import { normalize, type Snapshot } from "./dialogue";
import { Simulator } from "./dialogue-simulator";

const path = "/clinic-bot/builder";

export function ClinicalBot({ clinic, editable, openBuilder, notifications }: {
  notifications?: React.ReactNode;
  clinic: string; editable: boolean; openBuilder: () => void;
}) {
  const client = useQueryClient();
  const key = ["builder", clinic];
  const query = useQuery({
    queryKey: key, queryFn: () => apiRequest<Snapshot>(path), gcTime: 0, refetchOnWindowFocus: false,
  });
  const [review, setReview] = useState<{
    scenario: Scenario; snapshot: Snapshot; draft: Snapshot["draft"]; enable: boolean; previewOnly?: boolean; settings?: VisitSettings; configuring?: boolean;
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
      const title = change.scenario.name === "visit" ? "Запись на приём" : change.scenario.title;
      setNotice(change.enable ? `«${title}» опубликован` : `«${title}» выключен`);
      setReview(null);
    },
    retry: false,
  });
  const data = query.data;
  const pendingDraft = data && (data.stale || data.revision !== (data.published ?? 0));
  const visitState = data && scenarioState(data, visitScenario);
  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-6 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="workspace-title">Telegram клиники</h1>
        <Button asChild variant="outline"><Link href="/messages"><MessageCircle />Открыть сообщения</Link></Button>
      </header>
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Плагины</h2>
          {query.isPending && <p role="status">Загружаем настройки…</p>}
          {query.isError && <div role="alert">{apiErrorMessage(query.error)} <Button variant="outline" onClick={() => query.refetch()}>Повторить</Button></div>}
          {notice && <p role="status" className="text-sm font-medium">{notice}</p>}
          {data?.menu_error && <p role="alert" className="text-sm text-destructive">Меню Telegram не обновилось. {data.menu_error}</p>}
          {pendingDraft && <p role="alert" className="rounded-lg bg-muted p-3 text-sm">Есть неопубликованные изменения. Завершите работу с черновиком в Bot Builder. После публикации или сброса черновика настройки плагина станут доступны.</p>}
          {data && !pendingDraft && <>
            <article className="flex items-start gap-3 rounded-xl border bg-card p-4">
              <CalendarDays aria-hidden className="mt-1 size-5 shrink-0 text-primary" />
              <div className="min-w-0 flex-1 space-y-3">
                <h3 className="font-semibold">Запись на приём</h3>
                <p className="text-sm text-muted-foreground">Собирает сведения о питомце, жалобы и удобное время. Подтверждённое обращение появляется в «Сообщениях». Время визита согласует сотрудник.</p>
                {visitState === "occupied" ? <p className="text-sm">Команда /visit используется другим сценарием. Откройте его в Bot Builder.</p> :
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="me-2 text-sm font-medium">{visitState === "on" ? "Включено" : "Выключено"}</span>
                    {editable && <Button size="sm" disabled={query.isFetching || query.isError} onClick={() => {
                      publish.reset();
                      setReview({ scenario: visitScenario, snapshot: data, draft: data.draft,
                        enable: true, settings: visitSettings(data.draft), configuring: true });
                    }}>{visitState === "on" ? "Настроить" : "Подключить плагин"}</Button>}
                    {visitState === "on" && <Button size="sm" variant="outline" onClick={() => {
                      publish.reset();
                      setReview({ scenario: visitScenario, snapshot: data, draft: data.draft, enable: true, previewOnly: true });
                    }}>Тестовый диалог</Button>}
                    {editable && visitState === "on" && <Button size="sm" variant="ghost" disabled={query.isFetching || query.isError}
                      onClick={() => {
                        const draft = scenarioChange(data, visitScenario, false);
                        publish.reset();
                        if (draft) setReview({ scenario: visitScenario, snapshot: data, draft, enable: false });
                      }}>Выключить</Button>}
                  </div>}
              </div>
            </article>
            <details className="rounded-xl border bg-card">
              <summary className="cursor-pointer px-4 py-3 text-sm font-medium">Другие готовые сценарии</summary>
              <div className="divide-y border-t">
                {scenarios.filter(s => s.name !== "visit").map(s => {
                  const state = scenarioState(data, s);
                  const active = state === "on";
                  return (
                    <article key={s.name} className="flex items-start gap-3 p-4">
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
              </div>
            </details>
          </>}
          {!editable && <p className="text-sm text-muted-foreground">Менять сценарии могут владелец и администратор клиники.</p>}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t py-3">
            <div>
              <h2 className="font-semibold">Bot Builder</h2>
              <p className="text-sm text-muted-foreground">Полный редактор команд, шагов и ветвлений.</p>
            </div>
            <Button variant="outline" onClick={openBuilder}><Workflow />Открыть Bot Builder</Button>
          </div>
        </section>
        <aside className="space-y-4">
          <h2 className="text-lg font-semibold">Подключение</h2>
          <ClinicBotSettings />
          {notifications}
        </aside>
      </div>
      <Dialog open={!!review} onOpenChange={open => { if (!open && !publish.isPending) setReview(null); }}>
        {review && <DialogContent className="max-h-[92dvh] overflow-y-auto">
          <DialogTitle>{review.scenario.name === "visit" ? "Запись на приём" : review.scenario.title}</DialogTitle>
          <DialogDescription>{review.configuring ? "Настройте вопросы. Ответы владельца поступят в «Сообщения» с пометкой «Требует ответа»." : review.previewOnly ? "Проверка действующего сценария без отправки сообщений." : review.enable
            ? "Проверьте диалог от лица владельца. В меню появится команда /" + review.scenario.name + "."
            : "Команда исчезнет из меню. Начатые диалоги продолжатся на прежней версии."} Остальные сценарии не изменятся.</DialogDescription>
          {review.configuring && review.settings && <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            const draft = applyVisitSettings(review.snapshot, review.settings!);
            if (draft) setReview({ ...review, draft, configuring: false });
          }}>
            <label className="block space-y-1 text-sm">
              <span>Название команды в меню</span>
              <Input required maxLength={256} value={review.settings.menu}
                onChange={event => setReview({ ...review, settings: { ...review.settings!, menu: event.target.value } })} />
            </label>
            {visitFields.map(({ step, label }) => (
              <label key={step} className="block space-y-1 text-sm">
                <span>{label}</span>
                <Textarea required rows={2} maxLength={4096} value={review.settings![step]}
                  onChange={event => setReview({ ...review, settings: { ...review.settings!, [step]: event.target.value } })} />
              </label>
            ))}
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" type="button" onClick={() => setReview(null)}>Отмена</Button>
              <Button type="submit" disabled={!review.settings.menu.trim() || visitFields.some(({ step }) => !review.settings![step].trim())}>Перейти к тесту</Button>
            </div>
          </form>}
          {review.enable && !review.configuring && <div className="h-[min(48dvh,25rem)] overflow-hidden rounded-lg border">
            <Simulator d={normalize(review.draft)} files={review.snapshot.files} start={review.scenario.name}
              show={() => {}} />
          </div>}
          {publish.isError && <div role="alert" className="text-sm text-destructive">{apiErrorMessage(publish.error)}
            <Button variant="link" onClick={() => { setReview(null); void query.refetch(); }}>Обновить настройки</Button>
          </div>}
          {!review.configuring && <div className="flex flex-wrap justify-end gap-2">
            {review.settings && <Button variant="ghost" disabled={publish.isPending} onClick={() => {
              publish.reset();
              setReview({ ...review, configuring: true });
            }}>Назад к настройкам</Button>}
            <Button variant="outline" disabled={publish.isPending} onClick={() => setReview(null)}>{review.previewOnly ? "Закрыть" : "Отмена"}</Button>
            {!review.previewOnly && <Button disabled={publish.isPending || publish.isError} onClick={() => publish.mutate(review)}>
              {publish.isPending ? "Публикация…" : review.enable ? (review.settings && scenarioState(review.snapshot, visitScenario) === "on" ? "Опубликовать изменения" : "Включить и опубликовать") : "Выключить и опубликовать"}
            </Button>}
          </div>}
        </DialogContent>}
      </Dialog>
    </div>
  );
}
