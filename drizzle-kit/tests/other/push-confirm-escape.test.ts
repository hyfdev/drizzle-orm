import { borrowPGlite, returnPGlite } from '@drizzle/test-utils/pglite';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

// Escape on a hanji prompt resolves `render` to { status: 'aborted' } without `data`.
vi.mock('hanji', async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		render: vi.fn((view: unknown) => typeof view === 'string' ? undefined : Promise.resolve({ status: 'aborted' })),
	};
});

import * as hanji from 'hanji';
import { handle as pushPostgres } from '../../src/cli/commands/push-postgres';
import { handle as pushSqlite } from '../../src/cli/commands/push-sqlite';
import { runWithCliContext } from '../../src/cli/context';
import { HintsHandler } from '../../src/cli/hints';
import { Select } from '../../src/cli/selector-ui';
import { fromExports as pgFromExports, SchemaSource as PgSchemaSource } from '../../src/dialects/postgres/drizzle';
import {
	fromExports as sqliteFromExports,
	SchemaSource as SqliteSchemaSource,
} from '../../src/dialects/sqlite/drizzle';

const sqliteDbFrom = (client: BetterSqlite3.Database) => {
	return {
		query: async <T>(query: string, params: unknown[] = []) => {
			return client.prepare(query).bind(...params).all() as T[];
		},
		run: async (query: string) => {
			client.prepare(query).run();
		},
		batch: async (sqlStatements: string[]) => {
			for (const stmt of sqlStatements) {
				client.prepare(stmt).run();
			}
		},
	};
};

const expectAborted = () => {
	expect(hanji.render).toHaveBeenCalledWith(expect.any(Select));
	expect(hanji.render).toHaveBeenCalledWith(expect.stringContaining('All changes were aborted'));
	expect(process.exit).toHaveBeenCalledWith(0);
};

beforeEach(() => {
	(hanji.render as ReturnType<typeof vi.fn>).mockClear();
	vi.spyOn(process, 'exit').mockImplementation(
		((code?: number) => {
			throw new Error(`process.exit(${code})`);
		}) as never,
	);
});

afterEach(() => {
	vi.restoreAllMocks();
});

test('push sqlite aborts when the data-loss confirmation is closed with Escape', async () => {
	const sqlite = new BetterSqlite3(':memory:');
	sqlite.exec('CREATE TABLE orders (id INTEGER PRIMARY KEY);');
	sqlite.prepare('INSERT INTO orders (id) VALUES (1)').run();

	await expect(runWithCliContext({ output: 'text', interactive: true }, () =>
		pushSqlite(
			sqliteDbFrom(sqlite) as never,
			SqliteSchemaSource.fromSchema(sqliteFromExports({})),
			false,
			{} as never,
			{} as never,
			false,
			false,
			{ table: '__drizzle_migrations', schema: '' },
			'sqlite',
			new HintsHandler(),
		))).rejects.toThrow('process.exit(0)');

	expectAborted();
	expect(sqlite.prepare('SELECT id FROM orders').all()).toStrictEqual([{ id: 1 }]);

	sqlite.close();
});

test('push postgres aborts when the data-loss confirmation is closed with Escape', async () => {
	const client = await borrowPGlite();
	await client.query('CREATE TABLE orders (id integer);');
	await client.query('INSERT INTO orders (id) VALUES (1);');

	await expect(runWithCliContext({ output: 'text', interactive: true }, () =>
		pushPostgres(
			PgSchemaSource.fromSchema(pgFromExports({})),
			false,
			{ driver: 'pglite', client } as never,
			[] as never,
			false,
			false,
			{ table: '__drizzle_migrations', schema: 'public' },
			new HintsHandler(),
		))).rejects.toThrow('process.exit(0)');

	expectAborted();
	expect((await client.query('SELECT id FROM orders;')).rows).toStrictEqual([{ id: 1 }]);

	await returnPGlite(client);
});
