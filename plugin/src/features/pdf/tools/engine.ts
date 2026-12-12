/*
	──────────────────────────────
	      The tools over bytes
	──────────────────────────────
	Each tool as a function of a PDF's bytes and its options, with no vault and no window: what the
	dialogs call, and what the tests run end to end on the write corpus. The writers (`write/*`) are
	reached through `import()`, so pdf-lib loads only when a tool first runs.

	→ KEY: an encrypted input never leaves a tool open by accident. Every call says what happens to its
	  password: kept (`keepPassword`, encrypted again like the input) or dropped on purpose
	  (`dropPassword`), as `write/encrypt.ts` `PasswordChoice` asks (it refuses an encrypted input that
	  says neither). `passwordChoice` is the one place that decides it.
	→ NOTE: the options objects are built as variables rather than literals, so they satisfy the write
	  layer's options type whether or not it has `dropPassword` yet (it lands with the fail-closed change).
*/

import type { PageNumber, UserRect } from '../core/types'
import type { PasswordOptions, Passwords } from '../write/encrypt'
import type { ReencodeImage, Preset } from '../write/compress'
import type { MergeInput, OrganiseStep, PageChoice, PageMap, PageNumberOptions, SplitPlan, WatermarkOptions } from '../write/pages'

/** How a tool opens an input and protects its output, as every writer takes it. */
export interface ToolPasswords {
	/** The input's open (or owner) password. */
	password?: string
	/** Encrypt the output like the input, with these passwords. */
	keepPassword?: Passwords
	/** Write the output without a password, on purpose. */
	dropPassword?: boolean
}

/**
 * What a tool does about an input's password.
 *
 * @param encrypted - whether the input has one
 * @param known - its passwords, as far as the person gave them
 * @param keep - keep it on the output (the default everywhere but *Remove password*)
 */
export function passwordChoice(encrypted: boolean, known: { user: string; owner?: string } | undefined, keep: boolean): ToolPasswords {
	if (!encrypted) return {}
	const password = known?.owner || known?.user
	// A PDF with an empty open password is encrypted only for its limits; without the owner password they
	// can't be kept (the write layer refuses to try), so the copy is written open, as the dialog says.
	const nothingToKeep = !known?.user && !known?.owner
	if (!keep || nothingToKeep) return { password, dropPassword: true }
	return { password, keepPassword: { user: known?.user ?? '', ...(known?.owner ? { owner: known.owner } : {}) } }
}

/** What a page tool returns: the new bytes and each old page's new number (null: gone). */
export interface PagesOutput {
	bytes: Uint8Array
	map: PageMap
}

/** *Organise pages*: the steps applied. */
export async function organise(bytes: Uint8Array, steps: OrganiseStep[], passwords: ToolPasswords): Promise<PagesOutput> {
	const { organisePages } = await import('../write/pages')
	return organisePages(bytes, steps, passwords)
}

/** *Rotate pages*: each chosen page turned clockwise by `by`. */
export async function rotate(bytes: Uint8Array, pages: PageNumber[], by: 90 | 180 | 270, passwords: ToolPasswords): Promise<PagesOutput> {
	return organise(bytes, [{ kind: 'rotate', pages, by }], passwords)
}

/** *Crop*: the visible box set on the chosen pages; `previous` is what *Remove crop* restores. */
export async function crop(bytes: Uint8Array, pages: PageChoice, box: UserRect, passwords: ToolPasswords): Promise<PagesOutput & { previous: Record<PageNumber, UserRect> }> {
	const { cropPages } = await import('../write/pages')
	return cropPages(bytes, pages, box, passwords)
}

/** *Remove crop*: the boxes kept before the crop put back. */
export async function removeCrop(bytes: Uint8Array, previous: Record<PageNumber, UserRect>, passwords: ToolPasswords): Promise<PagesOutput> {
	const { restoreCrops } = await import('../write/pages')
	return restoreCrops(bytes, previous, passwords)
}

/** *Page numbers*. */
export async function pageNumbers(bytes: Uint8Array, numbering: PageNumberOptions, passwords: ToolPasswords): Promise<PagesOutput> {
	const { addPageNumbers } = await import('../write/pages')
	return addPageNumbers(bytes, numbering, passwords)
}

/** *Watermark*. */
export async function watermark(bytes: Uint8Array, mark: WatermarkOptions, passwords: ToolPasswords): Promise<PagesOutput> {
	const { addWatermark } = await import('../write/pages')
	return addWatermark(bytes, mark, passwords)
}

/** *Split*: the parts in order, each with its pages and its page map from the original. */
export async function split(bytes: Uint8Array, plan: SplitPlan, passwords: ToolPasswords) {
	const { splitPdf } = await import('../write/pages')
	return splitPdf(bytes, plan, passwords)
}

/** What the merged file's protection is when some inputs had a password. */
export interface MergeProtection {
	/** Protect the merged file with this password. */
	protect?: PasswordOptions
	/** Write it without one, on purpose. */
	dropPasswords?: boolean
}

/** `mergePdfs` as it is once the fail-closed change lands: with its output's protection. */
type MergeWithProtection = (inputs: MergeInput[], options?: MergeProtection) => Promise<{ bytes: Uint8Array; maps: PageMap[] }>

/** *Merge*: the inputs joined in order, and each input's page map into the merged file. */
export async function merge(inputs: MergeInput[], protection: MergeProtection) {
	const { mergePdfs } = await import('../write/pages')
	// → NOTE: the cast is for the write layer before its fail-closed change, whose `mergePdfs` takes one argument.
	return (mergePdfs as MergeWithProtection)(inputs, protection)
}

/** *Add a password*: AES-256, with an owner password and limits when given. */
export async function protect(bytes: Uint8Array, options: PasswordOptions, currentPassword?: string): Promise<Uint8Array> {
	const { addPassword } = await import('../write/encrypt')
	return addPassword(bytes, options, currentPassword)
}

/** *Remove password*: the open or owner password opens it; the copy has none and no limits. */
export async function unprotect(bytes: Uint8Array, password: string): Promise<Uint8Array> {
	const { removePassword } = await import('../write/encrypt')
	return removePassword(bytes, password)
}

/** *Compress*: a smaller copy, or the same bytes reported as not smaller. */
export async function compress(bytes: Uint8Array, preset: Preset, reencode: ReencodeImage, passwords: ToolPasswords) {
	const { compressPdf } = await import('../write/compress')
	return compressPdf(bytes, preset, reencode, passwords)
}

/** A PDF's page count and top-level outline headings (for *Split at headings*), read with pdf-lib. */
export async function pdfShape(bytes: Uint8Array, password?: string): Promise<{ pages: number; headings: { title: string; page: number }[] }> {
	const { openForWrite } = await import('../write/load')
	const { readOutline } = await import('../write/objects')
	const { doc } = await openForWrite(bytes, password)
	// The same headings `splitPdf` splits at, so the dialog's preview names the parts it will write.
	const headings = readOutline(doc).flatMap((item) => (item.target ? [{ title: item.title, page: item.target.page + 1 }] : []))
	return { pages: doc.getPageCount(), headings }
}
