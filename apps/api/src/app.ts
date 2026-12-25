import { access, Conflict } from "./access.js";
import { operations } from "./operations.js";
import { sales } from "./sales.js";
import { images, imagePath } from "./media.js";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { eq, sql, getTableColumns } from "drizzle-orm";
import { db } from "./db.js";
import {
  products,
  orders,
  skus,
  purchases,
  media,
  movements,
} from "./schema.js";
export const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(express.json({ limit: "32kb" }));
app.get("/api/health", (_, res) => res.json({ ok: true }));
const catalogQuery = () =>
  db
    .select({
      ...getTableColumns(products),
      variants: sql`coalesce((select json_agg(json_build_object('sku',s.sku,'label',s.label,'jan',s.jan,'price',s.price,'stock',s.stock,'photo',s.photo,'weight',s.weight,'cost',s.cost) order by s.position) from product_skus s where s.product_id=${products.id}),'[]'::json)`,
    })
    .from(products);

access(app);
sales(app);
operations(app);
images(app);
app.get("/api/products", async (_, res) => {
  const rows = await catalogQuery().where(eq(products.active, true));
  res.json(
    rows.map(({ cost, variants, ...p }) => ({
      ...p,
      variants: (variants as Array<typeof skus.$inferSelect>).map(
        ({ cost, ...v }) => v,
      ),
    })),
  );
});
app.get("/api/admin/products", async (_, res) =>
  res.json(await catalogQuery()),
);
const measurement = {
  weight: z.number().int().min(1).max(30000).nullable().optional(),
  cost: z.number().int().min(1).max(10000000).nullable().optional(),
};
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
      ...measurement,
      photo: z.union([z.literal(""), z.string().regex(imagePath)]).default(""),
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
  ...measurement,
  jan: jan.default(""),
  variants: variants.default([]),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().min(1).max(1000),
  category: z.enum(["餐厨器皿", "家居生活", "随身好物"]),
  price: z.number().int().min(1).max(100000000),
  stock: z.number().int().min(0).max(100000),
  image: z.union([
    z.string().regex(/^\/products\/[a-z]+\.svg$/),
    z.string().regex(imagePath),
  ]),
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
    const paths = new Set([fields.image, ...(rows || []).map((x) => x.photo)]);
    for (const path of paths)
      if (
        path &&
        imagePath.test(path) &&
        !(
          await tx
            .select({ id: media.id })
            .from(media)
            .where(eq(media.id, path.split("/").pop()!))
        ).length
      )
        throw new Conflict("图片未入库");
    const before = new Map<string, number>();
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
      if (prev.length) for (const v of prev) before.set(v.sku, v.stock);
      else before.set("", old.stock);
      const removed = prev.filter(
        (x) => rows && !rows.some((v) => v.sku === x.sku),
      );
      if (removed.length || (!prev.length && rows?.length)) {
        const codes = prev.length ? removed.map((x) => x.sku) : [""];
        const [incoming] = await tx
          .select({ id: purchases.id })
          .from(purchases)
          .where(
            sql`${purchases.product}=${id} and ${purchases.received}<${purchases.qty} and ${purchases.sku}=ANY(ARRAY[${sql.join(
              codes.map((code) => sql`${code}`),
              sql`,`,
            )}])`,
          )
          .limit(1);
        if (incoming) throw new Conflict("尚有在途采购，请先处理");
        const [pending] = await tx
          .select({ id: orders.id })
          .from(orders)
          .where(
            sql`${orders.affectsStock} AND ${orders.status} in ('unpaid','pending','shipped') AND EXISTS (SELECT 1 FROM jsonb_array_elements(${orders.items}) i WHERE i->>'productId'=${id} AND coalesce(i->>'sku','')=ANY(ARRAY[${sql.join(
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
        weight: skus.weight,
        cost: skus.cost,
        photo: skus.photo,
        sku: skus.sku,
        label: skus.label,
        jan: skus.jan,
        price: skus.price,
        stock: skus.stock,
      })
      .from(skus)
      .where(eq(skus.productId, id))
      .orderBy(skus.position);
    const current = new Map<string, number>();
    if (saved.length) for (const v of saved) current.set(v.sku, v.stock);
    else current.set("", product.stock);
    const differences = [...new Set([...before.keys(), ...current.keys()])]
      .map((sku) => ({
        id: randomUUID(),
        product: id,
        sku,
        delta: (current.get(sku) ?? 0) - (before.get(sku) ?? 0),
        reason: update ? "商品编辑" : "期初库存",
        actor: res.locals.actor,
      }))
      .filter((x) => x.delta !== 0);
    if (differences.length) await tx.insert(movements).values(differences);
    return { ...product, variants: saved };
  });
  res.status(update ? 200 : 201).json(result);
}
app.post("/api/admin/products", writeProduct);
app.patch("/api/admin/products/:id", writeProduct);
app.use(
  (
    error: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    if (error instanceof z.ZodError || error instanceof SyntaxError) {
      res.status(400).json({ error: "请核对必填信息、数值范围和格式" });
      return;
    }
    if (error instanceof Conflict) {
      res.status(409).json({ error: error.message });
      return;
    }
    const sqlError = error as { code?: string; cause?: { code?: string } };
    if ((sqlError?.cause?.code ?? sqlError?.code) === "23505") {
      res.status(409).json({ error: "编号、名称或凭证已使用，请核对记录" });
      return;
    }
    console.error("request failure", sqlError?.cause?.code ?? sqlError?.code);
    res.status(500).json({ error: "服务暂时不可用，请稍后重试" });
  },
);
