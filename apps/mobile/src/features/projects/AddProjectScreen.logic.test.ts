import { describe, expect, it } from "vite-plus/test";

import { mobileProjectScopeInput } from "./AddProjectScreen.logic";

describe("mobileProjectScopeInput", () => {
  it("omits project scope unless both the platform and server support it", () => {
    expect(mobileProjectScopeInput(true, { projectOrganization: true }, "work")).toEqual({});
    expect(mobileProjectScopeInput(false, { projectScope: true }, "work")).toEqual({});
  });

  it("includes scope when the platform and server both support it", () => {
    expect(mobileProjectScopeInput(true, { projectScope: true }, "work")).toEqual({
      scope: "work",
    });
  });
});
