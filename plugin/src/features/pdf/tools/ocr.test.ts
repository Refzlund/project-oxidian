import { describe, expect, mock, test } from 'bun:test'

mock.module('obsidian', () => ({ requestUrl: async () => ({ arrayBuffer: new ArrayBuffer(0) }), normalizePath: (path: string) => path }))

const { assetsConfigured, matchesPin, ocrAssets, ocrAvailable, PLACEHOLDER } = await import('./ocr')
const { sha256Hex } = await import('./vault-io')

describe('OCR downloads', () => {
	test('stay off while any address or hash is a placeholder', () => {
		expect(ocrAssets.some((asset) => asset.url === PLACEHOLDER || asset.sha256 === PLACEHOLDER)).toBe(true)
		expect(ocrAvailable()).toBe(false)
	})

	test('only a GitHub release asset over HTTPS with a full SHA-256 counts as configured', () => {
		const good = { name: 'eng.traineddata.gz', url: 'https://github.com/owner/oxidian/releases/download/ocr-1/eng.traineddata.gz', sha256: 'a'.repeat(64) }
		expect(assetsConfigured([good])).toBe(true)
		expect(assetsConfigured([{ ...good, url: 'http://github.com/owner/oxidian/releases/download/ocr-1/eng.traineddata.gz' }])).toBe(false)
		expect(assetsConfigured([{ ...good, url: 'https://example.com/eng.traineddata.gz' }])).toBe(false)
		expect(assetsConfigured([{ ...good, sha256: 'A'.repeat(64) }])).toBe(false)
		expect(assetsConfigured([{ ...good, sha256: 'a'.repeat(63) }])).toBe(false)
	})

	test('a downloaded file is accepted only when it is exactly the pinned file', async () => {
		const bytes = new TextEncoder().encode('engine')
		const asset = { name: 'x', url: '', sha256: await sha256Hex(bytes) }
		expect(await matchesPin(bytes, asset)).toBe(true)
		expect(await matchesPin(new TextEncoder().encode('engine!'), asset)).toBe(false)
	})
})
