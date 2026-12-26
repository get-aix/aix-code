import { describe, expect, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { Project } from "@t3tools/contracts/project";
import * as Effect from "effect/Effect";

import { projectMutationOperation } from "./ProjectMutation.ts";

const projectId = ProjectId.make("project-1");
const deletedProject: Project = {
  id: projectId,
  title: "kh-frontend",
  workspaceRoot: "/workspace/kh-frontend",
  repositoryIdentity: null,
  faviconPath: null,
  defaultModelSelection: null,
  defaultThreadEnvMode: null,
  autoPull: false,
  projectIcon: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: "2026-01-01T00:00:00.000Z",
};

describe("projectMutationOperation", () => {
  it.effect("forwards a scope update to the project service", () =>
    Effect.gen(function* () {
      let updatedScope: string | undefined;
      yield* projectMutationOperation(
        {
          create: () => Effect.die("unused"),
          update: (input) =>
            Effect.sync(() => {
              updatedScope = input.scope;
              return deletedProject;
            }),
          delete: () => Effect.die("unused"),
        },
        {
          type: "project.update",
          commandId: CommandId.make("move-project-to-work"),
          projectId,
          scope: "work",
        },
      );

      expect(updatedScope).toBe("work");
    }),
  );
});
