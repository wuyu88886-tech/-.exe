import path from 'path';
import { fileURLToPath } from 'url';
import { SaasDatabaseService } from '../server/saasDb.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');

const saasDb = new SaasDatabaseService(DATA_DIR, ROOT_DIR);

const plans = saasDb.listPlans(false);
console.log(`[seed-saas] 已初始化套餐数量: ${plans.length}`);
for (const p of plans) {
  console.log(`  - #${p.id} ${p.name}: ¥${p.price} / ${p.durationMonths}月 (日限${p.dailyLimit}, 月限${p.monthlyLimit}, 设备${p.maxDevices})`);
}

const demoUsername = process.env.SEED_TENANT_USERNAME || '';
const demoPassword = process.env.SEED_TENANT_PASSWORD || '';

if (demoUsername && demoPassword && plans.length > 0) {
  const existing = saasDb.listTenants({ search: demoUsername }).find((t) => t.username === demoUsername);
  if (existing) {
    console.log(`[seed-saas] 演示租户已存在: @${demoUsername} (ID=${existing.id})`);
  } else {
    const created = saasDb.createTenant({
      tenantName: '演示客户公会',
      contactName: '运营负责人',
      username: demoUsername,
      password: demoPassword,
      planId: plans[0].id,
      durationMonths: 1,
      remark: '脚本初始化演示账号',
    });
    console.log(`[seed-saas] 已创建演示租户 @${created.tenant.username}, 到期时间: ${new Date(created.tenant.expireAt || 0).toISOString()}`);
    console.log(`[seed-saas] 初始 Agent Token (仅显示一次): ${created.agentToken}`);
  }
} else {
  console.log('[seed-saas] 未设置 SEED_TENANT_USERNAME / SEED_TENANT_PASSWORD，仅确保默认套餐与全局策略已初始化。');
}

saasDb.checkpointWal();
console.log('[seed-saas] 完成。');
