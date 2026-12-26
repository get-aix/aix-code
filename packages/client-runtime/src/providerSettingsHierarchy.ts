import type { ProjectScope } from "@t3tools/contracts/project";
import type { ProviderInstanceConfig } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { readProviderConfigText } from "./providerInstanceSettings.ts";
import {
  aixMetadataFromInstanceId,
  resolvePickerHierarchy,
  type PickerProviderInstance,
} from "./providerPickerHierarchy.ts";

export type ProviderSettingsEntry = PickerProviderInstance;

export function providerSettingsEntryProfile<
  T extends Pick<PickerProviderInstance, "instanceId" | "driverKind"> & {
    readonly aixProfile?: string | undefined;
    readonly aixProfileLabel?: string | undefined;
  },
>(entry: T) {
  if (entry.aixProfile) {
    return { aixProfile: entry.aixProfile, aixProfileLabel: entry.aixProfileLabel };
  }
  const metadata = aixMetadataFromInstanceId(entry.instanceId, entry.driverKind);
  return metadata
    ? { ...metadata, aixProfileLabel: entry.aixProfileLabel ?? metadata.aixProfileLabel }
    : undefined;
}

export function resolveProviderSettingsHierarchy<T extends ProviderSettingsEntry>(input: {
  readonly entries: ReadonlyArray<T>;
  readonly scope: ProjectScope;
  readonly profileId?: string | undefined;
}) {
  const entries = input.entries.map((entry) => ({
    ...entry,
    ...providerSettingsEntryProfile(entry),
  }));
  // Settings must reach disabled instances, so every profile counts here.
  const hierarchy = resolvePickerHierarchy({
    entries: entries.map((entry) => ({ ...entry, enabled: true })),
    scope: "work",
  });
  const scope = hierarchy.profiles.length === 0 ? "personal" : input.scope;
  const profileId =
    scope === "work"
      ? hierarchy.profiles.some((profile) => profile.id === input.profileId)
        ? input.profileId
        : hierarchy.profileId
      : undefined;
  const visibleEntries = entries.filter((entry) =>
    scope === "work"
      ? entry.aixProfile !== undefined &&
        (profileId === undefined || entry.aixProfile === profileId)
      : entry.aixProfile === undefined,
  );
  return {
    scope,
    profiles: hierarchy.profiles,
    profileId,
    visibleEntries,
    hasAixProfiles: hierarchy.profiles.length > 0,
  };
}

/** The aix profile that manages this provider, or undefined for one the user added. */
export function instanceAixProfile(
  instance: Pick<ProviderInstanceConfig, "config">,
  provider: Pick<ServerProvider, "aixProfile" | "aixProfileLabel"> | undefined,
): { readonly id: string; readonly label: string } | undefined {
  const id = provider?.aixProfile ?? readProviderConfigText(instance.config, "aixProfile");
  if (!id) return undefined;
  const label =
    provider?.aixProfileLabel ?? readProviderConfigText(instance.config, "aixProfileLabel");
  return { id, label: label ?? id };
}

/** aix supplies its models as custom entries. They can be hidden, but not edited or removed. */
export function aixModelLists<
  T extends {
    readonly models: ReadonlyArray<ServerProviderModel>;
    readonly customModels: ReadonlyArray<unknown>;
  },
>(lists: T) {
  return {
    ...lists,
    models: lists.models.map((model) => ({ ...model, isCustom: false })),
    customModels: [],
  };
}
