import qrcode from 'qrcode-generator'

/**
 * @description A QR code of `text` as an SVG tag, sized to its container (as the plugin's qr.ts makes it). Error
 *   correction M and an automatic size: readable by another phone's camera. Shown on a white background whatever the
 *   theme (`QrCode.svelte`), because QR codes need a light one to scan.
 * @example qrSvg('https://sync.example.com/join/home/AbCd1234') → '<svg …>…</svg>'
 */
export function qrSvg(text: string): string {
	const qr = qrcode(0, 'M')
	qr.addData(text)
	qr.make()
	return qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true })
}
