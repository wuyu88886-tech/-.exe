import { createRequire } from 'module';

const require = createRequire(import.meta.url);

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface SqlitePreparedStatement {
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  run: (...args: unknown[]) => SqliteRunResult;
}

export interface CompatibleSqliteDb {
  exec: (sql: string) => void;
  pragma: (stmt: string) => void;
  prepare: (sql: string) => SqlitePreparedStatement;
  transaction: <F extends (...args: never[]) => unknown>(fn: F) => F;
  close: () => void;
}

interface NodeSqliteRawStatement {
  get: (...args: unknown[]) => unknown;
  all: (...args: unknown[]) => unknown[];
  run: (...args: unknown[]) => { changes: number | bigint; lastInsertRowid: number | bigint };
}

interface NodeSqliteRawDatabase {
  exec: (sql: string) => void;
  prepare: (sql: string) => NodeSqliteRawStatement;
  close?: () => void;
}

interface NodeSqliteModule {
  DatabaseSync: new (filename: string) => NodeSqliteRawDatabase;
}

function normalizeSqlParams(args: unknown[]): unknown[] {
  return args.map((arg) => (arg === undefined ? null : arg));
}

/**
 * 零 C++ 编译 SQLite 适配层：
 * 直接使用 Node.js 22+（含 Electron 35+）内置的 `node:sqlite`，
 * 统一封装 prepare / run / get / all / exec / pragma / transaction / close。
 */
export function createCompatibleSqliteDb(dbPath: string): CompatibleSqliteDb {
  const nodeSqlite = require('node:sqlite') as NodeSqliteModule;
  const raw = new nodeSqlite.DatabaseSync(dbPath);
  raw.exec('PRAGMA journal_mode = WAL;');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec('PRAGMA busy_timeout = 5000;');

  let txDepth = 0;

  return {
    exec: (sql: string) => raw.exec(sql),
    pragma: (stmt: string) => raw.exec(`PRAGMA ${stmt};`),
    prepare: (sql: string): SqlitePreparedStatement => {
      const st = raw.prepare(sql);
      return {
        get: (...args: unknown[]) => st.get(...normalizeSqlParams(args)),
        all: (...args: unknown[]) => st.all(...normalizeSqlParams(args)),
        run: (...args: unknown[]) => {
          const res = st.run(...normalizeSqlParams(args));
          return {
            changes: Number(res.changes),
            lastInsertRowid: Number(res.lastInsertRowid),
          };
        },
      };
    },
    transaction: <F extends (...args: never[]) => unknown>(fn: F): F => {
      return ((...args: Parameters<F>): ReturnType<F> => {
        const isOuter = txDepth === 0;
        txDepth += 1;
        if (isOuter) raw.exec('BEGIN IMMEDIATE;');
        try {
          const out = fn(...args) as ReturnType<F>;
          txDepth -= 1;
          if (isOuter) raw.exec('COMMIT;');
          return out;
        } catch (err) {
          txDepth -= 1;
          if (isOuter) {
            try {
              raw.exec('ROLLBACK;');
            } catch {
              // ignore rollback failure
            }
          }
          throw err;
        }
      }) as F;
    },
    close: () => {
      if (typeof raw.close === 'function') {
        raw.close();
      }
    },
  };
}
