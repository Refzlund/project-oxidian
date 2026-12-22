/*
	──────────────────────────────
	   Paths and texts an agent may handle
	──────────────────────────────
	An agent's workspace never reaches some of the vault whatever folders it was given: hidden folders (`.obsidian`, whose
	plugin code runs on people's computers, `.oxidian`, `.trash`), and files that hold logins. The server asks here on every
	read and write; the program asks too, to say why before anything is sent.

	→ KEY: decided on the NAME for both ends, so the server can hold to it. What a file SAYS (`secretIn`) is checked where
	  its text is at hand: the program before it uploads, the server when a tool writes. It catches accidents, not someone
	  hiding a secret on purpose.
*/

/** File names that hold logins or private keys, in lower case. Notes (`.md`) are never matched: "Secrets.md" is a note. */
const SECRET_NAMES: readonly RegExp[] = [
	/^\.env(\..+)?$/,
	/\.env$/,
	/^\.(npmrc|netrc|pypirc|git-credentials|htpasswd|pgpass|dockercfg)$/,
	/^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
	/\.(pem|p12|pfx|jks|keystore|kdbx|ppk)$/,
	/^(credentials|secrets?|service-account|client_secret[^/]*)\.(json|ya?ml|toml|ini)$/
];

/** Whether a file's name says it holds a login or a private key (its last part alone decides). */
export function isSecretFile(path: string): boolean {
	const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
	return SECRET_NAMES.some((pattern) => pattern.test(name));
}

/**
 * Whether no agent ever sees a path, whatever its workspace's folders say: in or under a hidden folder, a hidden file,
 * or one that holds logins. The server answers as if it didn't exist.
 */
export function hiddenFromAgents(path: string): boolean {
	return path.split('/').some((part) => part.startsWith('.')) || isSecretFile(path);
}

/** Why an agent may not make a file at a path (`agentPathProblem`). */
export type AgentPathProblem = 'secret' | 'hidden' | 'unsafe';

/** Names Windows keeps for itself, with any extension or none. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** Characters a Windows file name can't hold (`:` would also write into an alternate stream), and control characters. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>:"\\|?*\u0000-\u001f\u007f]/;
/** Longest file or folder name most file systems take, in UTF-8 bytes. */
const PART_BYTES = 255;

const encoder = new TextEncoder();

/**
 * @description What stops one of the vault's computers from holding a file or folder by this name (one part of a path), or
 *   null when they all can. For the message: it finishes "its name …".
 * @example nameProblem('a:b.md') // 'holds a character Windows can't: <>:"\\|?*'
 */
export function nameProblem(part: string): string | null {
	if (FORBIDDEN.test(part)) return 'holds a character Windows can\'t use in a name: < > : " \\ | ? * or a control character';
	if (RESERVED.test(part)) return 'is one Windows keeps for itself (con, prn, aux, nul, com1, lpt1 and the like)';
	if (/[. ]$/.test(part)) return 'ends in a dot or a space, which Windows drops';
	if (encoder.encode(part).length > PART_BYTES) return 'is too long (255 bytes at most)';
	return null;
}

/**
 * @description Why an agent may not make a file at `path`, or null when it may (its folders still decide). Stricter than
 *   for a person's device: a name that one of the vault's computers can't hold is refused at once, where an agent can
 *   simply pick another, rather than failing on that computer later.
 * @param path - inside the vault, parts joined by `/`
 * @returns `secret`: its name says it holds a login; `hidden`: a part starts with a dot; `unsafe`: an empty, `.` or `..`
 *   part, a character or name Windows can't hold, a part ending in a dot or a space, or one too long
 * @example agentPathProblem('Projects/Site/.env') // 'secret'
 * @example agentPathProblem('.obsidian/plugins/x/main.js') // 'hidden'
 * @example agentPathProblem('Notes/con.md') // 'unsafe'
 */
export function agentPathProblem(path: string): AgentPathProblem | null {
	const parts = path.split('/');
	if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'unsafe';
	if (isSecretFile(path)) return 'secret';
	if (parts.some((part) => part.startsWith('.'))) return 'hidden';
	return parts.some((part) => nameProblem(part) !== null) ? 'unsafe' : null;
}

/** Texts that are a login by their shape: what each is called, and what gives it away. */
const SECRET_TEXTS: readonly (readonly [kind: string, pattern: RegExp])[] = [
	// With the start of its data: the line alone stands in many a guide.
	['a private key', /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:(?!-----END)[^]){0,300}?[A-Za-z0-9+/]{40,}/],
	['an Oxidian workspace key', /\boxw1\.[A-Za-z0-9_-]{8,32}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/],
	['a GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/],
	['an API key', /\bsk-(?:ant-|proj-)[A-Za-z0-9_-]{20,}/],
	['an AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
	['a Slack token', /\bxox[abprs]-[A-Za-z0-9-]{20,}/],
	['a Google API key', /\bAIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/],
	['a Stripe live key', /\b[rs]k_live_[0-9A-Za-z]{20,}/],
	['an npm token', /\bnpm_[A-Za-z0-9]{36}\b/]
];

/** What a guide writes in place of a key, as `AKIAIOSFODNN7EXAMPLE` is. */
const EXAMPLE = /EXAMPLE(?:KEY)?$/i;

/**
 * @description Every login a text holds, by its shape: what each is, and the login itself.
 *   → KEY: for comparing with another text only. It must never be printed, logged or kept.
 */
export function secretsIn(text: string): { kind: string; secret: string }[] {
	return SECRET_TEXTS.flatMap(([kind, pattern]) =>
		[...text.matchAll(new RegExp(pattern, 'g'))].filter(([secret]) => !EXAMPLE.test(secret)).map(([secret]) => ({ kind, secret }))
	);
}

/**
 * @description Whether a text holds something that is a login by its shape, for refusing to put it in the vault.
 * @returns what it is, for the message ("a private key"); null when nothing in it looks like one. Never the text itself:
 *   the message is logged.
 */
export const secretIn = (text: string): string | null => secretsIn(text)[0]?.kind ?? null;
