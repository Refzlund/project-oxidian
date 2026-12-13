import { expect, test } from 'bun:test'

/*
	The cards' look that no happy-dom test can see, read from `styles.css`: a resolved thread's card is dimmed
	without becoming see-through (a pop-over over the note's text must stay readable).
*/

/** Every rule in `css`: its selectors and its declarations. */
function rules(css: string): { selectors: string[]; body: string }[] {
	const found: { selectors: string[]; body: string }[] = []
	for (const match of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
		found.push({ selectors: match[1].split(',').map((selector) => selector.trim()), body: match[2] })
	}
	return found
}

test('a resolved card is dimmed by its contents, never by an opacity on the card (its background stays opaque)', async () => {
	const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
	const all = rules(css)
	const onCard = all.filter((rule) => rule.selectors.some((selector) => /\.oxidian-comments-card\.is-resolved$/.test(selector)))
	for (const rule of onCard) expect(rule.body).not.toMatch(/(^|[;\s])opacity\s*:/)
	expect(all.some((rule) => rule.selectors.includes('.oxidian-comments-card.is-resolved > *') && /opacity\s*:/.test(rule.body))).toBe(true)
	expect(all.find((rule) => rule.selectors.includes('.oxidian-comments-card'))?.body).toContain('background: var(--background-primary)')
})
