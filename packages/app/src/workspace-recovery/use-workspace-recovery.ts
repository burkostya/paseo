import { useCallback, useMemo } from "react";
import { useMutation } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import {
  recoverWorkspaceSelection,
  resolveWorkspaceRecoveryModel,
  type WorkspaceRecoveryController,
} from "./model";

export type { WorkspaceRecoveryController, WorkspaceRecoveryModel } from "./model";

const MIN_RECOVERY_LOADING_MS = 350;

function waitForAnimationFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

async function waitForRecoveryLoadingPresentation(): Promise<void> {
  // The first callback runs before paint. Waiting for the following frame gives
  // React a paint opportunity before a fast daemon response adds the workspace.
  await waitForAnimationFrame();
  await waitForAnimationFrame();
}

function waitForMinimumRecoveryLoadingTime(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, MIN_RECOVERY_LOADING_MS));
}

export function useWorkspaceRecovery(input: {
  serverId: string;
  workspaceId: string;
  agentId?: string | null;
  enabled: boolean;
}): WorkspaceRecoveryController {
  const client = useHostRuntimeClient(input.serverId);
  const isConnected = useHostRuntimeIsConnected(input.serverId);
  const serverInfo = useSessionStore((store) => store.sessions[input.serverId]?.serverInfo ?? null);
  const supportsRecovery = serverInfo?.features?.workspaceRecovery === true;
  const supportsHierarchy = serverInfo?.features?.workspaceHierarchy === true;

  const inspection = useFetchQuery({
    queryKey: ["workspaceRecovery", input.serverId, input.workspaceId],
    dataShape: "value",
    staleTimeMs: 5_000,
    enabled: Boolean(input.enabled && client && isConnected && supportsRecovery),
    queryFn: async () => {
      if (!client) {
        throw new Error("The host client is unavailable.");
      }
      return client.inspectWorkspaceRecovery(input.workspaceId);
    },
    retry: false,
  });

  const hierarchyInspection = useFetchQuery({
    queryKey: ["workspaceHierarchyRecovery", input.serverId, input.workspaceId],
    dataShape: "value",
    staleTimeMs: 5_000,
    enabled: Boolean(
      input.enabled && client && isConnected && supportsRecovery && supportsHierarchy,
    ),
    queryFn: async () => {
      if (!client) {
        throw new Error("The host client is unavailable.");
      }
      return client.inspectWorkspaceSubtree(input.workspaceId, "restore");
    },
    retry: false,
  });

  const unarchiveMutation = useMutation({
    mutationFn: async () => {
      if (!client || !isConnected) {
        throw new Error("The host disconnected before the workspace could be unarchived.");
      }
      await waitForRecoveryLoadingPresentation();
      await waitForMinimumRecoveryLoadingTime();
      return recoverWorkspaceSelection({
        client,
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        expectedWorkspaceIds:
          supportsHierarchy && hierarchyInspection.data?.error === null
            ? hierarchyInspection.data.expectedWorkspaceIds
            : undefined,
      });
    },
  });

  const state = useMemo(
    () =>
      resolveWorkspaceRecoveryModel({
        enabled: input.enabled,
        connected: isConnected,
        hasClient: client !== null,
        hasServerInfo: serverInfo !== null,
        supportsRecovery,
        supportsHierarchy,
        inspection: {
          pending: inspection.isPending,
          error: inspection.isError ? toErrorMessage(inspection.error) : null,
          data: inspection.data,
        },
        hierarchyInspection: {
          pending: hierarchyInspection.isPending,
          error: hierarchyInspection.isError ? toErrorMessage(hierarchyInspection.error) : null,
          data: hierarchyInspection.data,
        },
        unarchive: {
          pending: unarchiveMutation.isPending,
          error: unarchiveMutation.isError ? toErrorMessage(unarchiveMutation.error) : null,
          data: unarchiveMutation.data,
        },
      }),
    [
      client,
      input.enabled,
      inspection.data,
      inspection.error,
      inspection.isError,
      inspection.isPending,
      isConnected,
      hierarchyInspection.data,
      hierarchyInspection.error,
      hierarchyInspection.isError,
      hierarchyInspection.isPending,
      unarchiveMutation.data,
      unarchiveMutation.error,
      unarchiveMutation.isError,
      unarchiveMutation.isPending,
      serverInfo,
      supportsRecovery,
      supportsHierarchy,
    ],
  );

  const unarchive = useCallback(() => {
    unarchiveMutation.mutate();
  }, [unarchiveMutation]);
  const retryInspection = useCallback(() => {
    void inspection.refetch();
    if (supportsHierarchy) {
      void hierarchyInspection.refetch();
    }
  }, [hierarchyInspection, inspection, supportsHierarchy]);

  return { state, unarchive, retryInspection };
}
