"use client";

import * as React from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/features/authentication/auth-provider";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Calculator,
  CalendarDays,
  MessageCircle,
  Moon,
  PawPrint,
  Settings,
  Stethoscope,
  Sun,
  Users,
} from "lucide-react";
import { useTheme } from "next-themes";
import { inboxApi, inboxUnreadCountQueryKey } from "@/features/inbox/api";
import { unreadDialogLabel } from "@/features/inbox/plural";
import { cn } from "@/shared/lib/utils";
import { retryUnlessClientError } from "@/shared/api/query";
import { Button } from "@/shared/ui/button";
import { sectionFromPathname, type AppSection } from "@/app/_lib/navigation";
import { ConnectionStatus } from "@/shared/ui/connection-status";

const NAV_ITEMS: {
  id: AppSection;
  href: string;
  label: string;
  icon: React.ElementType;
}[] = [
  {
    id: "patients",
    href: "/patients",
    label: "Пациенты",
    icon: Users,
  },
  {
    id: "messages",
    href: "/messages",
    label: "Сообщения",
    icon: MessageCircle,
  },
  {
    id: "schedule",
    href: "/schedule",
    label: "Расписание",
    icon: CalendarDays,
  },
  {
    id: "encounter",
    href: "/encounter",
    label: "Приём",
    icon: Stethoscope,
  },
  {
    id: "nutrition",
    href: "/nutrition",
    label: "Питание",
    icon: Calculator,
  },
  {
    id: "settings",
    href: "/settings",
    label: "Настройки",
    icon: Settings,
  },
];

function useInboxUnreadCount(): number | null {
  const { user } = useAuth();
  const unread = useQuery({
    queryKey: inboxUnreadCountQueryKey,
    queryFn: () => inboxApi.unreadCount(),
    enabled: Boolean(user?.organization?.org_id),
    retry: retryUnlessClientError,
  });
  return typeof unread.data?.count === "number" ? unread.data.count : null;
}

function UnreadCountBadge({ count }: { count: number }) {
  if (count <= 0) return null;
  return (
    <span
      aria-label={unreadDialogLabel(count)}
      className="inline-flex min-h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold leading-none text-primary-foreground"
    >
      {count}
    </span>
  );
}

function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => setMounted(true), []);
  if (!mounted) return <div className="size-11" />;
  return (
    <Button
      variant="ghost"
      size="icon"
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
      className="size-11 rounded-lg"
      aria-label="Переключить тему"
    >
      {resolvedTheme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
    </Button>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const unreadCount = useInboxUnreadCount();
  const clinicName = user?.organization?.name;
  const pathname = usePathname();
  const activeSection = sectionFromPathname(pathname);

  return (
    <div className="group/shell fixed inset-0 grid has-[[data-bot-workspace][data-expanded=true]]:grid-cols-1 grid-rows-[minmax(0,1fr)] overflow-hidden bg-background md:grid-cols-[clamp(10rem,14vw,14rem)_minmax(0,1fr)]">
        <aside className="group-has-[[data-bot-workspace][data-expanded=true]]/shell:hidden hidden h-full min-h-0 min-w-0 flex-col overflow-hidden border-r bg-sidebar row-start-1 col-start-1 md:flex">
          <Link href="/" className="flex h-[4.25rem] shrink-0 items-center gap-2.5 px-4">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sidebar-primary text-sidebar-primary-foreground">
              <PawPrint className="h-5 w-5" />
            </div>
            <div className="flex min-w-0 flex-col leading-none">
              <span className="font-bold text-[15px] tracking-tight">Vet Space</span>
              <span className="truncate text-[10px] font-medium text-muted-foreground">
                {clinicName}
              </span>
            </div>
          </Link>

          <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-3 scrollbar-thin" aria-label="Основная навигация">
            {NAV_ITEMS.map((item) => {
              const active = activeSection === item.id;
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "group relative flex min-h-[2.625rem] w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                    active
                      ? "bg-sidebar-accent text-sidebar-accent-foreground"
                      : "text-sidebar-foreground hover:bg-sidebar-accent",
                  )}
                >
                  {active && (
                    <span aria-hidden="true" className="absolute left-0 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-r-full bg-sidebar-primary" />
                  )}
                  <item.icon
                    className={cn(
                      "size-[18px] shrink-0",
                      active ? "" : "text-muted-foreground group-hover:text-foreground",
                    )}
                  />
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="text-[13px] font-semibold leading-tight">{item.label}</span>
                    {item.id === "messages" && unreadCount !== null ? (
                      <UnreadCountBadge count={unreadCount} />
                    ) : null}
                  </span>
                </Link>
              );
            })}
          </nav>
          <div className="flex shrink-0 items-center gap-1 border-t p-3">
            {user?.display_name ? <span className="min-w-0 flex-1 truncate text-sm font-medium">{user.display_name}</span> : null}
            <ThemeToggle />
          </div>
        </aside>

        <div className="flex min-h-0 min-w-0 flex-col overflow-hidden row-start-1 md:col-start-2 group-has-[[data-bot-workspace][data-expanded=true]]/shell:col-start-1">
          <header className="group-has-[[data-bot-workspace][data-expanded=true]]/shell:hidden z-30 flex h-14 shrink-0 items-center justify-between border-b bg-sidebar px-4 md:hidden">
            <Link href="/" className="flex items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
                <PawPrint className="h-4 w-4" />
              </div>
              <span className="text-sm font-bold">Vet Space</span>
            </Link>
            <ThemeToggle />
          </header>

          <nav className="group-has-[[data-bot-workspace][data-expanded=true]]/shell:hidden grid shrink-0 grid-cols-3 gap-1 border-b bg-sidebar px-2 py-1.5 min-[520px]:grid-cols-6 md:hidden" aria-label="Основная навигация">
            {NAV_ITEMS.map((item) => {
              const active = activeSection === item.id;
              return (
                <Link
                  key={item.id}
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "relative flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
                    active ? "bg-sidebar-accent text-sidebar-accent-foreground after:absolute after:bottom-0 after:h-0.5 after:w-5 after:bg-current" : "text-muted-foreground hover:bg-sidebar-accent",
                  )}
                >
                  <item.icon className="h-3.5 w-3.5 shrink-0" />
                  <span className="flex w-full min-w-0 items-center justify-center gap-1">
                    <span className="min-w-0 max-w-full truncate">{item.label}</span>
                    {item.id === "messages" && unreadCount !== null ? (
                      <UnreadCountBadge count={unreadCount} />
                    ) : null}
                  </span>
                </Link>
              );
            })}
          </nav>

          <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto has-[[data-inbox-workspace]]:overflow-hidden has-[[data-bot-workspace]]:overflow-hidden lg:has-[[data-catalog-workbench][data-state=active]]:overflow-hidden">
            <ConnectionStatus />
            {children}
          </main>
        </div>
    </div>
  );
}
