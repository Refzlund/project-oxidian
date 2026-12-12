/*
	Which screen a pasted or scanned link belongs to: a join link (someone's invite, `/join`) or a pairing
	link (`/pair`). Only a router: Kotlin's `parseJoinLink` (core/JoinLink.kt) reads the link for real and
	refuses a broken one with words for the screen.
*/

/**
 * @description Whether text looks like a join link: the app's `oxidian://join?…`, or a join page's address
 * `http(s)://<server>/join/<vault>/<code>` (what the phone's camera reads off an admin's screen).
 * @param text - the scanned or typed text
 * @example isJoinLink('https://sync.example.com/join/home/AbCd1234') → true
 */
export function isJoinLink(text: string): boolean {
	const trimmed = text.trim()
	if (trimmed.startsWith('oxidian://join?')) return true
	let url: URL
	try {
		url = new URL(trimmed)
	} catch {
		// Not an address at all: a pairing link's fields typed in, or nonsense the pairing screen will refuse.
		return false
	}
	return (url.protocol === 'https:' || url.protocol === 'http:') && /^\/join\/[^/]+\/[^/]+(\/.*)?$/.test(url.pathname)
}
