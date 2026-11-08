import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import type { ToastApi } from "@/components/toast-host";
import {
  confirmRiskyWorktreeArchive,
  createWorktreeArchiveWarningLabels,
  readWorktreeArchiveRisk,
  type WorktreeArchiveWarningLabels,
} from "@/git/worktree-archive-warning";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { getCurrentWorkspaceArchiveImpact } from "@/workspace/archive-impact";
import { archiveWorkspaceWithUndo, supportsWorkspaceArchiveUndo } from "@/workspace/archive-undo";
import {
  archiveWorkspaceOptimistically,
  isWorkspaceArchiveAttemptPending,
  isWorkspaceArchiveIndicatorVisible,
  runWorkspaceArchiveAttempt,
  subscribeWorkspaceArchiveAttempts,
  type WorkspaceArchiveConfirmContext,
  type WorkspaceArchiveTarget,
  archiveWorkspaceSubtreeOptimistically,
  type WorkspaceArchiveHierarchyClient,
} from "@/workspace/workspace-archive";

import { confirmDialog } from "@/utils/confirm-dialog";

function purgeArchivedWorkspaceState(input: { serverId: string; workspaceId: string }): void {
  const workspaceKey = buildWorkspaceTabPersistenceKey(input);
  if (workspaceKey) {
    useWorkspaceLayoutStore.getState().purgeWorkspace(workspaceKey);
  }
}

interface WorkspaceArchiveOperationFeedback {
  t: TFunction;
  toast: ToastApi;
  warningLabels: WorktreeArchiveWarningLabels;
  rootRisk: {
    isDirty?: boolean | null;
    aheadOfOrigin?: number | null;
    diffStat?: { additions: number; deletions: number } | null;
  };
  onArchiveStarted: () => void;
  onSetHiding?: (hiding: boolean) => void;
}

type WorkspaceHierarchyInspection = Awaited<
  ReturnType<WorkspaceArchiveHierarchyClient["inspectWorkspaceSubtree"]>
>;

async function inspectWorkspaceHierarchyForArchive(input: {
  client: WorkspaceArchiveHierarchyClient;
  workspaceId: string;
  feedback: Pick<WorkspaceArchiveOperationFeedback, "t" | "toast">;
}): Promise<WorkspaceHierarchyInspection | null> {
  try {
    const inspection = await input.client.inspectWorkspaceSubtree(input.workspaceId, "archive");
    if (inspection.error) {
      input.feedback.toast.error(inspection.error);
      return null;
    }
    return inspection;
  } catch (error) {
    input.feedback.toast.error(
      error instanceof Error
        ? error.message
        : input.feedback.t("sidebar.workspace.toasts.archiveFailed"),
    );
    return null;
  }
}

async function confirmWorkspaceHierarchyArchive(input: {
  inspection: WorkspaceHierarchyInspection;
  workspaceId: string;
  workspaceName: string;
  feedback: Pick<WorkspaceArchiveOperationFeedback, "t" | "warningLabels" | "rootRisk">;
}): Promise<boolean> {
  const descendantCount = Math.max(input.inspection.entries.length - 1, 0);
  if (descendantCount > 0) {
    const confirmed = await confirmDialog({
      title: input.feedback.t("sidebar.workspace.confirmations.archiveSubtreeTitle"),
      message: input.feedback.t("sidebar.workspace.confirmations.archiveSubtreeMessage", {
        workspaceName: input.workspaceName,
        descendantCount,
      }),
      confirmLabel: input.feedback.t("sidebar.workspace.confirmations.archiveSubtreeConfirm"),
      cancelLabel: input.feedback.t("sidebar.workspace.confirmations.cancel"),
      destructive: true,
    });
    if (!confirmed) return false;
  }

  const changingWorkspaceIds = new Set(input.inspection.changingWorkspaceIds);
  for (const entry of input.inspection.entries) {
    if (!changingWorkspaceIds.has(entry.workspaceId) || entry.workspaceKind !== "worktree") {
      continue;
    }
    const rootFallback =
      entry.workspaceId === input.workspaceId ? input.feedback.rootRisk : undefined;
    const confirmed = await confirmRiskyWorktreeArchive(
      {
        workspaceName:
          entry.workspaceName ??
          (entry.workspaceId === input.workspaceId ? input.workspaceName : entry.workspaceId),
        isDirty: entry.archiveHasUncommittedChanges ?? rootFallback?.isDirty,
        aheadOfOrigin: entry.archiveUnpushedCommitCount ?? rootFallback?.aheadOfOrigin,
        diffStat: entry.diffStat ?? rootFallback?.diffStat,
      },
      input.feedback.warningLabels,
    );
    if (!confirmed) return false;
  }
  return true;
}

async function executeWorkspaceHierarchyArchive(input: {
  client: WorkspaceArchiveHierarchyClient;
  serverId: string;
  workspaceId: string;
  expectedWorkspaceIds: readonly string[];
  feedback: Pick<
    WorkspaceArchiveOperationFeedback,
    "t" | "toast" | "onArchiveStarted" | "onSetHiding"
  >;
}): Promise<void> {
  input.feedback.onSetHiding?.(true);
  try {
    input.feedback.onArchiveStarted();
    const result = await archiveWorkspaceSubtreeOptimistically({
      client: input.client,
      workspace: { serverId: input.serverId, workspaceId: input.workspaceId },
      expectedWorkspaceIds: input.expectedWorkspaceIds,
    });
    for (const warning of result.warnings)
      input.feedback.toast.show(warning, { variant: "warning", durationMs: null });
    if (!result.accepted) {
      input.feedback.toast.error(
        result.error ?? input.feedback.t("sidebar.workspace.toasts.archiveFailed"),
      );
      return;
    }
    for (const archivedWorkspaceId of input.expectedWorkspaceIds) {
      if (!result.failedWorkspaceIds.includes(archivedWorkspaceId)) {
        purgeArchivedWorkspaceState({ serverId: input.serverId, workspaceId: archivedWorkspaceId });
      }
    }
    if (result.failedWorkspaceIds.length > 0) {
      input.feedback.toast.error(
        input.feedback.t("sidebar.workspace.toasts.archivePartial", {
          failedCount: result.failedWorkspaceIds.length,
        }),
      );
    }
  } catch (error) {
    input.feedback.toast.error(
      error instanceof Error
        ? error.message
        : input.feedback.t("sidebar.workspace.toasts.archiveFailed"),
    );
  } finally {
    input.feedback.onSetHiding?.(false);
  }
}

export interface ArchiveWorkspaceInput {
  serverId: string;
  workspaceId: string;
  workspaceKind: WorkspaceDescriptor["workspaceKind"];
  workspaceDirectory: string;
  name: string;
  /** Labels the warning's line counts. Whether to warn comes from the host's git state. */
  diffStat?: { additions: number; deletions: number } | null;
  warningLabels?: WorktreeArchiveWarningLabels;
  /** Runs once the archive starts, with the workspace being archived. */
  onArchiveStarted: (workspace: WorkspaceArchiveTarget) => void;
  onSetHiding?: (hiding: boolean) => void;
}

export interface WorkspaceArchiveController {
  archive: () => void;
  /** True from the press until the archive starts or you cancel it, wherever it was pressed. */
  isConfirming: boolean;
  /** True only after a brief delay while waiting on the host's pre-archive check. */
  isShowingArchiveIndicator: boolean;
}

export function useWorkspaceArchive(input: ArchiveWorkspaceInput): WorkspaceArchiveController {
  const {
    serverId,
    workspaceId,
    workspaceKind,
    workspaceDirectory,
    name,
    diffStat,
    warningLabels: customWarningLabels,
    onArchiveStarted,
    onSetHiding,
  } = input;
  const { t } = useTranslation();
  const toast = useToast();
  const warningLabels = useMemo(
    () => customWarningLabels ?? createWorktreeArchiveWarningLabels(t),
    [customWarningLabels, t],
  );
  // The archive starts after the host answers and you confirm. By then you may have opened another
  // workspace, so the redirect reads the selection from the latest render.
  const onArchiveStartedRef = useRef(onArchiveStarted);
  onArchiveStartedRef.current = onArchiveStarted;

  const archiveWorkspaceRecord = useCallback(
    async (options?: { force: boolean }) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return;
      }
      const workspace = { serverId, workspaceId };
      onSetHiding?.(true);
      try {
        onArchiveStartedRef.current(workspace);
        if (supportsWorkspaceArchiveUndo(serverId)) {
          await archiveWorkspaceWithUndo({
            client,
            workspace,
            force: options?.force,
            toast,
            onArchiveCommitted: () => purgeArchivedWorkspaceState(workspace),
          });
        } else {
          // COMPAT(workspaceArchiveUndo): hosts before v0.15.3 cannot undo; remove after 2027-05-06.
          await archiveWorkspaceOptimistically({
            client,
            workspace,
            force: options?.force,
            onWarning: (warning) => toast.show(warning, { variant: "warning", durationMs: null }),
          });
          purgeArchivedWorkspaceState(workspace);
        }
      } catch (error) {
        toast.error(
          error instanceof Error ? error.message : t("sidebar.workspace.toasts.archiveFailed"),
        );
      } finally {
        onSetHiding?.(false);
      }
    },
    [onSetHiding, serverId, t, toast, workspaceId],
  );

  // Ask the host what the archive would lose (combined with any running agents).
  const confirmWorktreeArchive = useCallback(
    async (context: WorkspaceArchiveConfirmContext): Promise<{ force: boolean } | null> => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
        return null;
      }
      const risk = await readWorktreeArchiveRisk(client, workspaceDirectory).catch(
        (error: unknown) => {
          toast.error(
            error instanceof Error ? error.message : t("sidebar.workspace.toasts.archiveFailed"),
          );
          return null;
        },
      );
      if (!risk) {
        return null;
      }
      const { runningAgentCount } = getCurrentWorkspaceArchiveImpact({ serverId, workspaceId });
      const confirmed = await confirmRiskyWorktreeArchive(
        {
          workspaceName: name,
          diffStat,
          ...risk,
          ...(runningAgentCount > 0 ? { runningAgentCount } : {}),
        },
        warningLabels,
        { onPromptOpen: context.onAwaitingConfirmation },
      );
      return confirmed ? { force: risk.isDirty === true } : null;
    },
    [diffStat, name, serverId, t, toast, warningLabels, workspaceDirectory, workspaceId],
  );

  const confirmRunningAgentsArchive = useCallback(
    async (context: WorkspaceArchiveConfirmContext): Promise<{ force: boolean } | null> => {
      const { runningAgentCount } = getCurrentWorkspaceArchiveImpact({ serverId, workspaceId });
      if (runningAgentCount === 0) {
        return { force: false };
      }
      const confirmed = await confirmRiskyWorktreeArchive(
        {
          workspaceName: name,
          runningAgentCount,
        },
        warningLabels,
        { onPromptOpen: context.onAwaitingConfirmation },
      );
      return confirmed ? { force: false } : null;
    },
    [name, serverId, warningLabels, workspaceId],
  );

  const readIsConfirming = useCallback(
    () => isWorkspaceArchiveAttemptPending({ serverId, workspaceId }),
    [serverId, workspaceId],
  );
  const isConfirming = useSyncExternalStore(
    subscribeWorkspaceArchiveAttempts,
    readIsConfirming,
    readIsConfirming,
  );
  const readIsShowingArchiveIndicator = useCallback(
    () => isWorkspaceArchiveIndicatorVisible({ serverId, workspaceId }),
    [serverId, workspaceId],
  );
  const isShowingArchiveIndicator = useSyncExternalStore(
    subscribeWorkspaceArchiveAttempts,
    readIsShowingArchiveIndicator,
    readIsShowingArchiveIndicator,
  );

  const archive = useCallback(() => {
    let confirm:
      | ((context: WorkspaceArchiveConfirmContext) => Promise<{ force: boolean } | null>)
      | undefined;
    if (workspaceKind === "worktree") {
      confirm = confirmWorktreeArchive;
    } else if (getCurrentWorkspaceArchiveImpact({ serverId, workspaceId }).runningAgentCount > 0) {
      confirm = confirmRunningAgentsArchive;
    }
    void runWorkspaceArchiveAttempt({
      workspace: { serverId, workspaceId },
      confirm: async (context) => {
        const client = getHostRuntimeStore().getClient(serverId);
        const features = useSessionStore.getState().sessions[serverId]?.serverInfo?.features;
        if (client && features?.workspaceHierarchy) {
          const feedback = {
            t,
            toast,
            warningLabels,
            rootRisk: { diffStat },
            onArchiveStarted: () => onArchiveStartedRef.current({ serverId, workspaceId }),
            onSetHiding,
          };
          const inspection = await inspectWorkspaceHierarchyForArchive({
            client,
            workspaceId,
            feedback,
          });
          if (!inspection) return null;
          if (inspection.expectedWorkspaceIds.length > 1) {
            context.onAwaitingConfirmation();
            if (
              await confirmWorkspaceHierarchyArchive({
                inspection,
                workspaceId,
                workspaceName: name,
                feedback,
              })
            ) {
              await executeWorkspaceHierarchyArchive({
                client,
                serverId,
                workspaceId,
                expectedWorkspaceIds: inspection.expectedWorkspaceIds,
                feedback,
              });
            }
            return null;
          }
        }
        if (confirm) return confirm(context);
        return { force: false };
      },
      archive: archiveWorkspaceRecord,
    });
  }, [
    archiveWorkspaceRecord,
    confirmRunningAgentsArchive,
    confirmWorktreeArchive,
    diffStat,
    name,
    onSetHiding,
    serverId,
    t,
    toast,
    warningLabels,
    workspaceId,
    workspaceKind,
  ]);

  return {
    archive,
    isConfirming,
    isShowingArchiveIndicator,
  };
}
