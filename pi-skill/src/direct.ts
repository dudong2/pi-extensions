import path from "node:path";
import {
  defineTool,
  getAgentDir,
  loadSkillsFromDir,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { assertSafe, DocumentSchema, Name } from "./lifecycle.ts";
import { projectRoot, SkillStore } from "./store.ts";

const Parameters = Type.Object(
  {
    name: Name,
    scope: Type.Optional(
      Type.Union([Type.Literal("project"), Type.Literal("global")]),
    ),
    document: DocumentSchema,
    whyNew: Type.String({ minLength: 1, maxLength: 2000 }),
    verificationEvidence: Type.String({ minLength: 1, maxLength: 3000 }),
  },
  { additionalProperties: false },
);

export const DIRECT_GUIDELINES = [
  "Normally save nothing. Save a skill only for a user-requested or clearly reusable, non-obvious procedure with a specific step people tend to miss and a successful verification you actually observed.",
  "Multiple tool calls, one-off decisions and generic runbooks are not reasons to save. Do not save summaries, personal facts, or secrets.",
  "Check for overlapping loaded skills, rules or scripts before saving. If one already covers the workflow, reuse it rather than creating another skill.",
  "Prefer project scope. Use global scope only for a procedure that genuinely applies across repositories. A saved skill never grants permission to run its procedure.",
];

export default function directSkills(pi: ExtensionAPI): void {
  const store = new SkillStore(getAgentDir());
  const created = new Map<string, string | null>();
  const namesByProject = new Map<string, ReadonlySet<string>>();
  const legacyResources = `${path.join(store.root, "pi-skills", "resources")}${path.sep}`;

  pi.on("resources_discover", async (event) => {
    const cwd = await projectRoot(event.cwd);
    return { skillPaths: await store.discoveryPaths(cwd) };
  });
  pi.on("before_agent_start", async (event, ctx) => {
    const cwd = await projectRoot(ctx.cwd);
    const visible = (event.systemPromptOptions.skills ?? []).filter(
      (skill) => !skill.filePath.startsWith(legacyResources),
    );
    const names = new Set(visible.map((skill) => skill.name));
    const alreadyListed = new Set(visible.map((skill) => skill.filePath));
    for (const [file, owner] of created) {
      if ((owner !== null && owner !== cwd) || alreadyListed.has(file))
        continue;
      const { skills } = loadSkillsFromDir({
        dir: path.dirname(file),
        source: "pi-skill",
      });
      for (const skill of skills) {
        if (skill.filePath !== file || names.has(skill.name)) continue;
        visible.push(skill);
        names.add(skill.name);
      }
    }
    namesByProject.set(cwd, names);
    event.systemPromptOptions.skills = visible;
  });

  pi.registerTool(
    defineTool({
      name: "skill_save",
      label: "Save a verified procedure",
      description:
        "Save a rare, reusable, verified procedure directly as a native SKILL.md. Provide what is not already covered and the verification you actually observed. Does not create a candidate or overwrite an existing skill.",
      promptSnippet: "Save only a verified procedure worth reusing as SKILL.md",
      promptGuidelines: DIRECT_GUIDELINES,
      parameters: Parameters,
      executionMode: "sequential",
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: false,
      },
      async execute(
        _callId,
        { name, scope = "project", document, whyNew, verificationEvidence },
        signal,
        _update,
        ctx,
      ) {
        signal?.throwIfAborted();
        if (
          !ctx.sessionManager
            .getBranch()
            .some(
              (entry) =>
                entry.type === "message" && entry.message.role === "user",
            )
        )
          throw new Error("A real user request is required to save a skill.");
        if (!whyNew.trim() || !verificationEvidence.trim())
          throw new Error(
            "Direct save requires a non-duplicate reason and observed verification.",
          );
        assertSafe({ whyNew, verificationEvidence });
        const cwd = await projectRoot(ctx.cwd);
        const commandNames = pi
          .getCommands()
          .filter((command) => command.source === "skill")
          .map((command) => command.name.replace(/^skill:/, ""));
        const existingNames = [
          ...(namesByProject.get(cwd) ?? []),
          ...commandNames,
        ];
        signal?.throwIfAborted();
        const file = await store.saveDirect(
          cwd,
          name,
          scope,
          document,
          existingNames,
        );
        created.set(file, scope === "global" ? null : cwd);
        return {
          content: [{ type: "text", text: `Saved native skill: ${file}` }],
          details: { path: file, scope },
        };
      },
    }),
  );
}
