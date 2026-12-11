import { relaySignature, type WakeRequest } from '@oxidian/protocol';
import type { Sql } from './sql';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The push relay Uidini runs for every vault server, used unless PUSH_RELAY says otherwise. */
export const DEFAULT_RELAY = 'https://push.oxidian.app';

/** PUSH_RELAY values that turn push off. */
const OFF = new Set(['off', 'false', 'none', 'no', '0', 'disabled']);

/**
 * @description The relay a vault server wakes phones through, from its PUSH_RELAY setting.
 * @param setting - PUSH_RELAY: unset or blank for Uidini's relay; `off` (or `false`, `none`, `no`, `0`,
 *   `disabled`) for no push; or another relay's `https://` address (`http://` only for localhost, for testing)
 * @returns the address without a trailing slash, or null for no push (phones then fetch every 15 minutes and
 *   whenever the app is opened); also null for a value that is none of these (`relaySettingProblem` says why)
 */
export function relayAddress(setting: string | undefined): string | null {
	const value = setting?.trim() ?? '';
	if (value === '') return DEFAULT_RELAY;
	if (OFF.has(value.toLowerCase())) return null;
	return relaySettingProblem(setting) ? null : value.replace(/\/+$/, '');
}

/**
 * @description Why a PUSH_RELAY value can't be used (to log once when the server starts), or null when it can.
 * A mistyped value turns push off rather than sending device tokens somewhere unintended.
 */
export function relaySettingProblem(setting: string | undefined): string | null {
	const value = setting?.trim() ?? '';
	if (value === '' || OFF.has(value.toLowerCase())) return null;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return `PUSH_RELAY "${value}" is not an address; push is off. Use an https:// address, or "off".`;
	}
	const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
	if (url.protocol === 'https:' || (url.protocol === 'http:' && local)) return null;
	return `PUSH_RELAY "${value}" must be an https:// address; push is off.`;
}

/** At most one logged relay failure per this long, so a relay outage doesn't flood the server's log. */
const LOG_EVERY_MS = 10 * 60_000;

/**
 * This vault's side of the push relay: registers once (the relay's id and key are kept in the vault's own
 * database), then signs each "wake device X". A token the relay reports gone (the app was uninstalled) is
 * forgotten. A failed wake is logged (at most once every 10 minutes) and otherwise ignored: the phone also
 * fetches whenever the app is opened and every 15 minutes.
 */
export class RelayClient {
	/** When a failure was last logged. */
	private loggedAt = -Infinity;

	constructor(
		private readonly sql: Sql,
		private readonly relayUrl: string,
		private readonly fetcher: Fetch = (i, init) => fetch(i, init),
		private readonly now: () => number = Date.now
	) {}

	async wake(device: string, token: string): Promise<'sent' | 'gone' | 'failed'> {
		try {
			const reg = await this.registration();
			const wake: WakeRequest = { serverId: reg.serverId, device, token, at: this.now() };
			const body = JSON.stringify(wake);
			const res = await this.fetcher(`${this.relayUrl}/wake`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-oxidian-signature': await relaySignature(reg.key, body) },
				body
			});
			if (res.status === 410) {
				this.sql.run('UPDATE devices SET push_token = NULL WHERE device_id = ? AND push_token = ?', device, token);
				return 'gone';
			}
			if (res.status === 401) this.sql.run("DELETE FROM meta WHERE key = 'relay'");
			if (res.ok) return 'sent';
			this.report(`the relay answered ${res.status} to a wake`);
			return 'failed';
		} catch (e) {
			// REPORT (rate-limited): the wake is lost; the phone still fetches on its own schedule.
			this.report(e instanceof Error ? e.message : String(e));
			return 'failed';
		}
	}

	/** @description Logs a relay failure, at most once every `LOG_EVERY_MS`. */
	private report(what: string): void {
		const now = this.now();
		if (now - this.loggedAt < LOG_EVERY_MS) return;
		this.loggedAt = now;
		console.warn(`[oxidian-server] push relay ${this.relayUrl}: ${what}. Phones still fetch every 15 minutes and when opened.`);
	}

	private async registration(): Promise<{ serverId: string; key: string }> {
		const stored = this.sql.all<{ value: string }>("SELECT value FROM meta WHERE key = 'relay'")[0];
		if (stored) return JSON.parse(stored.value);
		const res = await this.fetcher(`${this.relayUrl}/register`, { method: 'POST' });
		if (!res.ok) throw new Error(`relay registration failed (${res.status})`);
		const reg = (await res.json()) as { serverId: string; key: string };
		this.sql.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('relay', ?)", JSON.stringify(reg));
		return reg;
	}
}
