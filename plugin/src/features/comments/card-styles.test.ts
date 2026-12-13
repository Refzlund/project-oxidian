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

/** A selector's specificity as [ids, classes and pseudo-classes, elements] (enough for the selectors here). */
function specificity(selector: string): [number, number, number] {
	const ids = (selector.match(/#[\w-]+/g) ?? []).length
	const classes = (selector.match(/\.[\w-]+|:(?!:)[\w-]+|\[[^\]]+\]/g) ?? []).filter((part) => part !== ':not').length
	const elements = (selector.replace(/\([^)]*\)/g, '').match(/(^|[\s>+~])[a-z]+/g) ?? []).length
	return [ids, classes, elements]
}
const outranks = (a: [number, number, number], b: [number, number, number]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]

test("a pin and a cell's corner triangle are their author's colour, over Obsidian's button colours (mutant: the pin rule alone)", async () => {
	const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
	const coloured = rules(css).filter((rule) => /background:\s*var\(--oxidian-comments-author/.test(rule.body))
	// Obsidian's own: `button:not(.clickable-icon)` and its `:hover` (app.css). A tie goes to the later sheet, ours.
	for (const theirs of ['button:not(.clickable-icon)', 'button:not(.clickable-icon):hover']) {
		const best = coloured.flatMap((rule) => rule.selectors.filter((selector) => selector.includes('.oxidian-comments-pin') && selector.includes(':hover') === theirs.includes(':hover')))
		expect(best.some((selector) => outranks(specificity(selector), specificity(theirs)) >= 0)).toBe(true)
	}
	// The triangle sets no background of its own.
	for (const rule of rules(css).filter((rule) => rule.selectors.includes('.oxidian-comments-pin.is-cell'))) expect(rule.body).not.toMatch(/background/)
})

test("a pin shows no Obsidian tooltip of its aria-label (hovering it shows the thread's preview instead)", async () => {
	const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
	const pin = rules(css).find((rule) => rule.selectors.includes('.oxidian-comments-pin'))
	expect(pin?.body).toMatch(/--no-tooltip:\s*true/)
})

test('the step arrows are a comfortable target, and the emoji and @ buttons are one size (one rule, fixed width and height)', async () => {
	const css = await Bun.file(new URL('../../../styles.css', import.meta.url)).text()
	const all = rules(css)
	const px = (body: string | undefined, property: string) => Number(body?.match(new RegExp(`(?:^|[;\\s])${property}:\\s*(\\d+)px`))?.[1] ?? 0)
	const step = all.find((rule) => rule.selectors.includes('.oxidian-comments-icon.oxidian-comments-step'))?.body
	expect(px(step, 'min-width')).toBeGreaterThanOrEqual(28)
	expect(px(step, 'height')).toBeGreaterThanOrEqual(28)
	const tool = all.find((rule) => rule.selectors.includes('.oxidian-comments-icon.oxidian-comments-tool'))?.body
	expect(px(tool, 'width')).toBeGreaterThan(0)
	expect(px(tool, 'width')).toBe(px(tool, 'height'))
	expect(tool).toMatch(/padding:\s*0/)
})
