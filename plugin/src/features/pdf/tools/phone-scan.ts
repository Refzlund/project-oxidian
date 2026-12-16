import { Platform, requireApiVersion } from 'obsidian'

/*
	*Scan to PDF* on phones (design → Scan to PDF, choice 8): Obsidian's own scanner where it has one, which
	Oxidian points to; elsewhere Oxidian's scan screen, which on a phone opens the camera through the file picker.
*/

/**
 * Whether Obsidian has its own document scanner here: its phone app from 1.16 (design → Scan to PDF, choice 8).
 * Elsewhere *Scan to PDF* runs Oxidian's scan screen, which on a phone opens the camera through the file picker.
 *
 * → GOTCHA: that scanner has no command of its own: it is in a note's attachment menu, so it can only be pointed to.
 */
export const obsidianScans = (): boolean => Platform.isMobile && requireApiVersion('1.16.0')

/**
 * What *Scan to PDF* says where Obsidian scans itself: where its scanner is, and what Oxidian adds to the PDF it
 * makes; *Make searchable* only while text recognition is available (`ocrAvailable`).
 */
export function scanPointer(canRecognise: boolean): string {
	const parts = ['Obsidian scans pages as a PDF itself: in a note, use the attachment button of the editing toolbar, or the Insert attachment command.']
	if (canRecognise) parts.push('Make searchable then reads its text.')
	parts.push('To add scanned pages to a PDF, use Organise pages → Scanned page.')
	return parts.join(' ')
}
