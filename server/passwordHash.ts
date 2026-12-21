import crypto from 'crypto';

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_COST = 16384;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELISM = 1;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

/**
 * 统一密码哈希函数（总后台管理员 / 员工 / 子后台账户共用同一算法与参数）
 * 格式: scrypt$N$r$p$saltHex$derivedKeyHex
 */
export function hashPasswordUnified(password: string): string {
  const plain = String(password ?? '');
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto
    .scryptSync(plain, salt, SCRYPT_KEY_LENGTH, {
      N: SCRYPT_COST,
      r: SCRYPT_BLOCK_SIZE,
      p: SCRYPT_PARALLELISM,
      maxmem: SCRYPT_MAXMEM,
    })
    .toString('hex');

  return `scrypt$${SCRYPT_COST}$${SCRYPT_BLOCK_SIZE}$${SCRYPT_PARALLELISM}$${salt}$${derived}`;
}

/**
 * 统一密码校验函数
 * - 标准格式: scrypt$N$r$p$saltHex$derivedKeyHex
 * - 兼容历史格式: saltHex:derivedKeyHex（旧版 dispatchDb / saasDb 数据平滑迁移）
 */
export function verifyPasswordUnified(password: string, storedHash: string): boolean {
  const plain = String(password ?? '');
  const rawStored = String(storedHash ?? '').trim();
  if (!plain || !rawStored) return false;

  // 1. 标准统一格式: scrypt$N$r$p$salt$hash
  const dollarParts = rawStored.split('$');
  if (dollarParts.length === 6 && dollarParts[0] === 'scrypt') {
    try {
      const cost = Number(dollarParts[1]);
      const blockSize = Number(dollarParts[2]);
      const parallelism = Number(dollarParts[3]);
      const salt = dollarParts[4];
      const expectedBuf = Buffer.from(dollarParts[5], 'hex');

      if (
        !Number.isInteger(cost) ||
        cost < 2 ||
        !Number.isInteger(blockSize) ||
        blockSize < 1 ||
        !Number.isInteger(parallelism) ||
        parallelism < 1 ||
        !salt ||
        expectedBuf.length !== SCRYPT_KEY_LENGTH
      ) {
        return false;
      }

      const actualBuf = crypto.scryptSync(plain, salt, expectedBuf.length, {
        N: cost,
        r: blockSize,
        p: parallelism,
        maxmem: SCRYPT_MAXMEM,
      });

      return crypto.timingSafeEqual(expectedBuf, actualBuf);
    } catch {
      return false;
    }
  }

  // 2. 兼容历史冒号格式: salt:hash（修复旧版用 $ 拆分导致冒号哈希校验永远失败的缺陷）
  const colonParts = rawStored.split(':');
  if (colonParts.length === 2 && colonParts[0] && colonParts[1]) {
    try {
      const [salt, expectedHex] = colonParts;
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (expectedBuf.length !== SCRYPT_KEY_LENGTH) return false;

      const actualBuf = crypto.scryptSync(plain, salt, expectedBuf.length, {
        N: SCRYPT_COST,
        r: SCRYPT_BLOCK_SIZE,
        p: SCRYPT_PARALLELISM,
        maxmem: SCRYPT_MAXMEM,
      });

      return crypto.timingSafeEqual(expectedBuf, actualBuf);
    } catch {
      return false;
    }
  }

  return false;
}
