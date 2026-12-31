/*
	──────────────────────────────
	   Paths and texts an agent may handle
	──────────────────────────────
	An agent's workspace never reaches some of the vault whatever folders it was given: `.obsidian`, whose plugin code runs on
	people's computers, `.oxidian`, `.trash`, `.git`, and files that hold logins. Nor any other hidden folder, unless its person
	chose that one (`Agent.hidden`). The server asks here on every read and write; the program asks too, to say why before
	anything is sent.

	→ KEY: decided on the NAME for both ends, so the server can hold to it. What a file SAYS (`secretIn`) is checked where
	  its text is at hand: the program before it uploads, the server when a tool writes. It catches accidents, not someone
	  hiding a secret on purpose.
*/

/** File names that hold logins or private keys, in lower case. Notes (`.md`) are never matched: "Secrets.md" is a note. */
const SECRET_NAMES: readonly RegExp[] = [
	/^\.(env|dev\.vars)(\..+)?$/,
	/\.env$/,
	/^\.(envrc|npmrc|yarnrc\.yml|netrc|pypirc|git-credentials|htpasswd|pgpass|my\.cnf|mylogin\.cnf|dockercfg|terraformrc|vault-token|s3cfg|boto|credentials(\.json)?)$/,
	/^\..+_history$/,
	/^id_(rsa|dsa|ecdsa|ed25519)(_sk)?$/,
	/\.(pem|p12|pfx|jks|keystore|kdbx|ppk)$/,
	/^(credentials|secrets?|service-account|client_secret[^/]*)\.(json|ya?ml|toml|ini)$/
];
/**
 * Where programs keep a login under a name that says little: their own hidden folders (`.codex/auth.json`, `.vscode/sftp.json`, `.config/gh/hosts.yml`).
 * Anywhere else such a file is a project's own. (`path` from the first hidden part on, in lower case.)
 */
const SECRET_IN_HIDDEN = /\/(credentials|(auth|oauth_creds|application_default_credentials|sftp)\.json|gh\/hosts\.ya?ml|github-copilot\/(hosts|apps)\.json)$/;

/** Whether a file's name says it holds a login or a private key (its last part decides; in a hidden folder, some more names do). */
export function isSecretFile(path: string): boolean {
	const lower = path.toLowerCase();
	const name = lower.slice(lower.lastIndexOf('/') + 1);
	const hidden = `/${lower}`.indexOf('/.');
	return SECRET_NAMES.some((pattern) => pattern.test(name)) || (hidden >= 0 && SECRET_IN_HIDDEN.test(lower.slice(hidden)));
}

/** Why an agent may not make a file at a path (`agentPathProblem`). */
export type AgentPathProblem = 'secret' | 'hidden' | 'unsafe';

/** Names Windows keeps for itself, with any extension or none. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i;
/** Characters a Windows file name can't hold (`:` would also write into an alternate stream), and control characters. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[<>:"\\|?*\u0000-\u001f\u007f]/;
/**
 * The shape of a short name Windows gives beside a long one (`CLIENT~1`, `PLAN~2.MD`): writing to it writes to the file that
 * has it, whose own name says something else.
 */
const SHORT_NAME = /^[^.]{0,6}~\d{1,6}(\.[^.]{0,3})?$/;
/** Spaces that aren't the space bar's, which Obsidian and people take for it. */
const ODD_SPACE = /[\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]/;
/** Characters nobody sees in a name. */
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\u3164\ufeff\uffa0]/;
/** The two joiners, nobody sees either, where they join nothing: between two emoji, or two letters of a script that joins its letters, they are spelling. */
const LOOSE_JOINER = /(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Tamil}\p{Script=Telugu}])[\u200c\u200d]|[\u200c\u200d](?![\p{L}\p{Extended_Pictographic}])/u;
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
 * @description `nameProblem`, and what makes a name look like another, or be another file on some computer: the same letters
 *   stored in another way, and characters nobody sees. An agent picks its names, so it is held to what everyone reads alike;
 *   a person's own files may have any of these.
 */
export function agentNameProblem(part: string): string | null {
	const problem = nameProblem(part);
	if (problem) return problem;
	if (SHORT_NAME.test(part)) return 'is written as the short names Windows gives files (~ and a number), and could open another one';
	if (part !== part.normalize('NFC')) return 'has an accent stored apart from its letter: write it as one character (Unicode NFC)';
	if (ODD_SPACE.test(part)) return 'has a space that isn\'t an ordinary one (such as a no-break space)';
	if (INVISIBLE.test(part) || LOOSE_JOINER.test(part)) return 'has a character nobody can see';
	return null;
}

/** A path as folders are compared: in any letter case, and an accented letter however it is stored. */
export const foldPath = (path: string): string => path.normalize('NFC').toLowerCase();

/**
 * A path as widely as any disk takes two names for one: a Mac opens `Secret` by `ſecret` (a long s), and takes the Greek
 * `ς` for `σ`. It joins names that are two folders elsewhere (`Maße` and `Masse`), so it may only ever take access away.
 */
export const foldPathWidely = (path: string): string => foldPath(path).toUpperCase();

/**
 * Folders no agent ever sees, chosen or not, at any depth: Obsidian's and Oxidian's own, those of Git and its like, whose settings name
 * programs to run, and those programs keep logins in.
 */
const NEVER: ReadonlySet<string> = new Set(
	['.obsidian', '.oxidian', '.trash', '.git', '.hg', '.svn', '.jj', '.ssh', '.gnupg', '.aws', '.azure', '.gcloud', '.kube', '.docker', '.terraform.d', '.password-store'].map((name) => foldPathWidely(name))
);
const isNever = (part: string): boolean => part.startsWith('.') && NEVER.has(foldPathWidely(part));

/**
 * @description Whether no agent sees a path, whatever its workspace's folders say: it holds logins, or it is hidden (a file or a
 *   folder in it starts with a dot) and its person didn't choose that. The server answers as if it didn't exist.
 *   → KEY: everything in a chosen folder belongs to it, its own dotfiles included, but for what no agent ever sees (`NEVER`,
 *   `isSecretFile`). A folder in one that wasn't chosen stays shut, also when its name was.
 * @param chosen - the hidden folders its person chose (`Agent.hidden`): by name, or by place (with a `/`). Compared in any letter
 *   case and however accents are stored, and no wider: `.ſcratch` is another folder than `.scratch`
 * @example hiddenFromAgents('Site/.scratch/.gitignore', ['.scratch']) // false
 * @example hiddenFromAgents('.scratch/a.md', ['.scratch']) // true: at the top of the vault it's one person's own
 */
export function hiddenFromAgents(path: string, chosen: readonly string[] = []): boolean {
	return isSecretFile(path) || inHidden(path, chosen);
}

/** `hiddenFromAgents` by the hidden folders alone. */
const inHidden = (path: string, chosen: readonly string[]): boolean => path.split('/').some((part) => part.startsWith('.')) && chosenHidden(path, chosen) === null;

/**
 * The hidden folder somebody chose that a path is in (or that it is), as the path spells it. Null for a path in none, and for one no
 * agent ever sees.
 */
export function chosenHidden(path: string, chosen: readonly string[]): string | null {
	// Nearly every path: nothing below its first name starts with a dot.
	if (!chosen.length || !path.includes('/.')) return null;
	const parts = path.split('/');
	const first = parts.findIndex((part) => part.startsWith('.'));
	// (At the very top it's one person's own.)
	if (first < 1 || parts.some(isNever)) return null;
	const at = foldPath(path);
	const name = foldPath(parts[first]);
	const depths = chosen.map(foldPath).flatMap((folder) => {
		if (!folder.includes('/')) return folder === name ? [first + 1] : [];
		return at === folder || at.startsWith(folder + '/') ? [folder.split('/').length] : [];
	});
	return depths.length ? parts.slice(0, Math.min(...depths)).join('/') : null;
}

/**
 * Why a folder can't be chosen for an agent (`hiddenChoiceProblem`): it isn't hidden (its name has no dot at the start); it's one no
 * agent ever sees; it's at the top of the vault, where a hidden folder is each person's own and never shared; it isn't a name
 * every computer can hold.
 */
export type HiddenChoiceProblem = 'not-hidden' | 'never' | 'top' | 'unsafe';

/**
 * @description What is wrong with a hidden folder somebody wants to give an agent, or null.
 * @param entry - a name (`.scratch`, wherever a folder has it), or a place in the vault (`Site/.scratch`)
 * @example hiddenChoiceProblem('.Obsidian') // 'never'
 */
export function hiddenChoiceProblem(entry: string): HiddenChoiceProblem | null {
	const parts = entry.split('/');
	const name = parts[parts.length - 1];
	if (parts.some((part) => part === '' || part === '.' || part === '..' || nameProblem(part) !== null) || agentNameProblem(name.normalize('NFC')) !== null) return 'unsafe';
	if (parts.some((part) => isNever(part)) || isSecretFile(name)) return 'never';
	if (!name.startsWith('.')) return 'not-hidden';
	return parts.length > 1 && parts[0].startsWith('.') ? 'top' : null;
}

/**
 * @description Why an agent may not make a file at `path`, or null when it may (its folders still decide). Stricter than
 *   for a person's device: a name that one of the vault's computers can't hold is refused at once, where an agent can
 *   simply pick another, rather than failing on that computer later.
 * @param path - inside the vault, parts joined by `/`
 * @param known - folders and files that are there already, spelled as they are. Below one, or at it, its own names aren't
 *   held to `agentNameProblem`: a person chose them (a Mac names its screenshots with a no-break space), and an agent goes on
 *   working there.
 * @param chosen - the hidden folders its person chose (`hiddenFromAgents`)
 * @returns `secret`: its name says it holds a login; `hidden`: it's in a hidden folder that wasn't chosen, or is a hidden file outside
 *   those; `unsafe`: an empty, `.` or `..` part, or one with an `agentNameProblem` (in `known`, a `nameProblem`)
 * @example agentPathProblem('Projects/Site/.env') // 'secret'
 * @example agentPathProblem('.obsidian/plugins/x/main.js') // 'hidden'
 * @example agentPathProblem('Notes/con.md') // 'unsafe'
 */
export function agentPathProblem(path: string, known: readonly string[] = [], chosen: readonly string[] = []): AgentPathProblem | null {
	const parts = path.split('/');
	if (parts.some((part) => part === '' || part === '.' || part === '..')) return 'unsafe';
	if (isSecretFile(path)) return 'secret';
	if (inHidden(path, chosen)) return 'hidden';
	const there = Math.max(0, ...known.filter((at) => at !== '' && (path === at || path.startsWith(at + '/'))).map((at) => at.split('/').length));
	return parts.some((part, i) => (i < there ? nameProblem(part) : agentNameProblem(part)) !== null) ? 'unsafe' : null;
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
