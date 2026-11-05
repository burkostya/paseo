import { z } from "zod";

export interface CollapsedProjectsState {
  collapsedProjectKeys: Set<string>;
  collapsedWorkspaceGroupKeys: Set<string>;
  collapsedWorkspaceKeys: Set<string>;
  collapsedPinned: boolean;
  collapsedWorkspaces: boolean;
  /** The phone sidebar's Plugins group. */
  collapsedPlugins: boolean;
  /** The Archived group starts closed, so what is remembered is that it was opened. */
  expandedArchived: boolean;
}

export interface PersistedCollapsedProjects {
  collapsedProjectKeys?: string[];
  collapsedWorkspaceGroupKeys?: string[];
  collapsedWorkspaceKeys?: string[];
  collapsedStatusGroupKeys?: string[];
  collapsedPinned?: boolean;
  collapsedWorkspaces?: boolean;
  collapsedPlugins?: boolean;
  expandedArchived?: boolean;
}

// Not strict: a newer build saves sections this one does not know, and a strict schema would
// throw away every folded project with them when someone goes back a version.
export const PersistedCollapsedProjectsSchema: z.ZodType<PersistedCollapsedProjects> = z.object({
  collapsedProjectKeys: z.array(z.string()).optional(),
  collapsedWorkspaceGroupKeys: z.array(z.string()).optional(),
  collapsedWorkspaceKeys: z.array(z.string()).optional(),
  // COMPAT(sidebarWorkspaceGroupCollapse): added in v0.4.0, remove after 2027-02-14.
  collapsedStatusGroupKeys: z.array(z.string()).optional(),
  collapsedPinned: z.boolean().optional(),
  collapsedWorkspaces: z.boolean().optional(),
  collapsedPlugins: z.boolean().optional(),
  expandedArchived: z.boolean().optional(),
});

export function togglePinnedCollapsed(state: CollapsedProjectsState): CollapsedProjectsState {
  return { ...state, collapsedPinned: !state.collapsedPinned };
}

export function toggleWorkspacesCollapsed(state: CollapsedProjectsState): CollapsedProjectsState {
  return { ...state, collapsedWorkspaces: !state.collapsedWorkspaces };
}

export function togglePluginsCollapsed(state: CollapsedProjectsState): CollapsedProjectsState {
  return { ...state, collapsedPlugins: !state.collapsedPlugins };
}

export function toggleArchivedExpanded(state: CollapsedProjectsState): CollapsedProjectsState {
  return { ...state, expandedArchived: !state.expandedArchived };
}

export function toggleProjectCollapsed(
  state: CollapsedProjectsState,
  projectKey: string,
): CollapsedProjectsState {
  const next = new Set(state.collapsedProjectKeys);
  if (next.has(projectKey)) {
    next.delete(projectKey);
  } else {
    next.add(projectKey);
  }
  return { ...state, collapsedProjectKeys: next };
}

export function toggleWorkspaceGroupCollapsed(
  state: CollapsedProjectsState,
  workspaceGroupKey: string,
): CollapsedProjectsState {
  const next = new Set(state.collapsedWorkspaceGroupKeys);
  if (next.has(workspaceGroupKey)) {
    next.delete(workspaceGroupKey);
  } else {
    next.add(workspaceGroupKey);
  }
  return { ...state, collapsedWorkspaceGroupKeys: next };
}

export function setWorkspaceGroupCollapsed(
  state: CollapsedProjectsState,
  workspaceGroupKey: string,
  collapsed: boolean,
): CollapsedProjectsState {
  const next = new Set(state.collapsedWorkspaceGroupKeys);
  if (collapsed) next.add(workspaceGroupKey);
  else next.delete(workspaceGroupKey);
  return { ...state, collapsedWorkspaceGroupKeys: next };
}

export function toggleWorkspaceCollapsed(
  state: CollapsedProjectsState,
  workspaceKey: string,
): CollapsedProjectsState {
  const next = new Set(state.collapsedWorkspaceKeys);
  if (next.has(workspaceKey)) next.delete(workspaceKey);
  else next.add(workspaceKey);
  return { ...state, collapsedWorkspaceKeys: next };
}

export function setWorkspaceCollapsed(
  state: CollapsedProjectsState,
  workspaceKey: string,
  collapsed: boolean,
): CollapsedProjectsState {
  const next = new Set(state.collapsedWorkspaceKeys);
  if (collapsed) {
    next.add(workspaceKey);
  } else {
    next.delete(workspaceKey);
  }
  return { ...state, collapsedWorkspaceKeys: next };
}

export function setProjectCollapsed(
  state: CollapsedProjectsState,
  projectKey: string,
  collapsed: boolean,
): CollapsedProjectsState {
  const next = new Set(state.collapsedProjectKeys);
  if (collapsed) {
    next.add(projectKey);
  } else {
    next.delete(projectKey);
  }
  return { ...state, collapsedProjectKeys: next };
}

export function serializeCollapsedProjects(state: CollapsedProjectsState): {
  collapsedProjectKeys: string[];
  collapsedWorkspaceGroupKeys: string[];
  collapsedWorkspaceKeys: string[];
  collapsedPinned: boolean;
  collapsedWorkspaces: boolean;
  collapsedPlugins: boolean;
  expandedArchived: boolean;
} {
  return {
    collapsedProjectKeys: Array.from(state.collapsedProjectKeys),
    collapsedWorkspaceGroupKeys: Array.from(state.collapsedWorkspaceGroupKeys),
    collapsedWorkspaceKeys: Array.from(state.collapsedWorkspaceKeys),
    collapsedPinned: state.collapsedPinned,
    collapsedWorkspaces: state.collapsedWorkspaces,
    collapsedPlugins: state.collapsedPlugins,
    expandedArchived: state.expandedArchived,
  };
}

export function mergePersistedCollapsedProjects<S extends CollapsedProjectsState>(
  persistedValue: unknown,
  current: S,
): S {
  const result = PersistedCollapsedProjectsSchema.safeParse(persistedValue);
  if (!result.success) {
    return current;
  }
  const persisted = result.data;
  const restoredProjects = deserializeCollapsedKeys(
    persisted.collapsedProjectKeys ?? Array.from(current.collapsedProjectKeys),
  );
  const restoredWorkspaceGroups = deserializeCollapsedKeys(
    persisted.collapsedWorkspaceGroupKeys ??
      persisted.collapsedStatusGroupKeys ??
      Array.from(current.collapsedWorkspaceGroupKeys),
  );
  const restoredPinned = persisted.collapsedPinned ?? current.collapsedPinned;
  const restoredWorkspaceKeys = deserializeCollapsedKeys(
    persisted.collapsedWorkspaceKeys ?? Array.from(current.collapsedWorkspaceKeys),
  );
  const restoredWorkspaces = persisted.collapsedWorkspaces ?? current.collapsedWorkspaces;
  const restoredPlugins = persisted.collapsedPlugins ?? current.collapsedPlugins;
  const restoredArchived = persisted.expandedArchived ?? current.expandedArchived;
  if (
    areSetsEqual(current.collapsedProjectKeys, restoredProjects) &&
    areSetsEqual(current.collapsedWorkspaceGroupKeys, restoredWorkspaceGroups) &&
    areSetsEqual(current.collapsedWorkspaceKeys, restoredWorkspaceKeys) &&
    current.collapsedPinned === restoredPinned &&
    current.collapsedWorkspaces === restoredWorkspaces &&
    current.collapsedPlugins === restoredPlugins &&
    current.expandedArchived === restoredArchived
  ) {
    return current;
  }
  return {
    ...current,
    collapsedProjectKeys: restoredProjects,
    collapsedWorkspaceGroupKeys: restoredWorkspaceGroups,
    collapsedWorkspaceKeys: restoredWorkspaceKeys,
    collapsedPinned: restoredPinned,
    collapsedWorkspaces: restoredWorkspaces,
    collapsedPlugins: restoredPlugins,
    expandedArchived: restoredArchived,
  };
}

function deserializeCollapsedKeys(value: string[]): Set<string> {
  return new Set(value);
}

function areSetsEqual(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) {
    return false;
  }
  for (const key of left) {
    if (!right.has(key)) {
      return false;
    }
  }
  return true;
}
