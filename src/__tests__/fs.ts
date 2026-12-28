import {
	lstat,
	mkdir,
	readdir,
	readFile,
	readlink,
	writeFile,
} from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";

export async function pathExists(filePath: string): Promise<boolean> {
	try {
		await lstat(filePath);
		return true;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return false;
		}

		throw error;
	}
}

export async function readIfExists(
	filePath: string,
): Promise<string | undefined> {
	try {
		return await readFile(filePath, "utf8");
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "ENOENT") {
			return undefined;
		}

		throw error;
	}
}

export async function readTree(
	dirPath: string,
): Promise<Record<string, string>> {
	const entries = await readdir(dirPath, {
		recursive: true,
		withFileTypes: true,
	});
	const tree: Record<string, string> = {};

	for (const entry of entries) {
		const filePath = join(entry.parentPath, entry.name);
		const relativePath = relative(dirPath, filePath).split(sep).join("/");

		if (entry.isSymbolicLink()) {
			tree[relativePath] = `symlink:${await readlink(filePath)}`;
		} else if (entry.isFile()) {
			tree[relativePath] = await readFile(filePath, "utf8");
		}
	}

	return tree;
}

export function toPlatformSep(value: string): string {
	return value.replaceAll("/", sep);
}

export async function writeJson(
	projectDir: string,
	relativePath: string,
	value: unknown,
): Promise<void> {
	const filePath = join(projectDir, relativePath);
	await mkdir(dirname(filePath), { recursive: true });
	await writeFile(filePath, JSON.stringify(value));
}
