/*
	──────────────────────────────
	    May this PDF be rewritten?
	──────────────────────────────
	Page tools (organise, crop, rotate) change the original on *Apply* (Arthur's choice 2). Before any of
	them writes, this says whether the file may be rewritten in place, and how a protected one must be
	protected again (Docs/PDFs (design).md → Changing the original).

	→ KEY: a signed PDF is never rewritten in place (any rewrite breaks its signature), nor one with XFA
	  forms, nor one protected by certificates (a password can't put that protection back). Those offer
	  only *Save as new PDF*, and the dialog says why with `refusal`.
	→ KEY: a password-protected PDF is rewritten only encrypted again (pdf-lib would otherwise save it
	  open and sync an unprotected file everywhere). Its permission limits survive only with the owner
	  password; without it the dialog says so plainly and the person chooses.
	→ NOTE: AcroForm fields are allowed: the libraries spike measured that pdf-lib keeps them working
	  through page tools, with the write layer's clean-up of deleted pages' objects.
*/

import { allPermissions, hasXfa, isOwnerPassword, isSigned, openForWrite, PasswordError, readEncryption, type EncryptionInfo, type Permissions } from '../write/load'

/** Why a PDF can't be rewritten in place. */
export type Refusal = 'signed' | 'xfa' | 'certificate'

/** What a page tool may do with a PDF. */
export type InPlaceCheck =
	/** It needs its password before anything can be said. */
	| { kind: 'needs-password'; wrong: boolean; encryption: EncryptionInfo }
	/** It may only be saved as a new file. */
	| { kind: 'refused'; refusal: Refusal; encryption: EncryptionInfo }
	/** It may be rewritten in place; `limited` when it has permission limits that need the owner password to keep. */
	| { kind: 'allowed'; encryption: EncryptionInfo; limited: boolean }

/** The sentence a dialog shows for each refusal, instead of its *Apply* button. */
export const refusalText: Record<Refusal, string> = {
	signed: 'This PDF is digitally signed, and changing it would break the signature. It can only be saved as a new PDF.',
	xfa: 'This PDF holds an XFA form, which rewriting it could break. It can only be saved as a new PDF.',
	certificate: 'This PDF is protected by certificates, not a password, and that protection can’t be put back. It can only be saved as a new, unprotected PDF.'
}

/** Whether a permission set limits anything. */
export const hasLimits = (permissions: Permissions | undefined): boolean =>
	!!permissions && (Object.keys(allPermissions) as (keyof Permissions)[]).some((key) => permissions[key] !== allPermissions[key])

/**
 * Whether a page tool may rewrite this PDF in place.
 *
 * @param bytes - the PDF as it is in the vault; not changed
 * @param password - its open (or owner) password, when it has one and it is known
 */
export async function checkInPlace(bytes: Uint8Array, password?: string): Promise<InPlaceCheck> {
	const encryption = await readEncryption(bytes)
	if (encryption.encrypted && encryption.cipher === 'unknown') return { kind: 'refused', refusal: 'certificate', encryption }
	let doc
	try {
		doc = (await openForWrite(bytes, password)).doc
	} catch (error) {
		if (error instanceof PasswordError) return { kind: 'needs-password', wrong: error.reason === 'wrong', encryption }
		throw error
	}
	if (isSigned(doc)) return { kind: 'refused', refusal: 'signed', encryption }
	if (hasXfa(doc)) return { kind: 'refused', refusal: 'xfa', encryption }
	return { kind: 'allowed', encryption, limited: encryption.encrypted && hasLimits(encryption.permissions) }
}

/** The passwords a protected PDF is written back with, as far as the person gave them. */
export interface KnownPasswords {
	/** The open password ('' for a file that opens without one). */
	user: string
	/** The owner (permissions) password, when given. */
	owner?: string
}

/** What the dialog says about a protected PDF's limits once the owner password was (or wasn't) given. */
export type LimitsOutcome = 'kept' | 'lost' | 'wrong-owner'

/**
 * Whether a protected PDF's permission limits survive a rewrite with these passwords.
 *
 * @returns `kept` with the right owner password, `wrong-owner` when one was given that isn't it, and
 *   `lost` when none was given (the copy keeps the open password and allows everything)
 */
export async function limitsOutcome(bytes: Uint8Array, passwords: KnownPasswords): Promise<LimitsOutcome> {
	if (!passwords.owner) return 'lost'
	return (await isOwnerPassword(bytes, passwords.owner, passwords.user)) ? 'kept' : 'wrong-owner'
}

/** The sentence for a protected PDF that will lose its permission limits. */
export const limitsLostText =
	'Without the owner password, the rewritten PDF keeps its password but loses its permission limits (printing, copying): anyone who opens it may do everything. Give the owner password to keep them, or save it as a new PDF.'

/** The same for a PDF that opens without a password and only limits what may be done with it. */
export const limitsLostOpenText =
	'This PDF opens without a password but limits printing and copying. Without the owner password, the rewritten PDF has no limits. Give the owner password to keep them, or save it as a new PDF.'
