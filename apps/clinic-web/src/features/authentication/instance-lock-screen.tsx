"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2, PawPrint } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import { accountRequest } from "@/features/authentication/api";
import { useAuth } from "@/features/authentication/auth-provider";
import { OrganizationSettings } from "@/features/authentication/organization-settings";

type EmbeddedLogin = { action: string; fields: Record<string, string> };

export function InstanceLockScreen({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { status, user, error: authError, login, logout } = useAuth();
  const [mode, setMode] = React.useState<"login" | "register" | "verify" | "forgot" | "reset">("login");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [resetToken, setResetToken] = React.useState("");
  const [invite, setInvite] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [hosted, setHosted] = React.useState<boolean | "failed" | "limited" | "embedded" | null>(null);
  const [embeddedAction, setEmbeddedAction] = React.useState<string>();
  const [recovery, setRecovery] = React.useState<string>();
  const submittingEmbedded = React.useRef(false);
  React.useEffect(() => {
    if (status !== "unauthenticated") return;
    let active = true;
    void accountRequest<{ enabled: boolean; embedded?: boolean; identity_only?: boolean; recovery?: string; embedded_action?: string }>("/oidc/config")
      .then(({ enabled, embedded, identity_only, recovery, embedded_action }) => {
        if (!active) return;
        if (identity_only) return setHosted("limited");
        if (!enabled || !embedded || !embedded_action) return setHosted(enabled);
        setEmbeddedAction(embedded_action);
        setRecovery(recovery);
        setHosted("embedded");
      })
      .catch(() => { if (active) setHosted("failed"); });
    return () => { active = false; };
  }, [status]);
  React.useEffect(() => {
    const url = new URL(window.location.href);
    if (url.pathname === "/reset-password") {
      setResetToken(url.searchParams.get("token") ?? ""); setMode("reset");
    }
    setInvite(url.pathname === "/org-invite");
  }, []);
  function changeMode(next: typeof mode) { setMode(next); setError(null); setNotice(""); setPassword(""); }
  async function submitEmbedded(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submittingEmbedded.current) return;
    const form = event.currentTarget;
    submittingEmbedded.current = true;
    setBusy(true);
    setError(null);
    try {
      const { action, fields } = await accountRequest<EmbeddedLogin>("/oidc/embedded", "POST");
      if (!form.isConnected) return;
      if (action !== embeddedAction) throw new Error("Unexpected embedded sign-in URL");
      form.querySelectorAll("input[type=hidden]").forEach(field => field.remove());
      for (const [name, value] of Object.entries(fields)) {
        const field = document.createElement("input");
        field.type = "hidden";
        field.name = name;
        field.value = value;
        form.append(field);
      }
      HTMLFormElement.prototype.submit.call(form);
    } catch {
      setError("Не удалось начать вход. Повторите попытку или войдите через Syndex ID.");
    } finally {
      submittingEmbedded.current = false;
      setBusy(false);
    }
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(null); setNotice("");
    try {
      if (mode === "login") await login(email, password);
      if (mode === "register") {
        await accountRequest("/auth/register", "POST", { email, password });
        setMode("verify"); setNotice("Введите шестизначный код из письма.");
      }
      if (mode === "verify") {
        await accountRequest("/auth/email/verify", "POST", { email, code });
        setMode("login"); setNotice("Почта подтверждена. Теперь войдите в аккаунт.");
      }
      if (mode === "forgot") {
        await accountRequest("/auth/password/forgot", "POST", { email });
        setNotice("Если аккаунт доступен для восстановления, инструкции отправлены на почту.");
      }
      if (mode === "reset") {
        await accountRequest("/auth/password/reset", "POST", { token: resetToken, new_password: password });
        window.history.replaceState(null, "", "/");
        setMode("login"); setResetToken(""); setNotice("Пароль изменён. Войдите снова.");
      }
      setPassword("");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось выполнить запрос"); }
    finally { setBusy(false); }
  }
  if (status === "unauthenticated" && hosted !== false) {
    const outcome = new URLSearchParams(window.location.search).get("login");
    return <main className="grid min-h-dvh place-items-center p-4">
      <section className="w-full max-w-md space-y-5 rounded-xl border bg-card p-8">
        <PawPrint className="size-8 text-primary" />
        <h1 className="workspace-title">{hosted === "limited" ? "Вход подтверждён" : "Войти в Vet Space"}</h1>
        {hosted === null ? <Loader2 className="animate-spin" /> : hosted === "failed" ?
          <Button onClick={() => window.location.reload()}>Повторить подключение</Button> : hosted === "limited" ? <>
            <p>Для доступа к клинике администратору нужно разрешить Vet Space получать почту и список организаций из Syndex ID.</p>
            {error && <p role="alert">{error}</p>}
            <Button onClick={() => void logout().then(() => window.location.reload()).catch(() => setError("Не удалось выйти. Попробуйте ещё раз."))}>Выйти</Button>
          </> : <>
            {hosted === "embedded" ? <form method="post" action={embeddedAction} target="_top" onSubmit={submitEmbedded} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="staff-email">Электронная почта</Label>
                <Input id="staff-email" name="email" type="email" autoComplete="username" required />
              </div>
              <div className="space-y-2">
                <Label htmlFor="staff-password">Пароль</Label>
                <Input id="staff-password" name="password" type="password" autoComplete="current-password" required />
              </div>
              <Button type="submit" className="w-full" disabled={busy}>Войти</Button>
              {recovery && <a className="block text-sm underline" href={recovery}>Забыли пароль?</a>}
            </form> : <p className="text-sm text-muted-foreground">Вход, регистрация и восстановление доступа для сотрудников клиники проходят на сайте Syndex ID.</p>}
            {outcome === "cancelled" && !error && !authError &&
              <p role="status">Вход отменён. Вы можете начать заново.</p>}
            {(error || authError || outcome === "failed") &&
              <p role="alert">{error || authError || "Не удалось завершить вход. Повторите попытку. Если ошибка остаётся, выберите «Войти через Syndex ID»."}</p>}
            <form method="get" action="/api/auth-service/oidc/start" target="_top">
              <Button type="submit" variant={hosted === true ? "default" : "outline"} className="w-full">Войти через Syndex ID</Button>
            </form>
          </>}
      </section>
    </main>;
  }
  if (status === "authenticated" && (mode !== "reset" || user?.oidc)) {
    if (user?.oidc && !user.organization) return <main className="mx-auto max-w-md p-8"><OrganizationSettings /></main>;
    if (invite && !user?.oidc) return <div className="mx-auto h-dvh max-w-3xl overflow-y-auto p-4 sm:p-8"><OrganizationSettings onAccepted={() => { setInvite(false); router.replace("/settings"); }} /><Button variant="link" onClick={() => { setInvite(false); router.replace("/patients"); }}>Продолжить без приглашения</Button></div>;
    return <React.Fragment key={`${user?.user_id}:${user?.organization?.org_id ?? ""}:${user?.organization?.org_role ?? ""}`}>{children}</React.Fragment>;
  }
  const titles = { login: "Войти в Vet Space", register: "Создать аккаунт", verify: "Подтвердить почту", forgot: "Восстановить пароль", reset: "Новый пароль" };
  const actions = { login: "Войти", register: "Зарегистрироваться", verify: "Подтвердить", forgot: "Отправить инструкции", reset: "Сохранить пароль" };
  return <main className="flex h-dvh items-center justify-center overflow-y-auto bg-background px-4 py-8">
    <section className="w-full max-w-md space-y-6 rounded-xl border bg-card p-6 sm:p-8">
      <div className="space-y-2"><PawPrint className="h-8 w-8 text-primary" /><h1 className="workspace-title">{titles[mode]}</h1><p className="text-sm text-muted-foreground">Вход для сотрудника клиники.</p></div>
      {status === "checking" ? <p role="status" className="flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" />Проверка сессии…</p> : <>
        <form className="space-y-4" onSubmit={submit}>
          {mode !== "reset" && <div className="space-y-2"><Label htmlFor="auth-email">Электронная почта</Label><Input id="auth-email" type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} disabled={busy} /></div>}
          {["login", "register", "reset"].includes(mode) && <div className="space-y-2"><Label htmlFor="auth-password">Пароль</Label><Input id="auth-password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} required minLength={mode === "login" ? 1 : 8} maxLength={128} value={password} onChange={e => setPassword(e.target.value)} disabled={busy} />{mode !== "login" && <p className="text-sm text-muted-foreground">От 8 до 128 символов.</p>}</div>}
          {mode === "verify" && <div className="space-y-2"><Label htmlFor="auth-code">Код из письма</Label><Input id="auth-code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} onChange={e => setCode(e.target.value)} disabled={busy} /></div>}
          {(error ?? authError) && <p role="alert" className="text-sm text-destructive">{error ?? authError}</p>}
          {notice && <p role="status" className="text-sm">{notice}</p>}
          <Button className="w-full" disabled={busy || (mode === "reset" && !resetToken)}>{busy && <Loader2 className="h-4 w-4 animate-spin" />}{actions[mode]}</Button>
        </form>
        <div className="flex flex-wrap gap-2">
          {mode === "login" ? <><Button variant="link" onClick={() => changeMode("register")}>Создать аккаунт</Button><Button variant="link" onClick={() => changeMode("forgot")}>Забыли пароль?</Button><Button variant="link" onClick={() => changeMode("verify")}>Подтвердить почту</Button></> : <Button variant="link" onClick={() => changeMode("login")}>Вернуться ко входу</Button>}
          {mode === "verify" && <Button variant="link" disabled={busy || !email} onClick={async () => {
            setBusy(true); setError(null);
            try { await accountRequest("/auth/email/resend-verification", "POST", { email }); setNotice("Если подтверждение доступно, новый код отправлен на почту."); }
            catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось отправить код"); }
            finally { setBusy(false); }
          }}>Отправить код повторно</Button>}
        </div>
      </>}
    </section>
  </main>;
}
