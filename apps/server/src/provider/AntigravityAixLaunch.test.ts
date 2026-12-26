import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { describe, expect, it as plainIt } from "vite-plus/test";

import { antigravityAixProfile, resolveAntigravityAixEnvironment } from "./AntigravityAixLaunch.ts";

const sentinel = "sk-test";
const models = ["gemini-3-pro", "gpt-oss-120b"];
const encoder = new TextEncoder();

const mockOutput = (stdout: string, code = 0, stderr = "") =>
  ChildProcessSpawner.makeHandle({
    pid: ChildProcessSpawner.ProcessId(900_000_809),
    exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(code)),
    exitStatus: Effect.succeed({
      _tag: "Exited" as const,
      code: ChildProcessSpawner.ExitCode(code),
    }),
    isRunning: Effect.succeed(false),
    kill: () => Effect.void,
    unref: Effect.succeed(Effect.void),
    stdin: Sink.drain,
    stdout: Stream.make(encoder.encode(stdout)),
    stderr: Stream.make(encoder.encode(stderr)),
    all: Stream.empty,
    getInputFd: () => Sink.drain,
    getOutputFd: () => Stream.empty,
  });

// Fakes only the `aix env <profile>` call.
const fakeAix = (
  respond: (profile: string) => { stdout: string; code?: number; stderr?: string },
) =>
  ChildProcessSpawner.make((command) => {
    const args = (command as unknown as { readonly args: ReadonlyArray<string> }).args;
    const result = respond(args[args.indexOf("env") + 1] ?? "");
    return Effect.succeed(mockOutput(result.stdout, result.code, result.stderr));
  });

const litellmEnv = (profile: string, apiKey: string, baseUrl: string) =>
  JSON.stringify({
    AIX_PROFILE: profile,
    OPENAI_API_KEY: apiKey,
    OPENAI_BASE_URL: baseUrl,
  });

const gatewayAix = fakeAix(() => ({
  stdout: litellmEnv("work", sentinel, "https://gw.example.test/v1"),
}));

const run = <A, E>(
  effect: Effect.Effect<A, E, ChildProcessSpawner.ChildProcessSpawner | SecureRandom.SecureRandom>,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"] = gatewayAix,
) =>
  Effect.scoped(
    effect.pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)),
    ),
  );

describe("antigravityAixProfile", () => {
  plainIt("requires the settings marker and a matching non-secret profile reference", () => {
    const environment = [{ name: "T3_AIX_PROFILE", value: "work", sensitive: false }];
    expect(antigravityAixProfile({ environment })).toEqual({ _tag: "manual" });
    expect(antigravityAixProfile({ aixProfile: "work", environment })).toEqual({
      _tag: "aix",
      profile: "work",
    });
    expect(antigravityAixProfile({ aixProfile: "home", environment })).toEqual({
      _tag: "invalid",
    });
  });
});

describe("resolveAntigravityAixEnvironment", () => {
  it.effect(
    "points agy at the gateway root with the key sensitive and host gateway settings dropped",
    () =>
      run(
        Effect.gen(function* () {
          const resolved = yield* resolveAntigravityAixEnvironment({
            profileName: "work",
            models,
            environment: [
              { name: "PATH", value: "/usr/bin", sensitive: false },
              { name: "T3_AIX_PROFILE", value: "work", sensitive: false },
              { name: "AGY_LLM_GATEWAY_HEADERS", value: "x-host=1", sensitive: false },
              { name: "AGY_LLM_GATEWAY_URL", value: "https://host.example.test", sensitive: false },
            ],
          });
          const byName = new Map(resolved.map((entry) => [entry.name, entry]));

          expect(byName.has("T3_AIX_PROFILE")).toBe(false);
          expect(byName.has("AGY_LLM_GATEWAY_HEADERS")).toBe(false);
          expect(byName.get("PATH")?.value).toBe("/usr/bin");
          expect(byName.get("AGY_LLM_GATEWAY_URL")?.value).toBe("https://gw.example.test");
          expect(byName.get("AGY_LLM_GATEWAY_API_KEY")).toEqual({
            name: "AGY_LLM_GATEWAY_API_KEY",
            value: sentinel,
            sensitive: true,
          });
          expect(byName.get("AGY_LLM_GATEWAY_WIRE_PROTOCOL")?.value).toBe("openai");
          expect(byName.get("AGY_LLM_GATEWAY_MODELS")?.value).toBe(models.join(","));
        }),
      ),
  );

  it.effect("refuses a native Anthropic profile as unsupported-endpoint", () =>
    run(
      Effect.gen(function* () {
        const reason = yield* resolveAntigravityAixEnvironment({
          profileName: "claude",
          models,
          environment: [],
        }).pipe(
          Effect.flip,
          Effect.map((error) => error.reason),
        );
        expect(reason).toBe("unsupported-endpoint");
      }),
      fakeAix(() => ({
        stdout: JSON.stringify({
          AIX_PROFILE: "claude",
          ANTHROPIC_API_KEY: sentinel,
          ANTHROPIC_BASE_URL: "https://api.anthropic.com",
        }),
      })),
    ),
  );
});
