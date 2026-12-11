import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  createAgentSession,
  DefaultResourceLoader,
  loadSkillsFromDir,
  SessionManager,
  SettingsManager,
  type ResourcesDiscoverResult,
} from "@earendil-works/pi-coding-agent";
import { SkillStore } from "../src/store.ts";
import {
  candidate,
  document,
  validation,
  applyIndependentWorks,
} from "./fixtures.ts";

test("Pi's real TypeScript extension loader and skill parser accept the package", async (t) => {
  const temp = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "pi-skills-loader-")),
  );
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = temp;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
  });
  const loader = new DefaultResourceLoader({
    cwd: temp,
    agentDir: temp,
    settingsManager: SettingsManager.inMemory(),
    additionalExtensionPaths: [
      fileURLToPath(new URL("../index.ts", import.meta.url)),
    ],
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noContextFiles: true,
    noPromptTemplates: true,
  });
  await loader.reload();
  const result = loader.getExtensions();
  assert.deepEqual(result.errors, []);
  assert.equal(result.extensions.length, 1);
  const extension = result.extensions[0];
  const save = extension.tools.get("skill_save")?.definition;
  assert.ok(save);
  assert.equal(extension.tools.has("skill_manage"), false);
  assert.equal(extension.tools.has("skill_promote"), false);
  result.runtime.getCommands = () => [];
  const handler = extension.handlers.get("resources_discover")?.[0];
  assert.ok(handler);
  const discover = async () =>
    (await handler(
      { type: "resources_discover", cwd: temp, reason: "reload" },
      {},
    )) as ResourcesDiscoverResult;
  assert.deepEqual((await discover()).skillPaths, []);
  const store = new SkillStore(temp);
  const skill = await store.consider({ ...candidate, scope: "global" }, temp);
  await store.draft(skill.id, temp, document);
  await store.validate(skill.id, temp, validation, "loader-test");
  await applyIndependentWorks(store, skill.id, temp);
  const [skillPath] = (await discover()).skillPaths ?? [];
  assert.ok(skillPath);
  const loaded = loadSkillsFromDir({
    dir: path.join(temp, "skills"),
    source: "pi-skills-test",
  });
  assert.deepEqual(loaded.diagnostics, []);
  assert.equal(loaded.skills[0]?.name, candidate.name);
  await store.retire(skill.id, temp, "deprecated", "Fixture retired.");
  assert.deepEqual((await discover()).skillPaths, []);

  const sessionManager = SessionManager.inMemory(temp);
  const { session } = await createAgentSession({
    cwd: temp,
    agentDir: temp,
    settingsManager: SettingsManager.inMemory(),
    resourceLoader: loader,
    sessionManager,
  });
  t.after(() => session.dispose());
  const ctx = session.extensionRunner.createToolContext("save", undefined);
  const args = {
    name: "direct-verified-procedure",
    document,
    whyNew: "No existing procedure compares both dependency graphs.",
    verificationEvidence:
      "The reference fixture proved both graph outputs match.",
  };
  const run = (values = args) =>
    save.execute("save", values, undefined, undefined, ctx);
  await assert.rejects(run(), /real user request/);
  sessionManager.appendMessage({
    role: "user",
    content: "Save the procedure if verified.",
    timestamp: Date.now(),
  });
  await assert.rejects(
    run({ ...args, verificationEvidence: "  " }),
    /observed verification/,
  );
  const saved = await run();
  const folder = path.join(temp, ".pi", "skills", args.name);
  const file = path.join(folder, "SKILL.md");
  assert.deepEqual(saved.details, { path: file, scope: "project" });
  assert.deepEqual(await fs.readdir(folder), ["SKILL.md"]);
  assert.match(await fs.readFile(file, "utf8"), /pi-skills-direct:/);
  assert.ok(
    !(await store.list(temp)).some(
      (record) => record.candidate.name === args.name,
    ),
  );
  await assert.rejects(run(), /cannot be overwritten/);

  const before = extension.handlers.get("before_agent_start")?.[0];
  assert.ok(before);
  const compose = async (cwd: string) => {
    const options = { skills: [] as { name: string }[] };
    await before(
      { type: "before_agent_start", systemPromptOptions: options },
      { cwd },
    );
    return options.skills.map((item) => item.name);
  };
  assert.deepEqual(await compose(temp), [args.name]);
  assert.deepEqual(await compose(os.homedir()), []);
});
