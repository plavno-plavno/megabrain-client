import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MegabrainApi, SpaceDetails, SpaceMemberView } from "@/lib/api";
import { SpaceMembersPage } from "./space-members";
import { SpaceRosterPage } from "./space-roster";

describe("SpaceRosterPage и SpaceMembersPage", () => {
  afterEach(() => {
    cleanup();
    delete (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain;
  });

  it("показывает действие для доступного коллеги из списка участников", () => {
    const open = vi.fn();
    const member = { role: "editor" as const, active: true, departmentId: null };
    render(<SpaceMembersPage spaceId="s" role="viewer" members={[
      { ...member, name: "Иван", userId: "user:1" },
      { ...member, name: "Лев", userId: "user:2" },
    ]} directAction={id => id === "user:2" ? open : undefined} onUpdated={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("Написать"));
    expect(open).toHaveBeenCalledOnce();
  });

  it("группирует участников по полному пути без запроса каталога и не объединяет одноимённые отделы", () => {
    const listSpaceDirectory = vi.fn();
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { listSpaceDirectory };
    const member = { name: "Иван", role: "editor" as const, active: true };
    render(<SpaceMembersPage spaceId="s" role="viewer" members={[
      { ...member, userId: "1", departmentId: null },
      { ...member, userId: "2", departmentId: 10, departmentPath: "Москва / Продажи" },
      { ...member, userId: "3", departmentId: 11, departmentPath: "Минск / Продажи" },
      { ...member, userId: "4", departmentId: 11, departmentPath: "Минск / Продажи" },
    ]} onUpdated={vi.fn()} />);
    const labels = screen.getAllByTestId("member-department").map((g) => g.querySelector("summary")?.textContent);
    expect(labels).toEqual(["Минск / Продажи2", "Москва / Продажи1", "Без отдела1"]);
    expect(listSpaceDirectory).not.toHaveBeenCalled();
  });

  it("collaborative-spaces-ui: Просмотр реестра агентов и MCP-соединений пространства", () => {
    render(
      <SpaceRosterPage
        spaceId="spc_1"
        agents={[
          { agentId: "sales-report", title: "Аналитик продаж", status: "active", currentVersion: 3 },
          { agentId: "legacy-helper", title: "Архивный агент", status: "stopped", currentVersion: 1 },
        ]}
        connections={[
          { connectionId: "mcp_crm", title: "CRM ERP", kind: "mcp", status: "open", requiresApproval: true },
          { connectionId: "mcp_kb", title: "База знаний", kind: "mcp", status: "closed", requiresApproval: false },
        ]}
      />,
    );

    const agentRows = screen.getAllByTestId("roster-agent");
    expect(agentRows).toHaveLength(2);
    expect(agentRows[0]?.textContent).toContain("Аналитик продаж");
    expect(agentRows[0]?.textContent).toContain("@sales-report");
    expect(agentRows[0]?.textContent).toContain("v3");
    expect(agentRows[1]?.textContent).toContain("Остановлен");

    const connRows = screen.getAllByTestId("roster-connection");
    expect(connRows).toHaveLength(2);
    const approvals = screen.getAllByTestId("connection-approval");
    expect(approvals[0]?.textContent).toContain("Требуется согласование");
    expect(approvals[1]?.textContent).toContain("Без согласования");
  });

  it("collaborative-spaces-ui: Управление составом участников и ролями владельцем пространства", async () => {
    let members: SpaceMemberView[] = [{ userId: "user:42", name: "Ольга", email: "olga@example.com", role: "owner", active: true }];
    const makeDetails = (): SpaceDetails => ({
      id: "spc_1",
      title: "Отдел продаж",
      description: "",
      status: "active",
      role: "owner",
      members,
      agents: [],
      connections: [],
    });

    const addSpaceMember = vi.fn(async (req: { subjectId: string; role: "owner" | "editor" | "viewer" }) => {
      members = [...members, { userId: req.subjectId, name: "Иван", email: "ivan@example.com", role: req.role, active: true }];
      return { ok: true as const, value: makeDetails() };
    });
    const updateSpaceMemberRole = vi.fn(async (req: { userId: string; role: "owner" | "editor" | "viewer" }) => {
      members = members.map((m) => (m.userId === req.userId ? { ...m, role: req.role } : m));
      return { ok: true as const, value: makeDetails() };
    });
    const removeSpaceMember = vi.fn(async (req: { userId: string }) => {
      members = members.filter((m) => m.userId !== req.userId);
      return { ok: true as const, value: makeDetails() };
    });
    const proposeInvitation=vi.fn(async()=>({ok:true as const,value:{ok:true as const}}));
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = { proposeInvitation,addSpaceMember, updateSpaceMemberRole, removeSpaceMember };

    const onUpdated = vi.fn((d: SpaceDetails) => {
      rerender(<SpaceMembersPage spaceId="spc_1" role="owner" members={d.members} onUpdated={onUpdated} />);
    });
    const { rerender } = render(<SpaceMembersPage spaceId="spc_1" role="owner" members={members} onUpdated={onUpdated} />);

    fireEvent.change(screen.getByTestId("member-add-id"), { target: { value: "user:7" } });
    fireEvent.change(screen.getByTestId("member-add-role"), { target: { value: "editor" } });
    fireEvent.click(screen.getByTestId("member-add-submit"));

    await waitFor(() => expect(addSpaceMember).toHaveBeenCalledWith({ spaceId: "spc_1", subjectType: "user", subjectId: "user:7", role: "editor" }));
    expect(screen.getAllByTestId("member-row")).toHaveLength(2);

    const roleSelects = screen.getAllByTestId("member-role-select");
    fireEvent.change(roleSelects[1]!, { target: { value: "viewer" } });
    await waitFor(() => expect(updateSpaceMemberRole).toHaveBeenCalledWith({ spaceId: "spc_1", userId: "user:7", role: "viewer" }));

    const removeButtons = screen.getAllByTestId("member-remove");
    fireEvent.click(removeButtons[1]!);
    await waitFor(() => expect(removeSpaceMember).toHaveBeenCalledWith({ spaceId: "spc_1", userId: "user:7" }));
    expect(screen.getAllByTestId("member-row")).toHaveLength(1);

    // Editors propose changes without being able to apply them.
    rerender(<SpaceMembersPage spaceId="spc_1" role="editor" members={members} onUpdated={onUpdated} />);
    fireEvent.change(screen.getByTestId("member-add-id"), { target: { value: "user:8" } });
    fireEvent.click(screen.getByTestId("member-add-submit"));
    await waitFor(()=>expect(proposeInvitation).toHaveBeenCalledWith({spaceId:"spc_1",userId:"user:8",role:"editor"}));
    expect(addSpaceMember).toHaveBeenCalledTimes(1);
    rerender(<SpaceMembersPage spaceId="spc_1" role="viewer" members={members} onUpdated={onUpdated} />);
    expect(screen.queryByTestId("member-add-form")).toBeNull();
    expect(screen.queryByTestId("member-role-select")).toBeNull();
    expect(screen.queryByTestId("member-remove")).toBeNull();
  });

  it("поиск коллеги по имени в строке добавления и навигация по каталогу отделов", async () => {
    let members: SpaceMemberView[] = [{ userId: "user:42", name: "Ольга", email: "olga@example.com", role: "owner", active: true }];
    const directory = {
      departments: [
        { id: 8, name: "Москва", parentId: null, userCount: 2 },
        { id: 10, name: "Продажи", parentId: 8, userCount: 1 },
        { id: 11, name: "ИТ", parentId: 8, userCount: 1 },
      ],
      users: [
        { userId: "user:47", numericId: 47, name: "Анна Петрова", email: "petrova@corp.local", departmentId: 10, departmentName: "Продажи" },
        { userId: "user:49", numericId: 49, name: "Олег Смирнов", email: "smirnov@corp.local", departmentId: 11, departmentName: "ИТ" },
      ],
    };
    const addSpaceMember = vi.fn(async (req: { subjectId: string; role: "owner" | "editor" | "viewer" }) => {
      const u = directory.users.find((x) => x.userId === req.subjectId)!;
      members = [...members, { userId: u.userId, name: u.name, email: u.email, role: req.role, active: true }];
      return {
        ok: true as const,
        value: { id: "spc_1", title: "Продажи", description: "", status: "active" as const, role: "owner" as const, members, agents: [], connections: [] },
      };
    });
    (globalThis as { megabrain?: Partial<MegabrainApi> }).megabrain = {
      listSpaceDirectory: async () => ({ ok: true, value: directory }),
      addSpaceMember,
    };

    const onUpdated = (d: SpaceDetails) => {
      rerender(<SpaceMembersPage spaceId="spc_1" role="owner" members={d.members} onUpdated={onUpdated} />);
    };
    const { rerender } = render(<SpaceMembersPage spaceId="spc_1" role="owner" members={members} onUpdated={onUpdated} />);

    // 1. Name search from dropdown suggestions.
    fireEvent.change(screen.getByTestId("member-add-id"), { target: { value: "Анна" } });
    const suggestion = await screen.findByTestId("member-suggestion");
    expect(suggestion.textContent).toContain("Москва / Продажи");
    fireEvent.click(suggestion);
    fireEvent.click(screen.getByTestId("member-add-submit"));

    await waitFor(() => expect(addSpaceMember).toHaveBeenCalledWith({ spaceId: "spc_1", subjectType: "user", subjectId: "user:47", role: "editor" }));

    // 2. Directory: navigate Moscow -> IT -> add Oleg Smirnov.
    fireEvent.click(screen.getByTestId("member-catalog-btn"));
    expect(screen.getByTestId("member-catalog-modal")).toBeTruthy();

    fireEvent.click(screen.getByTestId("catalog-dept"));
    const subDepts = screen.getAllByTestId("catalog-dept");
    expect(subDepts.map((n) => n.textContent)).toEqual([expect.stringContaining("Продажи"), expect.stringContaining("ИТ")]);
    fireEvent.click(subDepts[1]!);

    const userRow = screen.getByTestId("catalog-user");
    expect(userRow.textContent).toContain("Олег Смирнов");
    fireEvent.click(screen.getByTestId("catalog-add-user"));

    await waitFor(() => expect(addSpaceMember).toHaveBeenCalledWith({ spaceId: "spc_1", subjectType: "user", subjectId: "user:49", role: "editor" }));
  });
});
