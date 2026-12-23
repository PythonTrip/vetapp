"use client";

import * as React from "react";
import { accountRequest } from "@/features/authentication/api";
import { useAuth } from "@/features/authentication/auth-provider";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Label } from "@/shared/ui/label";
import type { components } from "@vetdietderm/api-contract";

type Member = components["schemas"]["OrganizationMemberRead"];
type Invite = components["schemas"]["OrganizationInviteRead"];
type ClinicRoster = { path: string; members: Member[]; invites: Invite[] };
const roleNames: Record<string, string> = { owner: "Владелец", admin: "Администратор", member: "Сотрудник", viewer: "Наблюдатель" };
export function OrganizationSettings({ onAccepted }: { onAccepted?: () => void }) {
  const { user, reload, logout } = useAuth();
  const org = user?.organization;
  const hosted = user?.oidc === true;
  const manager = org?.org_role === "owner" || org?.org_role === "admin" || user?.role === "super_admin";
  const [roster, setRoster] = React.useState<ClinicRoster>();
  const [teamError, setTeamError] = React.useState<{ path: string; message: string }>();
  const [name, setName] = React.useState("");
  const [displayName, setDisplayName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState("member");
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const path = org ? `/organizations/${org.org_id}` : "";
  const members = roster?.path === path ? roster.members : [];
  const invites = roster?.path === path ? roster.invites : [];
  const teamErrorMessage = teamError?.path === path ? teamError.message : "";
  React.useEffect(() => {
    const url = new URL(window.location.href);
    if (url.pathname === "/org-invite") setToken(url.searchParams.get("token") ?? "");
  }, []);
  React.useEffect(() => { setName(org?.name ?? ""); setDisplayName(user?.display_name ?? ""); }, [org?.name, user?.display_name]);
  React.useEffect(() => {
    if (!path) return;
    let active = true;
    setLoading(true);
    setTeamError(undefined);
    void Promise.all([
      accountRequest<components["schemas"]["OrganizationMembersRead"]>(`${path}/members`),
      manager && !hosted
        ? accountRequest<components["schemas"]["OrganizationInvitesRead"]>(`${path}/invites`)
        : Promise.resolve({ invites: [] }),
    ]).then(([team, pending]) => {
      if (active) setRoster({ path, members: team.members, invites: pending.invites });
    }).catch(cause => {
      if (active) {
        setRoster(undefined);
        setTeamError({ path, message: cause instanceof Error ? cause.message : "Не удалось загрузить команду" });
      }
    }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [hosted, manager, org, path]);
  async function run(action: () => Promise<unknown>, message: string) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); await reload(); setNotice(message); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Не удалось выполнить запрос"); }
    finally { setBusy(false); }
  }
  const accountName = user?.display_name?.trim()
    || members.find(member => member.user_id === user?.user_id)?.display_name?.trim();
  if (user?.oidc) return <section className="space-y-4" aria-label="Аккаунт и организация">
    <h2 className="text-xl font-semibold">{org?.name ?? "Выберите клинику"}</h2>
    <div>
      {accountName && <p className="font-medium">{accountName}</p>}
      <p className="break-words text-sm text-muted-foreground">{user.email}{org && ` · ${roleNames[org.org_role]}`}</p>
    </div>
    {!user.memberships?.length && <p>Нет доступных клиник. Обратитесь к администратору клиники.</p>}
    {user.memberships?.filter(item => item.org_id !== org?.org_id).map(item =>
      <Button key={item.org_id} disabled={busy} variant="outline" onClick={() => void run(
        () => accountRequest("/oidc/switch", "POST", { org_id: item.org_id }), "Клиника выбрана"
      )}>{item.name}</Button>)}
    {error && <p role="alert">{error}</p>}
    {org && <div className="space-y-3 border-t pt-4">
      <h3 className="font-semibold">Команда</h3>
      {teamErrorMessage ? <p role="alert" className="text-sm text-destructive">{teamErrorMessage}</p>
        : loading ? <p role="status">Загрузка команды…</p>
        : members.length === 0 ? <p className="text-sm text-muted-foreground">Нет сотрудников</p>
        : <ul className="space-y-3">{members.map(member => <li key={member.user_id}>
          <p className="break-words text-sm font-medium">{member.display_name?.trim() || member.email}</p>
          <p className="text-sm text-muted-foreground">{roleNames[member.org_role]}</p>
        </li>)}</ul>}
    </div>}
    <div><Button disabled={busy} onClick={async () => {
      setBusy(true);
      try { await logout(); } catch { setError("Не удалось выйти. Повторите попытку."); }
      finally { setBusy(false); }
    }}>Выйти из Vet Space</Button></div>
  </section>;
  return <section className="space-y-6" aria-label="Аккаунт и организация">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-semibold">{org?.name ?? "Клиника"}</h2><p className="break-all text-sm text-muted-foreground">{user?.email}{org && ` · ${roleNames[org.org_role]}`}</p></div><Button variant="outline" disabled={busy} onClick={async () => { setBusy(true); try { await logout(); } catch { setError("Не удалось выйти. Повторите попытку."); } finally { setBusy(false); } }}>Выйти</Button></div>
    {(error || teamErrorMessage) && <p role="alert" className="text-sm text-destructive">{error || teamErrorMessage}</p>}{notice && <p role="status" className="text-sm">{notice}</p>}
    <form className="space-y-2" onSubmit={e => { e.preventDefault(); void run(() => accountRequest("/me", "PATCH", { display_name: displayName }), "Имя сохранено"); }}><Label htmlFor="profile-name">Ваше имя</Label><div className="flex flex-wrap gap-2"><Input id="profile-name" className="min-w-0 flex-1" maxLength={120} value={displayName} onChange={e => setDisplayName(e.target.value)} /><Button variant="outline" disabled={busy}>Сохранить имя</Button></div></form>
    {org && manager && <form className="space-y-2" onSubmit={e => { e.preventDefault(); void run(() => accountRequest(path, "PATCH", { name }), "Название сохранено"); }}><Label htmlFor="organization-name">Название клиники</Label><div className="flex flex-wrap gap-2"><Input id="organization-name" className="min-w-0 flex-1" required maxLength={200} value={name} onChange={e => setName(e.target.value)} /><Button disabled={busy}>Сохранить</Button></div></form>}
    {org && !manager && <p className="text-sm">{org.name}</p>}
    {(!org || token) && <form className="space-y-2 border-t pt-4" onSubmit={e => { e.preventDefault(); void run(async () => { await accountRequest("/invites/accept", "POST", { token }); setToken(""); onAccepted?.(); }, "Приглашение принято"); }}><Label htmlFor="invite-token">Код приглашения из ссылки в письме</Label><Input id="invite-token" required value={token} onChange={e => setToken(e.target.value)} autoComplete="off" /><Button disabled={busy}>Присоединиться</Button>{org && <p className="text-sm text-muted-foreground">Принять приглашение можно, только если в вашей клинике нет пациентов и подключённых владельцев. Шаблоны и планы без пациента перейдут в пригласившую клинику, а пустая клиника закроется.</p>}</form>}
    {org && <div className="space-y-3 border-t pt-4"><h3 className="font-semibold">Команда</h3>{loading ? <p role="status">Загрузка команды…</p> : members.map(member => <div key={member.user_id} className="flex flex-wrap items-center justify-between gap-3 border-b pb-3"><div className="min-w-0"><p className="break-all text-sm font-medium">{member.display_name || member.email}</p><p className="break-all text-sm text-muted-foreground">{member.email} · {roleNames[member.org_role]}</p></div>{manager && member.org_role !== "owner" && member.user_id !== user?.user_id && <div className="flex flex-wrap gap-2"><select aria-label={`Роль ${member.email}`} className="h-9 rounded-md border bg-background px-2 text-sm" value={member.org_role} disabled={busy} onChange={e => { const next = e.target.value; void run(() => accountRequest(`${path}/members/${member.user_id}`, "PATCH", { org_role: next }), "Роль изменена"); }}>{["admin", "member", "viewer"].map(value => <option key={value} value={value}>{roleNames[value]}</option>)}</select><Button variant="outline" disabled={busy} onClick={() => { if (window.confirm(`Удалить ${member.email} из организации?`)) void run(() => accountRequest(`${path}/members/${member.user_id}`, "DELETE"), "Участник удалён"); }}>Удалить</Button></div>}</div>)}</div>}
    {org && manager && <div className="space-y-4"><form className="space-y-3" onSubmit={e => { e.preventDefault(); void run(async () => { await accountRequest(`${path}/invites`, "POST", { email, org_role: role }); setEmail(""); }, "Приглашение отправлено на почту"); }}><h3 className="font-semibold">Пригласить сотрудника</h3><p className="text-sm text-muted-foreground">Сотрудник должен зарегистрироваться и подтвердить почту. Наблюдатель может просматривать данные без изменений.</p><Label htmlFor="teammate-email">Почта сотрудника</Label><Input id="teammate-email" required type="email" value={email} onChange={e => setEmail(e.target.value)} /><div className="flex flex-wrap gap-2"><select aria-label="Роль приглашённого" className="h-9 rounded-md border bg-background px-2 text-sm" value={role} onChange={e => setRole(e.target.value)}>{["admin", "member", "viewer"].map(value => <option key={value} value={value}>{roleNames[value]}</option>)}</select><Button disabled={busy}>Отправить приглашение</Button></div></form>{invites.length > 0 && <div className="space-y-2"><h3 className="font-semibold">Ожидают ответа</h3>{invites.map(item => <div key={item.invite_id} className="flex flex-wrap items-center justify-between gap-2"><span className="break-all text-sm">{item.email} · {roleNames[item.org_role]}</span><Button variant="outline" disabled={busy} onClick={() => { void run(() => accountRequest(`${path}/invites/${item.invite_id}`, "DELETE"), "Приглашение отменено"); }}>Отменить</Button></div>)}</div>}</div>}
  </section>;
}
