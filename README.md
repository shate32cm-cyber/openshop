# 日常好物商城

Next.js / React / TypeScript + Express + PostgreSQL + Drizzle ORM。前后端 npm workspace 分离，商品和订单均关联商家，当前使用默认单商家。

## 本地启动

需要 Node.js 22 或更高版本。

```sh
npm ci
npm run dev
```

商城：http://localhost:3000，管理后台：http://localhost:3000/admin，API：http://localhost:4000。

默认使用 PGlite（真正的嵌入式 PostgreSQL 引擎）运行开发演示，数据持久化在 `apps/api/data`，第一次启动自动建立表和样例商品，不是内存 Mock。删除该目录会丢失开发数据。

后台需要在 `apps/api/.env` 设置 `ADMIN_TOKEN`，可复制 `.env.example`，并使用密码生成器产生随机长密钥。无密钥时后台接口拒绝访问。密钥不写入浏览器存储。

## 使用正式 PostgreSQL

在 `apps/api/.env` 配置 `DATABASE_URL=postgresql://用户名:密码@主机:5432/mall`，设置管理密钥后：

```sh
npm run db:migrate -w apps/api
npm run db:seed
npm run dev
```

正式 PostgreSQL 不自动创建表，使用版本化 Drizzle 迁移。金额存储为整数分，订单保留商品价格快照，事务内条件扣库存避免超卖。该版本拒绝跨商家购物袋，后续多商家需要拆单、权限隔离与支付分账。

## 模拟订单和库存

- 新模拟订单保留演练记录和商品快照，校验商品、规格、价格、可售数量和运费。下单、模拟发货和模拟退款不改变库存、预留、库存流水或销售额。
- 人工订单需要会员登录，下单预留库存。API 运行期间每分钟检查待收款订单，超过 24 小时未确认时取消并释放。线下收款和全额退款由店主登记，不自动划款。
- 使用外部 PostgreSQL 或设置 `NODE_ENV=production` 时，默认禁止创建模拟订单。仅在隔离测试环境中设置 API 环境变量 `ALLOW_DEMO_ORDERS=true` 可重新开启。开发用 PGlite 默认允许模拟，设置 `ALLOW_DEMO_ORDERS=false` 可关闭。开关不阻止核对历史订单。
- 后台分为「人工订单」和「模拟订单」。升级前的模拟单已经扣过库存，迁移不自动调账。店主核对「模拟订单」中的旧单和实物数量。未手工补回的待发货旧单可使用「释放旧单库存」，完成后同一单不可重复释放。已手工补过的请先核对盘点记录，避免重复回库。已发货或已完成的旧单需确认是否回库。

### 从旧版升级

先停写并备份数据库，在副本上验证恢复。外部 PostgreSQL 运行 `npm run db:migrate -w apps/api` 应用 0003，已有库不运行演示播种。PGlite 启动时自动升级。同步更新 API 和前端，避免新旧 API 同时写入。新版生成模拟单后，旧 API 无法识别库存标记，不能只回退 API。核对历史预留、新订单和流水后再开放访问。

## 验证与构建

```sh
npm test
npm run build
```

API 的 build 执行 TypeScript 检查；启动生产 API 可用 `npm exec -w apps/api -- tsx src/index.ts`，前端使用 `npm run start -w apps/web`。前端通过 Next.js rewrite 调用 Express，远程 API 可在前端环境文件配置 `API_URL`。

## 已实现

- 中文响应式商城、分类筛选、商品搜索、详情弹窗
- 本地保存购物袋、数量调整、测试地址校验
- JAN 与多规格库存、日元进价、整盒重量与日本至中国 EMS 试算
- 会员订单、员工分权、采购收货、库存盘点、经营月报与 R2 商品图导入
- 自带 SVG 商品插画，无外部图片依赖

## 浏览器检查

另开终端启动 `npm run dev` 后，运行 `npx playwright install chromium` 和 `npm run test:browser`。截图保存在 `artifacts`。仅对隔离的演示库执行，使用默认种子商品和试算汇率。脚本会核对模拟结算前后的商品库存和版本号。可通过 `BROWSER_TEST_ADMIN_TOKEN` 提供临时测试库的店主凭证，额外检查订单分组、模拟退款和库存不变。不要使用生产凭证或真实收货信息。

## 当前边界

本分支用于集成测试。收退款仅作线下登记，发货只记录物流信息。未启用真实扣款、物流下单或多商家结算。上线前需复核导入的商品重量、运价、汇率、权限和备份恢复流程。

## GitHub Actions

已添加持续集成和只读服务器检查工作流，详见 [GitHub Actions 接入](deploy/GITHUB-ACTIONS.md)。在确认服务器现有 PostgreSQL 和网站配置前，不执行正式部署。
