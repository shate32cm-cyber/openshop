import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { and, eq, desc, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "./db.js";
import {
  skus,
  products,
  ledger,
  movements,
  orders,
  purchases,
} from "./schema.js";
import { adjust } from "./sales.js";
import { Conflict } from "./access.js";
const count = z.number().int().min(1).max(100000);
const amount = z.number().int().min(1).max(1e9);
const text = z.string().trim().min(1).max(100);
const target = { product: text, sku: z.string().max(64) };
const command = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("purchase"),
    ...target,
    vendor: text,
    qty: count,
    cost: amount.max(1e7),
    id: z.string().uuid(),
  }),
  z.object({
    type: z.literal("receive"),
    id: z.string().uuid(),
    qty: count,
    before: z.number().int().min(0).max(100000),
  }),
  z.object({
    type: z.literal("pay"),
    id: z.string().uuid(),
    yen: amount,
    cents: amount,
    receipt: text,
    before: z.number().int().min(0).max(1e9),
  }),
  z.object({
    type: z.literal("expense"),
    cents: amount,
    receipt: text,
    note: text,
  }),
  z.object({
    type: z.literal("count"),
    ...target,
    revision: z.number().int().nonnegative(),
    reserved: z.number().int().nonnegative(),
    actual: z.number().int().nonnegative().max(1e6),
    note: text,
  }),
]);
const reserved = (
  product: ReturnType<typeof sql>,
  sku: ReturnType<typeof sql>,
) =>
  sql<number>`coalesce((select sum((item->>'quantity')::int) from orders o, jsonb_array_elements(o.items) item where o.affects_stock and o.status in ('unpaid','pending') and item->>'productId'=${product} and coalesce(item->>'sku','')=${sku}),0)::int`;
export function operations(app: Express) {
  app.get("/api/admin/operations", async (req, res) => {
    const inventory = await db
      .select({
        product: products.id,
        name: products.name,
        sku: sql<string>`coalesce(${skus.sku},'')`,
        jan: sql`coalesce(${skus.jan},${products.jan})`,
        stock: sql`coalesce(${skus.stock},${products.stock})`,
        revision: products.revision,
        reserved: reserved(
          sql`"products"."id"`,
          sql`coalesce("product_skus"."sku",'')`,
        ),
      })
      .from(products)
      .leftJoin(skus, eq(skus.productId, products.id))
      .orderBy(products.name, skus.position);
    res.json({
      inventory,
      purchases: await db.select().from(purchases).orderBy(desc(purchases.at)),
      moves: await db
        .select()
        .from(movements)
        .orderBy(desc(movements.at))
        .limit(100),
    });
  });
  app.post("/api/admin/operations", async (req, res) => {
    const q = command.parse(req.body),
      actor = res.locals.actor;
    await db.transaction(async (tx) => {
      if (q.type === "expense") {
        await tx
          .insert(ledger)
          .values({
            id: randomUUID(),
            ref: q.note,
            kind: "经营费用",
            cents: -q.cents,
            receipt: q.receipt.toUpperCase(),
            actor,
          });
      } else if (q.type === "purchase" || q.type === "count") {
        const [p] = await tx
          .select()
          .from(products)
          .where(eq(products.id, q.product))
          .for("update");
        const variants = await tx
          .select()
          .from(skus)
          .where(eq(skus.productId, q.product));
        const v = q.sku
          ? variants.find((v) => v.sku === q.sku)
          : variants.length
            ? undefined
            : p;
        if (!p || !v) throw new Conflict("商品或规格不存在");
        if (q.type === "purchase") {
          if (q.qty * q.cost > 1e9) throw new Conflict("请拆分采购单");
          const { type, ...row } = q;
          await tx.insert(purchases).values(row);
        } else {
          const [r] = await tx
            .select({ n: reserved(sql`${q.product}`, sql`${q.sku}`) })
            .from(products)
            .where(eq(products.id, q.product));
          if (p.revision !== q.revision || r.n !== q.reserved || q.actual < r.n)
            throw new Conflict("库存或预留变化，或实盘低于预留");
          await adjust(
            tx,
            p.id,
            q.sku,
            q.actual - r.n - v.stock,
            "盘点 " + q.actual + " · " + q.note,
            actor,
          );
        }
      } else {
        const [b] = await tx
          .select()
          .from(purchases)
          .where(eq(purchases.id, q.id))
          .for("update");
        if (!b) throw new Conflict("采购单不存在");
        if (q.type === "receive") {
          if (b.received !== q.before || b.received + q.qty > b.qty)
            throw new Conflict("已入库或实收数量超出在途");
          await adjust(
            tx,
            b.product,
            b.sku,
            q.qty,
            "采购 " + q.id,
            actor,
            b.cost,
          );
          await tx
            .update(purchases)
            .set({ received: b.received + q.qty })
            .where(eq(purchases.id, b.id));
        } else {
          if (b.paid !== q.before || b.paid + q.yen > b.received * b.cost)
            throw new Conflict("账单已变化或付款超过已入库应付额");
          await tx
            .update(purchases)
            .set({ paid: b.paid + q.yen })
            .where(eq(purchases.id, b.id));
          await tx
            .insert(ledger)
            .values({
              id: randomUUID(),
              ref: b.id,
              kind: "采购付款",
              yen: q.yen,
              cents: -q.cents,
              receipt: q.receipt.toUpperCase(),
              actor,
            });
        }
      }
    });
    res.json({ ok: true });
  });
  app.get("/api/admin/report", async (req, res) => {
    const month = z
      .string()
      .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
      .parse(req.query.month);
    const entries = await db
      .select()
      .from(ledger)
      .where(
        sql`to_char(${ledger.at} at time zone 'Asia/Tokyo','YYYY-MM')=${month}`,
      )
      .orderBy(desc(ledger.at));
    const rows = await db
      .select()
      .from(orders)
      .where(
        and(
          eq(orders.payment, "manual"),
          sql`${orders.status} in ('completed','refunded') and to_char(${orders.createdAt} at time zone 'Asia/Tokyo','YYYY-MM')=${month}`,
        ),
      );
    const results = rows.map((o) => {
      const refund = o.status === "refunded",
        income = refund ? 0 : o.total;
      const goods =
        refund && o.restocked
          ? 0
          : o.items.some((i) => i.cost == null)
            ? null
            : o.items.reduce((s, i) => s + i.quantity * i.cost!, 0);
      const post = refund && !o.tracking ? 0 : o.postage;
      const margin =
        goods == null || post == null || !o.rate
          ? null
          : income - Math.round(((goods + post) * o.rate) / 10000);
      return { id: o.id, status: o.status, income, goods, post, margin };
    });
    const expense = -entries
      .filter((e) => e.kind === "经营费用")
      .reduce((n, e) => n + e.cents, 0);
    res.json({
      entries,
      results,
      expense,
      net: results.reduce((n, r) => n + (r.margin ?? 0), 0) - expense,
      missing: results.filter((r) => r.margin === null).length,
    });
  });
}
