import type { Express, Request } from "express";
import {
  randomBytes,
  randomUUID,
  timingSafeEqual,
  scrypt,
  createHash,
} from "node:crypto";
import { promisify } from "node:util";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { eq, and, gt, desc, sql } from "drizzle-orm";
import { db } from "./db.js";
import { members, sessions, staff, orders } from "./schema.js";

export class Conflict extends Error {}
const derive = promisify(scrypt);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const issue = () => randomBytes(32).toString("base64url");
const bearer = (req: Request) =>
  req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1] || "";
export async function account(req: Request) {
  const token = bearer(req);
  if (!token) return null;
  const [member] = await db
    .select({ id: members.id, name: members.name })
    .from(sessions)
    .innerJoin(members, eq(sessions.account, members.id))
    .where(
      and(eq(sessions.digest, digest(token)), gt(sessions.expires, new Date())),
    );
  return member || null;
}
export function access(app: Express) {
  app.use("/api", (_, res, next) => {
    res.set("Cache-Control", "private, no-store");
    next();
  });
  app.post(
    "/api/login",
    rateLimit({ windowMs: 60000, limit: 12 }),
    async (req, res) => {
      const { name, password, register } = z
        .object({
          name: z.string().trim().toLowerCase().min(3).max(64),
          password: z.string().min(10).max(100),
          register: z.boolean(),
        })
        .parse(req.body);
      const [existing] = await db
        .select()
        .from(members)
        .where(eq(members.name, name));
      const salt = existing?.digest.split(":")[0] || issue();
      const hash = Buffer.from((await derive(password, salt, 64)) as Buffer);
      if (
        register
          ? !!existing
          : !existing ||
            !timingSafeEqual(
              hash,
              Buffer.from(existing.digest.split(":")[1], "hex"),
            )
      ) {
        res.status(401).json({ error: "账号或密码不正确，或账号已注册" });
        return;
      }
      const id = existing?.id ?? randomUUID(),
        token = issue();
      await db.transaction(async (tx) => {
        if (register)
          await tx
            .insert(members)
            .values({ name, id, digest: salt + ":" + hash.toString("hex") });
        await tx.delete(sessions).where(sql`expires<=now()`);
        await tx
          .insert(sessions)
          .values({
            account: id,
            digest: digest(token),
            expires: new Date(Date.now() + 12 * 3600000),
          });
      });
      res.json({ token, name });
    },
  );
  app.post("/api/logout", async (req, res) => {
    await db.delete(sessions).where(eq(sessions.digest, digest(bearer(req))));
    res.json({ ok: true });
  });
  app.get("/api/member", async (req, res) => {
    const m = await account(req);
    if (!m) {
      res.status(401).json({ error: "请重新登录" });
      return;
    }
    const list = await db
      .select()
      .from(orders)
      .where(eq(orders.account, m.id))
      .orderBy(desc(orders.createdAt));
    res.json({
      name: m.name,
      orders: list.map(
        ({
          id,
          total,
          status,
          createdAt,
          items,
          tracking,
          payment,
          shipping,
        }) => ({
          id,
          total,
          status,
          createdAt,
          tracking,
          payment,
          shipping,
          items: items.map(({ cost, ...v }) => v),
        }),
      ),
    });
  });
  app.use("/api/admin", async (req, res, next) => {
    const token = bearer(req),
      expect = process.env.ADMIN_TOKEN;
    const owner =
      !!expect &&
      !!token &&
      timingSafeEqual(Buffer.from(digest(expect)), Buffer.from(digest(token)));
    const [person] =
      !owner && token
        ? await db
            .select()
            .from(staff)
            .where(and(eq(staff.digest, digest(token)), eq(staff.active, true)))
        : [];
    if (!owner && !person) {
      res.status(401).json({ error: "管理凭证无效" });
      return;
    }
    const role = owner ? "owner" : person.role;
    const allowed =
      role === "catalog"
        ? /^\/(products|gallery)(\/|$)/
        : role === "orders"
          ? /^\/orders(\/|$)/
          : null;
    if (!owner && req.path !== "/me" && !allowed?.test(req.path)) {
      res.status(403).json({ error: "当前账号未获此操作权限" });
      return;
    }
    res.locals.role = role;
    res.locals.actor = owner ? "owner" : person.id;
    next();
  });
  app.get("/api/admin/me", (_, res) => res.json({ role: res.locals.role }));
  app.get("/api/admin/staff", async (_, res) =>
    res.json(
      await db
        .select({
          id: staff.id,
          name: staff.name,
          role: staff.role,
          active: staff.active,
        })
        .from(staff),
    ),
  );
  app.post("/api/admin/staff", async (req, res) => {
    const { name, role } = z
      .object({
        name: z.string().trim().min(1).max(60),
        role: z.enum(["catalog", "orders"]),
      })
      .parse(req.body);
    const token = issue();
    await db
      .insert(staff)
      .values({ name, id: randomUUID(), role, digest: digest(token) });
    res.json({ token });
  });
  app.delete("/api/admin/staff/:id", async (req, res) => {
    await db
      .update(staff)
      .set({ active: false })
      .where(eq(staff.id, req.params.id as string));
    res.json({ ok: true });
  });
  app.get("/api/admin/members", async (_, res) =>
    res.json(
      await db
        .select({
          name: members.name,
          at: members.at,
          count: sql`count(${orders.id})::int`,
          total: sql`coalesce(sum(${orders.total}),0)::float8`,
        })
        .from(members)
        .leftJoin(
          orders,
          and(
            eq(orders.account, members.id),
            eq(orders.payment, "manual"),
            eq(orders.status, "completed"),
          ),
        )
        .groupBy(members.id),
    ),
  );
}
