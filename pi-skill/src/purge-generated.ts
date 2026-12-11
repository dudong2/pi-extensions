import { getAgentDir } from "@earendil-works/pi-coding-agent";
import path from "node:path";
import { projectRoot, SkillStore } from "./store.ts";

const usage =
  "Usage: npm run purge-generated -- --preview <global|project> <absolute-cwd>\n" +
  "       npm run purge-generated -- --apply <global|project> <absolute-cwd> <plan-id>";

async function run(args: string[]) {
  const [mode, scope, cwd, planId] = args;
  if (mode === "--help" && args.length === 1) {
    process.stdout.write(`${usage}\n`);
    return;
  }
  if (
    (scope !== "global" && scope !== "project") ||
    !cwd ||
    !path.isAbsolute(cwd) ||
    !(
      (mode === "--preview" && args.length === 3) ||
      (mode === "--apply" &&
        args.length === 4 &&
        /^[a-f0-9]{64}$/.test(planId ?? ""))
    )
  ) {
    throw new Error(usage);
  }
  const store = new SkillStore(await projectRoot(getAgentDir()));
  const result = await store.purgeGenerated(
    await projectRoot(cwd),
    scope,
    mode === "--apply" ? planId : undefined,
  );
  const { deleted, protected: protectedFiles, planId: reviewed } = result;
  process.stdout.write(
    `${JSON.stringify({
      mode: mode === "--apply" ? "applied" : "preview",
      scope,
      planId: reviewed,
      ...(mode === "--apply" ? { deleted } : { wouldDelete: deleted }),
      protected: protectedFiles,
    })}\n`,
  );
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
}
