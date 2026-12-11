import { propertyLines, type PropValue } from './frontmatter-edit';
import { inkNotePath } from '@oxidian/drawing/ink-day';

/**
 * Widget commands work on a note's text without the widget needing Yjs or a Markdown parser: it names the n-th
 * to-do (and the text it showed, so a to-do that changed since is refused rather than ticking the wrong one).
 * These functions only find where to edit; the vault applies the edit as an ordinary live change.
 */

export interface Edit {
	at: number;
	remove: number;
	insert: string;
}

export interface Task {
	/** Where the box's mark (the space or x between the brackets) is. */
	mark: number;
	done: boolean;
	/** The to-do's text, after the box. */
	text: string;
}

const TASK = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]?)(.*)$/;

/** Every to-do in a note, in order (lines inside code blocks don't count). */
export function tasks(text: string): Task[] {
	const out: Task[] = [];
	let at = 0;
	let fence: string | null = null;
	for (const line of text.split('\n')) {
		const f = /^[ \t]*(`{3,}|~{3,})/.exec(line);
		if (f) fence = fence === null ? f[1][0] : line.trimStart().startsWith(fence) ? null : fence;
		else if (fence === null) {
			const m = TASK.exec(line.replace(/\r$/, ''));
			if (m) out.push({ mark: at + m[1].length, done: m[2] !== ' ', text: m[4] });
		}
		at += line.length + 1;
	}
	return out;
}

export type CommandError = 'not-found' | 'conflict';

/** Ticks or unticks the n-th to-do; `expect` is the text the widget showed for it. */
export function toggleTask(text: string, n: number, done: boolean, expect?: string): Edit | null | CommandError {
	const task = tasks(text)[n];
	if (!task) return 'not-found';
	if (expect !== undefined && task.text.trim() !== expect.trim()) return 'conflict';
	if (task.done === done) return null;
	return { at: task.mark, remove: 1, insert: done ? 'x' : ' ' };
}

/** Adds a to-do after the last one (or at the end of the note). */
export function addTask(text: string, task: string): Edit {
	const line = `- [ ] ${task.replace(/[\r\n]+/g, ' ').trim()}`;
	const all = tasks(text);
	if (all.length) {
		const last = all[all.length - 1];
		const end = text.indexOf('\n', last.mark);
		return end === -1 ? { at: text.length, remove: 0, insert: `\n${line}` } : { at: end, remove: 0, insert: `\n${line}` };
	}
	if (!text) return { at: 0, remove: 0, insert: `${line}\n` };
	return { at: text.length, remove: 0, insert: `${text.endsWith('\n') ? '' : '\n'}${line}\n` };
}

/**
 * @description A new note from a widget: frontmatter from the given properties (lists one item per line), then
 * the body. Values are written as `set-properties` writes them, so both read back the same.
 * @param properties - the note's properties, in order
 * @param body - the text under the frontmatter
 */
export function noteText(properties: Record<string, PropValue>, body = ''): string {
	const keys = Object.keys(properties);
	const yaml = keys.flatMap((k) => propertyLines(k, properties[k])).join('\n');
	return (keys.length ? `---\n${yaml}\n---\n` : '') + body;
}

/**
 * @description The day's Ink note path for an `ink` command, or null when the Ink Folder can't be used.
 * The folder comes from the Calendars note, which anyone who may edit it can type into, so it must pass the
 * check every device-sent path passes (no empty, `.` or `..` part), and hidden folders are refused as for
 * `widgetNotePath`. Slashes around the folder are ignored; an empty folder is the vault root.
 * @param folder - the Calendars note's `Ink Folder`
 * @param day - `YYYY-MM-DD` (the request schema checks it)
 */
export function widgetInkPath(folder: string, day: string): string | null {
	const clean = folder.trim().replace(/^\/+|\/+$/g, '');
	if (clean && clean.split('/').some((p) => !p.trim() || p.trim().startsWith('.'))) return null;
	return inkNotePath(clean, day);
}

/** A widget's new note goes in its folder; the name can't climb out of it or into hidden folders. */
export function widgetNotePath(folder: string, name: string): string | null {
	// Characters no system takes in a name, control characters, then trailing dots and spaces (Windows drops them).
	const clean = (s: string) =>
		s
			.replace(/[\\:*?"<>|#^[\]\u0000-\u001f\u007f]/g, ' ')
			.replace(/\s+/g, ' ')
			.trim()
			.replace(/[. ]+$/, '');
	const reserved = (s: string) => /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s);
	// A part that starts with a dot (.., .obsidian, .hidden) is refused before cleaning could hide it.
	if ([...folder.split('/'), name].some((p) => p.trim().startsWith('.'))) return null;
	const parts = folder.split('/').map(clean).filter(Boolean);
	const file = clean(name.replace(/\//g, ' '));
	if (!file || [...parts, file].some((p) => p === '..' || p.startsWith('.') || reserved(p))) return null;
	return [...parts, `${file}.md`].join('/');
}
