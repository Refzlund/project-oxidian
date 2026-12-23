/**
 * @description What of an error may go into the log: its kind and where it happened. Never its message, which may quote
 *   what stands in somebody's note.
 */
export function kindAndPlace(error: unknown): string {
	if (!(error instanceof Error)) return 'Not an error that was thrown.';
	// (The stack begins with the message, which may have lines of its own that read as places: "at Anna's".)
	const { name, message, stack = '' } = error;
	const said = stack.indexOf(message);
	const frames = said < 0 ? [] : stack.slice(said + message.length).split('\n').filter((line) => /^\s*at /.test(line));
	return [name, ...frames.slice(0, 6)].join('\n');
}
