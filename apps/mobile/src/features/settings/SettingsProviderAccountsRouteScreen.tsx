import { newProviderEnvironments, newProviderOptions } from "@t3tools/client-runtime/new-provider";
import { resolveProviderSettingsHierarchy } from "@t3tools/client-runtime/provider-settings-hierarchy";
import { useMessages, T, useGT } from "gt-react-native";
import {
  type ProviderAccountRow,
  providerCellKey,
  providerRowNote,
  providerRowVersion,
  providersReadOnlyNote,
} from "@t3tools/client-runtime/providers-matrix";
import { useNavigation } from "@react-navigation/native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ProviderIcon } from "../../components/ProviderIcon";
import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { useMobileEnvironmentScope } from "../environment-scope/useMobileEnvironmentScope";
import { EnvironmentMatrix } from "./components/EnvironmentMatrix";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { AddProviderSheet } from "./AddProviderSheet";
import { TextGeneratorsSection } from "./TextGeneratorsSection";
import { ProvidersAdvancedSection } from "./ProvidersAdvancedSection";
import { UpdateAllProviders } from "./UpdateAllProviders";
import { UsageSourcesSection } from "./UsageSourcesSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import { useProviderAccounts } from "./providers";
import { pushSettingsPage } from "./settings-navigation";

/** Settings → Providers: every account once, with its state on each environment. */
export function SettingsProviderAccountsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const environmentMenu = useSettingsEnvironmentMenu();
  const { scopeConfigPending } = useSettingsEnvironmentFilter();
  const { environments, online, rows: allRows, projectSelected } = useProviderAccounts();
  const { activeScope } = useMobileEnvironmentScope();
  const [scope, setScope] = useState(activeScope);
  const [profileId, setProfileId] = useState<string>();
  const hierarchy = resolveProviderSettingsHierarchy({
    entries: allRows.flatMap((row) => {
      const [cell] = row.cells;
      if (cell === undefined) return [];
      return {
        row,
        instanceId: cell.instance.instanceId,
        driverKind: cell.instance.driver,
        enabled: cell.enabled,
        aixProfile: cell.provider?.aixProfile,
        aixProfileLabel:
          cell.provider?.aixProfileLabel ?? cell.instance.explicitInstance?.aixProfileLabel,
      };
    }),
    scope,
    profileId,
  });
  const rows = hierarchy.visibleEntries.map(({ row }) => row);
  const { featured, more, agents } = newProviderOptions(
    newProviderEnvironments(online, projectSelected),
  );
  // The gateway sync owns aix profiles, so only Personal takes new providers.
  const canAdd =
    hierarchy.scope === "personal" && featured.length + more.length + agents.length > 0;
  const readOnly = providersReadOnlyNote(online);
  const [adding, setAdding] = useState(false);
  const insets = useSafeAreaInsets();
  const open = (row: ProviderAccountRow) => {
    const [cell, ...others] = row.cells;
    if (cell !== undefined && others.length === 0) {
      pushSettingsPage(navigation, "SettingsProvider", {
        environmentId: cell.environment.environmentId,
        instanceId: cell.instance.instanceId,
      });
    } else {
      pushSettingsPage(navigation, "SettingsProviderEnvironments", { accountKeys: row.keys });
    }
  };
  return (
    <SettingsScreen title={gt`Providers`} menus={[environmentMenu]}>
      <ScreenScrollView
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {online.length === 0 ? (
          <Text className="text-foreground-muted">
            {scopeConfigPending ? (
              <T>Loading…</T>
            ) : projectSelected ? (
              gt`Select a project with a checkout on a connected environment.`
            ) : (
              <T>Select a connected environment.</T>
            )}
          </Text>
        ) : (
          <>
            {projectSelected ? null : (
              <UpdateAllProviders
                // A failure belongs to the environments it ran on.
                key={environments.map(({ environmentId }) => environmentId).join()}
                environments={online}
              />
            )}
            {hierarchy.hasAixProfiles ? (
              <View className="gap-2">
                <SegmentedControl
                  options={[
                    { value: "personal", label: gt`Personal` },
                    { value: "work", label: gt`Work` },
                  ]}
                  selected={hierarchy.scope}
                  onSelect={setScope}
                  size="compact"
                />
                {hierarchy.scope === "work" ? (
                  <Menu
                    title={gt`Work profile`}
                    actions={hierarchy.profiles.map((profile) => ({
                      id: profile.id,
                      title: profile.label,
                      state: hierarchy.profileId === profile.id ? "on" : "off",
                    }))}
                    onPressAction={({ nativeEvent }) => setProfileId(nativeEvent.event)}
                  >
                    <ControlPill
                      variant="pill"
                      label={
                        hierarchy.profiles.find(({ id }) => id === hierarchy.profileId)?.label ??
                        gt`Select profile`
                      }
                    />
                  </Menu>
                ) : null}
              </View>
            ) : null}
            <EnvironmentMatrix
              rows={rows}
              environments={online}
              renderIcon={(row) => <ProviderAccountIcon row={row} />}
              aside={(row) => providerRowVersion(row, m)}
              note={(row) => providerRowNote(row, m)}
              onOpen={open}
              {...(readOnly === undefined ? {} : { footer: m(readOnly) })}
            >
              {rows.length > 0 ? null : (
                <Text textRole="body" className="px-4 py-3 text-foreground-muted">
                  {online.some(({ config }) => config === null)
                    ? gt`Loading…`
                    : hierarchy.scope === "work"
                      ? gt`No providers in this profile.`
                      : gt`No providers configured.`}
                </Text>
              )}
              {canAdd ? (
                <SettingsActionRow
                  icon="plus"
                  label={gt({ context: "verb, adds a provider" })`Add provider`}
                  onPress={() => setAdding(true)}
                />
              ) : null}
            </EnvironmentMatrix>
          </>
        )}
        <UsageSourcesSection
          environments={environments}
          online={online}
          hidden={online.length === 0 || projectSelected}
        />
        <TextGeneratorsSection
          environments={environments}
          online={online}
          hidden={online.length === 0 || projectSelected}
        />
        {projectSelected ? null : <ProvidersAdvancedSection online={online} />}
      </ScreenScrollView>
      {adding ? (
        <AddProviderSheet
          environments={environments}
          // The sheet has left by now, so the new account's page can open.
          onClose={(added, environmentIds) => {
            setAdding(false);
            const [environmentId, ...others] = environmentIds;
            if (added === null || environmentId === undefined || !navigation.isFocused()) return;
            const { instanceId } = added;
            if (others.length === 0) {
              pushSettingsPage(navigation, "SettingsProvider", { environmentId, instanceId });
            } else {
              pushSettingsPage(navigation, "SettingsProviderEnvironments", {
                accountKeys: environmentIds.map((id) => providerCellKey(id, instanceId)),
              });
            }
          }}
        />
      ) : null}
    </SettingsScreen>
  );
}

/** An account's provider logo, with a dot in its accent color. */
function ProviderAccountIcon({ row }: { readonly row: ProviderAccountRow }) {
  return (
    <View>
      <ProviderIcon provider={row.driver} iconUrl={row.iconUrl} size={22} />
      {row.accentColor === undefined ? null : (
        <View
          className="absolute -right-1 -bottom-1 size-2.5 rounded-full"
          style={{ backgroundColor: row.accentColor }}
        />
      )}
    </View>
  );
}
