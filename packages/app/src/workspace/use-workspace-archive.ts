import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useToast } from "@/contexts/toast-context";
import type { ToastApi } from "@/components/toast-host";
import {
  confirmRiskyWorktreeArchive,
  DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
  readWorktreeArchiveRisk,
  type WorktreeArchiveWarningLabels,
} from "@/git/worktree-archive-warning";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { archiveWorkspaceWithUndo, supportsWorkspaceArchiveUndo } from "@/workspace/archive-undo";
import {
  archiveWorkspaceOptimistically,
  runWorkspaceArchiveAttempt,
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
}

export function useWorkspaceArchive(input: ArchiveWorkspaceInput): WorkspaceArchiveController {
  const {
    serverId,
    workspaceId,
    workspaceKind,
    workspaceDirectory,
    name,
    diffStat,
    warningLabels = DEFAULT_WORKTREE_ARCHIVE_WARNING_LABELS,
    onArchiveStarted,
    onSetHiding,
  } = input;
  const { t } = useTranslation();
  const toast = useToast();
  // The archive starts after the host answers and you confirm. By then you may have opened another
  // workspace, so the redirect reads the selection from the latest render.
  const onArchiveStartedRef = useRef(onArchiveStarted);
  onArchiveStartedRef.current = onArchiveStarted;

  const archiveWorkspaceRecord = useCallback(async () => {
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
          toast,
          onArchiveCommitted: () => purgeArchivedWorkspaceState(workspace),
        });
      } else {
        // COMPAT(workspaceArchiveUndo): hosts before v0.15.3 cannot undo; remove after 2027-05-06.
        await archiveWorkspaceOptimistically({
          client,
          workspace,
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
  }, [onSetHiding, serverId, t, toast, workspaceId]);

  // The host removes a worktree it archives, uncommitted work included. Ask it what that would
  // lose: the sidebar row's git status is empty until the row receives it.
  const confirmWorktreeArchive = useCallback(async (): Promise<boolean> => {
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) {
      toast.error(t("sidebar.workspace.toasts.hostDisconnected"));
      return false;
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
      return false;
    }
    return await confirmRiskyWorktreeArchive(
      { workspaceName: name, diffStat, ...risk },
      warningLabels,
    );
  }, [diffStat, name, serverId, t, toast, warningLabels, workspaceDirectory]);

  const archive = useCallback(() => {
    void runWorkspaceArchiveAttempt({
      workspace: { serverId, workspaceId },
      confirm: async () => {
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
          if (!inspection) return false;
          if (inspection.expectedWorkspaceIds.length > 1) {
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
            return false;
          }
        }
        return workspaceKind !== "worktree" || confirmWorktreeArchive();
      },
      archive: archiveWorkspaceRecord,
    });
  }, [
    archiveWorkspaceRecord,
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
  };
}
