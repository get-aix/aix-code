import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { formatContextWindowTokens } from "../../lib/contextWindow";

/** Refreshes run one at a time, and only against an environment that can answer. */
export function canStartAixCatalogRefresh(
  environmentId: EnvironmentId | null,
  refreshingInstanceId: ProviderInstanceId | null,
): environmentId is EnvironmentId {
  return environmentId !== null && refreshingInstanceId === null;
}

/** A cancelled refresh was the user's own doing, so only a real failure is reported. */
export function aixCatalogRefreshFailed(result: AtomCommandResult<unknown, unknown>): boolean {
  return result._tag === "Failure" && !isAtomCommandInterrupted(result);
}

export function aixCatalogStatus(
  provider: ServerProvider,
  aixProfile = provider.aixProfile,
  resolve: MessageResolver = mSource,
):
  | { readonly kind: "current" }
  | { readonly kind: "warning" | "stale" | "unavailable"; readonly message: string }
  | null {
  if (!aixProfile) return null;
  const message = provider.message?.trim();
  if (provider.status === "error") {
    return {
      kind: "unavailable",
      message: message || resolve(msg("The aix catalog is unavailable.")),
    };
  }
  if (provider.status === "warning" && message?.toLowerCase().includes("aix catalog stale")) {
    return {
      kind: "stale",
      message,
    };
  }
  if (provider.status === "warning") {
    return {
      kind: "warning",
      message: message || resolve(msg("The aix provider needs attention.")),
    };
  }
  return { kind: "current" };
}

const usdPerMillion = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

export function catalogMetadataRows(
  metadata: ServerProvider["models"][number]["catalogMetadata"],
  resolve: MessageResolver = mSource,
  locale?: string,
): ReadonlyArray<{ readonly label: string; readonly value: string }> {
  const unknown = resolve(msg("Unknown"));
  const price = (value: number | undefined) =>
    value === undefined
      ? unknown
      : resolve(msg`${{ price: usdPerMillion.format(value) }} / 1M tokens`);
  const tokens = (value: number) =>
    resolve(msg`${{ count: formatContextWindowTokens(value, locale) }} tokens`);
  const efforts = metadata?.reasoning?.efforts;
  return [
    { label: resolve(msg("Family")), value: metadata?.family ?? unknown },
    {
      label: resolve(msg("Context window")),
      value: metadata?.contextTokens === undefined ? unknown : tokens(metadata.contextTokens),
    },
    {
      label: resolve(msg("Max output")),
      value: metadata?.maxOutputTokens === undefined ? unknown : tokens(metadata.maxOutputTokens),
    },
    { label: resolve(msg("Input")), value: price(metadata?.pricing?.inputPerMillionTokens) },
    { label: resolve(msg("Output")), value: price(metadata?.pricing?.outputPerMillionTokens) },
    {
      label: resolve(msg("Reasoning")),
      value: efforts?.length ? efforts.join(", ") : unknown,
    },
  ];
}
