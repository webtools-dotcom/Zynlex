import { describe, it, expect } from "vitest";
import { useWorkspacesStore } from "@/stores/workspaces";

describe("renameWorkspace", () => {
  it("trims, caps at 40 chars and ignores a blank name", () => {
    const id = useWorkspacesStore.getState().createWorkspace("Project 2");
    const rename = useWorkspacesStore.getState().renameWorkspace;
    const name = () => useWorkspacesStore.getState().workspaces[id].name;

    rename(id, "  Client site  ");
    expect(name()).toBe("Client site");
    rename(id, "   ");
    expect(name()).toBe("Client site");
    rename(id, "x".repeat(60));
    expect(name()).toHaveLength(40);
  });
});

it("closing the active tab shows the next one, or the last if there is none", () => {
  const s = useWorkspacesStore.getState();
  const id = s.createWorkspace("Tabs");
  const active = () => useWorkspacesStore.getState().workspaces[id].activeTabId;
  for (const t of ["a", "b", "c", "d"]) s.addTabToWorkspace(id, t);
  s.setActiveTab(id, "b");
  s.removeTabFromWorkspace(id, "b");
  expect(active()).toBe("c");
  s.setActiveTab(id, "d");
  s.removeTabFromWorkspace(id, "d");
  expect(active()).toBe("c");
});
