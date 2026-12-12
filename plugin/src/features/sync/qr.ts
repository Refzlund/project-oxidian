import qrcode from 'qrcode-generator'

/**
 * @description A QR code of `text` as an SVG tag, sized to its container. Error correction M and an automatic size:
 *   readable from a laptop screen by a phone camera. Shown with a white background whatever the theme (the
 *   caller's CSS), because QR codes need a light one to scan.
 * @example qrSvg('https://sync.example.com/join/home/AbCd1234') → '<svg …>…</svg>'
 */
export function qrSvg(text: string): string {
	const qr = qrcode(0, 'M')
	qr.addData(text)
	qr.make()
	return qr.createSvgTag({ cellSize: 5, margin: 4, scalable: true })
}
