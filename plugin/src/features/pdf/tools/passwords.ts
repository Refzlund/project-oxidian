/*
	──────────────────────────────
	   Passwords for this session
	──────────────────────────────
	The passwords people typed into a tool, kept in memory by file path until Obsidian closes, as the
	PDF view keeps the one that opened a file (Docs/PDFs (design).md → Password-protected PDFs). Nothing
	here is ever written anywhere.
*/

import type { KnownPasswords } from './in-place'

const known = new Map<string, KnownPasswords>()

/** The passwords known for a PDF this session, if any. */
export const knownPasswords = (path: string): KnownPasswords | undefined => known.get(path)

/** Remembers a PDF's passwords for this session (an owner password given later is added). */
export function rememberPasswords(path: string, passwords: KnownPasswords): void {
	const before = known.get(path)
	known.set(path, { user: passwords.user, ...((passwords.owner ?? before?.owner) ? { owner: passwords.owner ?? before?.owner } : {}) })
}

/** Forgets every password (the plugin unloads). */
export const forgetPasswords = () => known.clear()
