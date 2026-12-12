import { expect, test } from 'bun:test'
import { qrSvg } from './qr'

test('a join page address fits one scalable QR code', () => {
	const svg = qrSvg('https://oxidian-sync.someone.workers.dev/join/family/AbCdEfGhIjKlMnOpQrSt')
	expect(svg.startsWith('<svg')).toBe(true)
	// Scalable: sized by its container's CSS, not fixed pixels.
	expect(svg).toContain('viewBox')
})
