import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { ClaudeSdkFrames as F, makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";

const layerAdapterTest = AdapterHarness.testLayer();

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});
const CLAUDE_TEST_MODEL_SELECTION: ModelSelection = {
  instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
};
const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});
const NATIVE_SESSION = "11111111-1111-4111-8111-111111111111";
const WAKE_TASK_ID = "bdqirlcyw";
const WAKE_TOOL_USE_ID = "toolu_01Rs6JNNf5SqHRxpq5DeJHrW";
const WAKE_TASK_DESCRIPTION = "Background sleep test";
const WAKE_SUMMARY = 'Background command "Background sleep test" completed (exit code 0)';

const NOOP_RESOLVE_SETTINGS: Parameters<
  typeof ClaudeAdapter.makeClaudeAdapter
>[0]["resolveSettings"] = async () => ({ effective: {}, provenance: {}, sources: [] });

const gatewayEnvironment = (authToken: string): NodeJS.ProcessEnv => ({
  ANTHROPIC_BASE_URL: "https://gateway.example.test",
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: authToken,
});

const wakeTaskStarted = F.taskStarted({
  taskId: WAKE_TASK_ID,
  toolUseId: WAKE_TOOL_USE_ID,
  description: WAKE_TASK_DESCRIPTION,
  isBackgrounded: true,
  taskType: "local_bash",
});
const wakeNotification = F.taskNotification({
  taskId: WAKE_TASK_ID,
  toolUseId: WAKE_TOOL_USE_ID,
  summary: WAKE_SUMMARY,
});

const makeAixClaudeHarness = Effect.fn("ClaudeAdapterAix.test.makeHarness")(function* (options: {
  readonly settings: ClaudeSettings;
  readonly environment?: NodeJS.ProcessEnv;
  readonly resolveProcessEnvironment: () => Effect.Effect<
    NodeJS.ProcessEnv,
    ClaudeAdapter.ClaudeAgentSdkQueryRunnerError
  >;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-aix-" });
  const fake = yield* makeFakeClaudeQueryRunner({ sessionId: NATIVE_SESSION, manual: true });
  const continuations =
    yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();

  const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
    instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
    settings: options.settings,
    environment: options.environment ?? {},
    restartProcessForNewTurn: true,
    resolveProcessEnvironment: options.resolveProcessEnvironment,
    attachmentsDir,
    fileSystem,
    path,
    random,
    idAllocator,
    queryRunner: fake.runner,
    resolveSettings: NOOP_RESOLVE_SETTINGS,
    continuationRequests: {
      offer: (request) => Queue.offer(continuations, request).pipe(Effect.asVoid),
    },
  });

  const threadId = ThreadId.make("thread-claude-aix");
  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make("provider-session-claude-aix"),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
    promptSuggestions: Effect.succeed(false),
    backgroundCompaction: Effect.succeed(false),
  });
  const thread = yield* harness.ensureThread({
    threadId,
    title: "Claude aix test thread",
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
  });

  const turn = Effect.fnUntraced(function* (
    ordinal: number,
    opts: {
      readonly text?: string;
      readonly modelSelection?: ModelSelection;
      readonly wake?: boolean;
    } = {},
  ) {
    const now = yield* DateTime.now;
    const attemptId = RunAttemptId.make(`attempt-${threadId}-${ordinal}`);
    const providerThread = thread.currentProviderThread();
    const modelSelection = opts.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION;
    const appThread = {
      ...thread.appThread,
      modelSelection,
      activeProviderThreadId: providerThread.id,
      updatedAt: now,
    };
    return {
      appThread,
      threadId,
      runId: RunId.make(`run-${attemptId}`),
      runOrdinal: ordinal,
      providerTurnOrdinal: ordinal,
      attemptId,
      rootNodeId: NodeId.make(`node-${attemptId}`),
      providerThread,
      message: {
        createdBy: opts.wake === true ? "agent" : "user",
        creationSource: opts.wake === true ? "provider" : "web",
        messageId: MessageId.make(`message-${attemptId}`),
        text: opts.text ?? `Turn ${ordinal}.`,
        attachments: [],
      },
      modelSelection,
      runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
    } satisfies ProviderAdapter.ProviderAdapterTurnInput;
  });

  const startTurn = Effect.fnUntraced(function* (
    ordinal: number,
    opts?: Parameters<typeof turn>[1],
  ) {
    yield* harness.session.startTurn(yield* turn(ordinal, opts));
  });

  const awaitTerminal = (count: number) =>
    harness.awaitMatchingEvent(() => harness.terminals().length >= count, `terminal #${count}`);

  const finishTurn = (count: number, result: string) =>
    fake.controller.emitAndWait(F.result({ result })).pipe(Effect.andThen(awaitTerminal(count)));

  return {
    harness,
    session: harness.session,
    claude: fake.controller,
    startTurn,
    awaitTerminal,
    finishTurn,
    awaitContinuation: Queue.take(continuations),
    hasPendingBackgroundWork: harness.session.hasPendingBackgroundWork!,
  };
});

describe("ClaudeAdapter aix gateway credentials", () => {
  it("keeps an aix gateway's credentials in the child environment, not inline settings", () => {
    const options = ClaudeAdapter.makeClaudeQueryOptions({
      modelSelection: CLAUDE_TEST_MODEL_SELECTION,
      nativeThreadId: "native-aix-gateway-auth",
      resume: false,
      cwd: "/workspace",
      sdkSettings: {
        env: {
          ANTHROPIC_BASE_URL: "https://stale-settings.example.test",
          ANTHROPIC_AUTH_TOKEN: "stale-settings-token",
          ANTHROPIC_API_KEY: "stale-settings-key",
          KEEP: "1",
        },
      },
      environment: {
        ANTHROPIC_BASE_URL: "https://gateway.example.test",
        ANTHROPIC_AUTH_TOKEN: "fresh-aix-token",
        ANTHROPIC_API_KEY: "",
      },
      gatewayEnvironment: {
        ANTHROPIC_BASE_URL: "https://gateway.example.test",
        ANTHROPIC_AUTH_TOKEN: "fresh-aix-token",
        ANTHROPIC_API_KEY: "",
      },
    });

    assert.deepEqual((options.settings as { env?: Record<string, string> }).env, {
      ANTHROPIC_BASE_URL: "https://gateway.example.test",
      ANTHROPIC_API_KEY: "",
      KEEP: "1",
    });
    assert.notInclude(JSON.stringify(options.settings), "fresh-aix-token");
    assert.notInclude(JSON.stringify(options.settings), "stale-settings-token");
    assert.equal(options.env?.ANTHROPIC_AUTH_TOKEN, "fresh-aix-token");
    assert.equal(options.model, CLAUDE_TEST_MODEL_SELECTION.model);
  });
});

describe("ClaudeAdapter aix credential rotation across background work", () => {
  it.effect("resolves a rotated aix gateway credential for the next Claude process only", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const homePath = yield* fs.makeTempDirectoryScoped({ prefix: "claude-aix-guard-" });
      const settingsPath = path.join(homePath, "settings.json");
      let currentAuthToken = "fake-aix-token-before-rotation";
      const h = yield* makeAixClaudeHarness({
        settings: { ...DEFAULT_CLAUDE_SETTINGS, homePath },
        resolveProcessEnvironment: () => Effect.sync(() => gatewayEnvironment(currentAuthToken)),
      });

      yield* h.startTurn(1);
      assert.equal(
        h.claude.latestOptions()?.env?.ANTHROPIC_AUTH_TOKEN,
        "fake-aix-token-before-rotation",
      );
      assert.equal(h.claude.latestOptions()?.env?.ANTHROPIC_API_KEY, "");
      const firstSettings = h.claude.latestOptions()?.settings;
      assert.isObject(firstSettings);
      assert.notInclude(JSON.stringify(firstSettings), "fake-aix-token-before-rotation");
      currentAuthToken = "fake-aix-token-after-rotation";
      assert.equal(
        h.claude.latestOptions()?.env?.ANTHROPIC_AUTH_TOKEN,
        "fake-aix-token-before-rotation",
      );
      yield* h.finishTurn(1, "First process completed.");

      yield* fs.writeFileString(
        settingsPath,
        JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "private-settings-sentinel" } }),
      );
      const rejected = yield* h.startTurn(2).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(rejected));
      assert.notInclude(JSON.stringify(rejected), "private-settings-sentinel");
      assert.equal(h.claude.closeCount(), 0);
      assert.strictEqual(h.claude.latestOptions()?.settings, firstSettings);
      yield* fs.remove(settingsPath);

      yield* h.startTurn(3);
      assert.equal(h.claude.closeCount(), 1);
      assert.equal(
        h.claude.latestOptions()?.env?.ANTHROPIC_AUTH_TOKEN,
        "fake-aix-token-after-rotation",
      );
      const nextSettings = h.claude.latestOptions()?.settings;
      assert.isObject(nextSettings);
      assert.notInclude(JSON.stringify(nextSettings), "fake-aix-token-after-rotation");
      yield* h.finishTurn(2, "Second process completed.");
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "reuses the aix Claude process while credentials are unchanged or background work is active",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const homePath = yield* fs.makeTempDirectoryScoped({ prefix: "claude-aix-reuse-" });
        let currentAuthToken = "fake-aix-token-initial";
        const h = yield* makeAixClaudeHarness({
          settings: { ...DEFAULT_CLAUDE_SETTINGS, homePath },
          environment: { CLAUDE_CONFIG_DIR: homePath },
          resolveProcessEnvironment: () => Effect.sync(() => gatewayEnvironment(currentAuthToken)),
        });

        // Turn 1 starts a background command and finishes.
        yield* h.startTurn(1);
        const firstOptions = h.claude.latestOptions();
        assert.equal(firstOptions?.env?.CLAUDE_CONFIG_DIR, homePath);
        yield* h.claude.emitAndWait(wakeTaskStarted);
        yield* h.finishTurn(1, "Kicked off the build in the background.");
        assert.isTrue(yield* h.hasPendingBackgroundWork);

        // Turn 2 with unchanged credentials and a live effort change reuses the live process.
        yield* h.startTurn(2, {
          modelSelection: {
            ...CLAUDE_TEST_MODEL_SELECTION,
            options: [{ id: "effort", value: "low" }],
          },
        });
        assert.equal(h.claude.closeCount(), 0);
        assert.strictEqual(h.claude.latestOptions(), firstOptions);
        assert.deepEqual(h.claude.flagSettingsWrites(), [
          { effortLevel: "low", fastMode: null, ultracode: null },
        ]);
        yield* h.finishTurn(2, "Second turn reused live process.");

        // Turn 3 after credential rotation while background work is still active defers the restart.
        currentAuthToken = "fake-aix-token-rotated";
        yield* h.startTurn(3);
        assert.equal(h.claude.closeCount(), 0);
        assert.strictEqual(h.claude.latestOptions(), firstOptions);
        yield* h.claude.emitAndWait(wakeNotification);
        // A later tool round folds the notice into this turn, so no wake turn is owed.
        yield* h.claude.emitAndWait(
          F.assistantToolUse({ id: "toolu_aix_reuse_after_notice", name: "Read", input: {} }),
        );
        yield* h.claude.emitAndWait(
          F.toolResult({ toolUseId: "toolu_aix_reuse_after_notice", content: "ok" }),
        );
        yield* h.finishTurn(3, "Background work finished.");
        assert.isFalse(yield* h.hasPendingBackgroundWork);

        // Turn 4 after background work completes picks up the rotated credential and resumes the same native session.
        yield* h.startTurn(4);
        assert.equal(h.claude.closeCount(), 1);
        assert.equal(h.claude.latestOptions()?.env?.ANTHROPIC_AUTH_TOKEN, "fake-aix-token-rotated");
        assert.equal(h.claude.latestOptions()?.env?.CLAUDE_CONFIG_DIR, homePath);
        assert.equal(h.claude.latestOptions()?.resume, NATIVE_SESSION);
        yield* h.finishTurn(4, "Rotated process completed.");
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "re-reads --settings before validating a token-to-key aix rotation and defers rotation while a wakeup is scheduled",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const homePath = yield* fs.makeTempDirectoryScoped({ prefix: "claude-aix-token-to-key-" });
        const settingsFile = path.join(homePath, "launch-settings.json");
        yield* fs.writeFileString(
          settingsFile,
          JSON.stringify({ env: { ANTHROPIC_API_KEY: "stale-key-before-rotation" } }),
        );
        let currentEnv: NodeJS.ProcessEnv = gatewayEnvironment("fake-aix-token-1");
        const h = yield* makeAixClaudeHarness({
          settings: {
            ...DEFAULT_CLAUDE_SETTINGS,
            homePath,
            launchArgs: `--settings ${settingsFile}`,
          },
          resolveProcessEnvironment: () => Effect.sync(() => currentEnv),
        });

        // Turn 1 starts under bearer auth and schedules a wakeup.
        const now = yield* DateTime.now;
        yield* h.startTurn(1, { text: "Wake up in a minute." });
        const firstOptions = h.claude.latestOptions();
        yield* h.claude.emitAndWait(
          F.assistantToolUse({
            id: "toolu_aix_wakeup",
            name: "ScheduleWakeup",
            input: { delaySeconds: 60, reason: "Check build", prompt: "Check build", noop: false },
          }),
        );
        yield* h.claude.emitAndWait(
          F.toolResult(
            { toolUseId: "toolu_aix_wakeup", content: "Scheduled." },
            {
              toolUseResult: {
                scheduledFor: DateTime.toEpochMillis(now) + 60_000,
                clampedDelaySeconds: 60,
                wasClamped: false,
              },
            },
          ),
        );
        yield* h.finishTurn(1, "Scheduled.");

        // Rotate from bearer token to API key and remove the stale key from --settings on disk.
        currentEnv = {
          ANTHROPIC_BASE_URL: "https://api.anthropic.com",
          ANTHROPIC_API_KEY: "fake-aix-api-key-2",
          ANTHROPIC_AUTH_TOKEN: "",
        };
        yield* fs.writeFileString(settingsFile, JSON.stringify({ env: {} }));

        // Turn 2 while ScheduleWakeup is pending defers rotation so the wakeup is not cancelled.
        yield* h.startTurn(2);
        assert.equal(h.claude.closeCount(), 0);
        assert.strictEqual(h.claude.latestOptions(), firstOptions);
        yield* h.finishTurn(2, "Turn 2 kept scheduled wakeup alive.");

        // Wakeup fires as a provider continuation and finishes without rescheduling.
        yield* TestClock.adjust("60 seconds");
        yield* h.claude.emitAndWait(F.init());
        yield* h.awaitContinuation;
        yield* h.startTurn(3, { text: "Check build", wake: true });
        assert.equal(h.claude.closeCount(), 0);
        yield* h.claude.emitAndWait(F.assistantText("Wakeup done."));
        yield* h.finishTurn(3, "Wakeup done.");
        assert.isFalse(yield* h.hasPendingBackgroundWork, "wakeup should have cleared");

        // Turn 4 re-reads --settings (no stale API key), passes validation, and rotates cleanly.
        yield* h.startTurn(4);
        assert.equal(h.claude.latestOptions()?.env?.ANTHROPIC_API_KEY, "fake-aix-api-key-2");
        assert.equal(h.claude.closeCount(), 1);
        assert.equal(h.claude.latestOptions()?.resume, NATIVE_SESSION);
        yield* h.finishTurn(4, "Rotated to API key.");
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );
});
