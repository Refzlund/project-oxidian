import { Database } from 'bun:sqlite';
import type { Sql, SqlValue } from '../core/sql';

/** The Sql port on bun:sqlite, for tests and the local server. */
export function bunSql(path = ':memory:'): Sql & { db: Database } {
	const db = new Database(path);
	let depth = 0;
	return {
		db,
		all: <T>(query: string, ...params: SqlValue[]) => db.query(query).all(...(params as never[])) as T[],
		run: (query: string, ...params: SqlValue[]) => db.query(query).run(...(params as never[])).changes,
		tx<T>(fn: () => T): T {
			if (depth > 0) return fn();
			depth++;
			try {
				return db.transaction(fn)();
			} finally {
				depth--;
			}
		}
	};
}
