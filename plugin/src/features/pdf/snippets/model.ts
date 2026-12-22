import { drawingProperty, frontmatterEnd, hasDrawingFlag, readDrawingNote } from '../../drawings/format'
import type { DrawingElement } from '../../drawings/model'

/*
	──────────────────────────────
	          Snippets
	──────────────────────────────
	A snippet is something dropped onto pages often: a signature, initials, a stamp, a date (design → Snippets
	and signatures). Each is a drawing note in the snippets folder (`settings.pdf.snippetsFolder`), so it syncs
	and is edited in the drawing view; its kind follows from what it holds.

	→ NOTE: a note in the folder that isn't a drawing note (no `oxidian-drawing` property) isn't a snippet, nor
	  is an empty drawing: the palette lists only what can be placed.
*/

/** What a snippet holds: pen strokes (a signature), text (may hold `{{date}}`), or a picture (a photographed signature). */
export type SnippetKind = 'drawn' | 'text' | 'image'

/** One snippet, as read from its note. */
export interface Snippet {
	/** The note's vault path (it identifies the snippet). */
	path: string
	/** The note's name without `.md`: what the palette shows. */
	name: string
	kind: SnippetKind
	/** Its drawing's elements, in the drawing's own units (pixels at 100%). */
	elements: DrawingElement[]
}

/** A snippet's kind from its elements: a picture makes it an image, texts alone a text, anything else drawn. */
export function kindOf(elements: readonly DrawingElement[]): SnippetKind {
	if (elements.some((el) => el.type === 'image')) return 'image'
	if (elements.length && elements.every((el) => el.type === 'text')) return 'text'
	return 'drawn'
}

/** A folder setting as a vault path: no slashes at the ends; `''` for the vault's root. */
export const folderPath = (folder: string) => folder.trim().replace(/^\/+|\/+$/g, '')

/** Whether a path is a note directly or deeper inside the folder. */
export function inFolder(path: string, folder: string): boolean {
	const root = folderPath(folder)
	return path.toLowerCase().endsWith('.md') && (root === '' || path.startsWith(`${root}/`))
}

/**
 * The snippet a note is, or null when it isn't one (not a drawing note, or nothing in it).
 * @param frontmatter - the note's properties as Obsidian read them; null to read the flag from `text`
 */
export function snippetOf(path: string, text: string, frontmatter: Record<string, unknown> | null = null): Snippet | null {
	const flagged = frontmatter ? hasDrawingFlag(frontmatter) : flaggedInText(text)
	if (!flagged) return null
	const { drawing } = readDrawingNote(text)
	if (!drawing.elements.length) return null
	const name = path.replace(/^.*\//, '').replace(/\.md$/i, '')
	return { path, name, kind: kindOf(drawing.elements), elements: drawing.elements }
}

/** Whether a note's own frontmatter (read from its text) flags it as a drawing note. */
function flaggedInText(text: string): boolean {
	const frontmatter = text.slice(0, frontmatterEnd(text))
	const value = new RegExp(`^${drawingProperty}[ \\t]*:[ \\t]*(.*)$`, 'im').exec(frontmatter)?.[1].trim().replace(/^["']|["']$/g, '')
	return value !== undefined && value !== '' && value.toLowerCase() !== 'false' && value.toLowerCase() !== 'null'
}

/** Snippets in the palette's order: by name, ignoring case and accents, then by path. */
export function sortSnippets(snippets: readonly Snippet[]): Snippet[] {
	return [...snippets].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || a.path.localeCompare(b.path))
}

/**
 * The signature *Sign* places: the one chosen (`preferred`, a note path), else the first snippet named
 * "Signature" (any case), else null (the person makes one first).
 */
export function defaultSignature(snippets: readonly Snippet[], preferred?: string | null): Snippet | null {
	const chosen = preferred ? snippets.find((s) => s.path === preferred) : undefined
	return chosen ?? sortSnippets(snippets).find((s) => s.name.trim().toLowerCase() === 'signature') ?? null
}

/** Whether a snippet is named as a signature: *Signature*, *Signature 2*, *Signature (short)*. */
const namedSignature = (snippet: Snippet) => /^\s*signature\b/i.test(snippet.name)

/** What *Sign* can sign with, the default first: every snippet drawn or a picture, and texts named as signatures. */
export function signatureChoices(snippets: readonly Snippet[], preferred?: string | null): Snippet[] {
	const first = defaultSignature(snippets, preferred)
	const rest = sortSnippets(snippets).filter((s) => s !== first && (s.kind !== 'text' || namedSignature(s)))
	return first ? [first, ...rest] : rest
}

/**
 * Where a new snippet named `name` goes in the folder: `Folder/Name.md`, or `Folder/Name 2.md` and on when
 * taken. Characters a file name can't hold are left out.
 */
export function snippetPath(folder: string, name: string, taken: (path: string) => boolean): string {
	const root = folderPath(folder)
	const safe = name.replace(/[\\/:*?"<>|#^[\]]/g, '').trim() || 'Snippet'
	const base = `${root ? `${root}/` : ''}${safe}`
	let path = `${base}.md`
	for (let n = 2; taken(path); n++) path = `${base} ${n}.md`
	return path
}
