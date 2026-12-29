import { merge3, rebaseWords } from '@oxidian/content';

/*
	──────────────────────────────
	   Merges a feature owns
	──────────────────────────────
	A note no editor holds is merged by sync when it changed on this disk and in its document at once (the
	server's changes arrived before the disk's edit was read in): line by line (`merge3`), and a conflict copy
	when lines clash. A note whose text has a structure of its own (a PDF's companion annotations, a sheet)
	can merge better: a feature registers its merge for the paths it owns, and sync asks it first.

	→ KEY: only that merge is a feature's. Changes from two devices to one note's document are merged by Yjs,
	  letter by letter, and by whole lines where a line is a shape, a cell or a mark of the note's own
	  (`ownRecordLinesOf`); and a note an editor holds is merged by its view. Nor do these ask
	  it: two devices making a note at one path (a conflict copy), unsent edits moved onto a note's new segments,
	  and a note too large for live editing (synced as a whole file).
	→ KEY: kept for the plugin's life (the plugin's sync feature holds one), not the engine's: sync turned off
	  and on again makes a new engine, which is given the same merges.
*/

/**
 * A feature's merge of one note's text, three ways: the text both sides start from (what this device and the server
 * last agreed on; when an editor lets the note go, what Obsidian last saved from it), what this disk holds now, and
 * what the note's document holds now (the server's changes in it).
 * @param path - the note's path, as the merge was registered for
 * @returns the merged text; null when this merge can't (sync then merges line by line, as for any note)
 */
export type NoteMerge = (base: string, disk: string, doc: string, path: string) => string | null;

/** One feature's merge, and the paths it's for. */
interface Registered {
	/** Who registered it, for what's logged when it fails. */
	owner: string;
	/** Whether a note's path is one this merge is for. */
	owns: (path: string) => boolean;
	merge: NoteMerge;
}

/** The merges features registered, by the paths they're for (see the banner). */
export class NoteMerges {
	private readonly registered: Registered[] = [];

	/**
	 * Registers a feature's merge for the notes `owns` says yes to. Paths more than one merge owns get the one
	 * registered first.
	 * @param owner - the feature's name, for the log
	 * @returns a function that takes it away again
	 */
	register(owner: string, owns: (path: string) => boolean, merge: NoteMerge): () => void {
		const entry = { owner, owns, merge };
		this.registered.push(entry);
		return () => {
			const at = this.registered.indexOf(entry);
			if (at >= 0) this.registered.splice(at, 1);
		};
	}

	/**
	 * Merges a note's text three ways: by the merge registered for its path when there is one and it can, else line
	 * by line. A registered merge that throws is logged with its owner and stands aside: the note is merged line by
	 * line, so a feature's bug never stops sync. An `owns` that throws is logged and counts as owning nothing.
	 * @returns the merged text, or `conflict` when lines clash (sync keeps the disk's text as a copy)
	 */
	merge(path: string, base: string, disk: string, doc: string): { text: string } | { conflict: true } {
		const own = this.registered.find((r) => this.owns(r, path));
		if (own) {
			try {
				const text = own.merge(base, disk, doc, path);
				if (text !== null) return { text };
			} catch (error) {
				// REPORT, then RECOVER: the line merge below is what every note gets.
				console.error(`[Oxidian] Sync: ${own.owner}'s merge of ${path} failed; merged line by line instead.`, error);
			}
		}
		const merged = merge3(base, disk, doc);
		return 'text' in merged ? { text: merged.text } : { conflict: true };
	}

	/**
	 * As `merge`, and what both wrote at one place, or in one line, stays as well: only one word that both changed differently is a clash. (Not of a note
	 * that a feature merges: that has a structure, which this knows nothing of.)
	 */
	mergeBoth(path: string, base: string, disk: string, doc: string): { text: string } | { conflict: true } {
		const merged = this.merge(path, base, disk, doc);
		return 'text' in merged || this.registered.some((one) => this.owns(one, path)) ? merged : rebaseWords(base, disk, doc);
	}

	/** Whether a registration owns a path; one whose `owns` throws is logged and owns nothing, so the next is asked. */
	private owns(registered: Registered, path: string): boolean {
		try {
			return registered.owns(path);
		} catch (error) {
			// REPORT, then RECOVER: as owning nothing.
			console.error(`[Oxidian] Sync: ${registered.owner} couldn't say whether it merges ${path}; asked the next.`, error);
			return false;
		}
	}
}
