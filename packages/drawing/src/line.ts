import { flatFields, nestedTooDeep } from '@oxidian/metadata';

/**
 * @description A line of a drawing as what it holds. One nested too deep to be written again counts as one that isn't JSON, so the
 *   drawing keeps its text (`ParsedDrawing.broken`).
 * @throws SyntaxError for a line that isn't JSON, or is nested too deep
 */
export function readLine(line: string): unknown {
	if (nestedTooDeep(line)) throw new SyntaxError('This line is nested too deep.');
	return JSON.parse(line);
}

/**
 * @description What still counts of a drawing's own line that is nested too deep (`readLine`): its settings that aren't nested
 *   (`flatFields`), as the shape of a day isn't. Never its `elements`: the line stays as it is, and they would be there twice.
 * @returns null for a line that isn't JSON, or isn't the drawing's own
 */
export function settingsOf(line: string): Record<string, unknown> | null {
	const own = flatFields(line);
	// (A line with an id is a shape's, whatever else of it is nested.)
	if ('id' in own || !('version' in own)) return null;
	const { elements: _stay, ...settings } = own;
	return settings;
}
