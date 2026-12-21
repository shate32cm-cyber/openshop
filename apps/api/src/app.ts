import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { timingSafeEqual, randomUUID } from "node:crypto";
import { z } from "zod";
import { and, eq, gte, sql, desc, getTableColumns } from "drizzle-orm";
import { db } from "./db.js";
import { products, orders, skus, type OrderItem } from "./schema.js";
export const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "32kb" }));
app.get("/api/health", (_, res) => res.json({ ok: true }));
const catalogQuery = () =>
  db
    .select({
      ...getTableColumns(products),
      variants: sql`coalesce((select json_agg(json_build_object('sku',s.sku,'label',s.label,'jan',s.jan,'price',s.price,'stock',s.stock) order by s.position) from product_skus s where s.product_id=${products.id}),'[]'::json)`,
    })
    .from(products);
class Conflict extends Error {}
app.get("/api/products", async (_, res) => {
  res.json(await catalogQuery().where(eq(products.active, true)));
});
const checkout = z.object({
  customer: z.object({
    name: z.string().trim().min(1).max(60),
    phone: z.string().regex(/^1[3-9]\d{9}$/, "请填写有效的中国大陆手机号"),
    address: z.string().trim().min(5).max(300),
  }),
  items: z
    .array(
      z.object({
        productId: z.string().min(1).max(80),
        sku: z.string().trim().min(1).max(64).optional(),
        expectedPrice: z.number().int().positive().optional(),
        quantity: z.number().int().min(1).max(99),
      }),
    )
    .min(1)
    .max(50),
});
app.post(
  "/api/orders",
  rateLimit({
    windowMs: 60_000,
    limit: 20,
    standardHeaders: "draft-8",
    legacyHeaders: false,
  }),
  async (req, res, next) => {
    const parsed = checkout.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0].message });
      return;
    }
    try {
      const order = await db.transaction(async (tx) => {
        const merged = new Map<string, (typeof parsed.data.items)[number]>();
        for (const line of parsed.data.items) {
          const key = JSON.stringify([line.productId, line.sku || ""]);
          const prev = merged.get(key);
          if (prev && prev.expectedPrice !== line.expectedPrice)
            throw new Conflict("价格不一致，请刷新");
          merged.set(key, {
            ...line,
            quantity: line.quantity + (prev?.quantity || 0),
          });
        }
        const items: OrderItem[] = [];
        let merchantId = "",
          total = 0;
        // Lock parent rows in a stable order, shared with the editor.
        for (const [, line] of [...merged].sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        )) {
          const { productId, sku, quantity, expectedPrice } = line;
          if (quantity > 99) throw new Conflict("每个规格最多购买 99 件");
          const [p] = await tx
            .update(products)
            .set({
              stock: sql`${products.stock}-${quantity}`,
              revision: sql`${products.revision}+1`,
            })
            .where(
              and(
                eq(products.id, productId),
                eq(products.active, true),
                gte(products.stock, quantity),
              ),
            )
            .returning();
          if (!p) throw new Conflict("商品已下架或库存不足");
          if (merchantId && merchantId !== p.merchantId)
            throw new Conflict("暂不支持跨商家下单");
          merchantId = p.merchantId;
          let price = p.price,
            jan = p.jan,
            label: string | undefined;
          if (sku) {
            const [v] = await tx
              .update(skus)
              .set({ stock: sql`${skus.stock}-${quantity}` })
              .where(
                and(
                  eq(skus.productId, p.id),
                  eq(skus.sku, sku),
                  gte(skus.stock, quantity),
                ),
              )
              .returning();
            if (!v) throw new Conflict("规格已变更或库存不足");
            price = v.price;
            jan = v.jan;
            label = v.label;
          } else if (
            (
              await tx
                .select({ sku: skus.sku })
                .from(skus)
                .where(eq(skus.productId, p.id))
                .limit(1)
            ).length
          ) {
            throw new Conflict("请先选择商品规格");
          }
          if (expectedPrice !== undefined && expectedPrice !== price)
            throw new Conflict("价格已变化，请刷新后确认");
          total += price * quantity;
          if (total > 2147483647) throw new Conflict("订单金额过大，请分单");
          items.push({
            productId,
            merchantId,
            name: p.name,
            sku,
            label,
            jan,
            price,
            quantity,
          });
        }
        const [saved] = await tx
          .insert(orders)
          .values({
            id: randomUUID(),
            merchantId,
            customer: parsed.data.customer,
            items,
            total,
            status: "pending",
          })
          .returning();
        return saved;
      });
      res
        .status(201)
        .json({ id: order.id, total: order.total, status: order.status });
    } catch (error) {
      if (error instanceof Conflict) {
        res.status(409).json({ error: error.message });
        return;
      }
      next(error);
    }
  },
);
app.use("/api/admin", (req, res, next) => {
  const expected = process.env.ADMIN_TOKEN;
  const supplied = req.headers.authorization?.replace(/^Bearer /, "") || "";
  if (
    !expected ||
    Buffer.byteLength(expected) !== Buffer.byteLength(supplied) ||
    !timingSafeEqual(Buffer.from(expected), Buffer.from(supplied))
  ) {
    res.status(401).json({ error: "管理密钥无效或尚未配置" });
    return;
  }
  next();
});
app.get("/api/admin/products", async (_, res) =>
  res.json(await catalogQuery()),
);
app.get("/api/admin/orders", async (_, res) =>
  res.json(await db.select().from(orders).orderBy(desc(orders.createdAt))),
);
const jan = z
  .string()
  .trim()
  .refine(
    (code) =>
      !code ||
      (/^(?:\d{8}|\d{13})$/.test(code) &&
        [...code]
          .reverse()
          .reduce((sum, d, i) => sum + Number(d) * (i % 2 ? 3 : 1), 0) %
          10 ===
          0),
    "请检查 JAN 条码的位数和校验位",
  );
const variants = z
  .array(
    z.object({
      sku: z.string().trim().min(1).max(64),
      label: z.string().trim().min(1).max(80),
      jan,
      price: z.number().int().min(1).max(100000000),
      stock: z.number().int().min(0).max(100000),
    }),
  )
  .max(50)
  .refine(
    (rows) =>
      new Set(rows.map((r) => r.sku)).size === rows.length &&
      new Set(rows.map((r) => r.label)).size === rows.length,
    "同一商品内 SKU 和规格名称不能重复",
  );
const productInput = z.object({
  jan: jan.default(""),
  variants: variants.default([]),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(1000),
  category: z.enum(["餐厨器皿", "家居生活", "随身好物"]),
  price: z.number().int().min(1).max(100000000),
  stock: z.number().int().min(0).max(100000),
  image: z.string().regex(/^\/products\/[a-z]+\.svg$/),
  active: z.boolean(),
});
const editInput = productInput
  .partial()
  .extend({
    jan: jan.optional(),
    variants: variants.optional(),
    revision: z.number().int().nonnegative(),
  })
  .strict();
async function writeProduct(req: express.Request, res: express.Response) {
  const update = req.method === "PATCH";
  const parsed = (update ? editInput : productInput).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0].message });
    return;
  }
  const id = update ? String(req.params.id) : randomUUID();
  const {
    variants: rows,
    revision,
    ...fields
  } = parsed.data as z.infer<typeof editInput>;
  const result = await db.transaction(async (tx) => {
    if (update) {
      const [old] = await tx
        .select()
        .from(products)
        .where(eq(products.id, id))
        .for("update");
      if (!old || old.revision !== revision)
        throw new Conflict("商品或库存已变化，请重新加载后再编辑");
      const prev = await tx.select().from(skus).where(eq(skus.productId, id));
      if (
        rows === undefined &&
        prev.length &&
        (fields.price !== undefined || fields.stock !== undefined)
      )
        throw new Conflict("请按规格修改价格和库存");
      if (
        rows &&
        prev.length &&
        !rows.length &&
        (fields.price === undefined || fields.stock === undefined)
      )
        throw new Conflict("请填写单品价格和库存");
      const removed = prev.filter(
        (x) => rows && !rows.some((v) => v.sku === x.sku),
      );
      if (removed.length) {
        const codes = removed.map((x) => x.sku);
        const [pending] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            sql`${orders.status} in ('pending','shipped') AND EXISTS (SELECT 1 FROM jsonb_array_elements(${orders.items}) i WHERE i->>'productId'=${id} AND i->>'sku'=ANY(ARRAY[${sql.join(
              codes.map((code) => sql`${code}`),
              sql`,`,
            )}]))`,
          )
          .limit(1);
        if (pending) throw new Conflict("未完成订单仍引用此规格");
      }
    }
    if (rows?.length) {
      fields.price = Math.min(...rows.map((x) => x.price));
      fields.stock = rows.reduce((v, x) => v + x.stock, 0);
    }
    const [product] = update
      ? await tx
          .update(products)
          .set({ ...fields, revision: sql`${products.revision}+1` })
          .where(eq(products.id, id))
          .returning()
      : await tx
          .insert(products)
          .values({
            ...(fields as Omit<
              typeof products.$inferInsert,
              "id" | "merchantId"
            >),
            id,
            merchantId: "default",
          })
          .returning();
    if (rows !== undefined) {
      await tx.delete(skus).where(eq(skus.productId, id));
      if (rows.length)
        await tx
          .insert(skus)
          .values(
            rows.map((r, position) => ({ ...r, position, productId: id })),
          );
    }
    const saved = await tx
      .select({
        sku: skus.sku,
        label: skus.label,
        jan: skus.jan,
        price: skus.price,
        stock: skus.stock,
      })
      .from(skus)
      .where(eq(skus.productId, id))
      .orderBy(skus.position);
    return { ...product, variants: saved };
  });
  res.status(update ? 200 : 201).json(result);
}
app.post("/api/admin/products", writeProduct);
app.patch("/api/admin/products/:id", writeProduct);
app.patch("/api/admin/orders/:id", async (req, res) => {
  const status = z.enum(["shipped", "completed"]).safeParse(req.body.status);
  if (!status.success) {
    res.status(400).json({ error: "订单状态无效" });
    return;
  }
  const from = status.data === "shipped" ? "pending" : "shipped";
  const [saved] = await db
    .update(orders)
    .set({ status: status.data })
    .where(and(eq(orders.id, req.params.id as string), eq(orders.status, from)))
    .returning();
  if (!saved) {
    res.status(409).json({ error: "订单不存在或状态不能转换" });
    return;
  }
  res.json(saved);
});
app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (error instanceof Conflict) {
      res.status(409).json({ error: error.message });
      return;
    }
    const sqlError = error as { code?: string; cause?: { code?: string } };
    if ((sqlError?.cause?.code ?? sqlError?.code) === "23505") {
      res.status(409).json({ error: "SKU 编码或规格名称已存在" });
      return;
    }
    console.error(error);
    res.status(500).json({ error: "服务暂时不可用，请稍后重试" });
  },
);
