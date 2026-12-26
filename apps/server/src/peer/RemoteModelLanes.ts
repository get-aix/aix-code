import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import {
  allowedLanesForProject,
  isAixLane,
  laneOfInstanceOrId,
  type ModelLane,
  type ModelLaneProject,
  threadAllowedLanes,
} from "@t3tools/shared/modelLanes";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";

import * as ModelLanePolicy from "../orchestration-v2/ModelLanePolicy.ts";
import type * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

const MAX_GRANT_CONSUME_ATTEMPTS = 4;

function isValidModelLane(value: string): value is ModelLane {
  return value === "personal" || (isAixLane(value) && value.length > "aix:".length);
}

export function resolveTargetLane(
  instanceId: string,
  advertisedLane: string | undefined,
): ModelLane {
  return advertisedLane !== undefined && isValidModelLane(advertisedLane)
    ? advertisedLane
    : laneOfInstanceOrId(instanceId);
}

export function formatAllowedLanesHeader(lanes: ReadonlyArray<string>): string | undefined {
  const unique = [...new Set(lanes.filter(isValidModelLane))];
  return unique.length === 0 ? undefined : unique.map((lane) => encodeURIComponent(lane)).join(",");
}

export function parseAllowedLanesHeader(
  header: string | undefined,
): ReadonlyArray<ModelLane> | undefined {
  if (header === undefined) return undefined;
  const trimmed = header.trim();
  if (trimmed.length === 0) return undefined;
  const lanes: Array<ModelLane> = [];
  for (const part of trimmed.split(",")) {
    const raw = part.trim();
    if (raw.length === 0) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return undefined;
    }
    if (!isValidModelLane(decoded)) return undefined;
    if (!lanes.includes(decoded)) lanes.push(decoded);
  }
  return lanes.length === 0 ? undefined : lanes;
}

export function callerAllowedLanes(
  caller: {
    readonly allowedLanes?: ReadonlyArray<string> | undefined;
    readonly modelSelection: { readonly instanceId: string };
  },
  project: ModelLaneProject | undefined,
): ReadonlyArray<ModelLane> {
  return allowedLanesForProject(
    project ?? { scope: "personal" },
    threadAllowedLanes(caller),
  ).filter(isValidModelLane);
}

export const authorizeRemoteLaneLaunch = Effect.fn("RemoteModelLanes.authorizeRemoteLaneLaunch")(
  function* (input: {
    readonly callerThread: {
      readonly id: ThreadId;
      readonly allowedLanes?: ReadonlyArray<string> | undefined;
      readonly modelSelection: { readonly instanceId: string };
    };
    readonly callerProject: ModelLaneProject | undefined;
    readonly targetLane: ModelLane;
    readonly remoteProviders?: ReadonlyArray<{
      readonly providerInstanceId: string;
      readonly lane?: string | undefined;
    }>;
    readonly threads?: ThreadManagement.ThreadManagementService["Service"] | undefined;
    readonly skipTaskGrantConsumption?: boolean | undefined;
  }) {
    const inheritedLanes = callerAllowedLanes(input.callerThread, input.callerProject);
    if (inheritedLanes.includes(input.targetLane)) {
      return {
        allowedLanes: inheritedLanes,
        extraAllowedLanes: [] as ReadonlyArray<ModelLane>,
      };
    }
    if (input.skipTaskGrantConsumption === true) {
      return {
        allowedLanes: [...new Set([...inheritedLanes, input.targetLane])],
        extraAllowedLanes: [input.targetLane] as ReadonlyArray<ModelLane>,
      };
    }

    const deny = () => {
      const allowedProviders = (input.remoteProviders ?? [])
        .filter((provider) =>
          inheritedLanes.includes(
            (provider.lane ?? laneOfInstanceOrId(provider.providerInstanceId)) as ModelLane,
          ),
        )
        .map((provider) => provider.providerInstanceId);
      return new OrchestratorMcpFailure({
        code: "model_lane_not_allowed",
        message: ModelLanePolicy.laneNotAllowedError({
          lane: input.targetLane,
          allowedProviders,
        }).message,
      });
    };

    if (
      input.threads === undefined ||
      typeof input.threads.getThreadRecords !== "function" ||
      typeof input.threads.dispatch !== "function"
    ) {
      return yield* deny();
    }

    for (let attempt = 0; attempt < MAX_GRANT_CONSUME_ATTEMPTS; attempt++) {
      const records = yield* input.threads
        .getThreadRecords(input.callerThread.id, ["turnItems"], {
          turnItemTypes: ["lane_request"],
          messageRoles: [],
        })
        .pipe(
          Effect.tapError(Effect.logWarning),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not read the calling thread's lane grants.",
              }),
          ),
        );
      const grant = ModelLanePolicy.findUnconsumedTaskLaneGrant(
        records.turnItems,
        input.targetLane,
      );
      if (grant === undefined || grant.runId === null || grant.nodeId === null) {
        return yield* deny();
      }
      const now = yield* DateTime.now;
      const consumed = yield* input.threads
        .dispatch({
          type: "lane_request.record",
          commandId: CommandId.make(
            `model-lane-request:${grant.id}:consume-remote:${yield* randomUuidV4}`,
          ),
          threadId: input.callerThread.id,
          runId: grant.runId,
          nodeId: grant.nodeId,
          turnItemId: grant.id,
          lane: grant.lane,
          providerInstanceId: grant.providerInstanceId,
          providerLabel: grant.providerLabel,
          reason: grant.reason,
          requestedFor: grant.requestedFor,
          laneStatus: "allowed_task",
          grantConsumedAt: now,
        })
        .pipe(
          Effect.tapError(Effect.logWarning),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not consume the calling thread's one-time lane grant.",
              }),
          ),
        );
      if (consumed.storedEvents.some(({ event }) => event.type === "turn-item.updated")) {
        return {
          allowedLanes: [...new Set([...inheritedLanes, input.targetLane])],
          extraAllowedLanes: [input.targetLane] as ReadonlyArray<ModelLane>,
        };
      }
    }

    return yield* deny();
  },
);
