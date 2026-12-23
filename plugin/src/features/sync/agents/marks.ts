/*
	──────────────────────────────
	  AI access in the file explorer
	──────────────────────────────
	A folder an agent changed something in during the last two minutes, or has taken for itself, says "AI" with the name and
	colour of the access it came in through, in Obsidian's file explorer and in Notebook Navigator: one generated stylesheet keyed on the rows' `data-path`,
	as the Sharing marks are (`sharing/guards.ts`), so re-rendered rows keep it and nobody's DOM is touched.

	→ KEY: names, colours and paths come from others. Names and paths go through `cssString`; a colour is used only when it
	  is `#rrggbb`, and nothing else reaches the stylesheet.
*/

import type { Agent, Claim } from '@oxidian/protocol'
import { cssString } from '../sharing/guards'
import { above } from './folders'

/** What a folder's row carries. */
export interface FolderMark {
	/** '' is the top of the vault, which has no row. */
	folder: string
	text: string
	/** As it came: `marksCss` checks it. */
	color: string
}

/**
 * @description One mark per folder: with which access it's taken or worked in. Two in one folder share a mark, in the
 *   first one's colour.
 * @param agents - as the server listed them: what's in `working` is what it says is being worked in now
 */
export function folderMarks(agents: readonly Pick<Agent, 'name' | 'color' | 'working' | 'ended'>[], claims: readonly Claim[]): FolderMark[] {
	const byFolder = new Map<string, { folder: string; names: string[]; color: string }>()
	const add = (folder: string, name: string, color: string) => {
		if (!folder) return
		const key = folder.toLowerCase()
		const mark = byFolder.get(key) ?? { folder, names: [], color }
		if (!mark.names.includes(name)) mark.names.push(name)
		byFolder.set(key, mark)
	}
	for (const claim of claims) add(claim.folder, claim.name, claim.color)
	for (const agent of agents) if (agent.ended === null) for (const work of agent.working) add(work.folder, agent.name, agent.color)
	return [...byFolder.values()].map((m) => ({ folder: m.folder, text: marked(m.names.join(', ')), color: m.color }))
}

/** The names on a mark, which says it's an AI unless the name does already ("AI 2"). */
const marked = (names: string) => (/^AI\b/.test(names) ? names : `AI: ${names}`)

/** A colour as the stylesheet takes it: the theme's own when it isn't `#rrggbb`. */
export const safeColor = (color: string) => (/^#[0-9a-f]{6}$/i.test(color) ? color : 'var(--text-accent)')

/**
 * @description The stylesheet for the marks. A folder that can't be seen because one above it is closed is shown on the
 *   closed one, so an agent working deep inside isn't missed (the closed folder's own mark wins).
 */
export function marksCss(marks: readonly FolderMark[]): string {
	const own = new Set(marks.map((m) => m.folder.toLowerCase()))
	const rules: string[] = []
	const closed = new Map<string, FolderMark>()
	for (const mark of marks) for (const up of above(mark.folder)) if (up && !own.has(up.toLowerCase()) && !closed.has(up.toLowerCase())) closed.set(up.toLowerCase(), { ...mark, folder: up })
	// The same width whatever the name: a long one is cut short rather than pushing the folder's own name out.
	const body = (mark: FolderMark) =>
		`{ content: "${cssString(mark.text)}"; display: inline-block; vertical-align: bottom; margin-inline-start: 6px; padding-inline-start: 5px; border-inline-start: 3px solid ${safeColor(mark.color)}; font-size: var(--font-ui-smaller); font-weight: var(--font-normal); color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 12em; }`
	const at = (folder: string) => `[data-path="${cssString(folder)}"]`
	for (const mark of marks) rules.push(`.nav-folder-title${at(mark.folder)}::after, .nn-navitem[data-drag-type="folder"]${at(mark.folder)} .nn-navitem-name::after ${body(mark)}`)
	for (const mark of closed.values())
		rules.push(`.nav-folder.is-collapsed > .nav-folder-title${at(mark.folder)}::after, .nn-navitem[data-drag-type="folder"][aria-expanded="false"]${at(mark.folder)} .nn-navitem-name::after ${body(mark)}`)
	return rules.join('\n')
}
