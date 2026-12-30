"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Building2, ChevronRight, FolderTree, Search, Trash2, UserPlus, X } from "lucide-react";
import {
  api,
  type DirectoryDepartment,
  type DirectoryUser,
  type SpaceDetails,
  type SpaceDirectory,
  type SpaceMemberView,
  type SpaceRole,
} from "@/lib/api";
import { useT } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { Page } from "@/components/page";
import { usePagePreviewOcclude } from "@/components/page-preview-occlusion";
import { UserAvatar } from "@/components/user-avatar";

function roleLabel(role: SpaceRole, t: ReturnType<typeof useT>): string {
  if (role === "owner") return t("Владелец");
  if (role === "editor") return t("Редактор");
  return t("Наблюдатель");
}

function departmentPath(deptId: number | null, byId: ReadonlyMap<number, DirectoryDepartment>): string {
  if (deptId === null) return "";
  const parts: string[] = [];
  const seen = new Set<number>();
  let cur: number | null = deptId;
  while (cur !== null && !seen.has(cur)) {
    seen.add(cur);
    const d = byId.get(cur);
    if (!d) break;
    parts.unshift(d.name);
    cur = d.parentId;
  }
  return parts.join(" / ");
}

function sameUserId(a: string, b: string): boolean {
  return a === b || a.replace(/^user:/, "") === b.replace(/^user:/, "");
}

/** Workspace member list and membership/role management with search and department directory. */
export function SpaceMembersPage({
  spaceId,
  role,
  members,
  focusUserId,
  onUpdated,
  directAction,
}: {
  spaceId: string;
  role: SpaceRole;
  members: readonly SpaceMemberView[];
  focusUserId?: string;
  directAction?: (id:string) => (()=>void) | undefined;
  onUpdated: (d: SpaceDetails) => void;
}) {
  const t = useT();
  const isOwner = role === "owner";
  const [proposed,setProposed]=useState(false);

  const [query, setQuery] = useState("");
  const [selectedUser, setSelectedUser] = useState<DirectoryUser | null>(null);
  const [newRole, setNewRole] = useState<SpaceRole>("editor");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [directory, setDirectory] = useState<SpaceDirectory>({ departments: [], users: [] });
  const [catalogOpen, setCatalogOpen] = useState(false);
  usePagePreviewOcclude(catalogOpen);
  const [catalogDeptId, setCatalogDeptId] = useState<number | null>(null);
  const [catalogQuery, setCatalogQuery] = useState("");
  const [catalogRole, setCatalogRole] = useState<SpaceRole>("editor");

  // Older Cortex versions omit department data on space cards.
  const needsDirectory = isOwner || role==="editor" || members.some((m) => m.departmentId === undefined);
  useEffect(() => {
    if (!needsDirectory) return;
    let cancelled = false;
    void api()
      ?.listSpaceDirectory?.()
      .then((r) => {
        if (!cancelled && r?.ok) setDirectory(r.value);
      });
    return () => {
      cancelled = true;
    };
  }, [needsDirectory, spaceId]);

  const deptById = useMemo(() => new Map(directory.departments.map((d) => [d.id, d])), [directory.departments]);

  const groups = useMemo(() => {
    const byUser = new Map(directory.users.map((u) => [u.userId.replace(/^user:/, ""), u]));
    const byDepartment = new Map<number | null, { id: number | null; path: string; members: SpaceMemberView[] }>();
    for (const member of members) {
      const legacy = member.departmentId === undefined ? byUser.get(member.userId.replace(/^user:/, "")) : undefined;
      const id = member.departmentId ?? legacy?.departmentId ?? null;
      let group = byDepartment.get(id);
      if (!group) {
        const path = member.departmentPath || departmentPath(id, deptById) || member.departmentName || legacy?.departmentName || "";
        group = { id, path, members: [] };
        byDepartment.set(id, group);
      }
      group.members.push(member);
    }
    return [...byDepartment.values()].sort((a, b) =>
      a.id === null ? 1 : b.id === null ? -1 : a.path.localeCompare(b.path, "ru", { numeric: true }),
    );
  }, [deptById, directory.users, members]);

  const focusedRow = useRef<HTMLLIElement>(null);
  useEffect(() => {
    focusedRow.current?.scrollIntoView?.({ block: "center" });
  }, [focusUserId, directory]);

  const isAlreadyMember = (uid: string) => members.some((m) => sameUserId(m.userId, uid));

  const trimmedQuery = query.trim().toLowerCase();
  const suggestions = useMemo(() => {
    if (!trimmedQuery || selectedUser) return [];
    return directory.users
      .filter((u) => {
        const path = departmentPath(u.departmentId, deptById).toLowerCase();
        return (
          u.name.toLowerCase().includes(trimmedQuery) ||
          u.email.toLowerCase().includes(trimmedQuery) ||
          u.userId.toLowerCase().includes(trimmedQuery) ||
          path.includes(trimmedQuery)
        );
      })
      .slice(0, 8);
  }, [deptById, directory.users, selectedUser, trimmedQuery]);

  const breadcrumbs = useMemo(() => {
    const trail: DirectoryDepartment[] = [];
    const seen = new Set<number>();
    let cur = catalogDeptId;
    while (cur !== null && !seen.has(cur)) {
      seen.add(cur);
      const d = deptById.get(cur);
      if (!d) break;
      trail.unshift(d);
      cur = d.parentId;
    }
    return trail;
  }, [catalogDeptId, deptById]);

  const visibleSubDepts = useMemo(
    () => (catalogQuery.trim() ? [] : directory.departments.filter((d) => d.parentId === catalogDeptId)),
    [catalogDeptId, catalogQuery, directory.departments],
  );

  const visibleCatalogUsers = useMemo(() => {
    const cq = catalogQuery.trim().toLowerCase();
    if (cq) {
      return directory.users.filter((u) => {
        const path = departmentPath(u.departmentId, deptById).toLowerCase();
        return u.name.toLowerCase().includes(cq) || u.email.toLowerCase().includes(cq) || path.includes(cq);
      });
    }
    return directory.users.filter((u) => u.departmentId === catalogDeptId);
  }, [catalogDeptId, catalogQuery, deptById, directory.users]);

  const addByUserId = async (subjectId: string, roleToAdd: SpaceRole) => {
    setBusy(true);
    setError(null);
    setProposed(false);
    if(!isOwner){
      try {
        if(role!=="editor" || roleToAdd==="owner")return;
        const result=await api()?.proposeInvitation({spaceId,userId:subjectId,role:roleToAdd});
        if(!result?.ok)throw new Error();
        setQuery("");setSelectedUser(null);setCatalogOpen(false);setProposed(true);
        window.dispatchEvent(new Event("reviews.refresh"));
      }catch{setError(t("Не удалось отправить запрос. Проверьте участника и список согласований."));}
      finally{setBusy(false);}
      return;
    }
    const res = await api()?.addSpaceMember({ spaceId, subjectType: "user", subjectId, role: roleToAdd });
    setBusy(false);
    if (res?.ok) {
      setQuery("");
      setSelectedUser(null);
      onUpdated(res.value);
    } else if (res) {
      setError(res.error.message || t("Не удалось добавить участника."));
    }
  };

  const addMember = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const targetId = selectedUser?.userId ?? query.trim();
    if (!targetId) return;
    await addByUserId(targetId, newRole);
  };

  const changeRole = async (userId: string, nextRole: SpaceRole) => {
    setBusy(true);
    setError(null);
    const res = await api()?.updateSpaceMemberRole({ spaceId, userId, role: nextRole });
    setBusy(false);
    if (res?.ok) onUpdated(res.value);
    else if (res) setError(res.error.message || t("Не удалось изменить роль."));
  };

  const remove = async (userId: string) => {
    setBusy(true);
    setError(null);
    const res = await api()?.removeSpaceMember({ spaceId, userId });
    setBusy(false);
    if (res?.ok) onUpdated(res.value);
    else if (res) setError(res.error.message || t("Не удалось удалить участника."));
  };

  return (
    <Page testId="space-members" title={t("Участники")} lead={t("Коллеги, имеющие доступ к тредам, файлам и агентам пространства.")}>
      {proposed && <p role="status" className="text-sm text-brand">{t("Запрос отправлен владельцу. Статус доступен в согласованиях.")}</p>}
      {isOwner || role==="editor" ? (
        <form onSubmit={(e) => void addMember(e)} data-testid="member-add-form" className="relative space-y-2 rounded-2xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-56 flex-1">
              <input
                type="text"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  if (selectedUser) setSelectedUser(null);
                }}
                placeholder={t("Введите имя, email или user:ID…")}
                data-atlas="invite" data-testid="member-add-id"
                className="h-9 w-full rounded-xl border border-input bg-background px-3 text-sm outline-none focus:border-foreground/40"
              />
              {suggestions.length > 0 ? (
                <div
                  data-testid="member-suggestions"
                  className="absolute inset-x-0 top-full z-40 mt-1 max-h-60 overflow-y-auto rounded-xl border border-border bg-card p-1 shadow-xl"
                >
                  {suggestions.map((u) => {
                    const already = isAlreadyMember(u.userId);
                    const path = departmentPath(u.departmentId, deptById);
                    return (
                      <button
                        key={u.userId}
                        type="button"
                        disabled={already}
                        data-testid="member-suggestion"
                        data-user-id={u.userId}
                        onClick={() => {
                          setSelectedUser(u);
                          setQuery(u.name);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-accent disabled:opacity-50"
                      >
                        <UserAvatar name={u.name} email={u.email} avatarUrl={u.avatarUrl} seed={u.userId} size="md" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{u.name}</span>
                          <span className="block truncate text-xs text-muted-foreground">
                            {u.email}
                            {path ? ` · ${path}` : ""}
                          </span>
                        </span>
                        {already ? <span className="shrink-0 text-[11px] text-muted-foreground">{t("В пространстве")}</span> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as SpaceRole)}
              data-testid="member-add-role"
              className="h-9 rounded-xl border border-input bg-background px-3 text-sm outline-none"
            >
              <option value="editor">{t("Редактор")}</option>
              <option value="viewer">{t("Наблюдатель")}</option>
              {isOwner&&<option value="owner">{t("Владелец")}</option>}
            </select>
            <Button type="submit" disabled={busy || (!selectedUser && !query.trim())} data-testid="member-add-submit">
              <UserPlus className="h-4 w-4" /> {isOwner?t("Добавить"):t("Запросить приглашение")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              data-testid="member-catalog-btn"
              onClick={() => {
                setCatalogDeptId(null);
                setCatalogQuery("");
                setCatalogRole(newRole);
                setCatalogOpen(true);
              }}
            >
              <FolderTree className="h-4 w-4" /> {t("Каталог")}
            </Button>
          </div>
          {selectedUser ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground" data-testid="member-selected">
              <UserAvatar name={selectedUser.name} email={selectedUser.email} avatarUrl={selectedUser.avatarUrl} seed={selectedUser.userId} size="xs" />
              <span>
                {t("Выбран:")} <strong className="text-foreground">{selectedUser.name}</strong> ({selectedUser.email})
              </span>
              <button
                type="button"
                onClick={() => {
                  setSelectedUser(null);
                  setQuery("");
                }}
                aria-label={t("Сбросить выбор")}
                className="rounded-full p-0.5 hover:bg-accent hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          ) : null}
        </form>
      ) : null}

      {error ? (
        <p className="text-sm text-danger" data-testid="member-error">
          {error}
        </p>
      ) : null}

      <div className="space-y-3">
        {groups.map((group) => (
          <details key={group.id ?? "none"} open data-testid="member-department" className="group overflow-hidden rounded-2xl border border-border bg-card">
            <summary className="flex cursor-pointer list-none items-center gap-2 bg-secondary px-5 py-3 text-sm font-semibold hover:bg-accent">
              <Building2 className="h-4 w-4 shrink-0 text-brand" />
              <span className="min-w-0 flex-1 break-words">{group.path || t("Без отдела")}</span>
              <span className="rounded-full bg-background px-2 py-0.5 text-xs tabular-nums">{group.members.length}</span>
              <ChevronRight className="h-4 w-4 transition-transform group-open:rotate-90" />
            </summary>
            <ul>
              {group.members.map((m) => (
                <li key={m.userId} data-testid="member-row" data-user-id={m.userId}
                  ref={focusUserId === m.userId ? focusedRow : undefined}
                  data-focused={focusUserId === m.userId}
                  className="flex items-center gap-3 border-b border-border px-5 py-3.5 last:border-b-0 data-[focused=true]:bg-brand/15">
                  <UserAvatar name={m.name} email={m.email} avatarUrl={m.avatarUrl} seed={m.userId} size="lg" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{m.name}</p>
                    {m.email && m.email !== m.name ? <p className="truncate text-xs text-muted-foreground">{m.email}</p> : null}
                  </div>
                  {directAction?.(m.userId) && <Button variant="outline" onClick={directAction(m.userId)}>{t("Написать")}</Button>}
                  {isOwner ? (
                    <div className="flex items-center gap-2">
                      <select
                        value={m.role}
                        disabled={busy}
                        onChange={(e) => void changeRole(m.userId, e.target.value as SpaceRole)}
                        data-testid="member-role-select"
                        aria-label={t("Роль участника")}
                        className="h-8 rounded-lg border border-input bg-background px-2 text-xs outline-none"
                      >
                        <option value="owner">{t("Владелец")}</option>
                        <option value="editor">{t("Редактор")}</option>
                        <option value="viewer">{t("Наблюдатель")}</option>
                      </select>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void remove(m.userId)}
                        data-testid="member-remove"
                        title={t("Удалить участника")}
                        aria-label={t("Удалить участника")}
                        className="rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-red-600 hover:text-white disabled:opacity-40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ) : (
                    <span className="rounded-full bg-accent px-2.5 py-0.5 text-xs text-foreground/85">{roleLabel(m.role, t)}</span>
                  )}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>

      {catalogOpen ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="dialog" aria-modal="true" data-testid="member-catalog-modal">
          <div className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <h2 className="text-base font-semibold tracking-tight">{t("Каталог сотрудников")}</h2>
              <button
                type="button"
                onClick={() => setCatalogOpen(false)}
                data-testid="catalog-close"
                aria-label={t("Закрыть")}
                className="rounded-full p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
              <div className="relative min-w-48 flex-1">
                <Search className="pointer-events-none absolute top-1/2 start-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <input
                  type="text"
                  value={catalogQuery}
                  onChange={(e) => setCatalogQuery(e.target.value)}
                  placeholder={t("Поиск по имени, email или отделу…")}
                  data-testid="catalog-search"
                  className="h-9 w-full rounded-xl border border-input bg-background ps-9 pe-3 text-sm outline-none focus:border-foreground/40"
                />
              </div>
              <select
                value={catalogRole}
                onChange={(e) => setCatalogRole(e.target.value as SpaceRole)}
                data-testid="catalog-role"
                aria-label={t("Роль приглашения")}
                className="h-9 rounded-xl border border-input bg-background px-3 text-sm outline-none"
              >
                <option value="editor">{t("Редактор")}</option>
                <option value="viewer">{t("Наблюдатель")}</option>
                {isOwner&&<option value="owner">{t("Владелец")}</option>}
              </select>
            </div>

            {!catalogQuery.trim() ? (
              <nav data-testid="catalog-breadcrumbs" className="flex flex-wrap items-center gap-1 border-b border-border bg-sidebar/40 px-5 py-2 text-xs">
                <button
                  type="button"
                  onClick={() => setCatalogDeptId(null)}
                  className={catalogDeptId === null ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}
                >
                  {t("Все отделы")}
                </button>
                {breadcrumbs.map((b, idx) => (
                  <span key={b.id} className="inline-flex items-center gap-1">
                    <ChevronRight className="h-3 w-3 text-muted-foreground rtl:rotate-180" />
                    <button
                      type="button"
                      onClick={() => setCatalogDeptId(b.id)}
                      className={idx === breadcrumbs.length - 1 ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground"}
                    >
                      {b.name}
                    </button>
                  </span>
                ))}
              </nav>
            ) : null}

            <div className="min-h-60 flex-1 divide-y divide-border overflow-y-auto">
              {visibleSubDepts.map((d) => (
                <button
                  key={`d-${d.id}`}
                  type="button"
                  data-testid="catalog-dept"
                  data-dept-id={d.id}
                  onClick={() => setCatalogDeptId(d.id)}
                  className="flex w-full items-center gap-3 px-5 py-3 text-start text-sm hover:bg-accent/50"
                >
                  <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent text-foreground/80">
                    <Building2 className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1 truncate font-medium">{d.name}</span>
                  <span className="text-xs text-muted-foreground">{d.userCount}</span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground rtl:rotate-180" />
                </button>
              ))}

              {visibleCatalogUsers.map((u) => {
                const already = isAlreadyMember(u.userId);
                const path = departmentPath(u.departmentId, deptById);
                return (
                  <div key={u.userId} data-testid="catalog-user" data-user-id={u.userId} className="flex items-center gap-3 px-5 py-3">
                    <UserAvatar name={u.name} email={u.email} avatarUrl={u.avatarUrl} seed={u.userId} size="lg" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{u.name}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {u.email}
                        {path ? ` · ${path}` : ""}
                      </p>
                    </div>
                    {already ? (
                      <span className="rounded-full bg-accent px-2.5 py-0.5 text-xs text-muted-foreground">{t("В пространстве")}</span>
                    ) : (
                      <Button
                        type="button"
                        disabled={busy}
                        data-testid="catalog-add-user"
                        onClick={() => void addByUserId(u.userId, catalogRole)}
                      >
                        {t("Добавить")}
                      </Button>
                    )}
                  </div>
                );
              })}

              {visibleSubDepts.length === 0 && visibleCatalogUsers.length === 0 ? (
                <p className="px-5 py-8 text-center text-sm text-muted-foreground">{t("В этом отделе пока никого нет.")}</p>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </Page>
  );
}
