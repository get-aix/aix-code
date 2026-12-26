import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { ServerConfig } from "../../config.ts";
import * as CodexSampleUsage from "../../usage/CodexSampleUsage.ts";
import type { CodexAixLaunch } from "../../provider/CodexAixLaunch.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import {
  CODEX_DEFAULT_INSTANCE_ID,
  type CodexAppServerClientFactoryShape,
} from "./CodexAdapterSupport.ts";
import * as CodexAdapter from "./CodexAdapter.ts";
import { CodexAixRotationError } from "./CodexAixClientProxy.ts";
import {
  makeFakeCodexClient,
  type CodexTurnStartContext,
  type FakeCodexClientOptions,
} from "./CodexFakeClient.ts";

const layerAdapterTest = Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest());
const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const CODEX_TEST_MODEL_SELECTION = {
  instanceId: CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
} satisfies ModelSelection;
const CODEX_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});
const BG_COMMAND = "sleep 20 && echo CODEX_BG_WAKE_DONE";
const BG_PROMPT = "Start the sleep in the background and reply STARTED.";
const AIX_ROTATION_MESSAGE =
  "Codex aix credentials changed while the app-server still has active work. Finish that work and start the turn again.";

const aixLaunch = (apiKey: string): CodexAixLaunch => ({
  environment: { T3_AIX_API_KEY: apiKey },
  configArgs: ['model_provider="t3_aix"'],
  extendEnv: false,
});

const aixFactory = (input: {
  readonly currentKey: () => string;
  readonly openedKeys: Array<string | undefined>;
  readonly closedProcesses: Array<number>;
  readonly client: (processIndex: number) => FakeCodexClientOptions;
}): CodexAppServerClientFactoryShape => ({
  resolveAixLaunch: () => Effect.succeed(aixLaunch(input.currentKey())),
  open: (openInput) =>
    Effect.gen(function* () {
      const processIndex = input.openedKeys.length;
      input.openedKeys.push(openInput.aixLaunch?.environment.T3_AIX_API_KEY);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          input.closedProcesses.push(processIndex);
        }),
      );
      return (yield* makeFakeCodexClient(input.client(processIndex))).client;
    }),
});

const openAixHarness = Effect.fn("CodexAdapterAix.test.openAixHarness")(function* (input: {
  readonly scenario: string;
  readonly environment: NodeJS.ProcessEnv;
  readonly clientFactory: CodexAppServerClientFactoryShape;
}) {
  const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(input.scenario).pipe(
    Effect.orDie,
  );
  const adapter = yield* CodexAdapter.makeCodexAdapter({
    instanceId: CODEX_DEFAULT_INSTANCE_ID,
    settings: DEFAULT_CODEX_SETTINGS,
    environment: input.environment,
    clientFactory: input.clientFactory,
    digest: yield* Digest.Digest,
    fileSystem: yield* FileSystem.FileSystem,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    serverConfig,
    sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
      Effect.provide(CodexSampleUsage.layer),
      Effect.provideService(ServerConfig, serverConfig),
    ),
    continuationRequests: { offer: () => Effect.void },
    watchCommandStops: () => Effect.void,
  });
  const harness = yield* AdapterHarness.open(adapter, {
    threadId: ThreadId.make(`thread-${input.scenario}`),
    providerSessionId: ProviderSessionId.make(`provider-session-${input.scenario}`),
    modelSelection: CODEX_TEST_MODEL_SELECTION,
    runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
    promptSuggestions: Effect.succeed(false),
    backgroundCompaction: Effect.succeed(false),
  });
  const thread = yield* harness.ensureThread({
    threadId: harness.defaultThreadId,
    modelSelection: CODEX_TEST_MODEL_SELECTION,
    runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
  });
  return { harness, thread };
});

const isProviderAdapterTurnStartError = Schema.is(ProviderAdapter.ProviderAdapterTurnStartError);
const isCodexAixRotationError = Schema.is(CodexAixRotationError);

describe("CodexAdapter aix-managed turns", () => {
  it.effect("omits stale fast selections for aix-managed turns", () =>
    Effect.gen(function* () {
      const params = yield* CodexAdapter.buildCodexTurnStartParams({
        nativeThreadId: "native-aix-fast-selection",
        codexInput: [{ type: "text", text: "test" }],
        runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
        modelSelection: {
          instanceId: ProviderInstanceId.make("aix-codex-ac"),
          model: "gpt-5.4",
          options: [
            { id: "serviceTier", value: "fast" },
            { id: "fastMode", value: true },
            { id: "ultracode", value: true },
          ],
        },
        omitServiceTier: true,
      });
      assert.isUndefined(params.serviceTier);
    }),
  );

  it.effect("rotates an idle aix process between turns and resumes the same thread", () =>
    Effect.gen(function* () {
      const firstCompletion = yield* Deferred.make<void>();
      const snapshotEntered = yield* Deferred.make<void>();
      const releaseSnapshot = yield* Deferred.make<void>();
      let currentKey = "aix-key-a-sentinel";
      let snapshotBlocked = false;
      const openedKeys: Array<string | undefined> = [];
      const closedProcesses: Array<number> = [];
      const rotatedToolTurn = ({ threadId, turnId, controller }: CodexTurnStartContext) =>
        Effect.gen(function* () {
          const tool = {
            type: "mcpToolCall",
            id: "aix-rotation-tool",
            server: "fixture-server",
            tool: "lookup",
            arguments: { query: "rotated thread" },
          };
          yield* controller.emitItem({
            phase: "started",
            threadId,
            turnId,
            item: { ...tool, status: "inProgress" },
          });
          yield* controller.emitItem({
            phase: "completed",
            threadId,
            turnId,
            item: {
              ...tool,
              status: "completed",
              result: { content: [{ type: "text", text: "continued tool result" }] },
            },
          });
          yield* controller.completeTurn({ threadId, turnId, status: "completed" });
        });
      const clientFactory = aixFactory({
        currentKey: () => currentKey,
        openedKeys,
        closedProcesses,
        client: (processIndex) =>
          processIndex === 0
            ? {
                onTurnStart: ({ threadId, turnId, controller }) =>
                  Deferred.await(firstCompletion).pipe(
                    Effect.andThen(
                      controller.completeTurn({ threadId, turnId, status: "completed" }),
                    ),
                  ),
                // Holds the first snapshot read in flight so a turn start races with it.
                onRequest: (method, _params, _controller, fallback) => {
                  if (method !== "thread/read" || snapshotBlocked) return fallback();
                  snapshotBlocked = true;
                  return Deferred.succeed(snapshotEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseSnapshot)),
                    Effect.andThen(fallback()),
                  );
                },
              }
            : { onTurnStart: rotatedToolTurn },
      });
      const { harness, thread } = yield* openAixHarness({
        scenario: "aix-credential-rotation",
        environment: { T3_AIX_PROFILE: "rotating-profile" },
        clientFactory,
      });
      const nativeThreadId = thread.currentProviderThread().nativeThreadRef?.nativeId;

      const first = yield* thread.startTurn("first turn");
      yield* first.awaitStarted();
      currentKey = "aix-key-b-sentinel";
      assert.deepEqual(openedKeys, ["aix-key-a-sentinel"]);
      assert.deepEqual(closedProcesses, []);

      yield* Deferred.succeed(firstCompletion, undefined);
      yield* first.awaitTerminal();
      const snapshot = yield* thread.readSnapshot().pipe(Effect.forkScoped);
      yield* Deferred.await(snapshotEntered);
      const blocked = yield* thread.startTurn("second turn").pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(blocked));
      assert.deepEqual(closedProcesses, [1]);
      yield* Deferred.succeed(releaseSnapshot, undefined);
      const read = yield* Fiber.join(snapshot);
      assert.equal(read.providerThread.nativeThreadRef?.nativeId, nativeThreadId);

      const second = yield* thread.turn("second turn");
      assert.equal(second.terminal.status, "completed");

      assert.equal(thread.currentProviderThread().nativeThreadRef?.nativeId, nativeThreadId);
      assert.deepEqual(openedKeys, [
        "aix-key-a-sentinel",
        "aix-key-b-sentinel",
        "aix-key-b-sentinel",
      ]);
      assert.deepEqual(closedProcesses, [1, 0]);
      const completedTools = harness
        .eventsOf("turn_item.updated")
        .flatMap((event) =>
          event.turnItem.type === "dynamic_tool" && event.turnItem.status === "completed"
            ? [event.turnItem]
            : [],
        );
      assert.deepEqual(completedTools[0]?.output, [
        { type: "text", text: "continued tool result" },
      ]);
      const events = JSON.stringify(harness.events());
      assert.notInclude(events, "aix-key-a-sentinel");
      assert.notInclude(events, "aix-key-b-sentinel");
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect("keeps the aix process while a completed turn owns a background command", () =>
    Effect.gen(function* () {
      let currentKey = "aix-key-background-a-sentinel";
      const openedKeys: Array<string | undefined> = [];
      const closedProcesses: Array<number> = [];
      const clientFactory = aixFactory({
        currentKey: () => currentKey,
        openedKeys,
        closedProcesses,
        client: () => ({
          onTurnStart: ({ threadId, turnId, controller }) =>
            controller
              .emitCommand({
                threadId,
                turnId,
                id: "call-aix-bg-command",
                command: BG_COMMAND,
                processId: "4242",
                status: "inProgress",
              })
              .pipe(
                Effect.andThen(controller.completeTurn({ threadId, turnId, status: "completed" })),
              ),
        }),
      });
      const { harness, thread } = yield* openAixHarness({
        scenario: "aix-background-work",
        environment: { T3_AIX_PROFILE: "background-profile" },
        clientFactory,
      });
      yield* thread.turn(BG_PROMPT);
      const hasPendingBackgroundWork = harness.session.hasPendingBackgroundWork;
      if (hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("Codex adapter session must expose hasPendingBackgroundWork.");
      }
      assert.isTrue(yield* hasPendingBackgroundWork);

      currentKey = "aix-key-background-b-sentinel";
      const second = yield* thread.startTurn(BG_PROMPT).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(second));
      const error = Exit.isFailure(second) ? Cause.squash(second.cause) : undefined;
      assert.equal(
        isProviderAdapterTurnStartError(error) && isCodexAixRotationError(error.cause)
          ? error.cause.message
          : undefined,
        AIX_ROTATION_MESSAGE,
      );
      assert.deepEqual(openedKeys, ["aix-key-background-a-sentinel"]);
      assert.deepEqual(closedProcesses, []);
      if (Exit.isFailure(second)) {
        const failure = Cause.pretty(second.cause);
        assert.notInclude(failure, "aix-key-background-a-sentinel");
        assert.notInclude(failure, "aix-key-background-b-sentinel");
      }
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect("reuses the Codex process across turns when the session is not aix-backed", () =>
    Effect.gen(function* () {
      let processOpens = 0;
      const { thread } = yield* openAixHarness({
        scenario: "codex-non-aix-session-reuse",
        environment: {},
        clientFactory: {
          open: () =>
            Effect.gen(function* () {
              processOpens++;
              return (yield* makeFakeCodexClient()).client;
            }),
        },
      });
      yield* thread.turn("first turn");
      yield* thread.turn("second turn");
      assert.equal(processOpens, 1);
    }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );
});
