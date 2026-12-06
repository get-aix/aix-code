import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { buildSubscriptionUsageSnapshot } from "./subscriptionUsageSnapshot";

const checkedAt = "2026-09-05T12:00:00.000Z";
const now = Date.parse(checkedAt);
const window = {
  id: "session",
  kind: "session",
  label: "5 hours",
  usedPercent: 40,
  resetsAt: "2026-09-05T12:10:00.000Z",
} as const;
const limits = { checkedAt, windows: [window] };
const deepLink = "t3code-dev://settings/usage?tab=limits";
function provider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", email: "private@example.com" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: limits,
    ...overrides,
  };
}
function presentations(providers: readonly ServerProvider[] = [provider()]) {
  return new Map([
    [
      EnvironmentId.make("env"),
      { entry: { target: { label: "Remote" } }, serverConfig: { providers } },
    ],
  ]);
}

describe("subscription widget snapshots", () => {
  it("uses provider data and its observation time without exposing account emails", () => {
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([provider({ displayName: "private@example.com" })]),
      deepLink,
    );
    expect(snapshot.checkedAt).toBe(now);
    expect(snapshot.providers[0]).toMatchObject({
      name: "Codex",
      windows: [{ remaining: 60 }],
      expiresAt: now + 10 * 60_000,
    });
    expect(snapshot.url).toBe(deepLink);
    expect(JSON.stringify(snapshot)).not.toContain("private@example.com");
  });
  it("keeps AIX profile budgets out of the Codex subscription widget", () => {
    const profile = (name: string) =>
      provider({
        instanceId: ProviderInstanceId.make(`aix-codex-${name}`),
        displayName: `${name} · Codex`,
        usageLimits: {
          checkedAt: new Date(now - 10 * 60_000).toISOString(),
          profileName: name,
          windows: [
            {
              id: `aix-budget:${name}`,
              kind: "other",
              label: "Gateway budget",
              usedPercent: 95,
              resetsAt: window.resetsAt,
            },
          ],
        },
      });
    const nativeAccounts = ["one", "two"].map((name) =>
      provider({
        instanceId: ProviderInstanceId.make(`codex-${name}`),
        auth: { status: "authenticated", email: `${name}@example.com` },
      }),
    );
    const snapshot = buildSubscriptionUsageSnapshot(
      presentations([profile("work"), profile("home"), ...nativeAccounts]),
      deepLink,
    );

    expect(snapshot.checkedAt).toBe(now);
    expect(snapshot.providers[0]).toMatchObject({
      name: "Codex",
      detail: "2 accounts · pooled",
      windows: [{ label: "5 hours", remaining: 60 }],
    });
  });
  it("does not show a Personal placeholder for an AIX-only provider", () => {
    const profile = provider({
      instanceId: ProviderInstanceId.make("aix-codex-work"),
      usageLimits: { checkedAt, profileName: "work", windows: [] },
    });

    expect(buildSubscriptionUsageSnapshot(presentations([profile]), deepLink).providers).toEqual(
      [],
    );
  });

  it("uses the freshest copy of an account across environments before pooling", () => {
    const input = presentations();
    input.set(EnvironmentId.make("other"), {
      entry: { target: { label: "Other" } },
      serverConfig: {
        providers: [
          provider({
            usageLimits: {
              checkedAt: new Date(now + 60_000).toISOString(),
              windows: [{ ...window, usedPercent: 80 }],
            },
          }),
        ],
      },
    });
    const snapshot = buildSubscriptionUsageSnapshot(input, deepLink);
    expect(snapshot.providers[0]?.detail).toBe("Subscription remaining");
    expect(snapshot.providers[0]?.windows[0]?.remaining).toBe(20);
  });
});
