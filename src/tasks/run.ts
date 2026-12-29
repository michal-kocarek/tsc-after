import { displayPath, realpath } from "../common/paths.ts";
import { loadProject } from "../common/project.ts";
import { type ParsedCliArgs, print } from "../common/util.ts";
import { applyCycle, planCycle, reportCycle } from "../cycle.ts";

export async function run(args: ParsedCliArgs): Promise<void> {
	const cwd = realpath(process.cwd());
	const project = await loadProject(args.values.project, cwd);
	print(`Using tsconfig: ${displayPath(cwd, project.configFilePath)}`);

	const { dry, noClean, verbose } = args.values;
	const result = applyCycle(planCycle(args, project, cwd), {
		dry,
		noClean,
		watch: undefined,
	});
	reportCycle(result, cwd, {
		dry,
		hasCopyEntries: args.copyEntries.length > 0,
		noClean,
		printSummary: print,
		verbose,
	});
}
