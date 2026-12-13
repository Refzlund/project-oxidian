/*
	──────────────────────────────
	   Which password was given?
	──────────────────────────────
	A protected PDF opens with either of its two passwords: the open (user) password or the owner
	password. A tool that writes the PDF again must put the OPEN password back, so it has to know which
	one the person typed: re-encrypting with the owner password as the open password would lock the file
	to everyone who only knows the real one, on every device it syncs to.

	pdf-lib accepts either password and doesn't say which matched, so this runs the standard security
	handler's two checks itself (ISO 32000-2 §7.6.4.4): algorithm 2.B for AES-256 (revision 6, and
	revision 5's plain SHA-256), algorithms 2 and 4–7 for RC4 and AES-128 (revisions 2–4). The password
	bytes are made exactly as pdf-lib makes them when it opens the file (UTF-8 for revision 6, one byte
	per UTF-16 unit otherwise), so "pdf-lib opened it with this" and "this is the user password" are
	answered about the same bytes.

	→ NOTE: MD5 and RC4 are written out here because Web Crypto has neither and the plugin runs on phones;
	  they check a password and protect nothing, so their weakness doesn't matter.
	→ GOTCHA: an answer is given only when its check passes. Anything else (another security handler, a
	  revision pdf-lib can't open either, a password with lone surrogates that TextEncoder replaces) is
	  `unknown`, never a guessed `owner`.
*/

import type { Passwords } from './encrypt'
import { pdfLib } from './load'

/** What a password is to a protected PDF: its open password, its owner password, or neither as far as this can tell. */
export type PasswordRole = 'user' | 'owner' | 'unknown'

/** The standard security handler's values both checks need. */
interface StandardHandler {
	revision: number
	/** `/O` and `/U` as stored. */
	o: Uint8Array
	u: Uint8Array
	/** `/P` as a signed 32-bit number. */
	p: number
	/** The file key's length in bytes (revisions 2–4): `/Length`, recovered the way pdf-lib recovers it when missing. */
	keyBytes: number
	/** The first element of the trailer's `/ID`. */
	id: Uint8Array
	/** As pdf-lib reads it: false only for `/V` 4 or 5 with `/EncryptMetadata false`. */
	encryptMetadata: boolean
}

/** The standard handler's values of an encrypted PDF, or null when it has another handler or none. */
async function standardHandler(bytes: Uint8Array): Promise<StandardHandler | null> {
	const { PDFDocument, PDFDict, PDFName, PDFNumber, PDFString, PDFHexString, PDFArray, PDFBool } = await pdfLib()
	const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
	const dict = doc.context.lookupMaybe(doc.context.trailerInfo.Encrypt, PDFDict)
	if (!dict || dict.lookupMaybe(PDFName.of('Filter'), PDFName)?.decodeText() !== 'Standard') return null

	const string = (key: string) => dict.lookupMaybe(PDFName.of(key), PDFString, PDFHexString)?.asBytes()
	const number = (key: string) => dict.lookupMaybe(PDFName.of(key), PDFNumber)?.asNumber()
	const o = string('O')
	const u = string('U')
	const revision = number('R')
	const p = number('P')
	if (!o || !u || revision === undefined || p === undefined) return null

	// pdf-lib's recovery when /Length is missing: 40 bits for V 1–3, else the stream filter's length (bytes or bits).
	let keyBits = number('Length')
	if (!keyBits) {
		const filter = dict.lookupMaybe(PDFName.of('StmF'), PDFName)
		const handler = filter && dict.lookupMaybe(PDFName.of('CF'), PDFDict)?.lookupMaybe(filter, PDFDict)
		keyBits = (number('V') ?? 0) <= 3 ? 40 : handler?.lookupMaybe(PDFName.of('Length'), PDFNumber)?.asNumber() || 128
		if (keyBits < 40) keyBits *= 8
	}

	const first = doc.context.lookupMaybe(doc.context.trailerInfo.ID, PDFArray)?.lookupMaybe(0, PDFString, PDFHexString)
	return {
		revision,
		o,
		u,
		p: p | 0,
		keyBytes: keyBits >> 3,
		id: first?.asBytes() ?? new Uint8Array(),
		encryptMetadata: !(number('V') === 4 || number('V') === 5) || dict.lookupMaybe(PDFName.of('EncryptMetadata'), PDFBool)?.asBoolean() !== false
	}
}

/**
 * Whether a password is a PDF's open password or its owner password. The open password is checked first,
 * as PDF readers do, so a file whose two passwords are the same answers `user`.
 *
 * @param password - the password to check ('' asks whether the file opens without one)
 * @returns `unknown` when neither check passes or the file's protection isn't one this can check
 */
export async function passwordRole(bytes: Uint8Array, password: string): Promise<PasswordRole> {
	const handler = await standardHandler(bytes)
	return handler ? roleWith(handler, password) : 'unknown'
}

/** `passwordRole` for a handler already read. */
async function roleWith(handler: StandardHandler, password: string): Promise<PasswordRole> {
	if (handler.revision === 5 || handler.revision === 6) {
		const typed = (handler.revision === 6 ? new TextEncoder().encode(password) : unitBytes(password)).subarray(0, 127)
		if (await isUserPasswordAes(handler, typed)) return 'user'
		return typed.length && (await isOwnerPasswordAes(handler, typed)) ? 'owner' : 'unknown'
	}
	if (handler.revision >= 2 && handler.revision <= 4) {
		const padded = padPassword(unitBytes(password))
		if (isUserPasswordRc4(handler, padded)) return 'user'
		return isUserPasswordRc4(handler, userPasswordFromOwner(handler, padded)) ? 'owner' : 'unknown'
	}
	return 'unknown'
}

/** What a password that opens a protected PDF gives a tool: both passwords it will write back, or only the owner password so far. */
export type Unlocking = { kind: 'unlocked'; passwords: Passwords } | { kind: 'owner-only'; owner: string }

/**
 * The passwords a tool may write a PDF back with, from a password known to open it. The owner password
 * alone is enough when the open password can be worked out from it: revisions 2–4 keep the padded open
 * password inside `/O`, and a file that opens without a password has the empty one. For AES-256 files it
 * can't be, so the rewritten file's open password is still to be asked for (`owner-only`).
 *
 * @param password - a password that opens the PDF
 * @param earlierOwner - the owner password typed before, while the open password was still asked for
 */
export async function unlockingWith(bytes: Uint8Array, password: string, earlierOwner?: string): Promise<Unlocking> {
	const handler = await standardHandler(bytes)
	// `unknown` (a check this can't run) is taken as the open password: pdf-lib opened the file with it.
	if (!handler || (await roleWith(handler, password)) !== 'owner') {
		return { kind: 'unlocked', passwords: earlierOwner === undefined ? { user: password } : { user: password, owner: earlierOwner } }
	}
	const open = openPasswordFromOwner(handler, password) ?? ((await roleWith(handler, '')) === 'user' ? '' : null)
	return open === null ? { kind: 'owner-only', owner: password } : { kind: 'unlocked', passwords: { user: open, owner: password } }
}

/**
 * A revision 2–4 file's open password, unwrapped from `/O` with its owner password (algorithm 7) and its
 * padding cut off; null for other revisions, which don't keep it, and when it isn't plain ASCII.
 *
 * → GOTCHA: `/O` keeps the open password's BYTES, and which characters a byte above 127 was typed as
 *   depends on the program that made the file (Latin-1, PDFDocEncoding, a character cut to its low byte).
 *   A copy encrypted with AES-256 reads its password as UTF-8, so guessing wrong would lock the copy with
 *   a password nobody types. Such a password is asked for instead (`owner-only`), and the person types it.
 */
function openPasswordFromOwner(handler: StandardHandler, owner: string): string | null {
	if (handler.revision < 2 || handler.revision > 4) return null
	const padded = userPasswordFromOwner(handler, padPassword(unitBytes(owner)))
	// The shortest start whose rest is the padding's beginning: the password the padding was added to.
	let length = 0
	while (length < 32 && !equal(padded.subarray(length), padding.subarray(0, 32 - length))) length++
	const open = padded.subarray(0, length)
	if (open.some((byte) => byte > 0x7e || byte < 0x20)) return null
	return isUserPasswordRc4(handler, padPassword(open)) ? String.fromCharCode(...open) : null
}

/** One byte per UTF-16 unit, as pdf-lib turns a password into bytes for every revision but 6. */
function unitBytes(text: string): Uint8Array {
	return Uint8Array.from({ length: text.length }, (_, i) => text.charCodeAt(i) & 0xff)
}

/*
	──────────────────────────────
	   AES-256 (revisions 5 and 6)
	──────────────────────────────
*/

/** Whether a password is the user password: its hash with `/U`'s validation salt is `/U`'s first 32 bytes. */
async function isUserPasswordAes(handler: StandardHandler, password: Uint8Array): Promise<boolean> {
	const hash = await hash2B(handler.revision, password, handler.u.subarray(32, 40), new Uint8Array())
	return equal(hash, handler.u.subarray(0, 32))
}

/** Whether a password is the owner password: its hash with `/O`'s validation salt and `/U` is `/O`'s first 32 bytes. */
async function isOwnerPasswordAes(handler: StandardHandler, password: Uint8Array): Promise<boolean> {
	const hash = await hash2B(handler.revision, password, handler.o.subarray(32, 40), handler.u.subarray(0, 48))
	return equal(hash, handler.o.subarray(0, 32))
}

/** A digest from Web Crypto, as bytes. */
async function digest(algorithm: 'SHA-256' | 'SHA-384' | 'SHA-512', data: Uint8Array): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest(algorithm, data.slice().buffer as ArrayBuffer))
}

/** Byte runs joined into one. */
function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
	let at = 0
	for (const part of parts) {
		out.set(part, at)
		at += part.length
	}
	return out
}

/**
 * Algorithm 2.B's hash (revision 6), or revision 5's single SHA-256.
 *
 * @param udata - the 48 bytes of `/U` for an owner check; empty for a user check
 * @returns 32 bytes
 */
async function hash2B(revision: number, password: Uint8Array, salt: Uint8Array, udata: Uint8Array): Promise<Uint8Array> {
	let k = await digest('SHA-256', concat(password, salt, udata))
	if (revision === 5) return k
	for (let round = 0; ; round++) {
		const block = concat(password, k, udata)
		const k1 = new Uint8Array(block.length * 64)
		for (let i = 0; i < 64; i++) k1.set(block, i * block.length)
		// AES-128-CBC without padding: Web Crypto pads, but the blocks before its padding are the same.
		const key = await crypto.subtle.importKey('raw', k.slice(0, 16).buffer as ArrayBuffer, { name: 'AES-CBC' }, false, ['encrypt'])
		const encrypted = await crypto.subtle.encrypt({ name: 'AES-CBC', iv: k.slice(16, 32) }, key, k1.buffer as ArrayBuffer)
		const e = new Uint8Array(encrypted).subarray(0, k1.length)
		// The first 16 bytes as one big number, mod 3, is their sum mod 3 (256 ≡ 1 mod 3).
		let sum = 0
		for (let i = 0; i < 16; i++) sum += e[i]
		k = await digest(sum % 3 === 0 ? 'SHA-256' : sum % 3 === 1 ? 'SHA-384' : 'SHA-512', e)
		if (round >= 63 && e[e.length - 1] <= round + 1 - 32) return k.subarray(0, 32)
	}
}

/*
	──────────────────────────────
	   RC4 and AES-128 (revisions 2–4)
	──────────────────────────────
*/

/** The standard's 32-byte password padding. */
const padding = new Uint8Array([
	0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08, 0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a
])

/** A password cut or padded to 32 bytes (algorithm 2, step a). */
function padPassword(password: Uint8Array): Uint8Array {
	return concat(password.subarray(0, 32), padding).subarray(0, 32)
}

/** The RC4 key a padded owner password gives for `/O` (algorithm 3, steps a–d). */
function ownerKey(handler: StandardHandler, padded: Uint8Array): Uint8Array {
	let hash = md5(padded)
	if (handler.revision >= 3) for (let i = 0; i < 50; i++) hash = md5(hash)
	return hash.subarray(0, handler.keyBytes)
}

/** The padded user password an owner password unwraps from `/O` (algorithm 7, step b). */
function userPasswordFromOwner(handler: StandardHandler, padded: Uint8Array): Uint8Array {
	const key = ownerKey(handler, padded)
	if (handler.revision === 2) return rc4(key, handler.o.subarray(0, 32))
	let unwrapped = handler.o.subarray(0, 32)
	for (let i = 19; i >= 0; i--) unwrapped = rc4(key.map((byte) => byte ^ i), unwrapped)
	return unwrapped
}

/** Whether a padded password is the user password: the `/U` it gives is the file's (algorithms 2, 4, 5 and 6). */
function isUserPasswordRc4(handler: StandardHandler, padded: Uint8Array): boolean {
	const p = new Uint8Array([handler.p & 0xff, (handler.p >> 8) & 0xff, (handler.p >> 16) & 0xff, (handler.p >>> 24) & 0xff])
	const plainMetadata = handler.revision >= 4 && !handler.encryptMetadata ? new Uint8Array([255, 255, 255, 255]) : new Uint8Array()
	const length = handler.keyBytes
	let key = md5(concat(padded, handler.o.subarray(0, 32), p, handler.id, plainMetadata))
	if (handler.revision >= 3) for (let i = 0; i < 50; i++) key = md5(key.subarray(0, length))
	key = key.subarray(0, length)

	if (handler.revision === 2) return equal(rc4(key, padding), handler.u.subarray(0, 32))
	let check = rc4(key, md5(concat(padding, handler.id)))
	for (let i = 1; i <= 19; i++) check = rc4(key.map((byte) => byte ^ i), check)
	return equal(check, handler.u.subarray(0, 16))
}

/** RC4 of data under a key. */
export function rc4(key: Uint8Array, data: Uint8Array): Uint8Array {
	const state = Uint8Array.from({ length: 256 }, (_, i) => i)
	for (let i = 0, j = 0; i < 256; i++) {
		j = (j + state[i] + key[i % key.length]) & 255
		;[state[i], state[j]] = [state[j], state[i]]
	}
	const out = new Uint8Array(data.length)
	for (let k = 0, i = 0, j = 0; k < data.length; k++) {
		i = (i + 1) & 255
		j = (j + state[i]) & 255
		;[state[i], state[j]] = [state[j], state[i]]
		out[k] = data[k] ^ state[(state[i] + state[j]) & 255]
	}
	return out
}

/** MD5's per-round shift amounts and sine constants (RFC 1321). */
const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21]
const sines = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0)

/** MD5 of bytes (RFC 1321). */
export function md5(data: Uint8Array): Uint8Array {
	const length = ((data.length + 8) >>> 6) * 64 + 64
	const message = new Uint8Array(length)
	message.set(data)
	message[data.length] = 0x80
	const view = new DataView(message.buffer)
	view.setUint32(length - 8, (data.length * 8) >>> 0, true)
	view.setUint32(length - 4, Math.floor((data.length * 8) / 2 ** 32), true)

	let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476]
	for (let chunk = 0; chunk < length; chunk += 64) {
		let [a, b, c, d] = [a0, b0, c0, d0]
		for (let i = 0; i < 64; i++) {
			const round = i >> 4
			const mixed = round === 0 ? (b & c) | (~b & d) : round === 1 ? (d & b) | (~d & c) : round === 2 ? b ^ c ^ d : c ^ (b | ~d)
			const word = round === 0 ? i : round === 1 ? (5 * i + 1) & 15 : round === 2 ? (3 * i + 5) & 15 : (7 * i) & 15
			const sum = (a + mixed + sines[i] + view.getUint32(chunk + word * 4, true)) >>> 0
			const shift = shifts[round * 4 + (i & 3)]
			;[a, d, c] = [d, c, b]
			b = (b + ((sum << shift) | (sum >>> (32 - shift)))) >>> 0
		}
		a0 = (a0 + a) >>> 0
		b0 = (b0 + b) >>> 0
		c0 = (c0 + c) >>> 0
		d0 = (d0 + d) >>> 0
	}

	const out = new DataView(new ArrayBuffer(16))
	for (const [i, word] of [a0, b0, c0, d0].entries()) out.setUint32(i * 4, word, true)
	return new Uint8Array(out.buffer)
}

/** Whether two byte runs are the same. */
function equal(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i])
}
