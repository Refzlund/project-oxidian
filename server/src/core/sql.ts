/**
 * The storage port the vault services run on. The Durable Object passes `ctx.storage.sql`; tests and the local
 * server pass bun:sqlite. Both are synchronous SQLite, so a service's writes can't interleave with another
 * message's.
 */
export type SqlValue = string | number | null | Uint8Array | ArrayBuffer;
export type Row = Record<string, SqlValue>;

export interface Sql {
	all<T = Row>(query: string, ...params: SqlValue[]): T[];
	/** Returns the rows it wrote (inserted, changed or deleted), as Cloudflare bills them, where the platform says. */
	run(query: string, ...params: SqlValue[]): number | void;
	/** Runs `fn` as one transaction. */
	tx<T>(fn: () => T): T;
}

export function one<T>(rows: T[]): T | null {
	return rows.length ? rows[0] : null;
}

/** SQLite blobs come back as ArrayBuffer from the Durable Object and as Uint8Array from Bun. */
export function bytes(value: SqlValue): Uint8Array {
	if (value instanceof Uint8Array) return value;
	if (value instanceof ArrayBuffer) return new Uint8Array(value);
	throw new Error('not a blob');
}
