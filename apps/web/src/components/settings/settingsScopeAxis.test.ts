import { describe, expect, it } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeProjectScopeLabels,
} from "./settingsScopeAxis";

describe("settings scope axes", () => {
  it("labels project scopes only once any project is Work", () => {
    const personal = { scope: "personal" } as SidebarProjectSnapshot;
    const work = { scope: "work" } as SidebarProjectSnapshot;
    const unscoped = {} as SidebarProjectSnapshot;

    expect(settingsScopeProjectScopeLabels([personal, unscoped])(personal)).toBeNull();
    const label = settingsScopeProjectScopeLabels([personal, work, unscoped]);
    expect([label(personal), label(work), label(unscoped)]).toEqual([
      "Personal",
      "Work",
      "Personal",
    ]);
  });

  it("drops a checkout narrowing from older links when either axis changes", () => {
    const checkout = { project: "app", checkout: "app@first", machine: "first" };
    expect(selectEnvironmentAxis(checkout, "second")).toEqual({
      project: "app",
      machine: "second",
    });
    expect(selectProjectAxis(checkout, "app")).toEqual({ project: "app", machine: "first" });
  });
});
