import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as AixDiscovery from "./AixDiscovery.ts";

const PROFILE_ENV = "T3_AIX_PROFILE";

export class AntigravityAixLaunchError extends Schema.TaggedError<AntigravityAixLaunchError>()(
  "AntigravityAixLaunchError",
  {
    reason: Schema.Literals([
      "invalid-profile",
      "profile-unavailable",
      "unsupported-endpoint",
      "insecure-endpoint",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "invalid-profile":
        return "T3_AIX_PROFILE must match the aixProfile marker. Run aix sync or refresh the provider, then check `aix profiles --json`.";
      case "profile-unavailable":
        return "The aix profile could not be resolved. Check that `aix env <profile>` works on this host.";
      case "unsupported-endpoint":
        return "Antigravity aix profiles need an OpenAI-compatible gateway; native Anthropic profiles are not supported here.";
      case "insecure-endpoint":
        return "Antigravity aix gateway authentication requires HTTPS outside loopback.";
    }
  }
}

type InstanceEnvironment = ReadonlyArray<{
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
}>;

/** The settings marker owns aix behavior; an environment variable alone never opts a manual instance in. */
export const antigravityAixProfile = (input: {
  readonly aixProfile?: string | undefined;
  readonly environment: InstanceEnvironment;
}):
  | { readonly _tag: "manual" }
  | { readonly _tag: "aix"; readonly profile: string }
  | { readonly _tag: "invalid" } => {
  if (input.aixProfile === undefined) return { _tag: "manual" };
  const profiles = input.environment.filter(({ name }) => name === PROFILE_ENV);
  const profile = profiles[0];
  if (
    profiles.length !== 1 ||
    profile === undefined ||
    profile.sensitive ||
    profile.value.trim().length === 0 ||
    profile.value !== profile.value.trim() ||
    profile.value !== input.aixProfile
  ) {
    return { _tag: "invalid" };
  }
  return { _tag: "aix", profile: profile.value };
};

// agy appends `/v1/models` and `/v1/chat/completions` itself.
const gatewayBaseUrl = (endpoint: string): string => {
  const url = new URL(endpoint);
  url.pathname = url.pathname.replace(/(?:\/v1)+\/?$/u, "").replace(/\/$/u, "");
  return url.toString().replace(/\/$/u, "");
};

/**
 * Points agy at the profile's gateway through Google's documented enterprise-gateway variables.
 * The key travels only in the child environment; host gateway settings never leak in.
 */
export const resolveAntigravityAixEnvironment = Effect.fn(
  "AntigravityAixLaunch.resolveEnvironment",
)(function* (input: {
  readonly profileName: string;
  readonly models: ReadonlyArray<string>;
  readonly environment: InstanceEnvironment;
}): Effect.fn.Return<
  InstanceEnvironment,
  AntigravityAixLaunchError,
  ChildProcessSpawner.ChildProcessSpawner
> {
  const resolved = yield* AixDiscovery.resolveEnvironment(input.profileName).pipe(
    Effect.mapError(
      (cause) =>
        new AntigravityAixLaunchError({
          reason:
            cause.reason === "insecure-endpoint" ? "insecure-endpoint" : "profile-unavailable",
        }),
    ),
  );
  if (resolved.endpointKind === "anthropic") {
    return yield* new AntigravityAixLaunchError({ reason: "unsupported-endpoint" });
  }
  return [
    ...input.environment.filter(
      ({ name }) => name !== PROFILE_ENV && !name.toUpperCase().startsWith("AGY_LLM_GATEWAY_"),
    ),
    { name: "AGY_LLM_GATEWAY_URL", value: gatewayBaseUrl(resolved.endpoint), sensitive: false },
    { name: "AGY_LLM_GATEWAY_API_KEY", value: resolved.apiKey, sensitive: true },
    { name: "AGY_LLM_GATEWAY_WIRE_PROTOCOL", value: "openai", sensitive: false },
    { name: "AGY_LLM_GATEWAY_MODELS", value: input.models.join(","), sensitive: false },
  ];
});
