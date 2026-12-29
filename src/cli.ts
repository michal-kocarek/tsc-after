import { UserError } from "./common/errors.ts";
import { parseArgs, printError } from "./common/util.ts";
import { help } from "./tasks/help.ts";
import { run } from "./tasks/run.ts";
import { version } from "./tasks/version.ts";
import { watch } from "./tasks/watch.ts";

async function main(): Promise<void> {
	try {
		const args = parseArgs(process.argv.slice(2));

		if (args.values.version) {
			version();
		} else if (args.values.help) {
			help();
		} else if (args.values.watch) {
			await watch(args);
		} else {
			await run(args);
		}
	} catch (error) {
		if (!(error instanceof UserError)) {
			throw error;
		}

		printError(error.message);
	}
}

main().catch((error: unknown) => {
	throw error;
});
