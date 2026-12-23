/**
 * @description What of an error may go into the log: its kind and where it happened. Never its message, which may quote
 *   what stands in somebody's note.
 */
export function kindAndPlace(error: unknown): string {
	if (!(error instanceof Error)) return 'Not an error that was thrown.';
	const frames = (error.stack ?? '').split('\n').filter((line) => /^\s*at /.test(line));
	return [error.name, ...frames.slice(0, 6)].join('\n');
}
