import { unlockingWith } from '../write/password-role'
import type { PasswordChoices } from './copy-choices'

/*
	──────────────────────────────
	   Which password is which
	──────────────────────────────
	A protected PDF opens with its open password or its owner password, and pdf-lib doesn't say which. A
	copy that keeps the protection must keep the ORIGINAL's open password: writing the owner password in
	its place would lock the copy to everyone who only knows the real one. So the passwords the dialog
	holds (the view's, and what is typed) are sorted by `write/password-role.ts` before a copy is made.
*/

/**
 * The dialog's passwords sorted out: a password typed (or opened with) as the open password that is in
 * fact the owner password moves to `owner`, and the open password is recovered from it where the file
 * keeps it (RC4 and AES-128). For AES-256 it can't be: `open` is then empty, and the dialog asks for it
 * when the copy is to keep the protection (`passwordProblem`).
 *
 * @param bytes - the protected original
 */
export async function sortPasswords(bytes: Uint8Array, typed: PasswordChoices): Promise<PasswordChoices> {
	if (typed.open) {
		const unlocking = await unlockingWith(bytes, typed.open, typed.owner || undefined)
		if (unlocking.kind === 'owner-only') return { ...typed, open: '', owner: unlocking.owner }
		return { ...typed, open: unlocking.passwords.user, owner: unlocking.passwords.owner ?? typed.owner }
	}
	if (!typed.owner) return typed
	// Only an owner password: the open password comes from it where the file keeps it, or is the empty one.
	const unlocking = await unlockingWith(bytes, typed.owner)
	return unlocking.kind === 'unlocked' && unlocking.passwords.owner !== undefined ? { ...typed, open: unlocking.passwords.user } : typed
}
