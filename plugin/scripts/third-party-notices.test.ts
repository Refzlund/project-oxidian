/*
	The notices written at the top of `main.js` (`third-party-notices.ts`): one comment that keeps Tahoe
	Math's MIT notice whole, and that the build actually writes.
*/

import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { thirdPartyNotices } from './third-party-notices'

describe('third-party notices', () => {
	test("one legal comment, holding Tahoe Math's copyright and permission notice", () => {
		expect(thirdPartyNotices.startsWith('/*!\n')).toBe(true)
		expect(thirdPartyNotices.endsWith('\n */')).toBe(true)
		expect(thirdPartyNotices.indexOf('*/')).toBe(thirdPartyNotices.length - 2)
		expect(thirdPartyNotices).toContain('Copyright (c) 2026 Krishnan Adaikkappan')
		expect(thirdPartyNotices).toContain('The above copyright notice and this permission notice shall be included in all')
	})

	test('the build writes it after minifying (`postBanner`), where it survives', async () => {
		const config = await Bun.file(join(import.meta.dir, '..', 'vite.config.ts')).text()
		expect(config).toMatch(/postBanner: thirdPartyNotices/)
	})
})
