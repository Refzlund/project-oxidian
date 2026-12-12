/*
	Mentions in a message's text: `@[Name](oxidian-person:<personId>)`, which any Markdown viewer reads as a
	link with the name, and Oxidian shows as a coloured name. See Docs/Comments (design).md → The thread card.
*/

/** One mention found in a text. */
export interface Mention {
	/** The name as written (unescaped). */
	name: string;
	/** The sync person id. */
	id: string;
	/** Where the mention starts in the text (at its `@`). */
	from: number;
	/** Where it ends. */
	to: number;
}

// Sync person ids are base64url. Inside the name, `\` escapes the next character, so `]` can appear.
const mentionPattern = /@\[((?:\\.|[^\\\]])*)\]\(oxidian-person:([A-Za-z0-9_-]+)\)/g;

/**
 * Writes a mention. `\`, `[` and `]` in the name are escaped so the link stays whole.
 * @example formatMention('Dev Gupta', 'a9-Rt4wZcQ1e') // '@[Dev Gupta](oxidian-person:a9-Rt4wZcQ1e)'
 */
export function formatMention(name: string, personId: string): string {
	return `@[${name.replace(/[\\[\]]/g, (c) => `\\${c}`)}](oxidian-person:${personId})`;
}

/** Every mention in a text, in order. */
export function parseMentions(text: string): Mention[] {
	return [...text.matchAll(mentionPattern)].map((m) => ({
		name: m[1].replace(/\\(.)/g, '$1'),
		id: m[2],
		from: m.index,
		to: m.index + m[0].length
	}));
}

/** The person ids a text mentions, each once, in order of first mention. */
export function mentionedIds(text: string): string[] {
	return [...new Set(parseMentions(text).map((mention) => mention.id))];
}
