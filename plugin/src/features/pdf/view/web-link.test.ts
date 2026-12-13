import { beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { safeUrl } from '../render/pdf-links'
import { installDomGlobals } from '../../../testing/obsidian-dom'
import { addressParts, addressTitle, shownAddress, webLinkChoices } from './web-link'

/*
	The PDF's own web and mail links open only from a menu that shows the address (design → The PDF's own links):
	a link can be invisible and cover the page. Pure functions over hostile addresses, and the view's source for
	where it opens one; nothing is opened here.
*/

describe('the address a link menu shows', () => {
	test('is the address that opens: a turned-round or look-alike one shows as what it is', () => {
		// Written in the PDF with a direction override, to show `…/moc.knab` as `…/bank.com`.
		const turned = safeUrl('https://example.invalid/\u202Emoc.knab')!
		expect(shownAddress(turned)).toBe('https://example.invalid/%E2%80%AEmoc.knab')
		// A host with a letter from another script (U+0430, a Cyrillic a) shows in its `xn--` form.
		expect(shownAddress(safeUrl('https://ex\u0430mple.invalid/')!)).toBe('https://xn--exmple-4nf.invalid/')
	})

	test('an address that is only shown (a refused one) is one plain line, and a long one is shortened', () => {
		expect(shownAddress('javascript:alert(1)\r\n<img src=x>\u202E')).toBe('javascript:alert(1) <img src=x>')
		const long = `https://example.invalid/${'a'.repeat(200)}/end`
		const shown = shownAddress(long)
		expect(shown.length).toBe(90)
		expect(shown.startsWith('https://example.invalid/')).toBe(true)
		expect(shown.endsWith('/end')).toBe(true)
	})

	test('shows the site whole and first, however long; only what follows it is shortened', () => {
		const host = 'www.paypal.com.account-security-verification-center-login.example.invalid'
		const shown = shownAddress(`https://${host}/signin/${'a'.repeat(120)}/continue`)
		expect(shown.startsWith(`https://${host}/`)).toBe(true)
		expect(shown).toContain('…')
		expect(shown.endsWith('/continue')).toBe(true)
		// A site longer than the room still shows whole.
		const huge = `${'sub.'.repeat(40)}example.invalid`
		expect(shownAddress(`https://${huge}/x`)).toBe(`https://${huge}/x`)
	})

	test('an address with a name before its site is refused, and shown as the site it goes to', () => {
		expect(safeUrl('https://www.paypal.com@example.invalid/login')).toBeNull()
		expect(safeUrl('https://user:secret@example.invalid/')).toBeNull()
		expect(shownAddress('https://www.paypal.com@example.invalid/login')).toBe('https://example.invalid/login')
	})

	test('a mail address shows its recipient whole and the names of all its fields', () => {
		const mail = safeUrl(`mailto:a@example.invalid?subject=Hello&body=${'x'.repeat(200)}&attach=/etc/passwd`)!
		expect(shownAddress(mail)).toBe('mailto:a@example.invalid?subject=…&body=…&attach=…')
	})

	test('offers to open it in the browser, or to write an email', () => {
		expect(webLinkChoices('https://example.invalid/')).toEqual({ address: 'https://example.invalid/', open: 'Open in the browser' })
		expect(webLinkChoices('mailto:a@example.invalid').open).toBe('Write an email')
	})
})

test('the view opens a web link only from that menu, never on the click itself', async () => {
	const source = await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()
	const opens = [...source.matchAll(/window\.open\(/g)]
	expect(opens).toHaveLength(1)
	const askToOpen = source.slice(source.indexOf('#askToOpen(e: MouseEvent, url: string): void {'))
	expect(askToOpen.slice(0, askToOpen.indexOf('\n\t}'))).toContain('.onClick(() => window.open(url))')
	expect(source).toMatch(/if \(target\.kind === 'url'\) this\.#askToOpen\(e, target\.url\)/)
})

describe("on a phone too, the menu shows the site whole (Obsidian's phone menu cuts a title at its end)", () => {
	// Obsidian's `createFragment` and `createSpan`, as another test file may have set them its own way.
	beforeAll(installDomGlobals)

	const host = 'www.paypal.com.account-security-verification-center-login.example.invalid'
	const url = `https://${host}/signin/${'a'.repeat(120)}/continue`

	test('the address is its site, always whole, and what follows it, which alone may be shortened', () => {
		const { site, rest } = addressParts(url)
		expect(site).toBe(`https://${host}`)
		expect(rest.startsWith('/signin/')).toBe(true)
		expect(rest).toContain('…')
		expect(site + rest).toBe(shownAddress(url))
		expect(addressParts('mailto:a@example.invalid?subject=Hi')).toEqual({ site: 'mailto:a@example.invalid', rest: '?subject=…' })
	})

	test("the menu item's title puts the site on a line of its own, and the view uses it", async () => {
		const title = addressTitle(url)
		expect(title.querySelector('.oxidian-link-site')?.textContent).toBe(`https://${host}`)
		expect(title.querySelector('.oxidian-link-rest')?.textContent).toBe(addressParts(url).rest)
		const source = await Bun.file(join(import.meta.dir, 'pdf-view.ts')).text()
		const askToOpen = source.slice(source.indexOf('#askToOpen(e: MouseEvent, url: string): void {'))
		expect(askToOpen.slice(0, askToOpen.indexOf('\n\t}'))).toContain('item.setTitle(addressTitle(url))')
	})

	test('the stylesheet lets the site wrap where the phone menu would cut it, and never cuts it itself', async () => {
		const css = (await Bun.file(join(import.meta.dir, '../../../../styles.css')).text()).replace(/\s+/g, ' ')
		const rule = /\.menu-item-title \.oxidian-link-site \{([^}]*)\}/.exec(css)?.[1] ?? ''
		expect(rule).toContain('display: block;')
		expect(rule).toContain('white-space: normal;')
		expect(rule).toContain('overflow-wrap: anywhere;')
		expect(rule).not.toMatch(/overflow: hidden|text-overflow|line-clamp/)
	})
})
