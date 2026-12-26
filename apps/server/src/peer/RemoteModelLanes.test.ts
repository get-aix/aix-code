import {
  NodeId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";

import * as RemoteModelLanes from "./RemoteModelLanes.ts";

describe("RemoteModelLanes", () => {
  it("formats and parses T3-Allowed-Lanes headers", () => {
    const header = RemoteModelLanes.formatAllowedLanesHeader([
      "personal",
      "aix:p",
      "aix:p",
      "aix:work/team",
    ]);
    expect(header).toBe("personal,aix%3Ap,aix%3Awork%2Fteam");
    expect(RemoteModelLanes.parseAllowedLanesHeader(header)).toEqual([
      "personal",
      "aix:p",
      "aix:work/team",
    ]);
  });

  it("rejects malformed or invalid T3-Allowed-Lanes headers", () => {
    expect(RemoteModelLanes.parseAllowedLanesHeader(undefined)).toBeUndefined();
    expect(RemoteModelLanes.parseAllowedLanesHeader("  ")).toBeUndefined();
    expect(RemoteModelLanes.parseAllowedLanesHeader("aix:")).toBeUndefined();
    expect(RemoteModelLanes.parseAllowedLanesHeader("personal,unknown")).toBeUndefined();
    expect(RemoteModelLanes.parseAllowedLanesHeader("%E0%A4%A")).toBeUndefined();
  });

  it.effect("allows a lane already granted on the calling thread without dispatching", () =>
    Effect.gen(function* () {
      let dispatched = 0;
      const result = yield* RemoteModelLanes.authorizeRemoteLaneLaunch({
        callerThread: {
          id: ThreadId.make("thread:parent"),
          allowedLanes: ["personal", "aix:p"],
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
        },
        callerProject: { scope: "personal" },
        targetLane: "aix:p",
        threads: {
          dispatch: () => {
            dispatched += 1;
            return Effect.succeed({ storedEvents: [] } as never);
          },
        } as never,
      });
      expect(result).toEqual({
        allowedLanes: ["personal", "aix:p"],
        extraAllowedLanes: [],
      });
      expect(dispatched).toBe(0);
    }),
  );

  it.effect("rejects an unapproved lane and lists only allowed remote providers", () =>
    Effect.gen(function* () {
      const exit = yield* RemoteModelLanes.authorizeRemoteLaneLaunch({
        callerThread: {
          id: ThreadId.make("thread:parent"),
          allowedLanes: ["personal"],
          modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
        },
        callerProject: { scope: "personal" },
        targetLane: "aix:p",
        remoteProviders: [
          { providerInstanceId: "antigravity", lane: "personal" },
          { providerInstanceId: "claudeAgent", lane: "personal" },
          { providerInstanceId: "aix-codex-p", lane: "aix:p" },
        ],
        threads: {
          getThreadRecords: () => Effect.succeed({ turnItems: [] } as never),
          dispatch: () => Effect.succeed({ storedEvents: [] } as never),
        } as never,
      }).pipe(Effect.exit);

      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const failure = Cause.squash(exit.cause) as { code?: string; message?: string };
        expect(failure.code).toBe("model_lane_not_allowed");
        expect(failure.message).toContain("Lane aix:p is not allowed for this thread.");
        expect(failure.message).toContain("Allowed providers: antigravity, claudeAgent.");
      }
    }),
  );

  it.effect(
    "consumes a single-use allowed_task grant atomically once and rejects a second launch",
    () =>
      Effect.gen(function* () {
        const now = DateTime.makeUnsafe("2026-10-18T00:00:00.000Z");
        const grant: Extract<OrchestrationV2TurnItem, { readonly type: "lane_request" }> = {
          id: TurnItemId.make("turn-item:lane-request:1"),
          threadId: ThreadId.make("thread:parent"),
          type: "lane_request",
          runId: RunId.make("run:parent"),
          nodeId: NodeId.make("node:parent"),
          providerThreadId: ProviderThreadId.make("provider-thread:parent"),
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: "Request aix:p provider access",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          lane: "aix:p",
          providerInstanceId: ProviderInstanceId.make("aix-codex-p"),
          providerLabel: "AIX Codex (p)",
          reason: "Run task on nixstation",
          requestedFor: "task",
          laneStatus: "allowed_task",
        };
        let turnItems: Array<OrchestrationV2TurnItem> = [grant];
        const threads = {
          getThreadRecords: () => Effect.succeed({ turnItems } as never),
          dispatch: (command: { readonly grantConsumedAt?: DateTime.Utc }) => {
            const current = turnItems[0];
            if (
              current?.type === "lane_request" &&
              current.grantConsumedAt === undefined &&
              command.grantConsumedAt !== undefined
            ) {
              const updated = { ...current, grantConsumedAt: command.grantConsumedAt };
              turnItems = [updated];
              return Effect.succeed({
                storedEvents: [{ event: { type: "turn-item.updated", payload: updated } }],
              } as never);
            }
            return Effect.succeed({ storedEvents: [] } as never);
          },
        };

        const first = yield* RemoteModelLanes.authorizeRemoteLaneLaunch({
          callerThread: {
            id: ThreadId.make("thread:parent"),
            allowedLanes: ["personal"],
            modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
          },
          callerProject: { scope: "personal" },
          targetLane: "aix:p",
          threads: threads as never,
        });
        expect(first).toEqual({
          allowedLanes: ["personal", "aix:p"],
          extraAllowedLanes: ["aix:p"],
        });

        const second = yield* RemoteModelLanes.authorizeRemoteLaneLaunch({
          callerThread: {
            id: ThreadId.make("thread:parent"),
            allowedLanes: ["personal"],
            modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent") },
          },
          callerProject: { scope: "personal" },
          targetLane: "aix:p",
          threads: threads as never,
        }).pipe(Effect.exit);
        expect(Exit.isFailure(second)).toBe(true);
      }),
  );
});
