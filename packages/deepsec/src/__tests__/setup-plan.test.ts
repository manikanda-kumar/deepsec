import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildSetupPlan } from "../setup/plan.js";

describe("headless setup plan", () => {
  it("is read-only and ready once a model is chosen", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "deepsec-plan-"));
    fs.writeFileSync(path.join(root, "index.ts"), "export const value = 1;\n");
    const workspace = path.join(root, ".deepsec");

    const plan = await buildSetupPlan({
      workspaceDir: workspace,
      projectRoot: root,
      projectId: "app",
      model: "local/glm-5.3-flash",
      agent: "pi",
      modelRoute: { mode: "custom", provider: "local", baseUrl: "http://gpu-host:8000/v1" },
    });

    expect(plan.type).toBe("plan");
    expect(plan.ready).toBe(true);
    expect(plan.repository.files).toBe(1);
    expect(plan.workspace.exists).toBe(false);
    expect(plan.missingInputs).toEqual([]);
    expect(plan.documentation).toMatchObject({
      skill: path.join(workspace, "node_modules", "deepsec", "SKILL.md"),
      gettingStarted: path.join(
        workspace,
        "node_modules",
        "deepsec",
        "dist",
        "docs",
        "getting-started.md",
      ),
    });
    expect(fs.existsSync(workspace)).toBe(false);
  });

  it("asks for a model profile when no model is given", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "deepsec-plan-"));
    const plan = await buildSetupPlan({
      workspaceDir: path.join(root, ".deepsec"),
      projectRoot: root,
      projectId: "app",
    });
    expect(plan.ready).toBe(false);
    expect(plan.missingInputs).toEqual(["model.profile"]);
  });
});
