import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import type { AntigravitySettings } from "@t3tools/contracts/settings";
import type { ProviderDriver } from "@t3tools/provider-core/server/driver";

import {
  getAixProfileStatus,
  streamAixProfileStatusChanges,
  withAixCatalogStatus,
} from "../../aix/ProviderInstanceSync.ts";
import { ProviderDriverError } from "../Errors.ts";
import {
  AntigravityAixLaunchError,
  antigravityAixProfile,
  resolveAntigravityAixEnvironment,
} from "../AntigravityAixLaunch.ts";
import * as AntigravityUsage from "./AntigravityUsage.ts";
import { AntigravityDriver, type AntigravityDriverEnv } from "./AntigravityDriver.ts";

const aixModelIds = (customModels: AntigravitySettings["customModels"]) =>
  customModels.map((model) => (typeof model === "string" ? model : model.slug));

/** Antigravity driver that runs an aix profile through its gateway; other instances are unchanged. */
const makeAntigravityAixDriver = <R>(
  createAntigravityInstance: ProviderDriver<AntigravitySettings, R>["create"],
): ProviderDriver<
  AntigravitySettings,
  R | AntigravityDriverEnv,
  AntigravityUsage.AntigravityUsage
> => ({
  ...AntigravityDriver,
  create: Effect.fn("AntigravityAixDriver.create")(function* (input) {
    const failed = (error: AntigravityAixLaunchError) =>
      new ProviderDriverError({
        driver: AntigravityDriver.driverKind,
        instanceId: input.instanceId,
        detail: error.message,
      });
    const reference = antigravityAixProfile({
      aixProfile: input.config.aixProfile,
      environment: input.environment,
    });
    if (reference._tag === "manual") return yield* createAntigravityInstance(input);
    if (reference._tag === "invalid") {
      return yield* failed(new AntigravityAixLaunchError({ reason: "invalid-profile" }));
    }
    const profile = reference.profile;

    const models = new Set(aixModelIds(input.config.customModels));
    const environment = yield* resolveAntigravityAixEnvironment({
      profileName: profile,
      models: [...models],
      environment: input.environment,
    }).pipe(Effect.mapError(failed));
    const instance = yield* createAntigravityInstance({ ...input, environment });

    // Older agy releases ignore AGY_LLM_GATEWAY_MODELS and list the whole gateway catalog.
    const withCatalogStatus = (provider: Parameters<typeof withAixCatalogStatus>[0]) =>
      getAixProfileStatus(profile).pipe(
        Effect.map((stale) =>
          withAixCatalogStatus(
            { ...provider, models: provider.models.filter(({ slug }) => models.has(slug)) },
            stale,
          ),
        ),
      );
    const profileStatusChanges = yield* streamAixProfileStatusChanges(profile);
    const snapshot = instance.snapshot;
    // A gateway needs no sign-in, so load its models once instead of waiting for Connect.
    if (
      input.enabled &&
      instance.refreshModels !== undefined &&
      (yield* snapshot.getSnapshot).models.length === 0
    ) {
      yield* instance.refreshModels().pipe(Effect.ignoreCause({ log: true }), Effect.forkScoped);
    }
    return {
      ...instance,
      snapshot: {
        ...snapshot,
        getSnapshot: snapshot.getSnapshot.pipe(Effect.flatMap(withCatalogStatus)),
        refresh: snapshot.refresh.pipe(Effect.flatMap(withCatalogStatus)),
        streamChanges: Stream.merge(
          snapshot.streamChanges.pipe(Stream.mapEffect(withCatalogStatus)),
          profileStatusChanges.pipe(
            Stream.mapEffect(() => snapshot.getSnapshot),
            Stream.mapEffect(withCatalogStatus),
          ),
          { haltStrategy: "left" },
        ),
      },
    };
  }),
});

export const AntigravityAixDriver = makeAntigravityAixDriver(AntigravityDriver.create);
