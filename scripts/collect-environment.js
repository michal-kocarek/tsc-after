import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function getDiskSpace(dirPath) {
	try {
		const { bavail, blocks, bsize } = fs.statfsSync(dirPath);
		return {
			availableBytes: bavail * bsize,
			totalBytes: blocks * bsize,
		};
	} catch (error) {
		return { error: error.message };
	}
}

function getRealpaths(filePath) {
	const result = {};
	for (const [name, realpath] of [
		["javascript", fs.realpathSync],
		["native", fs.realpathSync.native],
	]) {
		try {
			result[name] = realpath(filePath);
		} catch (error) {
			result[name] = { error: error.message };
		}
	}
	return result;
}

function isCaseInsensitive(dirPath) {
	let probeDir;
	try {
		probeDir = fs.mkdtempSync(path.join(dirPath, ".ci-case-probe-"));
		const filePath = path.join(probeDir, "CaseProbe");
		fs.writeFileSync(filePath, "");
		return fs.existsSync(path.join(probeDir, "caseprobe"));
	} catch (error) {
		return { error: error.message };
	} finally {
		if (probeDir) {
			fs.rmSync(probeDir, { force: true, recursive: true });
		}
	}
}

const cpus = os.cpus();
const tscAfterNodeExecutable =
	process.env.TSC_AFTER_NODE_EXECUTABLE || process.execPath;
let tscAfterNodeVersion;
try {
	tscAfterNodeVersion = execFileSync(tscAfterNodeExecutable, ["--version"], {
		encoding: "utf8",
		timeout: 10_000,
	}).trim();
} catch (error) {
	tscAfterNodeVersion = { error: error.message };
}

let installedTypeScriptVersion;
try {
	installedTypeScriptVersion = JSON.parse(
		fs.readFileSync(
			path.join(process.cwd(), "node_modules", "typescript", "package.json"),
			"utf8",
		),
	).version;
} catch (error) {
	installedTypeScriptVersion = { error: error.message };
}

const tmpDir = os.tmpdir();
const report = {
	capturedAt: new Date().toISOString(),
	node: {
		matrixVersion: process.env.TSC_AFTER_EXPECTED_NODE_VERSION || "default",
		runtimeExecutable: process.execPath,
		runtimeVersion: process.version,
		tscAfterExecutable: tscAfterNodeExecutable,
		tscAfterVersion: tscAfterNodeVersion,
	},
	paths: {
		caseInsensitive: {
			tmpDir: isCaseInsensitive(tmpDir),
			workspace: isCaseInsensitive(process.cwd()),
		},
		cwd: process.cwd(),
		temp: process.env.TEMP,
		tmp: process.env.TMP,
		tmpDir,
		tmpDirRealpaths: getRealpaths(tmpDir),
	},
	runner: {
		arch: process.env.RUNNER_ARCH,
		imageOS: process.env.ImageOS,
		imageVersion: process.env.ImageVersion,
		name: process.env.RUNNER_NAME,
		os: process.env.RUNNER_OS,
		temp: process.env.RUNNER_TEMP,
		workspace: process.env.GITHUB_WORKSPACE,
	},
	typescript: {
		installedVersion: installedTypeScriptVersion,
		matrixVersion:
			process.env.TSC_AFTER_EXPECTED_TYPESCRIPT_VERSION || "default",
	},
	worker: {
		availableParallelism: os.availableParallelism(),
		cpuCount: cpus.length,
		cpuModels: [...new Set(cpus.map(({ model }) => model))],
		diskSpace: {
			tmpDir: getDiskSpace(tmpDir),
			workspace: getDiskSpace(process.cwd()),
		},
		freeMemoryBytes: os.freemem(),
		loadAverage: os.loadavg(),
		totalMemoryBytes: os.totalmem(),
		uptimeSeconds: os.uptime(),
	},
};

console.log(JSON.stringify(report, null, 2));
