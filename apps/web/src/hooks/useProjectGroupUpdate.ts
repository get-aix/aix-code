import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ProjectIconOverride, ProjectScope } from "@t3tools/contracts/project";
import {
  isAtomCommandInterrupted,
  mapAtomCommandResult,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { type M, useMessages, msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import type { SidebarProjectGroupMember } from "../sidebarProjectGrouping";
import {
  useProjectOrganizationEnvironmentIds,
  useProjectScopeEnvironmentIds,
  useProjects,
} from "../state/entities";
import { readEnvironment } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../state/session";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { setActiveEnvironmentScope } from "../environmentScope";

export type ProjectGroupUpdate = Partial<{
  title: string;
  faviconPath: string | null;
  projectIcon: ProjectIconOverride | null;
  pinned: boolean;
  archived: boolean;
  scope: ProjectScope;
  homeAixProfile: string | null;
}>;

type ProjectGroupMember = Pick<
  SidebarProjectGroupMember,
  "environmentId" | "id" | "environmentLabel"
>;

/**
 * Writes one update to each checkout of a project, one machine at a time, and
 * reports the first failure as a toast. Every machine must be connected first.
 */
export function useProjectGroupUpdate() {
  const m = useMessages();
  const organizableEnvironmentIds = useProjectOrganizationEnvironmentIds();
  const projectScopeEnvironmentIds = useProjectScopeEnvironmentIds();
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });

  const updateProjectGroup = async <TMember extends ProjectGroupMember>(
    members: ReadonlyArray<TMember>,
    input: ProjectGroupUpdate | ((member: TMember) => ProjectGroupUpdate),
    failureTitle: string,
  ): Promise<AtomCommandResult<void, unknown>> => {
    const denied = checkProjectAccess(members, failureTitle, m);
    if (denied) return denied;
    const unavailable = checkProjectConnection(members, failureTitle, m);
    if (unavailable) return unavailable;
    for (const member of members) {
      // Access can be revoked between writes.
      const revoked = checkProjectAccess([member], failureTitle, m);
      if (revoked) return revoked;
      const result = mapAtomCommandResult(
        await updateProject({
          environmentId: member.environmentId,
          input: {
            projectId: member.id,
            ...(typeof input === "function" ? input(member) : input),
          },
        }),
        () => undefined,
      );
      if (result._tag === "Failure") {
        reportProjectFailure(
          members.length > 1
            ? member.environmentLabel == null
              ? m(msg`${{ title: failureTitle }} on the current environment`)
              : m(msg`${{ title: failureTitle }} on ${{ environment: member.environmentLabel }}`)
            : failureTitle,
          result,
          m,
        );
        return result;
      }
    }
    return AsyncResult.success(undefined);
  };

  /** Older servers drop pin and archive, so their projects do not offer them. */
  const canOrganizeProjectGroup = (members: ReadonlyArray<ProjectGroupMember>) =>
    members.every((member) => organizableEnvironmentIds.has(member.environmentId));

  const canSetProjectScope = (members: ReadonlyArray<ProjectGroupMember>) =>
    members.every((member) => projectScopeEnvironmentIds.has(member.environmentId));

  return { updateProjectGroup, canOrganizeProjectGroup, canSetProjectScope };
}

// Only the latest move may be undone; an older Undo would revert a later deliberate move.
let latestMoveToastId: ReturnType<typeof toastManager.add> | undefined;

/** Pin state for a project group, shared by every list that can pin or unpin a project. */
export function useProjectPin() {
  const m = useMessages();
  const { updateProjectGroup, canOrganizeProjectGroup, canSetProjectScope } =
    useProjectGroupUpdate();
  const environments = [...new Set(useProjects().map((project) => project.environmentId))].map(
    (environmentId) => ({ environmentId }),
  );
  const operableEnvironmentIds = useEnvironmentsWithScope(
    environments,
    AuthOrchestrationOperateScope,
  );
  type PinnableGroup = {
    readonly memberProjects: ReadonlyArray<ProjectGroupMember>;
    readonly pinned: boolean;
  };
  type ScopedPinnableGroup = PinnableGroup & { readonly scope?: ProjectScope | undefined };
  const canPinProjectGroup = (group: PinnableGroup) =>
    canOrganizeProjectGroup(group.memberProjects) &&
    group.memberProjects.every((member) => operableEnvironmentIds.has(member.environmentId));
  const canMoveProjectGroupScope = (group: ScopedPinnableGroup) =>
    canSetProjectScope(group.memberProjects) &&
    group.memberProjects.every((member) => operableEnvironmentIds.has(member.environmentId));
  const moveProjectGroupScope = async (group: ScopedPinnableGroup) => {
    if (!canMoveProjectGroupScope(group)) return;
    const sourceScope = group.scope ?? "personal";
    const destinationScope = sourceScope === "work" ? "personal" : "work";
    const destinationLabel = destinationScope === "work" ? m(msg("Work")) : m(msg("Personal"));
    const result = await updateProjectGroup(
      group.memberProjects,
      { scope: destinationScope },
      "Failed to move project",
    );
    if (result._tag !== "Success") return;
    if (latestMoveToastId !== undefined) toastManager.close(latestMoveToastId);
    const toastId = toastManager.add(
      stackedThreadToast({
        type: "success",
        title: m(msg`Moved to ${{ scope: destinationLabel }}`),
        actionProps: {
          children: m(msg`Show ${{ scope: destinationLabel }}`),
          onClick: () => void setActiveEnvironmentScope(destinationScope),
        },
        data: {
          secondaryActionProps: {
            children: m(msg("Undo")),
            onClick: () => {
              toastManager.close(toastId);
              void updateProjectGroup(
                group.memberProjects,
                { scope: sourceScope },
                "Failed to move project",
              );
            },
          },
        },
      }),
    );
    latestMoveToastId = toastId;
  };
  const setProjectGroupPinned = (group: PinnableGroup, pinned: boolean) => {
    void updateProjectGroup(
      group.memberProjects,
      { pinned },
      pinned ? m(msg("Failed to pin project")) : m(msg("Failed to unpin project")),
    );
  };
  return {
    canPinProjectGroup,
    canMoveProjectGroupScope,
    moveProjectGroupScope,
    setProjectGroupPinned,
    toggleProjectGroupPin: (group: PinnableGroup) => setProjectGroupPinned(group, !group.pinned),
  };
}

/** Reports the first member this connection cannot change, and returns that failure. */
export function checkProjectAccess(
  members: ReadonlyArray<ProjectGroupMember>,
  failureTitle: string,
  m: M,
): AtomCommandResult<void, unknown> | null {
  const denied = members.find(
    (member) => !readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope),
  );
  return denied
    ? failWith(
        failureTitle,
        denied.environmentLabel == null
          ? m(msg("This connection cannot change projects in this environment."))
          : m(
              msg`This connection cannot change projects in ${{ environment: denied.environmentLabel }}.`,
            ),
        m,
      )
    : null;
}

/** Reports the first member whose machine is not connected, and returns that failure. */
export function checkProjectConnection(
  members: ReadonlyArray<ProjectGroupMember>,
  failureTitle: string,
  m: M,
): AtomCommandResult<void, unknown> | null {
  const unavailable = members.find((member) => {
    const environment = readEnvironment(member.environmentId);
    return environment?.connection.phase !== "connected" || !environment.serverConfig;
  });
  return unavailable
    ? failWith(
        failureTitle,
        unavailable.environmentLabel == null
          ? m(msg("Connect the selected environment and try again."))
          : m(msg`Connect ${{ environment: unavailable.environmentLabel }} and try again.`),
        m,
      )
    : null;
}

export function reportProjectFailure(
  title: string,
  result: AtomCommandResult<unknown, unknown>,
  m: M,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
    }),
  );
}

function failWith(title: string, message: string, m: M): AtomCommandResult<void, unknown> {
  const result = AsyncResult.failure<void, Error>(Cause.fail(new Error(message)));
  reportProjectFailure(title, result, m);
  return result;
}
