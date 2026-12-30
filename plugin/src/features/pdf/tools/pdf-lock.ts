/*
	──────────────────────────────
	  One page tool per PDF at a time
	──────────────────────────────
	A page tool that rewrites a PDF in place, or trashes it after a merge or split, holds the PDF from before it
	deals with the notes kept on demand until its links have followed. Another page tool on the same PDF (from
	a second pane, a dialog, or the sidebar's *Organise pages*) is refused at once, before it asks or writes
	anything (design → When pages change, links follow).

	→ KEY: `replaceInPlace`'s check (the bytes are still the ones the tool read) can't do this alone. Two tools
	  that wait on the same notes' downloads are released by sync's one queue within a step of each other, and
	  both then pass the check before either writes.
	→ NOTE: held for this window only; Obsidian runs every pane, dialog and the sidebar in one process, so a
	  module-level set reaches them all.
*/

import { whileWorking } from '../../../shared/held-work'

/** The PDFs a page tool is changing now, by the vault path each had when the tool took it. */
const changing = new Set<string>()

/** Another page tool is changing the PDF: this one wrote nothing. */
export class PdfBusy extends Error {
	constructor(name: string) {
		super(`Another tool is changing ${name}. Nothing was written: try again once it has finished.`)
		this.name = 'PdfBusy'
	}
}

/**
 * Runs `change` holding the PDFs, so no other page tool can change them until it ends (or throws).
 *
 * @param pdfs - the files the tool rewrites or trashes
 * @throws PdfBusy, before `change` runs, when another page tool holds one of them
 */
export async function holdingPdfs<T>(pdfs: readonly { path: string; name: string }[], change: () => Promise<T>): Promise<T> {
	const busy = pdfs.find((pdf) => changing.has(pdf.path))
	if (busy) throw new PdfBusy(busy.name)
	// The paths as they are now: a rename while the tool runs mustn't leave the old one held.
	const paths = [...new Set(pdfs.map((pdf) => pdf.path))]
	for (const path of paths) changing.add(path)
	try {
		return await whileWorking('a PDF being changed', change)
	} finally {
		for (const path of paths) changing.delete(path)
	}
}
