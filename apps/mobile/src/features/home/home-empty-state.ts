import * as Workspace from "@t3tools/client-runtime/state/workspace";
import { msg } from "gt-react-native";

import { mSource } from "gt-react-native";
import type { WorkspaceState } from "../../state/workspaceModel";

export type { HomeEmptyState } from "@t3tools/client-runtime/state/workspace";

export function deriveHomeEmptyState(
  catalogState: WorkspaceState,
  projectCount: number,
  resolve = mSource,
) {
  const emptyState = Workspace.deriveHomeEmptyState(catalogState, projectCount, resolve);
  const retryingLabels = emptyState.loading ? retryingAfterFailureLabels(catalogState) : null;
  if (retryingLabels === null) return emptyState;
  return {
    ...emptyState,
    title: projectCount === 0 ? resolve(msg("No projects found")) : resolve(msg("No threads yet")),
    detail: resolve(
      msg`${{ retryingLabels }} did not respond and is still retrying. Its projects and threads appear once it connects.`,
    ),
    loading: false,
    showsAddEnvironment: !catalogState.hasReadyEnvironment,
  };
}

// An environment that already failed can retry forever; once another one loaded, waiting on it
// would leave the empty list on a spinner that never ends.
function retryingAfterFailureLabels(catalogState: WorkspaceState): string | null {
  const retrying = catalogState.connectingEnvironments;
  if (
    catalogState.isLoadingConnections ||
    !catalogState.hasLoadedShellSnapshot ||
    catalogState.hasSyncingConnectedEnvironment ||
    retrying.length === 0 ||
    retrying.some((environment) => environment.connectionError === null)
  ) {
    return null;
  }
  return retrying.map((environment) => environment.environmentLabel).join(", ");
}
