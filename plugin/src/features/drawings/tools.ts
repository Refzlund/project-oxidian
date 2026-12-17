import type { HostTool } from './session.svelte'

/*
	──────────────────────────────
	       The editor's tools
	──────────────────────────────
	The drawing editor's own tools, their keys and the bottom bar's groups, and how a host's tools
	(`DrawingHost.hostTools`, a PDF's text tools) join them. Pure, so the keys can be checked against the
	ones a host means to use.

	→ KEY: `tools` is the only list of the editor's tool keys: the editor picks tools from it, and
	  `clashingKeys` checks a host's keys against it.
	→ NOTE: every letter is taken (by the editor's tools, or by the PDF view's own S, X, U and Z), so
	  tools added since (sticky note, fill) have no bare key; the command palette (Ctrl/Cmd+/) reaches them.
*/

export type Tool = 'select' | 'hand' | 'rectangle' | 'ellipse' | 'diamond' | 'sticky' | 'line' | 'chart' | 'plot' | 'arrow' | 'mindmap' | 'text' | 'table' | 'image' | 'embed' | 'web' | 'mermaid' | 'icon' | 'pen' | 'highlighter' | 'eraser' | 'bucket' | 'frame' | 'comment'

/** What a tool's button shows: built-in or a host's. */
export interface ToolInfo {
	id: string
	/** Obsidian icon id. */
	icon: string
	label: string
	/** The bare key that picks it, lower case; none for a host tool without one. */
	key?: string
}

/** The editor's own tools, with the bare key that picks each (none for the few added once the letters ran out). */
export const tools: readonly (ToolInfo & { id: Tool })[] = [
	{ id: 'select', icon: 'lucide-mouse-pointer-2', label: 'Select', key: 'v' },
	{ id: 'hand', icon: 'lucide-hand', label: 'Move the view', key: 'h' },
	{ id: 'rectangle', icon: 'lucide-square', label: 'Rectangle', key: 'r' },
	{ id: 'ellipse', icon: 'lucide-circle', label: 'Ellipse', key: 'o' },
	{ id: 'diamond', icon: 'lucide-diamond', label: 'Diamond', key: 'd' },
	{ id: 'sticky', icon: 'lucide-sticky-note', label: 'Sticky note' },
	{ id: 'chart', icon: 'lucide-chart-column', label: 'Chart', key: 'q' },
	{ id: 'plot', icon: 'lucide-chart-spline', label: 'Function plot', key: 'y' },
	{ id: 'arrow', icon: 'lucide-move-up-right', label: 'Arrow', key: 'a' },
	{ id: 'line', icon: 'lucide-minus', label: 'Line', key: 'l' },
	{ id: 'mindmap', icon: 'lucide-network', label: 'Mind map', key: 'n' },
	{ id: 'text', icon: 'lucide-type', label: 'Text', key: 't' },
	{ id: 'table', icon: 'lucide-table', label: 'Table', key: 'g' },
	{ id: 'image', icon: 'lucide-image', label: 'Image from the vault', key: 'i' },
	{ id: 'embed', icon: 'lucide-file-text', label: 'Note, block or spreadsheet', key: 'b' },
	{ id: 'web', icon: 'lucide-globe', label: 'Website or video', key: 'w' },
	{ id: 'mermaid', icon: 'lucide-workflow', label: 'Mermaid diagram', key: 'j' },
	{ id: 'icon', icon: 'lucide-smile-plus', label: 'Icon or emoji', key: 'k' },
	{ id: 'pen', icon: 'lucide-pen-tool', label: 'Pen', key: 'p' },
	{ id: 'highlighter', icon: 'lucide-highlighter', label: 'Highlighter', key: 'm' },
	{ id: 'eraser', icon: 'lucide-eraser', label: 'Eraser', key: 'e' },
	// (Click a shape to give it the fill chosen in the style bar.)
	{ id: 'bucket', icon: 'lucide-paint-bucket', label: 'Fill' },
	{ id: 'frame', icon: 'lucide-frame', label: 'Frame', key: 'f' },
	// (C as in Figma, and in the PDF view, which takes this list; Shift+C hides or shows comments. Only where the
	// host shows comments: `DrawingHost.comments`.)
	{ id: 'comment', icon: 'lucide-message-circle-plus', label: 'Comment', key: 'c' }
]

/**
 * A place in the bottom bar, as in Uidini's toolbelt: a group's button shows its tool in use, or its first
 * tool once none of its tools is (no memory of the last one picked, so a key or the button always means the
 * same tool). Its arrow opens a pop-up of the group's tools above it.
 */
export type ToolSlot = { group: string; label: string; tools: string[] } | { tool: string }

/** The editor's own bottom bar. */
export const toolbar: readonly ToolSlot[] = [
	{ group: 'pointer', label: 'Select and move', tools: ['select', 'hand'] },
	{ group: 'shapes', label: 'Shapes', tools: ['rectangle', 'ellipse', 'diamond', 'sticky', 'line', 'chart', 'plot'] },
	{ tool: 'arrow' },
	{ tool: 'mindmap' },
	{ group: 'text', label: 'Text, tables, images, embeds and icons', tools: ['text', 'table', 'image', 'embed', 'web', 'mermaid', 'icon'] },
	{ group: 'pen', label: 'Pen, highlighter, eraser and fill', tools: ['pen', 'highlighter', 'eraser', 'bucket'] },
	{ tool: 'frame' }
	// (The Comment tool isn't a slot: the shared "Add comment" button stands for it, `CommentButton.svelte`.)
]

const builtInIds = new Set<string>(tools.map((t) => t.id))
const builtInKey = new Map(tools.flatMap((t) => (t.key ? [[t.key, t.id] as const] : [])))

/** A host tool's key as the editor compares keys (`KeyboardEvent.key`, lower case). */
const keyOf = (tool: HostTool) => tool.key?.toLowerCase()

/**
 * The keys of host tools that clash: with one of the editor's own tool keys (hidden tools' too, so a key
 * keeps its meaning wherever the editor runs), or with another host tool's. Empty when none do.
 *
 * @example clashingKeys([{ id: 'select-text', icon: '', label: 'Select text', key: 'x' }]) // []
 * @example clashingKeys([{ id: 'stamp', icon: '', label: 'Stamp', key: 'P' }]) // ['p'] (the pen's)
 */
export function clashingKeys(hostTools: readonly HostTool[]): string[] {
	const seen = new Set<string>()
	const clashes = new Set<string>()
	for (const tool of hostTools) {
		const key = keyOf(tool)
		if (!key) continue
		if (builtInKey.has(key) || seen.has(key)) clashes.add(key)
		seen.add(key)
	}
	return [...clashes]
}

/** The ids of host tools that are already taken: by one of the editor's own tools, or by an earlier host tool. */
export function clashingIds(hostTools: readonly HostTool[]): string[] {
	const seen = new Set<string>()
	const clashes = new Set<string>()
	for (const tool of hostTools) {
		if (builtInIds.has(tool.id) || seen.has(tool.id)) clashes.add(tool.id)
		seen.add(tool.id)
	}
	return [...clashes]
}

/**
 * The bottom bar with a host's changes: the tools it hides left out (a group left with none goes; one left
 * with one tool becomes that tool's own button), and its tools joining their group, after the group's own,
 * or as buttons of their own after everything else (no group, or one the editor doesn't have).
 *
 * @param hidden - the editor's own tools to leave out (`DrawingHost.hiddenTools`)
 */
export function toolbarWith(hostTools: readonly HostTool[], hidden: readonly string[]): ToolSlot[] {
	const groups = new Set(toolbar.flatMap((slot) => ('group' in slot ? [slot.group] : [])))
	const slots: ToolSlot[] = []
	for (const slot of toolbar) {
		if (!('group' in slot)) {
			if (!hidden.includes(slot.tool)) slots.push(slot)
			continue
		}
		const joined = [...slot.tools.filter((id) => !hidden.includes(id)), ...hostTools.filter((t) => t.group === slot.group).map((t) => t.id)]
		if (joined.length > 1) slots.push({ ...slot, tools: joined })
		else if (joined.length === 1) slots.push({ tool: joined[0] })
	}
	for (const tool of hostTools) if (!tool.group || !groups.has(tool.group)) slots.push({ tool: tool.id })
	return slots
}

/**
 * The tool a bare key picks (`KeyboardEvent.key`, any case): the editor's own first, unless the host hides
 * it, then the host's. Null when none.
 */
export function toolForKey(key: string, hostTools: readonly HostTool[], hidden: readonly string[]): string | null {
	const wanted = key.toLowerCase()
	const own = builtInKey.get(wanted)
	if (own && !hidden.includes(own)) return own
	return hostTools.find((t) => keyOf(t) === wanted)?.id ?? null
}

/** A tool button's name: its label, and its key when it has one (`Pen (P)`). */
export const toolTitle = (tool: ToolInfo) => (tool.key ? `${tool.label} (${tool.key.toUpperCase()})` : tool.label)

/** What a bare key (no Ctrl, Cmd or Alt) does in the editor: picks a tool, or hides or shows comments. */
export type BareKey = { kind: 'tool'; tool: string } | { kind: 'toggle-comments' }

/**
 * @description What a bare key press does (`KeyboardEvent.key`, any case): Shift+C hides or shows comments
 *   where they're offered, as in Figma, and is never the Comment tool that C alone picks; any other key picks
 *   its tool (`toolForKey`, Shift or not). Null when it does nothing.
 * @param commenting - comments are offered here (the host shows them, and the setting is on)
 * @param hidden - the tools the editor leaves out (the Comment tool too where `commenting` is false)
 * @example bareKey('C', true, [], [], true) // { kind: 'toggle-comments' }
 * @example bareKey('c', false, [], [], true) // { kind: 'tool', tool: 'comment' }
 */
export function bareKey(key: string, shift: boolean, hostTools: readonly HostTool[], hidden: readonly string[], commenting: boolean): BareKey | null {
	if (shift && key.toLowerCase() === 'c' && commenting) return { kind: 'toggle-comments' }
	const tool = toolForKey(key, hostTools, hidden)
	return tool ? { kind: 'tool', tool } : null
}
