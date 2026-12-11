/** A `{{…}}` reference found in a note, and what it shows: text, an image, or nothing usable (null). */
export interface ShownReference<Image> {
	start: number
	end: number
	shows: { text: string } | { image: Image } | null
}

/**
 * A note's text as Notebook Navigator should read it for its preview: each `{{…}}` replaced by the text it
 * shows, images left out, and references that show nothing kept as written. Also gives the first image,
 * for the note's thumbnail. Only references at or after `bodyStart` (after the frontmatter) count.
 */
export function noteForNavigator<Image>(
	content: string,
	bodyStart: number,
	references: readonly ShownReference<Image>[]
): { content: string; image: Image | null } {
	let image: Image | null = null
	let result = ''
	let last = 0
	for (const ref of [...references].sort((a, b) => a.start - b.start)) {
		if (ref.start < bodyStart || ref.start < last || !ref.shows) continue
		let replacement: string
		if ('image' in ref.shows) {
			image ??= ref.shows.image
			replacement = ''
		} else replacement = ref.shows.text
		result += content.slice(last, ref.start) + replacement
		last = ref.end
	}
	return { content: result + content.slice(last), image }
}
