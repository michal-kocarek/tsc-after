export function formatCount(
	count: number,
	{ plural, singular }: { plural: string; singular: string },
): string {
	return `${count.toFixed()} ${count === 1 ? singular : plural}`;
}

export function formatSeconds(milliseconds: number): string {
	const seconds = milliseconds / 1000;
	return `${seconds.toString()} ${seconds === 1 ? "second" : "seconds"}`;
}
