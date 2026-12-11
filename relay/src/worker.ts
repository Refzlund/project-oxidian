import { Fcm, type ServiceAccount } from './fcm';
import { handleRelay } from './relay';

interface RateLimit {
	limit(options: { key: string }): Promise<{ success: boolean }>;
}

interface Env {
	/** Secret: a long random string. Every server's key is derived from it. */
	RELAY_SECRET: string;
	/** Secret: the Firebase service account's key file, as JSON. */
	FCM_SERVICE_ACCOUNT: string;
	SERVER_LIMIT: RateLimit;
	DEVICE_LIMIT: RateLimit;
	REGISTER_LIMIT: RateLimit;
}

let fcm: Fcm | null = null;

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		fcm ??= new Fcm(JSON.parse(env.FCM_SERVICE_ACCOUNT) as ServiceAccount);
		const limits = { server: env.SERVER_LIMIT, device: env.DEVICE_LIMIT, register: env.REGISTER_LIMIT };
		return handleRelay(request, {
			secret: env.RELAY_SECRET,
			now: Date.now,
			limit: async (kind, key) => (await limits[kind].limit({ key })).success,
			send: (token) => fcm!.send(token)
		});
	}
};
