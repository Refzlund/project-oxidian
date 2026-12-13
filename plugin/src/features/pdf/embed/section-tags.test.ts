import { describe, expect, test } from 'bun:test'
import { doc } from '../../../testing/obsidian-dom'
import { locateEmbed } from './plan'
import { sectionHint, tagPdfEmbeds } from './section-tags'

describe("Reading view's section tags", () => {
	const note = 'Intro\n\n![[P.pdf#page=3]] and ![[P.pdf#page=3]] and ![[Other.pdf]]\n\n![[P.pdf#page=3]]\n'

	/** A rendered section as Reading view makes it: its embeds as `.internal-embed[src]`. */
	function section(...srcs: string[]): HTMLElement {
		const el = doc.createElement('div')
		for (const src of srcs) {
			const embed = el.appendChild(doc.createElement('span'))
			embed.className = 'internal-embed'
			embed.setAttribute('src', src)
		}
		return el
	}

	test('each PDF embed is tagged with its section’s line and its order among the same embeds there', () => {
		const el = section('P.pdf#page=3', 'P.pdf#page=3', 'Other.pdf', 'Photo.png')
		tagPdfEmbeds(el, 2)
		const embeds = [...el.querySelectorAll<HTMLElement>('.internal-embed')]
		expect(embeds.map(sectionHint)).toEqual([{ line: 2, ordinal: 0 }, { line: 2, ordinal: 1 }, { line: 2, ordinal: 0 }, {}])
	})

	test('the tag finds that very embed in the note, of three identical ones', () => {
		const el = section('P.pdf#page=3', 'P.pdf#page=3')
		tagPdfEmbeds(el, 2)
		const second = el.querySelectorAll<HTMLElement>('.internal-embed')[1]
		expect(locateEmbed(note, 'P.pdf#page=3', sectionHint(second))?.from).toBe(note.indexOf(' and ![[P.pdf') + 5)
		const last = section('P.pdf#page=3')
		tagPdfEmbeds(last, 4)
		expect(locateEmbed(note, 'P.pdf#page=3', sectionHint(last.firstElementChild as HTMLElement))?.from).toBe(note.lastIndexOf('![['))
	})
})
