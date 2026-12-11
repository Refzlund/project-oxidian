import { relaySignature, type WakeRequest } from '@oxidian/protocol';
import type { Sql } from './sql';

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The push relay Uidini runs for every vault server, used unless PUSH_RELAY says otherwise. */
export const DEFAULT_RELAY = 'https://push.oxidian.app';

/**
 * @description The relay a vault server wakes phones through, from its PUSH_RELAY setting.
 * @param setting - PUSH_RELAY: unset or blank for Uidini's relay, `off` for no push, or another relay's address
 * @returns the address without a trailing slash, or null for no push (phones then refresh every 15 minutes)
 */
export function relayAddress(setting: string | undefined): string | null {
	const value = setting?.trim() ?? '';
	if (value === '') return DEFAULT_RELAY;
	if (value.toLowerCase() === 'off') return null;
	return value.replace(/\/+$/, '');
}

/**
 * This vault's side of the push relay: registers once (the relay's id and key are kept in the vault's own
 * database), then signs each "wake device X". A token the relay reports gone (the app was uninstalled) is
 * forgotten. Failures are quiet: the widget app also refreshes when opened and every 30 minutes.
 */
export class RelayClient {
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
			return res.ok ? 'sent' : 'failed';
		} catch {
			return 'failed';
		}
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
