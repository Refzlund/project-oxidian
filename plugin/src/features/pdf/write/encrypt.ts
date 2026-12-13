/*
	──────────────────────────────
	          PDF passwords
	──────────────────────────────
	Adds a password (AES-256), removes a known one, and puts an original's encryption back onto a copy a
	tool wrote: pdf-lib saves every document it decrypted WITHOUT encryption, so a tool that forgets
	`reencryptLike` silently strips the password (Docs/PDFs (design).md → Changing the original).

	→ KEY: keeping the permission limits (no printing, no copying…) needs the OWNER password. With only
	  the open password, the copy keeps the open password and loses its limits: the owner password is set
	  to the open password, so whoever opens it may do everything. That is what the design asks the dialog
	  to say plainly; `keepsPermissions` tells the dialog which case it is.
	→ NOTE: a copy is encrypted with the original's cipher when that is AES; an RC4 original (broken since
	  2005) gets AES-256 instead.
*/

import { PDFDocument } from '@cantoo/pdf-lib'
import { allPermissions, isOwnerPassword, openForWrite, readEncryption, type Cipher, type Permissions } from './load'

/** An encrypted original's passwords, as far as they are known. */
export interface Passwords {
	/** The open password (may be empty for a file that opens without one). */
	user: string
	/** The owner (permissions) password, when the person gave it. */
	owner?: string
}

/** What `addPassword` writes. */
export interface PasswordOptions {
	/** The password to open the file. */
	userPassword: string
	/** The password that lifts the limits; without one the limits are pointless, so all is allowed. */
	ownerPassword?: string
	/** What someone with the open password may do; everything when not given. */
	permissions?: Partial<Permissions>
}

/** The cipher a copy gets: the original's when it is AES, AES-256 otherwise. */
const copyCipher = (cipher: Cipher | 'unknown' | undefined): Cipher => (cipher === 'AES-128' ? 'AES-128' : 'AES-256')

/**
 * Encrypts a PDF with AES-256.
 *
 * @param bytes - the PDF; if it is already encrypted, `currentPassword` opens it first
 * @param currentPassword - the existing open (or owner) password of an encrypted input
 * @returns the encrypted copy
 * @throws {PasswordError} when an encrypted input's password is missing or wrong
 * @example const locked = await addPassword(bytes, { userPassword: 'open', ownerPassword: 'owner', permissions: { copying: false } })
 */
export async function addPassword(bytes: Uint8Array, options: PasswordOptions, currentPassword?: string): Promise<Uint8Array> {
	const { doc } = await openForWrite(bytes, currentPassword)
	const ownerPassword = options.ownerPassword || options.userPassword
	// With no separate owner password, limits would be lifted by the open password itself: grant all.
	const permissions = options.ownerPassword ? { ...allPermissions, ...options.permissions } : allPermissions
	doc.encrypt({ userPassword: options.userPassword, ownerPassword, permissions, algorithm: 'AES-256' })
	return doc.save()
}

/**
 * Removes a PDF's password: the copy opens without one and has no limits.
 *
 * @param password - the open password or the owner password
 * @throws {PasswordError} when the password is wrong
 */
export async function removePassword(bytes: Uint8Array, password: string): Promise<Uint8Array> {
	const { doc } = await openForWrite(bytes, password)
	return doc.save()
}

/**
 * Whether a copy encrypted from these passwords keeps the original's permission limits: only when the
 * owner password is known (and is not just the open password).
 */
export async function keepsPermissions(original: Uint8Array, passwords: Passwords): Promise<boolean> {
	return !!passwords.owner && (await isOwnerPassword(original, passwords.owner, passwords.user))
}

/**
 * Encrypts a tool's output the way the original was encrypted: the same open password, and the same
 * permission limits when the owner password is known (else no limits; see the header).
 *
 * @param original - the encrypted PDF the tool started from; read only for its `/Encrypt` dictionary
 * @param bytes - the tool's unencrypted output
 * @returns `bytes` encrypted; `bytes` unchanged when the original wasn't encrypted
 * @throws when the original uses certificate (public-key) security, which a password can't recreate
 * @throws {OwnerPasswordNeededError} when the original has no open password and the owner password
 *   given doesn't open it: there would be nothing to protect the copy with
 */
export async function reencryptLike(original: Uint8Array, bytes: Uint8Array, passwords: Passwords): Promise<Uint8Array> {
	const encryption = await readEncryption(original)
	if (!encryption.encrypted) return bytes
	if (encryption.cipher === 'unknown') throw new Error('The original is protected by certificates, not a password; it can only be saved as a new, unprotected PDF')
	const ownerKnown = await keepsPermissions(original, passwords)
	if (!passwords.user && !ownerKnown) throw new OwnerPasswordNeededError()
	const doc = await PDFDocument.load(bytes, { updateMetadata: false, preserveXFA: true })
	doc.encrypt({
		userPassword: passwords.user,
		ownerPassword: ownerKnown ? passwords.owner : passwords.user,
		permissions: ownerKnown ? (encryption.permissions ?? allPermissions) : allPermissions,
		algorithm: copyCipher(encryption.cipher)
	})
	return doc.save()
}

/**
 * What happens to an encrypted input's password on the output. One of the two must be said: a tool
 * never decides on its own that a protected file's copy goes out open (Docs/PDFs (design).md →
 * Changing the original).
 */
export interface PasswordChoice {
	/** Encrypt the output like the input (`reencryptLike`). */
	keepPassword?: Passwords
	/** The person chose an output without the password. */
	dropPassword?: boolean
}

/** Thrown when an encrypted input comes without a choice of what happens to its password. */
export class PasswordChoiceError extends Error {
	constructor(what = 'This PDF') {
		super(`${what} is protected by a password: say whether the result keeps it (keepPassword) or not (dropPassword)`)
		this.name = 'PasswordChoiceError'
	}
}

/**
 * Thrown when a file that opens without a password (it only limits printing, copying…) is to keep its
 * protection, but its owner password isn't known: the limits can only be set again with it.
 */
export class OwnerPasswordNeededError extends Error {
	constructor() {
		super('This PDF opens without a password and only limits what can be done with it; those limits can only be kept with its owner password')
		this.name = 'OwnerPasswordNeededError'
	}
}

/**
 * Refuses to go on with an encrypted input when nothing says what becomes of its password, or when the
 * password to keep is no password at all (checked again, against the file, by `reencryptLike`).
 *
 * @throws {PasswordChoiceError}
 * @throws {OwnerPasswordNeededError}
 */
export function requirePasswordChoice(encryption: { encrypted: boolean }, choice: PasswordChoice, what?: string) {
	if (!encryption.encrypted) return
	if (!choice.keepPassword && !choice.dropPassword) throw new PasswordChoiceError(what)
	if (choice.keepPassword && !choice.keepPassword.user && !choice.keepPassword.owner) throw new OwnerPasswordNeededError()
}

/** The output as the choice says: encrypted like the original, or as it is. */
export async function applyPasswordChoice(original: Uint8Array, bytes: Uint8Array, encryption: { encrypted: boolean }, choice: PasswordChoice): Promise<Uint8Array> {
	requirePasswordChoice(encryption, choice)
	return encryption.encrypted && choice.keepPassword ? reencryptLike(original, bytes, choice.keepPassword) : bytes
}
