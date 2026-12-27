/*
	──────────────────────────────
	   The dialogs' choices, pure
	──────────────────────────────
	What *Save a copy*, *Save a redacted copy* and *Print* ask (Docs/PDFs (design).md → Saving a copy,
	Redact), their defaults, the copy's file name, and the choices turned into `buildCopy`'s options. No
	Obsidian, no PDF library: the dialogs (`*.svelte`) draw these and the entries (`save-copy.ts`,
	`print.ts`) act on them.

	→ KEY: type-only imports from `write/`: the writing layer is loaded on first use (`save-copy.ts`), so
	  nothing here may pull it into the plugin's start.
*/

import { lookNote, saysLeftOut, saysLook } from '../core/left-out'
import { pageListText } from '../tools/naming'
import type { ExportComment } from '../write/annotations'
import type { CopyInclude, CopyOptions, CopyPassword } from '../write/copy'
import type { CheckName, RedactionCheck } from '../write/redact-check'
import type { WrittenTexts } from './copy-deps'

/** The three dialogs: an annotated copy, a redacted copy, a print. */
export type CopyKind = 'annotated' | 'redacted' | 'print'

/** *What to include*, in the dialog's order, with the words it shows. */
export const includeChoices: readonly { key: keyof CopyInclude; name: string; description?: string }[] = [
	{ key: 'highlights', name: 'Highlights' },
	{ key: 'ink', name: 'Ink', description: 'Pen and highlighter strokes.' },
	{ key: 'shapes', name: 'Shapes', description: 'Rectangles, ellipses, lines, arrows and pictures.' },
	{ key: 'text', name: 'Text boxes' },
	{ key: 'comments', name: 'Comments', description: 'As notes a PDF reader shows, with their replies.' },
	{ key: 'bookmarks', name: 'Bookmarks', description: 'As entries in the outline.' },
	{ key: 'snippets', name: 'Snippets', description: 'Signatures, stamps and other placed snippets.' },
	{ key: 'fields', name: 'Form values', description: 'What you typed into the PDF’s own form.' },
	{ key: 'covers', name: 'Cleared areas' },
	{ key: 'pieces', name: 'Moved parts of pages', description: 'Where you put them. Their originals are painted over; the text underneath stays in the file and can be copied out.' },
	{ key: 'redactions', name: 'Redactions', description: 'Removed from the copy, which is checked before it is written.' }
]

/** The rows a dialog shows of them: a print can't redact (it writes no file to check), and has no text under anything. */
export const includeRows = (kind: CopyKind): (typeof includeChoices)[number][] =>
	includeChoices.flatMap((row) => {
		if (kind !== 'print') return [row]
		if (row.key === 'redactions') return []
		return [row.key === 'pieces' ? { ...row, description: 'Where you put them, their originals painted over.' } : row]
	})

/** The design's defaults: everything but comments (*Saving a copy*). */
export function defaultInclude(kind: CopyKind = 'annotated'): CopyInclude {
	const include = Object.fromEntries(includeChoices.map((choice) => [choice.key, choice.key !== 'comments'])) as unknown as CopyInclude
	// A redacted copy applies the marks only, to the pages as they were made to be (moved parts where they were put); a
	// print can't check a redaction against a file it never writes.
	if (kind === 'redacted') for (const key of Object.keys(include) as (keyof CopyInclude)[]) include[key] = key === 'redactions' || key === 'pieces'
	if (kind === 'print') include.redactions = false
	return include
}

/** What the person typed about the original's password (sorted by `copy-passwords.ts` before use). */
export interface PasswordChoices {
	/** Keep the copy protected like the original (the default, per the design), or write it open. */
	keep: boolean
	/** The original's open password ('' for a file that opens without one, or while it isn't known). */
	open: string
	/** Its owner (permissions) password: needed to keep its limits; without it they are lost. */
	owner: string
}

/** Everything a dialog asks. */
export interface CopyChoices {
	include: CopyInclude
	mode: CopyOptions['mode']
	outside: CopyOptions['outside']
	covers: CopyOptions['covers']
	password: PasswordChoices
	/** The copy's file name, as typed. */
	fileName: string
}

/** The choices a dialog opens with. */
export function defaultChoices(kind: CopyKind, pdfName: string, knownPassword = ''): CopyChoices {
	return {
		include: defaultInclude(kind),
		mode: kind === 'print' ? 'flatten' : 'editable',
		outside: 'grow',
		covers: 'paint',
		password: { keep: true, open: knownPassword, owner: '' },
		fileName: kind === 'print' ? '' : copyName(pdfName, kind === 'redacted' ? 'redacted' : 'annotated')
	}
}

/**
 * The original's password as `buildCopy` takes it; undefined for an unprotected original. A copy written
 * open may be opened with the owner password when the open one isn't known; one that keeps the
 * protection needs the open password itself (`passwordProblem`).
 */
export function copyPassword(choices: PasswordChoices, encrypted: boolean): CopyPassword | undefined {
	if (!encrypted) return undefined
	if (!choices.keep) return { drop: true, open: choices.open || choices.owner }
	return { keep: { user: choices.open, ...(choices.owner ? { owner: choices.owner } : {}) } }
}

/**
 * Why the passwords don't do yet, in words; null when they do.
 *
 * @param needsOpenPassword - the original doesn't open without a password
 */
export function passwordProblem(kind: CopyKind, needsOpenPassword: boolean, choices: PasswordChoices): string | null {
	if (!needsOpenPassword) return null
	if (!choices.open && !choices.owner) return 'Type the PDF’s password.'
	// A copy keeping the protection keeps the open password, so the owner password alone won't do.
	if (kind !== 'print' && choices.keep && !choices.open) return 'That is its owner password. Type the password it opens with too, so the copy keeps it.'
	return null
}

/**
 * The choices as `buildCopy`'s options. A print is always flattened with its pages grown, and its password
 * dropped: its bytes go to the printer, never to a file.
 *
 * @param encrypted - the original is password-protected
 * @param comments - the threads on the PDF's pages, when the comments system gives them
 */
export function copyOptions(kind: CopyKind, choices: CopyChoices, encrypted: boolean, comments: ExportComment[] = []): CopyOptions {
	const print = kind === 'print'
	return {
		include: { ...choices.include },
		mode: print ? 'flatten' : choices.mode,
		outside: print ? 'grow' : choices.outside,
		covers: choices.covers,
		password: copyPassword(print ? { ...choices.password, keep: false } : choices.password, encrypted),
		comments
	}
}

/*
	──────────────────────────────
	         The file name
	──────────────────────────────
*/

/** A PDF's name without its extension: `Paper.pdf` → `Paper`. */
const stem = (name: string) => name.replace(/\.pdf$/i, '')

/** The copy's default name: `Paper (annotated).pdf`, `Paper (redacted).pdf`. */
export const copyName = (pdfName: string, what: 'annotated' | 'redacted') => `${stem(pdfName)} (${what}).pdf`

/** Characters a file name can't hold on some system Obsidian runs on, or that break a link to it. */
const forbidden = /[\\/:*?"<>|#^[\]]/g

/**
 * A typed file name made safe: forbidden characters become spaces, runs of spaces one, and `.pdf` is added
 * when missing. Empty when nothing usable is left.
 */
export function cleanFileName(typed: string): string {
	const name = stem(typed.replace(forbidden, ' ').replace(/\s+/g, ' ').trim()).replace(/^\.+/, '').trim()
	return name ? `${name}.pdf` : ''
}

/**
 * A path in `folder` for `fileName` that nothing has: the name itself, else ` 2`, ` 3`… before `.pdf`.
 *
 * @param exists - whether a file or folder has that path in the vault
 */
export function freePath(folder: string, fileName: string, exists: (path: string) => boolean): string {
	const prefix = folder && folder !== '/' ? `${folder}/` : ''
	const base = stem(fileName)
	for (let n = 1; ; n++) {
		const path = `${prefix}${base}${n === 1 ? '' : ` ${n}`}.pdf`
		if (!exists(path)) return path
	}
}

/**
 * What to say of the values in the texts of a copy, or of pictures of the PDF's pages: the pages with one that wasn't
 * ready, and, of files, which others may see as they lie beside the PDF, that they hold values of other notes.
 */
export function textNotes(kind: CopyKind | 'pictures', { notReady, fromOtherNotes }: WrittenTexts): string[] {
	const notes = [...notReady].sort((a, b) => a - b).map((page) => lookNote(page, 'a value in a text there wasn’t ready yet, so it’s missing. Try again in a little while.', kind === 'pictures' ? 'the PDF' : undefined))
	if (fromOtherNotes && kind !== 'print') notes.push(kind === 'pictures' ? 'The pictures hold values from other notes, for anyone who opens them to read.' : 'The copy holds values from other notes, for anyone who opens it to read.')
	return notes
}

/** What to say before printing: where to look at the pages, and the marks they won't have. Null when there's neither (how others look on paper isn't worth stopping for). */
export function printNotice(notes: readonly string[]): string | null {
	const missing = notes.filter(saysLeftOut)
	const lines = [...notes.filter(saysLook), ...(missing.length ? ['Not on the printed pages:', ...missing] : [])]
	return lines.length ? lines.join('\n') : null
}

/*
	──────────────────────────────
	       The check, in words
	──────────────────────────────
*/

/** Each part of the redaction check as the dialog names it. */
export const checkTitles: Record<CheckName, string> = {
	'nothing-visible': 'Nothing visible under a mark',
	'nothing-hidden': 'Nothing hidden under a mark',
	'nothing-left-behind': 'Nothing left behind in the file'
}

/** What was seen of a copy beside its check: page numbers. */
export interface SeenPages {
	/** Those that show marked words in another place too. */
	elsewhere: number[]
	/** Those whose words may be in a picture or drawn as shapes, which only the person can read. */
	pictured: number[]
	/** The pages' text couldn't be searched, so words recognised in pictures weren't looked for. */
	isUnsearched?: boolean
}

/** What to say of the pages that show marked words in another place too; null when none does. */
export function elsewhereNote({ elsewhere }: SeenPages): string | null {
	if (!elsewhere.length) return null
	const pages = elsewhere.length === 1 ? `Page ${elsewhere[0]} shows` : `Pages ${pageListText(elsewhere)} show`
	return `${pages} words you marked in another place too, where no mark covers them, and there they can still be read in the copy. Mark them there as well, or use Redact every match.`
}

/** What to say of the pages whose words may be in a picture; null when there are none. */
export function picturedNote({ pictured, isUnsearched }: SeenPages): string | null {
	if (isUnsearched) return 'The pages’ text couldn’t be searched for the words you marked. Read the copy yourself before you give it to anyone.'
	if (!pictured.length) return null
	const [pages, them] = pictured.length === 1 ? [`page ${pictured[0]}`, 'it'] : [`pages ${pageListText(pictured)}`, 'them']
	return `On ${pages}, words may be in a picture or drawn as shapes, where the ones you marked can’t all be looked for. Read ${them} yourself before you give the copy to anyone.`
}

/** What to say of the pages the check couldn't read; null when it read all. */
export function unreadNote({ unread }: RedactionCheck): string | null {
	if (!unread.length) return null
	const [pages, they, them] = unread.length === 1 ? [`Page ${unread[0]}`, 'it has', 'it'] : [`Pages ${pageListText(unread)}`, 'they have', 'them']
	return `${pages} couldn’t be checked for the words you marked: ${they} letters that can’t be told, as their font doesn’t say what they are or their part of the file can’t be read. Read ${them} yourself before you give the copy to anyone.`
}

/** The parts of the check that passed (the dialog lists only these as done), and those that didn't, with why. */
export function checkSummary(check: RedactionCheck, seen: SeenPages): { passed: string[]; failed: { title: string; problems: string[] }[] } {
	const done = check.checks.filter((c) => c.status === 'passed' && !(c.name === 'nothing-left-behind' && seen.elsewhere.length))
	const isPartial = check.unread.length + seen.pictured.length > 0 || !!seen.isUnsearched
	return {
		passed: done.map((c) => (c.name === 'nothing-left-behind' && isPartial ? 'Nothing left behind in what could be read of the file' : checkTitles[c.name])),
		failed: check.checks.filter((c) => c.status !== 'passed').map((c) => ({ title: checkTitles[c.name], problems: c.status === 'not-run' ? ['It couldn’t run.', ...c.problems] : c.problems }))
	}
}
