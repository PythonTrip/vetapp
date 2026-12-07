import Link from "next/link";
import { Calculator, CalendarDays, MessageCircle, Users } from "lucide-react";

export default function Home() {
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 p-4 sm:p-6 lg:p-8">
        <div>
          <h1 className="workspace-title">
            Рабочее место специалиста
          </h1>
          <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
            Пациенты, расписание, приёмы и диетология на одном стеке. Расчёты носят информационный
            характер и не заменяют клиническое решение.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Link
            href="/patients"
            className="rounded-xl border bg-card p-4 transition-colors hover:bg-accent"
          >
            <Users className="mb-3 h-5 w-5 text-primary" />
            <h2 className="font-semibold">Пациенты</h2>
            <p className="mt-1 text-sm text-muted-foreground">Карточки, приёмы и галерея.</p>
          </Link>
          <Link
            href="/messages"
            className="rounded-xl border bg-card p-4 transition-colors hover:bg-accent"
          >
            <MessageCircle className="mb-3 h-5 w-5 text-primary" />
            <h2 className="font-semibold">Сообщения</h2>
            <p className="mt-1 text-sm text-muted-foreground">Связь с владельцами</p>
          </Link>
          <Link
            href="/schedule"
            className="rounded-xl border bg-card p-4 transition-colors hover:bg-accent"
          >
            <CalendarDays className="mb-3 h-5 w-5 text-primary" />
            <h2 className="font-semibold">Расписание</h2>
            <p className="mt-1 text-sm text-muted-foreground">Записи на день и статусы визита.</p>
          </Link>
          <Link
            href="/nutrition"
            className="rounded-xl border bg-card p-4 transition-colors hover:bg-accent"
          >
            <Calculator className="mb-3 h-5 w-5 text-primary" />
            <h2 className="font-semibold">Питание</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Рацион, каталог кормов и оценка по FEDIAF 2025.
            </p>
          </Link>
        </div>
    </div>
  );
}
