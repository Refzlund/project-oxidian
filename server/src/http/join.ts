/*
	──────────────────────────────
	          Join page
	──────────────────────────────
	`/join/<vault>/<code>` on the vault's own server: the page a join link opens, and the downloads it offers
	(a ready vault as a zip, the Windows setup program). See Docs/Easy setup (design).md.

	→ KEY: nothing here uses a code up. The page and its downloads only LOOK at it (`peekInvite`); the device
	  that joins POSTs to `claim`. Link previews in chat apps open the page, and must not spend the invite.
	→ GOTCHA: names on the page (people, the vault) are typed by users: always through `escape`.
*/
import {
	appJoinLink,
	COMPANION_APK_URL,
	JOIN_FILE,
	joinUrl,
	vaultFolderName,
	type JoinFile,
	type JoinInfo,
	type JoinTarget
} from '@oxidian/protocol';
import { OXIDIAN_CODE_FILES as PLUGIN_FILES, OXIDIAN_PLUGIN_ID as PLUGIN_ID } from '../core/vault';
import { zip } from './zip';

/** The kind of device a page is opened on, from its User-Agent; it decides which step the page leads with. */
export type DeviceFamily = 'windows' | 'mac' | 'android' | 'ios' | 'other';

/** @description Guesses the device from a User-Agent header (iPadOS presents itself as a Mac, so it reads as 'mac'). */
export function deviceFamily(userAgent: string): DeviceFamily {
	if (/Android/i.test(userAgent)) return 'android';
	if (/iPhone|iPad|iPod/i.test(userAgent)) return 'ios';
	if (/Windows/i.test(userAgent)) return 'windows';
	if (/Macintosh|Mac OS X/i.test(userAgent)) return 'mac';
	return 'other';
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * @description The files of a ready vault, under one folder named after the vault: Oxidian's code, Oxidian
 *   switched on, and the join file the plugin reads on its first start.
 * @param target - where the vault joins
 * @param info - what the code is for (its suggested vault name)
 * @param plugin - Oxidian's code files by name, as the vault has them
 * @returns the zip's bytes and its download name
 */
export function readyVault(target: JoinTarget, info: JoinInfo, plugin: Record<string, Uint8Array>): { name: string; bytes: Uint8Array } {
	const folder = vaultFolderName(info.vaultName);
	const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, '\t'));
	const join: JoinFile = { ...target, vaultName: info.vaultName };
	const entries = [
		...PLUGIN_FILES.filter((f) => plugin[f]).map((f) => ({ path: `${folder}/.obsidian/plugins/${PLUGIN_ID}/${f}`, bytes: plugin[f] })),
		{ path: `${folder}/.obsidian/community-plugins.json`, bytes: encode([PLUGIN_ID]) },
		{ path: `${folder}/${JOIN_FILE}`, bytes: encode(join) }
	];
	return { name: `${folder}.zip`, bytes: zip(entries) };
}

/** The `content-disposition` for a download named `name` (RFC 6266, with a UTF-8 name for the vault's own letters). */
export function attachment(name: string): string {
	const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Whether the setup program and the vault's own copy of Oxidian are there to hand out. */
export interface JoinOffers {
	/** The vault has Oxidian's code synced, so the ready vault can be built. */
	vault: boolean;
}

/**
 * @description The join page: who invited whom, then the step for this kind of device first, and every other way
 *   below it.
 * @param target - the link's server, vault and code
 * @param info - what the code is for; null when it is used, expired or unknown
 * @param family - the device the page is opened on
 * @param offers - what can be downloaded
 */
export function joinPage(target: JoinTarget, info: JoinInfo | null, family: DeviceFamily, offers: JoinOffers): string {
	if (!info) {
		return page(
			'This link no longer works',
			`<p>It has been used, it has expired, or it was cancelled. Join links work once.</p>
			<p>Ask the person who sent it for a new one.</p>`
		);
	}

	const base = joinUrl(target);
	const vaultName = escape(info.vaultName);
	const by = escape(info.by || 'Someone');
	const intro =
		info.kind === 'person'
			? `<p><b>${by}</b> invited you to the Obsidian vault <b>${vaultName}</b>. Your notes stay in sync on every device you add.</p>`
			: `<p><b>${by}</b> made this link to add a device for <b>${escape(info.personName ?? '')}</b> to the vault <b>${vaultName}</b>.</p>`;
	const expires = `<p class="small">This link works once, until ${escape(new Date(info.expires).toUTCString())}. Opening this page doesn't use it up.</p>`;
	const trust = `<p class="small">When Obsidian opens the vault the first time, it may ask whether you trust the vault's author. Choose <b>Trust author and enable plugins</b>: that turns on Oxidian, which then joins by itself.</p>`;
	const noVault = offers.vault
		? ''
		: `<p class="warn">The vault doesn't have Oxidian's own files yet, so there's nothing to download. Ask ${by} to open the vault in Obsidian once, with Oxidian's sync on, and then try again.</p>`;

	const zipStep = offers.vault
		? `<p><a class="button" href="${escape(base)}/vault.zip">Download your vault</a></p>
		<ol class="small"><li>Unzip it where you want the vault to live.</li>
		<li>In Obsidian, choose <b>Open folder as vault</b> and pick the unzipped folder <b>${escape(vaultFolderName(info.vaultName))}</b>.</li></ol>`
		: '';
	const obsidianLink = `obsidian://oxidian-invite?${new URLSearchParams({ server: target.server, vault: target.vault, code: target.code })}`;

	const steps: Record<DeviceFamily, string> = {
		windows: offers.vault
			? `<h2>On this computer</h2>
			<p><a class="button" href="${escape(base)}/setup.exe">Download Oxidian setup</a></p>
			<p class="small">Run it. It installs Obsidian if you don't have it, asks where to put the vault, and opens it. Windows may say <b>Windows protected your PC</b>: choose <b>More info → Run anyway</b>.</p>`
			: '',
		android: `<h2>On this phone</h2>
			<ol><li><a class="button" href="${escape(COMPANION_APK_URL)}">Get the Oxidian app</a>
			<p class="small">Android asks whether to allow installing apps from your browser: allow it, install, then come back here.</p></li>
			<li><a class="button" href="${escape(appJoinLink(target, info.vaultName))}">Open in the app</a>
			<p class="small">The app joins, then offers <b>Install the vault on this phone</b>.</p></li></ol>`,
		ios: offers.vault ? `<h2>On this iPhone or iPad</h2>${zipStep}<p class="small">Unzip it in the Files app, under <b>On My iPhone → Obsidian</b>.</p>` : '',
		mac: offers.vault ? `<h2>On this Mac</h2>${zipStep}` : '',
		other: offers.vault ? `<h2>On this device</h2>${zipStep}` : ''
	};

	// Windows and Android have steps of their own; every other device uses the ready vault, offered once.
	const others = (['windows', 'android'] as const)
		.filter((f) => f !== family)
		.map((f) => steps[f])
		.filter(Boolean)
		.map((s) => s.replace(/<h2>/g, '<h3>').replace(/<\/h2>/g, '</h3>'));
	const zipLeads = family === 'mac' || family === 'ios' || family === 'other';
	const anywhere = `${offers.vault && !zipLeads ? `<h3>A ready vault, for any device (Mac, iPhone, Linux…)</h3>${zipStep}<p class="small">On an iPhone or iPad, unzip it in the Files app, under <b>On My iPhone → Obsidian</b>.</p>` : ''}
		<h3>Already using Oxidian on this device?</h3>
		<p><a href="${escape(obsidianLink)}">Open in Obsidian</a></p>
		<p class="small">Or in Obsidian, under <b>Settings → Oxidian → Sync</b>, paste: <code>${escape(base)}</code></p>`;

	return page(
		`Join ${vaultName}`,
		`${intro}${noVault}${steps[family]}${trust}${expires}<details><summary>Other devices and ways</summary>${others.join('')}${anywhere}</details>`
	);
}

function page(title: string, body: string): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">
<title>${title}</title><style>
body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:3rem auto;padding:0 1rem;color:#222}
h1{font-size:1.6rem}h2{font-size:1.2rem;margin-top:2rem}h3{font-size:1rem;margin-top:1.5rem}
.button{display:inline-block;background:#7c3aed;color:#fff;padding:.8rem 1.4rem;border-radius:.6rem;text-decoration:none;font-weight:600}
.small{font-size:.9rem;color:#555}.warn{background:#fff4e5;padding:.6rem .8rem;border-radius:.4rem}
code{word-break:break-all;background:#f3f0ff;padding:.1rem .3rem;border-radius:.3rem}ol{padding-left:1.2rem}li{margin:.6rem 0}
details{margin-top:2rem}summary{cursor:pointer;font-weight:600}
@media (prefers-color-scheme:dark){body{background:#1e1e1e;color:#ddd}.small{color:#aaa}code{background:#2d2640}.warn{background:#3a2c14}}
</style></head><body><h1>${title}</h1>${body}</body></html>`;
}

