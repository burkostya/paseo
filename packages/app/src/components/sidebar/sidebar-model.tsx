import { useTranslation } from "react-i18next";
import React, {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  useSidebarWorkspacesList,
  type SidebarProjectEntry,
  type SidebarWorkspaceEntry,
  type SidebarWorkspacesListResult,
} from "@/hooks/use-sidebar-workspaces-list";
import { useSidebarWorkspaceEntries } from "@/hooks/use-sidebar-workspace-entries";
import { usePinnedSidebarKeys, type PinnedSidebarGroups } from "@/hooks/use-sidebar-pins";
import { useSidebarCollapsedSectionsStore } from "@/stores/sidebar-collapsed-sections-store";
import {
  hasActiveSidebarLabelFilter,
  useSidebarViewStore,
  type SidebarGroupMode,
} from "@/stores/sidebar-view-store";
import { useSidebarOrderStore } from "@/stores/sidebar-order-store";
import type { SidebarShortcutModel } from "@/utils/sidebar-shortcuts";
import {
  buildSidebarShortcutModel,
  buildSidebarStructuralProjection,
  buildSidebarWorkspaceGroups,
} from "./sidebar-projection";
import type { SidebarProjectIconTarget } from "@/utils/sidebar-project-row-model";
import { filterWorkspacesByLabels, type SidebarWorkspaceGroup } from "./sidebar-labels";
import { filterWorkspacesByProjects, resolveActiveProjectFilters } from "./sidebar-project-filter";
import {
  hasAuthoritativeWorkspaceLabelCatalog,
  useWorkspaceLabelProjection,
} from "@/workspace-labels";

const EMPTY_WORKSPACE_ENTRIES: ReadonlyMap<string, SidebarWorkspaceEntry> = new Map();
const useIsomorphicLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

export interface SidebarEntriesStore {
  getSnapshot: () => ReadonlyMap<string, SidebarWorkspaceEntry>;
  getEntry: (workspaceKey: string) => SidebarWorkspaceEntry | undefined;
  subscribeKeys: (keys: readonly string[], listener: () => void) => () => void;
  subscribeAll: (listener: () => void) => () => void;
}

class SidebarEntriesStoreController implements SidebarEntriesStore {
  private snapshot: ReadonlyMap<string, SidebarWorkspaceEntry>;
  private readonly allListeners = new Set<() => void>();
  private readonly keyListeners = new Map<string, Set<() => void>>();

  constructor(initialSnapshot: ReadonlyMap<string, SidebarWorkspaceEntry>) {
    this.snapshot = initialSnapshot;
  }

  getSnapshot = () => this.snapshot;

  getEntry = (workspaceKey: string) => this.snapshot.get(workspaceKey);

  subscribeAll = (listener: () => void) => {
    this.allListeners.add(listener);
    return () => {
      this.allListeners.delete(listener);
    };
  };

  subscribeKeys = (keys: readonly string[], listener: () => void) => {
    for (const key of keys) {
      let listeners = this.keyListeners.get(key);
      if (!listeners) {
        listeners = new Set();
        this.keyListeners.set(key, listeners);
      }
      listeners.add(listener);
    }
    return () => {
      for (const key of keys) {
        const listeners = this.keyListeners.get(key);
        if (!listeners) continue;
        listeners.delete(listener);
        if (listeners.size === 0) {
          this.keyListeners.delete(key);
        }
      }
    };
  };

  publish(nextSnapshot: ReadonlyMap<string, SidebarWorkspaceEntry>): void {
    const prevSnapshot = this.snapshot;
    if (prevSnapshot === nextSnapshot) return;
    this.snapshot = nextSnapshot;

    for (const listener of this.allListeners) {
      listener();
    }

    if (this.keyListeners.size === 0) return;
    const notified = new Set<() => void>();
    for (const [key, listeners] of this.keyListeners) {
      if (prevSnapshot.get(key) === nextSnapshot.get(key)) continue;
      for (const listener of listeners) {
        if (!notified.has(listener)) {
          notified.add(listener);
          listener();
        }
      }
    }
  }
}

function areStringSetsEqual(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  if (left.size !== right.size) return false;
  for (const key of left) {
    if (!right.has(key)) return false;
  }
  return true;
}

/**
 * COMPAT(workspaceHierarchyPlacement): structural fields the hierarchy seam reads from the
 * hydrated descriptor map (parent links, project identity, display name). Everything else on a
 * row — status, heartbeats, diff stats — may churn session-to-session without crossing the
 * memo boundary that keeps the sidebar model stable across status updates.
 */
function haveSameHierarchyStructure(
  previous: ReadonlyMap<string, SidebarWorkspaceEntry>,
  next: ReadonlyMap<string, SidebarWorkspaceEntry>,
): boolean {
  if (previous.size !== next.size) return false;
  for (const [key, entry] of next) {
    const previousEntry = previous.get(key);
    if (previousEntry === entry) continue;
    if (
      !previousEntry ||
      previousEntry.serverId !== entry.serverId ||
      previousEntry.workspaceId !== entry.workspaceId ||
      previousEntry.projectId !== entry.projectId ||
      previousEntry.projectViewKey !== entry.projectViewKey ||
      previousEntry.parentWorkspaceId !== entry.parentWorkspaceId ||
      previousEntry.name !== entry.name
    ) {
      return false;
    }
  }
  return true;
}

export interface SidebarDisplayModel {
  /**
   * Every project the sidebar could show, before any filter narrows it.
   *
   * `projects` is the FILTERED list. A surface that offers a filter picker must read this one, or
   * narrowing the filter deletes the rows that would undo it.
   */
  allProjects: SidebarProjectEntry[];
  /** The project filter as it is actually being applied — see `resolveActiveProjectFilters`. */
  resolvedProjectFilters: readonly string[];
  workspaceSortSupported: boolean;
}

export interface SidebarListModel extends SidebarWorkspacesListResult {
  entriesStore: SidebarEntriesStore;
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  /** Workspace descriptors before sidebar filters, for hierarchy pickers and lifecycle scope. */
  allWorkspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  allProjects: SidebarProjectEntry[];
  resolvedProjectFilters: readonly string[];
  hasProjectsBeforeFilter: boolean;
  groupMode: SidebarGroupMode;
  workspaceGroups: SidebarWorkspaceGroup[];
  projectIconTargets: SidebarProjectIconTarget[];
  pinnedGroups: PinnedSidebarGroups;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceKeys: ReadonlySet<string>;
  toggleProjectCollapsed: (projectViewKey: string) => void;
  shortcutModel: SidebarShortcutModel;
}

interface SidebarModel {
  shortcutModel: SidebarShortcutModel;
}

const SidebarModelContext = createContext<SidebarModel | null>(null);
const SidebarDisplayModelContext = createContext<SidebarDisplayModel | null>(null);
const SidebarListModelContext = createContext<SidebarListModel | null>(null);

export function SidebarModelProvider({
  active,
  keyboardNavigationActive = false,
  children,
}: {
  active?: boolean;
  keyboardNavigationActive?: boolean;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const modelActive = active !== false || keyboardNavigationActive;
  const list = useSidebarWorkspacesList({ enabled: modelActive });
  const showBackground = useSidebarViewStore((state) => state.showBackground);
  const groupMode = useSidebarViewStore((state) => state.groupMode);
  const workspaceSort = useSidebarViewStore((state) => state.workspaceSort);
  const labelFilter = useSidebarViewStore((state) => state.labelFilter);
  const projectFilters = useSidebarViewStore((state) => state.projectFilters);
  const reconcileLabelFilter = useSidebarViewStore((state) => state.reconcileLabelFilter);
  const { hosts: labelHosts } = useWorkspaceLabelProjection();
  const collapsedProjectKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedProjectKeys,
  );
  const collapsedWorkspaceGroupKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedWorkspaceGroupKeys,
  );
  const collapsedWorkspaceKeys = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedWorkspaceKeys,
  );
  const pinnedCollapsed = useSidebarCollapsedSectionsStore((state) => state.collapsedPinned);
  const workspacesCollapsed = useSidebarCollapsedSectionsStore(
    (state) => state.collapsedWorkspaces,
  );
  const pinnedWorkspaceOrder = useSidebarOrderStore((state) => state.pinnedWorkspaceOrder);
  const toggleProjectCollapsed = useSidebarCollapsedSectionsStore(
    (state) => state.toggleProjectCollapsed,
  );
  const availableLabelNames = useMemo(
    () => labelHosts.flatMap((host) => host.labels.map((label) => label.name)),
    [labelHosts],
  );
  const hasAuthoritativeLabelCatalog = hasAuthoritativeWorkspaceLabelCatalog(labelHosts);
  useEffect(() => {
    if (!hasAuthoritativeLabelCatalog) return;
    reconcileLabelFilter(availableLabelNames);
  }, [availableLabelNames, hasAuthoritativeLabelCatalog, reconcileLabelFilter]);
  const hasActiveLabelFilter = hasActiveSidebarLabelFilter(labelFilter);
  // Project mode now needs hydrated workspace descriptors too: the structural project list only
  // carries identity, while parent links are stored on each descriptor. Keep the subscription
  // disabled when this retained provider is explicitly inactive.
  const shouldHydrateWorkspaceEntries =
    modelActive || groupMode !== "project" || hasActiveLabelFilter;
  const workspaceEntriesByKey = useSidebarWorkspaceEntries(
    list.workspacePlacements,
    shouldHydrateWorkspaceEntries,
  );
  // COMPAT(workspaceHierarchyPlacement): the hierarchy seam below reads structural fields from
  // the hydrated map. Status-only churn must not cross this memo boundary — the upstream
  // contract in sidebar-model.test.tsx keeps the sidebar model stable across session status
  // updates — so retain the previous map while those fields are unchanged.
  const previousHierarchyEntriesRef = useRef(workspaceEntriesByKey);
  const hierarchyEntriesByKey = useMemo(() => {
    const previous = previousHierarchyEntriesRef.current;
    if (
      previous !== workspaceEntriesByKey &&
      haveSameHierarchyStructure(previous, workspaceEntriesByKey)
    ) {
      return previous;
    }
    previousHierarchyEntriesRef.current = workspaceEntriesByKey;
    return workspaceEntriesByKey;
  }, [workspaceEntriesByKey]);
  const projectsWithHierarchy = useMemo(
    () =>
      list.projects.map((project) => ({
        ...project,
        workspaces: project.workspaces.map((workspace) => ({
          ...workspace,
          projectId:
            hierarchyEntriesByKey.get(workspace.workspaceKey)?.projectId ?? workspace.projectId,
          parentWorkspaceId:
            hierarchyEntriesByKey.get(workspace.workspaceKey)?.parentWorkspaceId ?? null,
        })),
      })),
    [list.projects, hierarchyEntriesByKey],
  );
  const resolvedProjectFilters = useMemo(
    () =>
      resolveActiveProjectFilters(
        projectFilters,
        new Set(projectsWithHierarchy.map((project) => project.viewKey)),
      ),
    [projectFilters, projectsWithHierarchy],
  );
  const hasActiveProjectFilter = resolvedProjectFilters.length > 0;
  const filteredWorkspaceEntriesByKey = useMemo(() => {
    const byProject = filterWorkspacesByProjects({
      workspaces: [...workspaceEntriesByKey.values()],
      projectFilters: resolvedProjectFilters,
    });
    const filtered = filterWorkspacesByLabels({
      workspaces: byProject.filter((workspace) => showBackground || !workspace.background),
      ...labelFilter,
    });
    return new Map(filtered.map((workspace) => [workspace.workspaceKey, workspace]));
  }, [showBackground, labelFilter, resolvedProjectFilters, workspaceEntriesByKey]);
  const visibleWorkspaceKeysRef = useRef<Set<string>>(new Set());
  const visibleWorkspaceKeys = useMemo(() => {
    const next = new Set(filteredWorkspaceEntriesByKey.keys());
    if (areStringSetsEqual(visibleWorkspaceKeysRef.current, next)) {
      return visibleWorkspaceKeysRef.current;
    }
    visibleWorkspaceKeysRef.current = next;
    return next;
  }, [filteredWorkspaceEntriesByKey]);
  // The two filters prune differently on purpose. The project filter is a membership test on the
  // project itself, so a project you filtered TO survives even with no workspaces — it still owns
  // a header row you can create your first workspace under. The label filter can only ask about
  // workspaces, so a project it empties has nothing left to show.
  const filteredProjects = useMemo(() => {
    let projects = projectsWithHierarchy;
    if (hasActiveProjectFilter) {
      const included = new Set(resolvedProjectFilters);
      projects = projects.filter((project) => included.has(project.viewKey));
    }
    if (hasActiveLabelFilter || !showBackground) {
      projects = projects.flatMap((project) => {
        const workspaces = project.workspaces.filter((workspace) =>
          visibleWorkspaceKeys.has(workspace.workspaceKey),
        );
        return workspaces.length > 0 || (!hasActiveLabelFilter && project.workspaces.length === 0)
          ? [workspaces.length === project.workspaces.length ? project : { ...project, workspaces }]
          : [];
      });
    }
    return projects;
  }, [
    showBackground,
    hasActiveLabelFilter,
    hasActiveProjectFilter,
    resolvedProjectFilters,
    projectsWithHierarchy,
    visibleWorkspaceKeys,
  ]);
  const pinnedKeys = usePinnedSidebarKeys(filteredProjects, { enabled: modelActive });
  const structuralProjection = useMemo(
    () =>
      buildSidebarStructuralProjection({
        projects: filteredProjects,
        pinnedKeys,
        pinnedWorkspaceOrder,
      }),
    [filteredProjects, pinnedKeys, pinnedWorkspaceOrder],
  );
  // Project mode renders rows from structural placements and reads entries per block/row, so
  // status updates must not rebuild workspaceGroups or shortcutModel in project mode.
  const dynamicEntriesByKey =
    groupMode === "project" ? EMPTY_WORKSPACE_ENTRIES : filteredWorkspaceEntriesByKey;
  const workspaceGroups = useMemo(
    () =>
      buildSidebarWorkspaceGroups({
        groupMode,
        pinnedKeys,
        workspaceEntriesByKey: dynamicEntriesByKey,
        projectNamesByViewKey: list.projectNamesByViewKey,
        workspaceSort,
        workspaceSortSupported: list.workspaceSortSupported,
        t,
      }),
    [
      dynamicEntriesByKey,
      groupMode,
      list.projectNamesByViewKey,
      list.workspaceSortSupported,
      pinnedKeys,
      t,
      workspaceSort,
    ],
  );
  const shortcutModel = useMemo(
    () =>
      buildSidebarShortcutModel({
        groupMode,
        pinnedGroups: structuralProjection.pinnedGroups,
        workspaceGroups,
        pinnedCollapsed,
        workspacesCollapsed,
        collapsedProjectKeys,
        collapsedWorkspaceGroupKeys,
        // COMPAT(workspaceHierarchyPlacement): hierarchy traversal reads the unfiltered
        // descriptor map through the structure-stable projection; collapsed workspace keys
        // fold tree rows.
        workspaceEntriesByKey: hierarchyEntriesByKey,
        allWorkspaceEntriesByKey: hierarchyEntriesByKey,
        collapsedWorkspaceKeys,
      }),
    [
      collapsedProjectKeys,
      collapsedWorkspaceGroupKeys,
      collapsedWorkspaceKeys,
      groupMode,
      pinnedCollapsed,
      hierarchyEntriesByKey,
      structuralProjection.pinnedGroups,
      workspaceGroups,
      workspacesCollapsed,
    ],
  );
  const entriesStoreRef = useRef<SidebarEntriesStoreController | null>(null);
  if (!entriesStoreRef.current) {
    entriesStoreRef.current = new SidebarEntriesStoreController(filteredWorkspaceEntriesByKey);
  }
  const entriesStore = entriesStoreRef.current;
  useIsomorphicLayoutEffect(() => {
    entriesStore.publish(filteredWorkspaceEntriesByKey);
  }, [entriesStore, filteredWorkspaceEntriesByKey]);

  const displayValue = useMemo<SidebarDisplayModel>(
    () => ({
      allProjects: list.projects,
      resolvedProjectFilters,
      workspaceSortSupported: list.workspaceSortSupported,
    }),
    [list.projects, list.workspaceSortSupported, resolvedProjectFilters],
  );
  const listValue = useMemo<SidebarListModel>(
    () => ({
      ...list,
      entriesStore,
      workspaceEntriesByKey: dynamicEntriesByKey,
      projects: filteredProjects,
      allProjects: projectsWithHierarchy,
      resolvedProjectFilters,
      hasProjectsBeforeFilter: projectsWithHierarchy.length > 0,
      allWorkspaceEntriesByKey: hierarchyEntriesByKey,
      groupMode,
      workspaceGroups,
      projectIconTargets: structuralProjection.projectIconTargets,
      pinnedGroups: structuralProjection.pinnedGroups,
      collapsedProjectKeys,
      collapsedWorkspaceKeys,
      toggleProjectCollapsed,
      shortcutModel,
    }),
    [
      collapsedProjectKeys,
      collapsedWorkspaceKeys,
      dynamicEntriesByKey,
      entriesStore,
      filteredProjects,
      groupMode,
      list,
      projectsWithHierarchy,
      resolvedProjectFilters,
      shortcutModel,
      structuralProjection,
      hierarchyEntriesByKey,
      toggleProjectCollapsed,
      workspaceGroups,
    ],
  );
  const value = useMemo<SidebarModel>(
    () => ({
      shortcutModel,
    }),
    [shortcutModel],
  );

  return (
    <SidebarModelContext.Provider value={value}>
      <SidebarDisplayModelContext.Provider value={displayValue}>
        <SidebarListModelContext.Provider value={listValue}>
          {children}
        </SidebarListModelContext.Provider>
      </SidebarDisplayModelContext.Provider>
    </SidebarModelContext.Provider>
  );
}

export function useSidebarModel(): SidebarModel {
  const model = useContext(SidebarModelContext);
  if (!model) throw new Error("SidebarModelProvider is required");
  return model;
}

export function useSidebarDisplayModel(): SidebarDisplayModel {
  const model = useContext(SidebarDisplayModelContext);
  if (!model) throw new Error("SidebarModelProvider is required");
  return model;
}

export function useSidebarListModel(): SidebarListModel {
  const model = useContext(SidebarListModelContext);
  if (!model) throw new Error("SidebarModelProvider is required");
  return model;
}

export function useSidebarEntriesMap(
  entriesStore: SidebarEntriesStore,
): ReadonlyMap<string, SidebarWorkspaceEntry> {
  return useSyncExternalStore(
    entriesStore.subscribeAll,
    entriesStore.getSnapshot,
    entriesStore.getSnapshot,
  );
}
