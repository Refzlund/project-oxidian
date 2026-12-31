import * as v from 'valibot';
import { ERROR_MESSAGES } from './errors';
import { RuleViewsSchema } from './schemas';

/*
	──────────────────────────────
	   What the server answers
	──────────────────────────────
	The answers the companion app reads, as schemas, so `schema.json` (scripts/json-schema.ts) describes
	both directions and the app's Kotlin types come from one source. The server builds these objects; the
	types here are what it promises.
*/

/** One file in a subscription's answer. */
export const SubscriptionItemSchema = v.object({
	fileId: v.string(),
	path: v.string(),
	mtime: v.number(),
	/**
	 * The properties the subscription named, as read from the note (the name as written, else in any capitals),
	 * when the note has them. On a lenient subscription, a note the server couldn't read has none of them (or, read
	 * by an older version of the server and not yet read again, those it read then), and is counted in the answer's
	 * `unread`. On a lenient subscription that names its `base` (server 0.1.36+), a name `formula.X` is the base's
	 * formula X worked out for this file, always present: text, a number, yes/no, a list of those, or null (a date as its
	 * text, `2026-12-09` or `2026-12-09T18:30:00` in the subscriber's time; a link as its `[[…]]` text). Null
	 * too where the server can't give it as Obsidian would, and then `formula.X` is in the answer's `skipped`,
	 * as when one file's formula values would make more than 64 KB of JSON. Worked out when this file changes, the
	 * base does, or a day begins: a formula reading other files, or the time of day (`now()`), can lag behind.
	 */
	props: v.record(v.string(), v.unknown()),
	/** A small note's text, when the subscription asks for it (up to 64 KB; an Ink note's up to 256 KB). */
	text: v.optional(v.string()),
	/**
	 * A note's text fingerprint, when the subscription asks for `textHash` and not `text` (server 0.1.36+):
	 * SHA-256 of its text as UTF-8, in lower-case hex, the hash a device's sync engine keeps for a note. A change
	 * to it alone is a change to the item. Worked out again only after the note is logged: while a note is typed
	 * in, the hash changes at most every 30 seconds (`noteLogMs`) and can lag behind its text. Absent for any other
	 * file, a note of more than a million bytes as UTF-8, and from older servers.
	 */
	textHash: v.optional(v.string()),
	/**
	 * Where a `Location` that is one `[[link]]` leads (through up to 5 linked notes): the linked note's address and
	 * its coordinates (null when it has none, or they were saved for another address). Present only when the
	 * subscriber's person may read every note on the way; nothing else of those notes is ever sent.
	 */
	linkedLocation: v.optional(v.object({ address: v.string(), coordinates: v.nullable(v.object({ lat: v.number(), lng: v.number() })) }))
});
export type SubscriptionItem = v.InferOutput<typeof SubscriptionItemSchema>;

/** A subscription's answer: one page of it. `cursor`: more follow (`GET subscriptions/<id>?cursor=<cursor>`). */
export const SubscriptionAnswerSchema = v.object({
	id: v.string(),
	version: v.number(),
	items: v.array(SubscriptionItemSchema),
	cursor: v.optional(v.string()),
	/** Present for `?since=<version>`: `items` are only those added or changed since, and `removed` the ids that left. */
	since: v.optional(v.number()),
	removed: v.optional(v.array(v.string())),
	/**
	 * A lenient subscription's (`lenient: true`, server 0.1.35+) skipped parts, each once: the source of each leaf
	 * it couldn't parse as Obsidian does (an expression as sent, or the JSON of a group that isn't one), then each
	 * leaf it couldn't answer as Obsidian would for some file since the subscription was registered (one that
	 * reads `formula.…` without a `base`, say), and each `formula.X` property it couldn't (see the item's
	 * `props`). Always present, maybe empty, on every answer to a lenient subscription; absent for a strict one,
	 * and from servers that don't know `lenient`.
	 */
	skipped: v.optional(v.array(v.string())),
	/**
	 * A lenient subscription's count (server 0.1.36+) of the notes in its whole answer (every page; those shown, for
	 * one with a `limit`) whose facts the server couldn't read: one with a frontmatter too large to read or a tag
	 * or link too long, say, or one read by an older version of the server and not yet read again. Such a note is
	 * matched by its path alone, so the answer may hold notes Obsidian doesn't show, and comes without its
	 * properties. Worked out afresh for every answer, a changes-since one included, from the notes as they are
	 * then. Always present, maybe 0, on every answer to a lenient subscription; absent for a strict one (which
	 * leaves such a note out), and from older servers.
	 */
	unread: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0)))
});

/** What a widget command answers: `{ fileId }` (toggle-task, add-task, set-properties, delete-note). */
export const CommandResultSchema = v.object({ fileId: v.string() });
/** add-note's answer: the new note and where it was made. */
export const AddNoteResultSchema = v.object({ fileId: v.string(), path: v.string() });
/** ink's answer: the day's note (null when there is none and nothing was written), and whether it was deleted. */
export const InkResultSchema = v.object({ fileId: v.nullable(v.string()), path: v.string(), deleted: v.boolean() });

/**
 * `GET notes/find?q=&after=&kinds=&id=`: one page of the files the caller's person may see whose path (as they see
 * it) holds `q`, any capitals, in path order; at most 200. Server 0.1.36+ also reads `kinds`, comma-separated `note`
 * (Markdown notes, the default) and `blob` (every other file), and `id`, only that file (where a renamed note is
 * now). Older servers ignore both, and there a phone's key found only notes in its folders.
 */
export const FindNotesAnswerSchema = v.object({
	notes: v.array(v.object({ fileId: v.string(), path: v.string(), basename: v.string() })),
	/** Others follow this page. */
	more: v.boolean(),
	/**
	 * With `more` (server 0.1.36+): ask again with `after=<next>` (and the same `q` and `kinds`) for the next page.
	 * Opaque. Servers before 0.1.36 send no `next`: their first page is all a search can show.
	 */
	next: v.optional(v.string())
});
export type FindNotesAnswer = v.InferOutput<typeof FindNotesAnswerSchema>;

/** `GET device`: the calling device. */
export const DeviceAnswerSchema = v.object({
	deviceId: v.string(),
	personId: v.string(),
	/** The person's display name, for "Paired as …" (servers before 0.1.21 leave it out). */
	personName: v.optional(v.string()),
	name: v.string(),
	kind: v.picklist(['full', 'widget']),
	/**
	 * Null for a full device. For a widget key, before server 0.1.36, the only folders it saw; from 0.1.36 always
	 * empty, as a widget key sees whatever its person may (phone apps that still read it take an empty list as
	 * "nothing hidden"). New clients ignore it.
	 */
	folders: v.nullable(v.array(v.string()))
});

/**
 * `POST notes/texts` (0.1.33+): the asked-for notes' texts, in the order asked.
 * → GOTCHA: `utf8` is standard base64 (with padding) of the text's UTF-8 bytes, never the text as a JSON string:
 *   a Yjs text may hold a lone surrogate, which JSON writes as `\udXXX` and strict readers (Rust's serde_json)
 *   refuse. WHATWG UTF-8 encoding writes it as EF BF BD, the bytes Obsidian's `writeFile(…, 'utf8')` writes, so
 *   these bytes are exactly what a device's disk holds after it syncs the note.
 */
export const NoteTextsAnswerSchema = v.object({
	notes: v.array(
		v.object({
			fileId: v.string(),
			/** The file's version, as the snapshot lists it (a live edit to the text doesn't change it). */
			version: v.number(),
			utf8: v.string()
		})
	),
	/** Ids that aren't a live note the caller may see: unknown, deleted, hidden from them, or a file kept whole. */
	missing: v.array(v.string()),
	/**
	 * Notes the caller may see whose text is over `LIMITS.noteTextsNoteMax` UTF-8 bytes: never sent by this route,
	 * at any time. The setup program leaves them for Oxidian, which fetches a note in segments (no seed line).
	 */
	large: v.array(v.string()),
	/** Ids not looked at, because the answer reached `LIMITS.noteTextsBytes`: ask for them again. */
	later: v.array(v.string())
});
export type NoteTextsAnswer = v.InferOutput<typeof NoteTextsAnswerSchema>;

/**
 * `POST notes/states`: for each note what `GET notes/<id>/layout` and, for each of its segments, `GET notes/<key>` answer a
 * device that has nothing of it, in the order asked. The lists beside them are as in `NoteTextsAnswer`.
 */
export interface NoteStatesAnswer {
	notes: NoteStates[];
	/** Ids that aren't a live note the caller may see. */
	missing: string[];
	/** Notes of more than `LIMITS.noteStatesNoteMax`, or than the whole answer may have: never sent, each is to be fetched by itself. */
	large: string[];
	/** Ids not answered, because the answer has all the bytes it may (`NoteStatesRequest`) or `LIMITS.noteStatesLarge` large ones: ask for them again. */
	later: string[];
}

/** One note of a `NoteStatesAnswer`. */
export interface NoteStates {
	fileId: string;
	/** The number of its layout, and its segments in order. */
	layout: number;
	/** `update`: the segment's whole state, and `sv` its state vector, both base64. */
	segments: { key: string; update: string; sv: string }[];
}

/**
 * `GET reminder-status`: each of the person's phones' latest report, newest first; `ruleViews` only when the phone said. `at`: what the
 * phone knew is from then or later (the start of the fetch it planned from; from an app that doesn't say, five minutes before the report came).
 */
export const ReminderStatusAnswerSchema = v.object({
	phones: v.array(v.object({ deviceId: v.string(), name: v.string(), on: v.boolean(), plannedUntil: v.nullable(v.number()), at: v.number(), ruleViews: RuleViewsSchema }))
});

/** Every refusal: `{ error }` with one of the codes; `changed` also carries the current values that differed. */
export const ErrorAnswerSchema = v.object({
	error: v.picklist(Object.keys(ERROR_MESSAGES) as [keyof typeof ERROR_MESSAGES, ...(keyof typeof ERROR_MESSAGES)[]]),
	current: v.optional(v.record(v.string(), v.unknown()))
});
