import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";
import {
  aixModelLists,
  resolveProviderSettingsHierarchy,
  type ProviderSettingsEntry,
} from "./providerSettingsHierarchy.ts";

const entry = (
  instanceId: string,
  driver: string,
  profile?: string,
  profileLabel?: string,
  enabled = true,
): ProviderSettingsEntry => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driverKind: ProviderDriverKind.make(driver),
  enabled,
  ...(profile ? { aixProfile: profile, aixProfileLabel: profileLabel } : {}),
});

describe("provider settings hierarchy", () => {
  const entries = [
    entry("codex", "codex"),
    entry("aix-codex-adcare", "codex", "adcare", "adCare"),
    entry("aix-opencode-adcare", "opencode", "adcare", "adCare"),
    entry("aix-codex-nimbl", "codex", "nimbl", "NIMBL"),
  ];

  it("splits personal and work instances and filters by profile", () => {
    expect(
      resolveProviderSettingsHierarchy({ entries, scope: "personal" }).visibleEntries.map(
        (item) => item.instanceId,
      ),
    ).toEqual(["codex"]);
    const work = resolveProviderSettingsHierarchy({
      entries,
      scope: "work",
      profileId: "adcare",
    });
    expect(work.visibleEntries.map((item) => item.instanceId)).toEqual([
      "aix-codex-adcare",
      "aix-opencode-adcare",
    ]);
    expect(work.profiles.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "adcare", label: "adCare" },
      { id: "nimbl", label: "NIMBL" },
    ]);
  });

  it("falls back to the first profile when the requested one is gone", () => {
    const work = resolveProviderSettingsHierarchy({ entries, scope: "work", profileId: "ae" });
    expect(work.profileId).toBe("adcare");
    expect(work.visibleEntries.map((item) => item.instanceId)).toEqual([
      "aix-codex-adcare",
      "aix-opencode-adcare",
    ]);
  });

  it("keeps disabled aix instances reachable", () => {
    const disabled = [entry("codex", "codex"), entry("aix-codex-ae", "codex", "ae", "AE", false)];
    const work = resolveProviderSettingsHierarchy({ entries: disabled, scope: "work" });
    expect(work.hasAixProfiles).toBe(true);
    expect(work.visibleEntries.map((item) => item.instanceId)).toEqual(["aix-codex-ae"]);
  });

  it("hides the scope switch when no aix profiles exist", () => {
    const hierarchy = resolveProviderSettingsHierarchy({ entries: [entries[0]!], scope: "work" });
    expect(hierarchy.hasAixProfiles).toBe(false);
    expect(hierarchy.visibleEntries.map((item) => item.instanceId)).toEqual(["codex"]);
  });

  it("lists aix models as hideable, not as custom models the user can edit", () => {
    const model = { slug: "gpt-6", name: "GPT-6", isCustom: true, capabilities: null };
    expect(aixModelLists({ models: [model], customModels: [model] })).toEqual({
      models: [{ ...model, isCustom: false }],
      customModels: [],
    });
  });
});
