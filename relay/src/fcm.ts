import { fromBase64, toBase64Url, utf8 } from '@oxidian/protocol';

/** A Google service account's key file (JSON), as Firebase gives it. Only these fields are used. */
export interface ServiceAccount {
	project_id: string;
	client_email: string;
	private_key: string;
	token_uri?: string;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Firebase Cloud Messaging (HTTP v1): an OAuth token from the service account (a signed JWT, cached until shortly
 * before it expires), then one data-only, high-priority message per wake. The message carries nothing but
 * `t: wake` and `sent` (when the relay sent it, so the app can tell how long Google took), so Google never sees
 * anything from a vault.
 */
export class Fcm {
	private token: { value: string; until: number } | null = null;

	constructor(
		private readonly account: ServiceAccount,
		private readonly fetcher: Fetch = (i, init) => fetch(i, init),
		private readonly now: () => number = Date.now
	) {}

	async send(pushToken: string): Promise<'sent' | 'gone' | 'failed'> {
		const access = await this.accessToken();
		const res = await this.fetcher(`https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`, {
			method: 'POST',
			headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
			body: JSON.stringify({ message: { token: pushToken, data: { t: 'wake', sent: String(this.now()) }, android: { priority: 'HIGH' } } })
		});
		if (res.ok) return 'sent';
		// The app was uninstalled or the token rotated: the server should forget it.
		if (res.status === 404 || res.status === 410) return 'gone';
		const body = (await res.json().catch(() => null)) as { error?: { status?: string } } | null;
		// Only Google's own word that the token is dead: a malformed message (a relay bug) mustn't clear every token.
		if (body?.error?.status === 'UNREGISTERED') return 'gone';
		if (res.status === 401) this.token = null;
		return 'failed';
	}

	private async accessToken(): Promise<string> {
		if (this.token && this.token.until > this.now()) return this.token.value;
		const iat = Math.floor(this.now() / 1000);
		const tokenUri = this.account.token_uri ?? 'https://oauth2.googleapis.com/token';
		const claims = {
			iss: this.account.client_email,
			scope: 'https://www.googleapis.com/auth/firebase.messaging',
			aud: tokenUri,
			iat,
			exp: iat + 3600
		};
		const assertion = await signJwt(claims, this.account.private_key);
		const res = await this.fetcher(tokenUri, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString()
		});
		if (!res.ok) throw new Error(`Google refused the relay's service account (${res.status})`);
		const body = (await res.json()) as { access_token: string; expires_in: number };
		this.token = { value: body.access_token, until: this.now() + (body.expires_in - 60) * 1000 };
		return body.access_token;
	}
}

/** An RS256 JWT, signed with a PKCS#8 PEM key. */
export async function signJwt(claims: Record<string, unknown>, pem: string): Promise<string> {
	const der = fromBase64(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''));
	const key = await crypto.subtle.importKey('pkcs8', der as BufferSource, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
	const enc = (x: unknown) => toBase64Url(utf8.encode(JSON.stringify(x)));
	const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc(claims)}`;
	const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8.encode(unsigned) as BufferSource));
	return `${unsigned}.${toBase64Url(signature)}`;
}
