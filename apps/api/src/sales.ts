import type { Express } from "express";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { eq, and, sql, lt, asc, desc } from "drizzle-orm";
import { rateLimit } from "express-rate-limit";
import { db, embedded, type Tx } from "./db.js";
import {
  products,
  skus,
  orders,
  ledger,
  movements,
  type OrderItem,
} from "./schema.js";
import { Conflict, account } from "./access.js";
import { ems, defaults } from "./ems.js";

// Fail closed on external databases or production, unless explicitly enabled for testing.
function demoEnabled() {
  const mode = process.env.ALLOW_DEMO_ORDERS;
  return mode === undefined
    ? !!embedded && process.env.NODE_ENV !== "production"
    : mode === "true";
}

const lines = z
  .array(
    z.object({
      productId: z.string().min(1).max(80),
      sku: z.string().trim().min(1).max(64).optional(),
      expectedPrice: z.number().int().positive().optional(),
      quantity: z.number().int().min(1).max(99),
    }),
  )
  .min(1)
  .max(50);
const checkout = z.object({
  customer: z.object({
    name: z.string().trim().min(1).max(60),
    phone: z.string().regex(/^1[3-9]\d{9}$/),
    address: z.string().trim().min(5).max(300),
  }),
  items: lines,
  payment: z.enum(["demo", "manual"]).default("demo"),
  nonce: z.string().uuid(),
  expected: z.number().int().positive(),
});
const change = z.object({
  status: z.enum(["pending", "shipped", "completed", "cancelled", "refunded"]),
  receipt: z.string().trim().min(1).max(100).optional(),
  tracking: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{4,32}$/)
    .optional(),
  postage: z.number().int().min(0).max(1e7).optional(),
  restock: z.boolean().optional(),
});
export async function adjust(
  tx: Tx,
  id: string,
  sku: string,
  delta: number,
  reason: string,
  actor: string,
  cost?: number,
  returning = false,
) {
  const [p] = await tx
    .select()
    .from(products)
    .where(eq(products.id, id))
    .for("update");
  if (!p) throw new Conflict("商品不存在");
  const variants = await tx.select().from(skus).where(eq(skus.productId, id));
  const v = sku
    ? variants.find((v) => v.sku === sku)
    : variants.length
      ? undefined
      : p;
  if (!v || v.stock + delta < 0 || (!returning && v.stock + delta > 100000))
    throw new Conflict("规格不匹配或库存超出范围");
  if (sku)
    await tx
      .update(skus)
      .set({ stock: v.stock + delta, cost })
      .where(eq(skus.sku, sku));
  await tx
    .update(products)
    .set({
      stock: p.stock + delta,
      revision: p.revision + 1,
      cost: sku ? undefined : cost,
    })
    .where(eq(products.id, id));
  await tx
    .insert(movements)
    .values({ id: randomUUID(), product: id, sku, delta, reason, actor });
}
async function price(tx: Tx, rows: z.infer<typeof lines>) {
  const packing = z.coerce
    .number()
    .int()
    .min(0)
    .max(30000)
    .parse(process.env.EMS_PACKING ?? defaults.packing);
  const rate = Math.round(
    z.coerce
      .number()
      .min(0.01)
      .max(100)
      .parse(process.env.EMS_RATE ?? defaults.rate) * 10000,
  );
  const merged = new Map<string, (typeof rows)[number]>();
  for (const v of rows) {
    const key = JSON.stringify([v.productId, v.sku || ""]);
    const prev = merged.get(key);
    if (prev && prev.expectedPrice !== v.expectedPrice)
      throw new Conflict("价格不一致");
    merged.set(key, { ...v, quantity: v.quantity + (prev?.quantity ?? 0) });
  }
  let merchantId = "",
    grams = packing,
    subtotal = 0;
  const items: OrderItem[] = [];
  for (const [, line] of [...merged].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const { productId, sku, quantity, expectedPrice } = line;
    if (quantity > 99) throw new Conflict("每个规格最多购买 99 件");
    const [p] = await tx
      .select()
      .from(products)
      .where(eq(products.id, productId))
      .for("update");
    if (!p?.active || p.stock < quantity)
      throw new Conflict("商品已下架或库存不足");
    if (merchantId && merchantId !== p.merchantId)
      throw new Conflict("暂不支持跨商家下单");
    merchantId = p.merchantId;
    const variants = await tx
      .select()
      .from(skus)
      .where(eq(skus.productId, p.id));
    const option = variants.find((v) => v.sku === sku);
    const v = sku ? option : variants.length ? undefined : p;
    if (!v || v.stock < quantity) throw new Conflict("规格已变更或库存不足");
    if (expectedPrice !== undefined && expectedPrice !== v.price)
      throw new Conflict("价格已变化，请重新核对");
    const weight = v.weight ?? p.weight;
    if (!weight || weight < 1)
      throw new Conflict(p.name + " 缺整盒重量，暂时无法报价");
    grams += weight * quantity;
    subtotal += v.price * quantity;
    items.push({
      productId,
      merchantId,
      quantity,
      weight,
      price: v.price,
      cost: v.cost ?? p.cost,
      sku,
      jan: v.jan,
      name: p.name,
      label: option?.label,
    });
  }
  const yen = ems(grams);
  if (!yen) throw new Conflict("单箱超过 30 kg，请拆单");
  const shipping = Math.round((yen * rate) / 10000),
    total = subtotal + shipping;
  if (total > 2147483647) throw new Conflict("金额过大，请拆单");
  return {
    items,
    merchantId,
    summary: {
      subtotal,
      packing,
      rate,
      grams,
      yen,
      shipping,
      total,
      trial: !process.env.EMS_RATE,
      demoEnabled: demoEnabled(),
    },
  };
}
type Order = typeof orders.$inferSelect;
async function restore(tx: Tx, o: Order, actor: string) {
  if (!o.affectsStock) throw new Conflict("订单未占用库存");
  for (const i of [...o.items].sort((a, b) =>
    a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0,
  ))
    await adjust(
      tx,
      i.productId,
      i.sku || "",
      i.quantity,
      "退回 " + o.id,
      actor,
      undefined,
      true,
    );
}
export async function releaseExpired() {
  const due = await db
    .select({ id: orders.id })
    .from(orders)
    .where(
      and(
        eq(orders.payment, "manual"),
        eq(orders.status, "unpaid"),
        lt(orders.expires, new Date()),
      ),
    )
    .orderBy(asc(orders.expires))
    .limit(50);
  for (const o of due)
    try {
      await db.transaction(async (tx) => {
        const [cancel] = await tx
          .update(orders)
          .set({ status: "cancelled", restocked: true })
          .where(
            and(
              eq(orders.id, o.id),
              eq(orders.restocked, false),
              eq(orders.payment, "manual"),
              eq(orders.status, "unpaid"),
              lt(orders.expires, new Date()),
            ),
          )
          .returning();
        if (cancel) await restore(tx, cancel, "expiry");
      });
    } catch {
      console.error("待收款订单回库失败", o.id);
    }
}
export function sales(app: Express) {
  app.post(
    "/api/quote",
    rateLimit({ windowMs: 60000, limit: 90 }),
    async (req, res) => {
      const data = lines.parse(req.body?.items);
      res.json((await db.transaction((tx) => price(tx, data))).summary);
    },
  );
  app.post(
    "/api/orders",
    rateLimit({ windowMs: 60000, limit: 20 }),
    async (req, res) => {
      const q = checkout.parse(req.body);
      const manual = q.payment === "manual";
      if (!manual && !demoEnabled()) {
        res.status(403).json({
          error: "模拟下单已关闭，请重新打开购物袋并选择人工确认收款",
        });
        return;
      }
      const m = await account(req);
      if ((req.headers.authorization || q.payment === "manual") && !m) {
        res.status(401).json({ error: "请登录会员后再提交" });
        return;
      }
      const order = await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${q.nonce}))`,
        );
        const [prev] = await tx
          .select()
          .from(orders)
          .where(eq(orders.nonce, q.nonce));
        if (prev) {
          if (
            prev.account !== (m?.id ?? null) ||
            prev.payment !== q.payment ||
            prev.total !== q.expected ||
            JSON.stringify([
              prev.customer.name,
              prev.customer.phone,
              prev.customer.address,
            ]) !==
              JSON.stringify([
                q.customer.name,
                q.customer.phone,
                q.customer.address,
              ])
          )
            throw new Conflict("请重新确认订单");
          const quantities = (items: OrderItem[] | typeof q.items) => {
            const map = new Map<string, number>();
            for (const i of items) {
              const key = JSON.stringify([i.productId, i.sku || ""]);
              map.set(key, (map.get(key) || 0) + i.quantity);
            }
            return JSON.stringify(
              [...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            );
          };
          if (quantities(prev.items) !== quantities(q.items))
            throw new Conflict("购物袋已变动，请重新确认");
          return prev;
        }
        const { items, merchantId, summary } = await price(tx, q.items);
        if (summary.total !== q.expected)
          throw new Conflict("金额变化，请重新报价");
        const id = randomUUID();
        if (manual)
          for (const i of items)
            await adjust(
              tx,
              i.productId,
              i.sku || "",
              -i.quantity,
              "下单 " + id,
              m?.id || "guest",
            );
        const { total, grams, shipping, yen, rate } = summary;

        const [saved] = await tx
          .insert(orders)
          .values({
            id,
            merchantId,
            items,
            total,
            grams,
            shipping,
            yen,
            rate,
            customer: q.customer,
            account: m?.id,
            payment: q.payment,
            affectsStock: manual,
            nonce: q.nonce,
            status: manual ? "unpaid" : "pending",
            expires: manual ? new Date(Date.now() + 86400000) : null,
          })
          .returning();
        return saved;
      });
      res
        .status(201)
        .json({ id: order.id, total: order.total, status: order.status });
    },
  );
  app.get("/api/admin/orders", async (_, res) => {
    const list = await db.select().from(orders).orderBy(desc(orders.createdAt));
    res.json(
      list.map(({ nonce, items, ...o }) => ({
        ...o,
        items:
          res.locals.role === "owner"
            ? items
            : items.map(({ cost, ...v }) => v),
      })),
    );
  });
  app.patch("/api/admin/orders/:id", async (req, res) => {
    const q = change.parse(req.body);
    if (
      !["shipped", "completed"].includes(q.status) &&
      res.locals.role !== "owner"
    ) {
      res.status(403).json({ error: "仅店主可处理账款与取消" });
      return;
    }
    const id = String(req.params.id),
      actor = res.locals.actor;
    await db.transaction(async (tx) => {
      const [o] = await tx
        .select()
        .from(orders)
        .where(eq(orders.id, id))
        .for("update");
      const rules: Record<string, string[]> = {
        unpaid: ["pending", "cancelled"],
        pending: ["shipped", "refunded"],
        shipped: ["completed", "refunded"],
        completed: ["refunded"],
      };
      if (!o || !rules[o.status]?.includes(q.status))
        throw new Conflict("订单状态已变化或操作无效");
      if (o.payment === "demo" && o.affectsStock && q.status !== "refunded")
        throw new Conflict("旧模拟单曾扣库存，请店主核对处理，不可继续发货");
      if (q.status === "pending" && o.expires && o.expires <= new Date())
        throw new Conflict("待收款订单已到期");
      const ship = q.status === "shipped",
        refund = q.status === "refunded";
      if (
        ship &&
        o.payment === "manual" &&
        (!q.tracking || q.postage === undefined)
      )
        throw new Conflict("请填写单号和实际日元邮费");
      if (o.payment === "manual" && (refund || q.status === "pending")) {
        if (!q.receipt) throw new Conflict("请填写唯一线下凭证号");
        await tx.insert(ledger).values({
          id: randomUUID(),
          ref: id,
          kind: refund ? "退款" : "收款",
          cents: refund ? -o.total : o.total,
          receipt: q.receipt.toUpperCase(),
          actor,
        });
      }
      const restocked =
        o.affectsStock &&
        (q.status === "cancelled" ||
          (refund && (o.status === "pending" || q.restock === true)));
      if (restocked && o.restocked) throw new Conflict("订单已回库");
      if (restocked) await restore(tx, o, actor);
      await tx
        .update(orders)
        .set({
          status: q.status,
          restocked,
          tracking: ship ? q.tracking : undefined,
          postage: ship ? q.postage : undefined,
        })
        .where(eq(orders.id, id));
    });
    res.json({ id, status: q.status });
  });
}
