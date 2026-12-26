import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { shouldShowInstanceBadge } from "./providerInstanceDisplay.ts";

const codex = ProviderDriverKind.make("codex");

describe("shouldShowInstanceBadge", () => {
  it("does not badge or count aix instances", () => {
    const aix = { driverKind: codex, enabled: true, aixProfile: "ac" };
    const personal = { driverKind: codex, enabled: true };
    expect(shouldShowInstanceBadge(aix, [aix, personal])).toBe(false);
    expect(shouldShowInstanceBadge(personal, [personal, aix])).toBe(false);
    const secondPersonal = { driverKind: codex, enabled: true };
    expect(shouldShowInstanceBadge(personal, [personal, secondPersonal, aix])).toBe(true);
  });
});
