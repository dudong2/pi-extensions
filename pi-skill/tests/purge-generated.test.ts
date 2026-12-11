import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SkillStore } from "../src/store.ts";
import {
  applyIndependentWorks,
  candidate,
  document,
  validation,
} from "./fixtures.ts";

async function fixture(t: test.TestContext) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "pi-skills-purge-")),
  );
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const project = path.join(root, "work");
  await fs.mkdir(project);
  let day = 0;
  const now = () => new Date(Date.UTC(2026, 0, 1 + day));
  const store = new SkillStore(path.join(root, "agent"), now);
  const task = (id: string) => ({
    sessionId: "session",
    requestId: id,
    startedAt: now().toISOString(),
  });
  const capture = (name: string, scope = candidate.scope) =>
    store.capture({ ...candidate, name, scope }, project, document, task(name));
  return {
    project,
    store,
    task,
    capture,
    advance: () => {
      day++;
    },
  };
}

test("reviewed purge permanently removes generated active and draft projections in one scope only", async (t) => {
  const f = await fixture(t);
  const active = await f.capture("active-generated");
  const draft = await f.capture("draft-generated");
  const global = await f.capture("global-generated", "global");
  f.advance();
  await f.store.validate(active.id, f.project, validation, "session");
  await applyIndependentWorks(f.store, active.id, f.project, f.task);
  const file = f.store.skillPath(active, f.project);
  await fs.access(file);
  const meta = f.store.catalogPath(f.project, "project");
  const globalMeta = f.store.catalogPath(f.project, "global");
  const before = await fs.readFile(meta);
  const globalBefore = await fs.readFile(globalMeta);
  const preview = await f.store.purgeGenerated(f.project, "project");
  assert.deepEqual(preview.deleted, [active.id, draft.id]);
  assert.deepEqual(await fs.readFile(meta), before);
  assert.ok(preview.planId);
  assert.deepEqual(
    await f.store.purgeGenerated(f.project, "project", preview.planId),
    preview,
  );
  for (const p of [file, f.store.candidatePath(draft, f.project)]) {
    await assert.rejects(fs.access(p), { code: "ENOENT" });
  }
  assert.deepEqual(await fs.readFile(globalMeta), globalBefore);
  assert.deepEqual(
    (await f.store.list(f.project)).map((skill) => skill.id),
    [global.id],
  );
});

test("purge preserves adopted, edited, and custom files and rejects a changed plan", async (t) => {
  const f = await fixture(t);
  const removable = await f.capture("removable");
  const edited = await f.capture("hand-edited");
  const extra = await f.capture("with-custom-files");
  const editedFile = f.store.candidatePath(edited, f.project);
  await fs.appendFile(editedFile, "\n");
  const extraFile = path.join(
    path.dirname(f.store.candidatePath(extra, f.project)),
    "custom.txt",
  );
  await fs.writeFile(extraFile, "Keep this supporting note.");
  const manual = path.join(
    f.project,
    ".agents",
    "skills",
    "adopted-manual",
    "SKILL.md",
  );
  await fs.mkdir(path.dirname(manual), { recursive: true });
  await fs.writeFile(
    manual,
    "---\nname: adopted-manual\ndescription: An existing procedure\n---\n\nKeep this manual skill.\n",
  );
  const adopted = await f.store.adopt(
    { ...candidate, name: "adopted-manual" },
    f.project,
    manual,
    "Explicit adoption.",
  );
  const manualBefore = await fs.readFile(manual);
  const preview = await f.store.purgeGenerated(f.project, "project");
  assert.deepEqual(preview.deleted, [removable.id]);
  assert.deepEqual(
    new Set(preview.protected.map((x) => x.id)),
    new Set([edited.id, extra.id, adopted.id]),
  );
  assert.ok(preview.planId);
  const newlyCreated = await f.capture("outside-old-plan");
  await assert.rejects(
    f.store.purgeGenerated(f.project, "project", preview.planId),
    /plan changed/,
  );
  await fs.access(f.store.candidatePath(removable, f.project));
  const updated = await f.store.purgeGenerated(f.project, "project");
  assert.ok(updated.planId);
  await f.store.purgeGenerated(f.project, "project", updated.planId);
  assert.deepEqual(await fs.readFile(manual), manualBefore);
  assert.equal(
    await fs.readFile(extraFile, "utf8"),
    "Keep this supporting note.",
  );
  await fs.access(editedFile);
  await assert.rejects(
    fs.access(f.store.candidatePath(newlyCreated, f.project)),
    { code: "ENOENT" },
  );
});
