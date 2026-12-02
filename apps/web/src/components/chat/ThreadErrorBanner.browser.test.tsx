import { AIX_CODEX_START_FAILURE } from "@t3tools/shared/orchestrationV2ThreadError";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";
import { ThreadErrorBanner } from "./ThreadErrorBanner";

it("resumes a failed AIX Work turn from its error banner", async () => {
  const resume = vi.fn();
  const error = "The aix Code server could not load the selected Work key.";
  await using screen = await render(
    <ThreadErrorBanner
      error={error}
      errorCode={AIX_CODEX_START_FAILURE}
      onRetryAixStart={resume}
    />,
  );

  await expect.element(screen.getByText(error)).toBeVisible();
  await screen.getByRole("button", { name: "Resume" }).click();
  expect(resume).toHaveBeenCalledOnce();
});

it("does not present the AIX resume action for unrelated failures", async () => {
  await using screen = await render(
    <ThreadErrorBanner error="The provider stopped." errorCode="other" onRetryAixStart={vi.fn()} />,
  );

  await expect.element(screen.getByRole("button", { name: "Resume" })).not.toBeInTheDocument();
});
