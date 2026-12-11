import { fromBase64, toBase64Url, utf8, type Principal } from '@oxidian/protocol';

/** 's' is an HTTP session token; 't' a single-purpose socket ticket. */
export type TokenKind = 's' | 't';

interface Payload {
	v: string;
	p: string;
	d: string;
	k: TokenKind;
	exp: number;
}

const keys = new Map<string, Promise<CryptoKey>>();
function hmacKey(secret: string): Promise<CryptoKey> {
	let key = keys.get(secret);
	if (!key) {
		key = crypto.subtle.importKey('raw', utf8.encode(secret) as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-256' }, false, [
			'sign',
			'verify'
		]);
		keys.set(secret, key);
	}
	return key;
}

const fromB64Url = (s: string) => fromBase64(s.replace(/-/g, '+').replace(/_/g, '/'));

export async function issueToken(secret: string, who: Principal, kind: TokenKind, ttlMs: number, now = Date.now()): Promise<string> {
	const payload: Payload = { v: who.vault, p: who.person, d: who.device, k: kind, exp: now + ttlMs };
	const body = toBase64Url(utf8.encode(JSON.stringify(payload)));
	const sig = new Uint8Array(await crypto.subtle.sign('HMAC', await hmacKey(secret), utf8.encode(body) as Uint8Array<ArrayBuffer>));
	return `${body}.${toBase64Url(sig)}`;
}

/** Checks a token's signature, kind, vault and expiry; returns who it's for, or null. */
export async function verifyToken(
	secret: string,
	token: string,
	kind: TokenKind,
	vault: string,
	now = Date.now()
): Promise<Principal | null> {
	const [body, sig] = token.split('.');
	if (!body || !sig) return null;
	try {
		const ok = await crypto.subtle.verify(
			'HMAC',
			await hmacKey(secret),
			fromB64Url(sig) as Uint8Array<ArrayBuffer>,
			utf8.encode(body) as Uint8Array<ArrayBuffer>
		);
		if (!ok) return null;
		const payload = JSON.parse(utf8.decode(fromB64Url(body))) as Payload;
		if (payload.k !== kind || payload.v !== vault || payload.exp < now) return null;
		return { vault: payload.v, person: payload.p, device: payload.d };
	} catch {
		return null;
	}
}
