#!/usr/bin/env node
/**
 * 存量主播数据一次性幂等去重脚本
 * - 对 streamer_assignments 与 tenant_streamers 按 (tenant_id, lower(trim(streamer_uid))) 分组去重
 * - 默认保留最新记录 (--keep=latest)，也支持 --keep=earliest
 * - 自动建立大小写不敏感 UNIQUE INDEX，防止再次重复入库
 * - 用法: node scripts/dedup-streamers.mjs [sqlitePath] [--keep=latest|earliest]
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const keepMode = args.includes('--keep=earliest') ? 'earliest' : 'latest';
const customPath = args.find((a) => !a.startsWith('--'));
const dbPath = path.resolve(customPath || path.join(process.cwd(), 'data', 'dispatch-system.sqlite'));

if (!fs.existsSync(dbPath)) {
  console.error(`[dedup] 数据库文件不存在: ${dbPath}`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
db.exec('PRAGMA busy_timeout = 5000;');

function tableExists(name) {
  const row = db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
    .get(name);
  return Boolean(row);
}

function dedupTable({ table, timeCol, indexName }) {
  if (!tableExists(table)) {
    console.log(`[dedup] 跳过不存在的表: ${table}`);
    return;
  }

  const dupCountSql = `
    SELECT COALESCE(SUM(cnt - 1), 0) AS dups
    FROM (
      SELECT COUNT(*) AS cnt
      FROM ${table}
      GROUP BY tenant_id, lower(trim(streamer_uid))
      HAVING COUNT(*) > 1
    )
  `;
  const beforeDups = Number(db.prepare(dupCountSql).get()?.dups || 0);
  const beforeTotal = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get()?.cnt || 0);

  const orderClause =
    keepMode === 'earliest'
      ? `${timeCol} ASC, id ASC`
      : `${timeCol} DESC, id DESC`;

  if (beforeDups > 0) {
    db.exec('BEGIN');
    try {
      db.exec(`
        DELETE FROM ${table}
        WHERE id NOT IN (
          SELECT keep_id FROM (
            SELECT id AS keep_id,
                   ROW_NUMBER() OVER (
                     PARTITION BY tenant_id, lower(trim(streamer_uid))
                     ORDER BY ${orderClause}
                   ) AS rn
            FROM ${table}
          )
          WHERE rn = 1
        )
      `);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS ${indexName}
      ON ${table}(tenant_id, lower(trim(streamer_uid)));
  `);

  const afterDups = Number(db.prepare(dupCountSql).get()?.dups || 0);
  const afterTotal = Number(db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get()?.cnt || 0);

  console.log(
    `[dedup] 表 ${table} (保留策略=${keepMode}): 去重前 ${beforeTotal} 行 (重复 ${beforeDups}) -> 去重后 ${afterTotal} 行 (剩余重复 ${afterDups})，唯一索引 ${indexName} 已就绪`
  );

  if (afterDups !== 0) {
    throw new Error(`${table} 去重后仍有 ${afterDups} 条重复记录`);
  }
}

try {
  dedupTable({
    table: 'streamer_assignments',
    timeCol: 'updated_at_ms',
    indexName: 'uq_sa_tenant_uid_ci',
  });
  dedupTable({
    table: 'tenant_streamers',
    timeCol: 'updated_at',
    indexName: 'uq_tstr_tenant_uid_ci',
  });
  console.log('[dedup] 全部完成，零重复验证通过。');
} finally {
  db.close();
}
