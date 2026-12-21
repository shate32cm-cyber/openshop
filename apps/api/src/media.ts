import { randomUUID } from "node:crypto";
import type { Express } from "express";
import { eq, and, desc } from "drizzle-orm";
import { db } from "./db.js";
import { media } from "./schema.js";
import { gallery, configured, type GalleryEnv } from "./gallery.js";
import { Conflict } from "./access.js";
export const imagePath = /^\/api\/media\/[a-f0-9-]{36}$/;
const limit = 5 * 1024 * 1024;
export function images(app: Express) {
  const env = process.env as GalleryEnv;
  app.get("/api/admin/gallery/saved", async (_, res) =>
    res.json(
      await db
        .select({ id: media.id, key: media.key })
        .from(media)
        .orderBy(desc(media.at)),
    ),
  );
  app.get("/api/admin/gallery", async (req, res) => {
    const saved = await db
      .select({ id: media.id, key: media.key })
      .from(media)
      .orderBy(desc(media.at));
    if (!configured(env)) {
      res.json({ configured: false, saved, items: [], cursor: "" });
      return;
    }
    const r = await gallery(env, "list", { cursor: req.query.cursor || "" });
    res.status(r.status).json({ configured: true, saved, ...(await r.json()) });
  });
  app.post("/api/admin/gallery", async (req, res) => {
    const r = await gallery(env, "preview", req.body);
    if (!r.ok) {
      res.status(r.status).json(await r.json());
      return;
    }
    if (!r.body) throw new Conflict("空图片");
    const reader = r.body.getReader(),
      blocks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.length) > limit) {
        await reader.cancel();
        throw new Conflict("单图限 5 MB");
      }
      blocks.push(Buffer.from(value));
    }
    const data = Buffer.concat(blocks);
    const mime =
      data.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
        ? "image/png"
        : data.subarray(0, 3).toString("hex") === "ffd8ff"
          ? "image/jpeg"
          : data.toString("ascii", 0, 4) === "RIFF" &&
              data.toString("ascii", 8, 12) === "WEBP"
            ? "image/webp"
            : "";
    if (!mime) throw new Conflict("仅支持 PNG、JPG 和 WebP 图片");
    const { key, etag } = req.body;
    await db
      .insert(media)
      .values({
        id: randomUUID(),
        key,
        etag,
        mime,
        data: data.toString("base64"),
      })
      .onConflictDoNothing();
    const [row] = await db
      .select({ id: media.id })
      .from(media)
      .where(and(eq(media.key, key), eq(media.etag, etag)));
    res.json({ image: "/api/media/" + row.id });
  });
  app.get("/api/media/:id", async (req, res) => {
    const [row] = await db
      .select()
      .from(media)
      .where(eq(media.id, req.params.id as string));
    if (!row) {
      res.sendStatus(404);
      return;
    }
    res
      .set({
        "Cache-Control": "public, max-age=86400",
        "Content-Type": row.mime,
      })
      .send(Buffer.from(row.data, "base64"));
  });
}
