import type { ProjectScope } from "@t3tools/contracts/project";
import { T, useGT } from "gt-react";

import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

export interface ProviderScopeChoice {
  readonly scope: ProjectScope;
  readonly profileId?: string | undefined;
}

/** Chooses between the user's own providers and the ones an aix profile manages. */
export function ProviderScopeFilter({
  scope,
  profiles,
  profileId,
  onChange,
}: {
  readonly scope: ProjectScope;
  readonly profiles: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  readonly profileId: string | undefined;
  readonly onChange: (choice: ProviderScopeChoice) => void;
}) {
  const gt = useGT();
  return (
    <div className="flex min-w-0 flex-col gap-2 border-b border-border/50 p-2">
      <ToggleGroup
        aria-label={gt`Provider scope`}
        variant="segmented"
        value={[scope]}
        onValueChange={([next]) => {
          if (next === "personal" || next === "work") onChange({ scope: next, profileId });
        }}
      >
        <Toggle value="personal">
          <T>Personal</T>
        </Toggle>
        <Toggle value="work">
          <T>Work</T>
        </Toggle>
      </ToggleGroup>
      {scope === "work" ? (
        <Select
          value={profileId}
          onValueChange={(next) => {
            if (next) onChange({ scope, profileId: next });
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Work profile`}>
            <SelectValue>
              {profiles.find((profile) => profile.id === profileId)?.label ?? gt`Select profile`}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup align="start" alignItemWithTrigger={false}>
            {profiles.map((profile) => (
              <SelectItem key={profile.id} value={profile.id}>
                {profile.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}
    </div>
  );
}
