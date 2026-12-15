import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/shared/ui/card";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import type { Draft } from "./dialogue";
import { readSurvey, writeSurvey, type Survey } from "./questionnaire";

type Props = {
  draft: Draft;
  name: string;
  editable: boolean;
  onChange: (draft: Draft) => void;
};

const minOptions = 2;
const maxOptions = 12;

export function BotQuestionnaire({ draft, name, editable, onChange }: Props) {
  const survey = readSurvey(draft, name);
  const { questions } = survey;

  function update(patch: Partial<Survey>) {
    onChange(writeSurvey(draft, name, { ...survey, ...patch }));
  }

  function updateQuestion(index: number, patch: Partial<Survey["questions"][number]>) {
    update({ questions: questions.map((question, position) => position === index ? { ...question, ...patch } : question) });
  }

  function moveQuestion(index: number, target: number) {
    const reordered = [...questions];
    const [question] = reordered.splice(index, 1);
    reordered.splice(target, 0, question);
    update({ questions: reordered });
  }

  return <Card className="gap-4">
    <CardHeader><CardTitle className="text-base">Анкета</CardTitle></CardHeader>
    <CardContent className="space-y-4">
      {questions.length === 0 && <p className="text-sm text-muted-foreground">Вопросов пока нет.</p>}
      {questions.map((question, index) => <fieldset key={question.id} className="min-w-0 space-y-3 rounded-lg border bg-muted/20 p-3" disabled={!editable}>
        <legend className="px-1 text-sm font-medium">Вопрос {index + 1}</legend>
        {editable && <div className="flex justify-end gap-1">
          <Button type="button" size="icon" variant="ghost" disabled={index === 0} aria-label={`Переместить вопрос ${index + 1} вверх`}
            onClick={() => moveQuestion(index, index - 1)}><ArrowUp /></Button>
          <Button type="button" size="icon" variant="ghost" disabled={index === questions.length - 1} aria-label={`Переместить вопрос ${index + 1} вниз`}
            onClick={() => moveQuestion(index, index + 1)}><ArrowDown /></Button>
          <Button type="button" size="icon" variant="ghost" disabled={questions.length === 1} aria-label={`Удалить вопрос ${index + 1}`}
            onClick={() => update({ questions: questions.filter((_, position) => position !== index) })}><Trash2 /></Button>
        </div>}
        <label className="grid gap-1.5 text-sm">Текст вопроса
          <Textarea maxLength={4096} value={question.text} onChange={event => updateQuestion(index, { text: event.target.value })} />
        </label>
        <label className="grid gap-1.5 text-sm">Формат ответа
          <select className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm shadow-xs"
            value={question.options.length ? "buttons" : "text"}
            onChange={event => updateQuestion(index, { options: event.target.value === "buttons" ? ["", ""] : [] })}>
            <option value="text">Свободный текст</option>
            <option value="buttons">Выбор кнопкой</option>
          </select>
        </label>
        {question.options.length > 0 && <div className="space-y-2">
          {question.options.map((option, optionIndex) => <div key={optionIndex} className="flex items-end gap-2">
            <label className="grid min-w-0 flex-1 gap-1.5 text-sm">Вариант {optionIndex + 1}
              <Input maxLength={64} value={option} onChange={event => updateQuestion(index, {
                options: question.options.map((value, position) => position === optionIndex ? event.target.value : value),
              })} />
            </label>
            {editable && <Button type="button" size="icon" variant="ghost" disabled={question.options.length <= minOptions}
              aria-label={`Удалить вариант ${optionIndex + 1} вопроса ${index + 1}`}
              onClick={() => updateQuestion(index, { options: question.options.filter((_, position) => position !== optionIndex) })}>
              <Trash2 />
            </Button>}
          </div>)}
          {editable && <Button type="button" variant="outline" size="sm" disabled={question.options.length >= maxOptions}
            onClick={() => updateQuestion(index, { options: [...question.options, ""] })}><Plus /> Добавить вариант</Button>}
        </div>}
      </fieldset>)}
      {editable && <Button type="button" variant="outline" size="sm" disabled={Object.keys(draft.flow.steps).length >= 400}
        onClick={() => update({ questions: [...questions, { id: "", text: "", options: [] }] })}><Plus /> Добавить вопрос</Button>}
      <label className="grid gap-1.5 text-sm">Текст перед подтверждением
        <Textarea disabled={!editable} maxLength={4096} value={survey.review} onChange={event => update({ review: event.target.value })} />
      </label>
    </CardContent>
  </Card>;
}
