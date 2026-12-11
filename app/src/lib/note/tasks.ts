/*
	To-dos in a note's text, counted EXACTLY as the server's `server/src/core/widgets.ts` counts them,
	because `toggle-task` names a to-do by its index. A different count ticks the wrong line.

	→ KEY: same regex, same fence rule, run over the WHOLE text (frontmatter included), as the server does.
*/

/** One `- [ ]` / `- [x]` to-do. */
export interface Task {
	/** Where the box's mark (the space or x) is in the text. */
	mark: number
	/** Its 0-based line in the text. */
	line: number
	done: boolean
	/** The text after the box. */
	text: string
}

const TASK = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])(\][ \t]?)(.*)$/

/** Every to-do in a note, in order (lines inside code fences don't count). */
export function tasks(text: string): Task[] {
	const out: Task[] = []
	let at = 0
	let fence: string | null = null
	text.split('\n').forEach((line, index) => {
		const f = /^[ \t]*(`{3,}|~{3,})/.exec(line)
		if (f) fence = fence === null ? f[1][0] : line.trimStart().startsWith(fence) ? null : fence
		else if (fence === null) {
			const m = TASK.exec(line.replace(/\r$/, ''))
			if (m) out.push({ mark: at + m[1].length, line: index, done: m[2] !== ' ', text: m[4] })
		}
		at += line.length + 1
	})
	return out
}

/** The text with the n-th to-do ticked or unticked; null when there is no such to-do. */
export function toggleTaskText(text: string, n: number, done: boolean): string | null {
	const task = tasks(text)[n]
	if (!task) return null
	return text.slice(0, task.mark) + (done ? 'x' : ' ') + text.slice(task.mark + 1)
}

/** The text with a to-do added after the last one (or at the end), as the server's `addTask` does. */
export function addTaskText(text: string, task: string): string {
	const line = `- [ ] ${task.replace(/[\r\n]+/g, ' ').trim()}`
	const all = tasks(text)
	if (all.length) {
		const end = text.indexOf('\n', all[all.length - 1].mark)
		return end === -1 ? `${text}\n${line}` : `${text.slice(0, end)}\n${line}${text.slice(end)}`
	}
	if (!text) return `${line}\n`
	return `${text}${text.endsWith('\n') ? '' : '\n'}${line}\n`
}
