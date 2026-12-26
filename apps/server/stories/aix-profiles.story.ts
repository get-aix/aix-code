import { assert, describe, it } from "@effect/vitest";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import { CodexAixLaunchError } from "../src/provider/CodexAixLaunch.ts";
import { StepFailed } from "../testkit/story/Report.ts";
import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import { type CommandBuilder, projectionOf } from "../testkit/story/ThreadCommands.ts";

const KEEP = "Keep this constraint: retain the existing API";

const workCodex: ModelSelection = {
  instanceId: ProviderInstanceId.make("aix-codex-work"),
  model: "gpt-6-codex",
};
const personalCodex: ModelSelection = {
  instanceId: ProviderInstanceId.make("aix-codex-personal"),
  model: "gpt-6-codex",
};
const workClaude: ModelSelection = {
  instanceId: ProviderInstanceId.make("aix-claude-work"),
  model: "claude-sonnet",
};
const personalClaude: ModelSelection = {
  instanceId: ProviderInstanceId.make("aix-claude-personal"),
  model: "claude-sonnet",
};
const personalOpenCode: ModelSelection = {
  instanceId: ProviderInstanceId.make("aix-opencode-personal"),
  model: "openai/gpt-5.4-mini",
};

/** Resumes the latest failed run. `Thread.continue` only resumes interrupted runs. */
const resumeFailedRun = (threadId: ThreadId, modelSelection?: ModelSelection): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: "resume failed run",
  threadId,
  build: Effect.fn("Story.aix.resumeFailedRun")(function* (ctx, tid) {
    const projection = yield* projectionOf(ctx.orchestrator, tid);
    const source = projection.runs.findLast((run) => run.status === "failed");
    if (source === undefined) {
      return yield* new StepFailed({ message: `${tid} has no failed run to resume` });
    }
    return {
      type: "message.dispatch" as const,
      commandId: ctx.nextCommandId("resume"),
      threadId: tid,
      messageId: ctx.nextMessageId("resume"),
      text: "Continue where you left off.",
      attachments: [],
      manualContinuationOfRunId: source.id,
      ...(modelSelection === undefined ? {} : { modelSelection }),
      dispatchMode: { type: "start_immediately" as const },
      createdBy: "user" as const,
      creationSource: "web" as const,
    };
  }),
});

describe("Spec: AIX profiles", () => {
  const switching = Story.make({
    name: "aix-profile-switching",
    defaultModel: workCodex,
    providers: {
      "aix-codex-work": { driver: "codex" },
      "aix-codex-personal": { driver: "codex" },
      "aix-claude-work": { driver: "claudeAgent" },
      "aix-claude-personal": { driver: "claudeAgent" },
      "aix-opencode-personal": { driver: "opencode" },
    },
  });
  const {
    "aix-codex-work": codexWork,
    "aix-codex-personal": codexPersonal,
    "aix-claude-work": claudeWork,
    "aix-claude-personal": claudePersonal,
    "aix-opencode-personal": openCodePersonal,
  } = switching.providers;

  const switchCases = [
    {
      id: "codex-profile-to-profile",
      source: workCodex,
      sourceOps: codexWork,
      target: personalCodex,
      targetOps: codexPersonal,
      select: Thread.setModel,
      failure: null,
    },
    {
      id: "codex-to-claude",
      source: workCodex,
      sourceOps: codexWork,
      target: personalClaude,
      targetOps: claudePersonal,
      select: Thread.setModel,
      failure: null,
    },
    {
      id: "claude-to-opencode",
      source: workClaude,
      sourceOps: claudeWork,
      target: personalOpenCode,
      targetOps: openCodePersonal,
      select: Thread.switchProvider,
      failure: null,
    },
    {
      // Codex accepts turn/start for an unknown model, then fails the turn with its own error.
      id: "codex-unavailable-model",
      source: workCodex,
      sourceOps: codexWork,
      target: { ...personalCodex, model: "removed-model" },
      targetOps: codexPersonal,
      select: Thread.setModel,
      failure: {
        message:
          "The 'removed-model' model is not supported when using Codex with a ChatGPT account.",
        code: undefined,
      },
    },
    {
      id: "opencode-unavailable-model",
      source: workClaude,
      sourceOps: claudeWork,
      target: { ...personalOpenCode, model: "openai/removed-model" },
      targetOps: openCodePersonal,
      select: Thread.switchProvider,
      failure: {
        message:
          'The selected model "openai/removed-model" is not available. Please select a different model and try again.',
        code: "-32000",
      },
    },
  ] as const;

  it.effect.each(switchCases)("switches profiles and hands context over for $id", (scenario) => {
    const t = Thread.ref(`aix-switch-${scenario.id}`);
    const { source, target } = scenario;
    return switching(
      Story.when(Thread.create(t, { modelSelection: source })),
      Story.when(Thread.send(t, KEEP)),
      Story.turnStarts(t, KEEP, { provider: scenario.sourceOps, model: source.model }),

      // A profile switch while the first turn runs is refused and leaves the thread untouched.
      Story.when(scenario.select(t, target)),
      Story.rejected("OrchestratorProviderSelectionBusyError"),
      Story.runs(t, ["running"]),
      Story.projection(t, (p) => assert.deepEqual(p.thread.modelSelection, source)),

      Story.emit(Provider.assistantMessage(t, "Preserve the existing API")),
      Story.emit(Provider.turnCompleted(t)),
      Story.when(scenario.select(t, target)),
      Story.when(Thread.send(t, "Continue")),
      Story.call(scenario.sourceOps.unloadThread, { threadId: t }),
      Story.succeed(scenario.sourceOps.unloadThread),
      Story.turnStarts(t, /Keep this constraint: retain the existing API[\s\S]*Continue/, {
        provider: scenario.targetOps,
        model: target.model,
      }),
      scenario.failure === null
        ? [
            Story.emit(Provider.assistantMessage(t, "Continuing with the constraint")),
            Story.emit(Provider.turnCompleted(t)),
          ]
        : Story.emit(
            Provider.turnFailed(t, {
              message: scenario.failure.message,
              ...(scenario.failure.code === undefined ? {} : { code: scenario.failure.code }),
            }),
          ),
      Story.runs(
        t,
        scenario.failure === null ? ["completed", "completed"] : ["completed", "failed"],
      ),
      Story.projection(t, (p) => {
        assert.lengthOf(p.contextHandoffs, 1);
        assert.equal(p.contextHandoffs[0]?.targetRunId, p.runs[1]?.id);
        assert.deepEqual(
          p.runs.map((run) => [run.providerInstanceId, run.modelSelection.model]),
          [
            [source.instanceId, source.model],
            [target.instanceId, target.model],
          ],
        );
        assert.deepEqual(p.thread.modelSelection, target);
        assert.deepEqual(
          p.turnItems.flatMap((item) =>
            item.type === "error" ? [item.failure?.message ?? null] : [],
          ),
          scenario.failure === null ? [] : [scenario.failure.message],
        );
      }),
    );
  });

  it.effect("refuses to route a thread to an aix profile that is no longer configured", () => {
    const t = Thread.ref("aix-profile-removed");
    const removed: ModelSelection = {
      instanceId: ProviderInstanceId.make("aix-codex-removed"),
      model: "gpt-6-codex",
    };
    return switching(
      Story.when(Thread.create(t, { modelSelection: workCodex })),
      Story.when(Thread.send(t, KEEP)),
      Story.turnStarts(t, KEEP, { provider: codexWork, model: workCodex.model }),
      Story.emit(Provider.assistantMessage(t, "Preserve the existing API")),
      Story.emit(Provider.turnCompleted(t)),

      Story.when(Thread.setModel(t, removed)),
      Story.rejected("OrchestratorProviderAdapterError", /ProviderAdapterRegistryLookupError/),
      Story.runs(t, ["completed"]),
      Story.projection(t, (p) => assert.deepEqual(p.thread.modelSelection, workCodex)),
    );
  });

  it.effect("does not start a turn on a thread pinned to an aix profile that is missing", () => {
    const t = Thread.ref("aix-profile-pinned-missing");
    const removed: ModelSelection = {
      instanceId: ProviderInstanceId.make("aix-codex-removed"),
      model: "gpt-6-codex",
    };
    return switching(
      Story.when(Thread.create(t, { modelSelection: removed })),
      Story.when(Thread.send(t, KEEP)),
      Story.rejected("OrchestratorProviderAdapterError", /ProviderAdapterRegistryLookupError/),
      Story.runs(t, []),
    );
  });
});

describe("Spec: AIX Work start failures", () => {
  const work: ModelSelection = {
    instanceId: ProviderInstanceId.make("aix-codex-work"),
    model: "gpt-6-codex",
  };
  const workStart = Story.make({
    name: "aix-work-start-failure",
    defaultModel: work,
    providers: { "aix-codex-work": { driver: "codex", scriptOpenSession: true } },
  });
  const { "aix-codex-work": workOps } = workStart.providers;
  const secretUnavailable = () =>
    Provider.openSessionError(new CodexAixLaunchError({ reason: "secret-unavailable" }));

  it.effect("shows a safe AIX Work failure without dispatching the stored prompt", () => {
    const t = Thread.ref("aix-work-start-failure");
    return workStart(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "Stored Work prompt")),
      Story.call(workOps.openSession, { threadId: t }),
      Story.fail(workOps.openSession, secretUnavailable()),
      Story.runs(t, ["failed"]),
      Story.projection(t, (p) => {
        assert.isNull(p.runs.at(-1)?.startedAt);
        assert.deepEqual(
          p.turnItems.flatMap((item) =>
            item.type === "error"
              ? [
                  {
                    code: item.failure?.code,
                    retryable: item.failure?.retryable,
                    message: item.failure?.message,
                  },
                ]
              : [],
          ),
          [
            {
              code: "aix_codex_start_failure",
              retryable: true,
              message: new CodexAixLaunchError({ reason: "secret-unavailable" }).message,
            },
          ],
        );
        assert.notInclude(
          JSON.stringify(p.turnItems.filter((item) => item.type === "error")),
          "Stored Work prompt",
        );
      }),
    );
  });

  it.effect("resumes a Work start failure once, with the same profile, ahead of the queue", () => {
    const t = Thread.ref("aix-work-start-resume");
    const otherWork: ModelSelection = { ...work, model: "different-model" };
    return workStart(
      Story.when(Thread.create(t)),
      Story.when(Thread.send(t, "Start work.")),
      Story.call(workOps.openSession, { threadId: t }),
      Story.when(Thread.queue(t, "Follow up.")),
      Story.fail(workOps.openSession, secretUnavailable()),
      Story.runs(t, ["failed", "queued:held"]),

      // Only the same profile and model may resume the failed start.
      Story.when(resumeFailedRun(t, otherWork)),
      Story.rejected("OrchestratorDispatchError", /can no longer be resumed/),

      Story.when(resumeFailedRun(t)),
      Story.projection(t, (p) => {
        const resumed = p.runs.filter((run) => run.manualContinuationOfRunId !== undefined);
        assert.deepEqual(
          resumed.map((run) => run.status),
          ["starting"],
        );
      }),

      // The resume is in flight, so a second resume is refused.
      Story.when(resumeFailedRun(t)),
      Story.rejected("OrchestratorDispatchError", /can no longer be resumed/),

      Story.call(workOps.openSession, { threadId: t }),
      Story.succeed(workOps.openSession),
      Story.turnStarts(t, /^Context handoff/),
      Story.emit(Provider.turnCompleted(t)),
      Story.turnStarts(t, "Follow up."),
      Story.emit(Provider.turnCompleted(t)),
      Story.projection(t, (p) => {
        assert.sameMembers(
          p.runs.map((run) => run.status),
          ["failed", "completed", "completed"],
        );
        const resumed = p.runs.find((run) => run.manualContinuationOfRunId !== undefined);
        const resume = p.messages.find((message) => message.id === resumed?.userMessageId);
        assert.equal(resume?.text, "");
        assert.equal(resume?.notification?.summary, "Resumed thread");
        assert.isFalse(
          p.turnItems.some((item) => item.runId === resumed?.id && item.type === "user_message"),
        );
      }),
    );
  });
});
