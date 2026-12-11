import { toBase64Url, utf8 } from './encoding';

/**
 * The shared push relay: a vault server asks it to "wake device X" (the widget app), and it asks Google's push
 * service to deliver an empty, urgent message to that device's push token. No note contents go through it.
 */

/** How long a signed wake request stays valid. */
export const RELAY_WINDOW_MS = 5 * 60_000;

export interface WakeRequest {
	/** The id the relay gave this server when it registered. */
	serverId: string;
	/** The device to wake, for the relay's per-device limit. */
	device: string;
	/** The device's Google push token. The relay passes it on and doesn't keep it. */
	token: string;
	/** When it was signed, in milliseconds. */
	at: number;
}

async function hmac(key: string, message: string): Promise<string> {
	const k = await crypto.subtle.importKey('raw', utf8.encode(key) as BufferSource, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	return toBase64Url(new Uint8Array(await crypto.subtle.sign('HMAC', k, utf8.encode(message) as BufferSource)));
}

/** The signature a server puts on a wake request's body, with the key the relay gave it. */
export const relaySignature = (key: string, body: string) => hmac(key, body);

/** The relay's key for a server: derived from the relay's own secret, so the relay stores nothing per server. */
export const relayServerKey = (relaySecret: string, serverId: string) => hmac(relaySecret, `server:${serverId}`);
