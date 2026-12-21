import { test } from "node:test";
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ems } from "../src/ems.js";
import { sql } from "drizzle-orm";

test("EMS steps and maximum", () => {
  assert.deepEqual(
    [1, 500, 501, 1000, 1001, 2000, 2001, 6000, 6001, 30000, 30001].map(ems),
    [1450, 1450, 1600, 2200, 2500, 3400, 3900, 7400, 8200, 26600, 0],
  );
});
test("member, permissions, receipts, refunds, report, stock, procurement and R2", async (t) => {
  const owner = randomUUID();
  const external = process.env.OPERATIONS_TEST_URL;
  if (external) {
    assert.ok(
      /^postgresql:\/\/[^@]+@127\.0\.0\.1:\d+\/openshop_test$/.test(external),
    );
    process.env.DATABASE_URL = external;
  } else process.env.DATABASE_URL = "";
  Object.assign(process.env, {
    ADMIN_TOKEN: owner,
    DATA_DIR: "memory://",
    EMS_RATE: "4.5",
    EMS_PACKING: "0",
    R2_ENDPOINT: "https://" + "a".repeat(32) + ".r2.cloudflarestorage.com",
    R2_BUCKET: "assets",
    R2_ACCESS_KEY_ID: "test",
    R2_SECRET_ACCESS_KEY: "test",
  });
  const { initialize, db, embedded, connection } = await import("../src/db.js");
  await initialize();
  await (await import("../src/seed.js")).seed();
  const { app } = await import("../src/app.js");
  const srv = app.listen(0, "127.0.0.1");
  await once(srv, "listening");
  t.after(async () => {
    srv.close();
    await connection?.end();
    await embedded?.close();
  });
  const base =
    "http://127.0.0.1:" + (srv.address() as { port: number }).port + "/api/";
  const nativeFetch = globalThis.fetch;
  const call = async (
    path: string,
    body?: unknown,
    key = "",
    method = body ? "POST" : "GET",
  ) => {
    const r = await nativeFetch(base + path, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: key ? "Bearer " + key : "",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.json();
    return { status: r.status, data };
  };
  const ok = async (p: ReturnType<typeof call>) => {
    const { status, data } = await p;
    assert.ok(
      status === 200 || status === 201,
      JSON.stringify({ status, data }),
    );
    return data;
  };
  const admin = (path: string, body?: unknown, method?: string) =>
    call("admin/" + path, body, owner, method);
  const op = (q?: unknown) => admin("operations", q);
  const row = async () =>
    (await ok(op())).inventory.find(
      (x: { product: string }) => x.product === "p1",
    );
  const { token } = await ok(
    call("login", {
      name: "shopper",
      password: "test-password",
      register: true,
    }),
  );
  const other = await ok(
    call("login", {
      name: "another",
      password: "test-password",
      register: true,
    }),
  );
  assert.equal((await call("admin/orders", undefined, token)).status, 401);
  const { token: staff } = await ok(
    admin("staff", { name: "ops", role: "orders" }),
  );
  assert.equal((await call("admin/operations", undefined, staff)).status, 403);
  assert.equal((await call("admin/products", undefined, staff)).status, 403);
  const items = [{ productId: "p1", quantity: 2 }];
  const init = await row();
  await ok(
    admin("products/p1", { revision: init.revision, weight: null }, "PATCH"),
  );
  assert.equal((await call("quote", { items })).status, 409);
  await ok(
    admin(
      "products/p1",
      { revision: init.revision + 1, weight: 250, cost: 700 },
      "PATCH",
    ),
  );
  const quote = await ok(call("quote", { items }));
  assert.equal(quote.total, 24325);
  assert.equal(quote.grams, 500);
  assert.ok(!JSON.stringify(await ok(call("products"))).includes('"cost"'));
  const sale = {
    items,
    payment: "manual",
    nonce: randomUUID(),
    expected: quote.total,
    customer: { name: "测试", phone: "13800000000", address: "演练收货地址" },
  };
  assert.equal((await call("orders", sale)).status, 401);
  assert.equal(
    (await call("orders", { ...sale, expected: 1 }, token)).status,
    409,
  );
  const [a, b] = await Promise.all([
    ok(call("orders", sale, token)),
    ok(call("orders", sale, token)),
  ]);
  assert.equal(a.id, b.id);
  assert.equal(a.status, "unpaid");
  const after = await row();
  assert.equal(after.stock, init.stock - 2);
  assert.equal(after.reserved, 2);
  assert.equal(
    (await ok(call("member", undefined, other.token))).orders.length,
    0,
  );
  assert.ok(
    !JSON.stringify(await ok(call("member", undefined, token))).includes(
      '"cost"',
    ),
  );
  const change = (body: unknown, key = owner) =>
    call("admin/orders/" + a.id, body, key, "PATCH");
  const receipt = { status: "pending", receipt: "receipt01" };
  assert.equal((await change(receipt, staff)).status, 403);
  const race = async (fn: () => ReturnType<typeof call>) =>
    assert.deepEqual(
      (await Promise.all([fn(), fn()])).map((x) => x.status).sort(),
      [200, 409],
    );
  await race(() => change(receipt));
  assert.ok(
    !JSON.stringify(await ok(call("admin/orders", undefined, staff))).includes(
      '"cost"',
    ),
  );
  await ok(
    change(
      { status: "shipped", tracking: "EE123456789JP", postage: 1450 },
      staff,
    ),
  );
  await ok(change({ status: "completed" }, staff));
  const report = () =>
    ok(
      admin(
        "report?month=" +
          new Date(Date.now() + 32400000).toISOString().slice(0, 7),
      ),
    );
  assert.equal((await report()).net, 11500);
  assert.equal(
    (await ok(admin("members"))).find(
      (x: { name: string }) => x.name === "shopper",
    ).count,
    1,
  );
  await race(() =>
    change({ status: "refunded", receipt: "refund01", restock: true }),
  );
  assert.equal((await report()).net, -6525);
  assert.equal((await row()).stock, init.stock);
  const expiration = await ok(
    call("orders", { ...sale, nonce: randomUUID() }, token),
  );
  await db.execute(
    sql`UPDATE orders SET expires=now()-interval '1 hour' WHERE id=${expiration.id}`,
  );
  const { releaseExpired } = await import("../src/sales.js");
  await Promise.all([releaseExpired(), releaseExpired()]);
  assert.equal((await row()).stock, init.stock);
  const id = randomUUID();
  await ok(
    op({
      type: "purchase",
      id,
      product: "p1",
      sku: "",
      qty: 10,
      cost: 400,
      vendor: "test",
    }),
  );
  await race(() => op({ type: "receive", id, qty: 6, before: 0 }));
  assert.equal((await row()).stock, init.stock + 6);
  const pay = {
    type: "pay",
    id,
    receipt: "out01",
    before: 0,
    yen: 2400,
    cents: 10800,
  };
  assert.equal((await op({ ...pay, yen: 2401 })).status, 409);
  await race(() => op(pay));
  await ok(
    op({ type: "expense", cents: 500, note: "箱子", receipt: "cost01" }),
  );
  assert.equal((await report()).net, -7025);
  const count = { type: "count", ...(await row()), actual: 42, note: "实盘" };
  await race(() => op(count));
  assert.equal((await row()).stock, 42);
  const [person] = await ok(admin("staff"));
  await ok(admin("staff/" + person.id, undefined, "DELETE"));
  assert.equal((await call("admin/orders", undefined, staff)).status, 401);
  await ok(call("logout", {}, token));
  assert.equal((await call("member", undefined, token)).status, 401);
  const mock = t.mock.method(globalThis, "fetch", async (input: Request) => {
    const url = new URL(input.url);
    assert.equal(url.origin, process.env.R2_ENDPOINT);
    assert.equal(input.method, "GET");
    if (url.pathname === "/assets")
      return new Response(
        "<ListBucketResult><Contents><Key>products/A/photo.png</Key><Size>70</Size><ETag>&quot;abc&quot;</ETag></Contents><Contents><Key>private/a.png</Key><Size>70</Size><ETag>&quot;fff&quot;</ETag></Contents></ListBucketResult>",
      );
    return new Response(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+jRZkAAAAASUVORK5CYII=",
        "base64",
      ),
      { headers: { etag: '"abc"' } },
    );
  });
  const files = await ok(admin("gallery"));
  assert.equal(files.items.length, 1);
  assert.equal(
    (await admin("gallery", { key: "private/a.png", etag: '"abc"' })).status,
    400,
  );
  assert.equal(
    (await admin("gallery", { ...files.items[0], etag: '"def"' })).status,
    409,
  );
  const { image } = await ok(admin("gallery", files.items[0]));
  assert.equal(
    (await nativeFetch(base.slice(0, -5) + image)).headers.get("content-type"),
    "image/png",
  );
  const { token: catalog } = await ok(
    admin("staff", { name: "editor", role: "catalog" }),
  );
  assert.equal((await call("admin/orders", undefined, catalog)).status, 403);
  assert.equal(
    (await call("admin/gallery/saved", undefined, staff)).status,
    401,
  );
  const calls = mock.mock.callCount();
  const saved = await ok(call("admin/gallery/saved", undefined, catalog));
  assert.equal(mock.mock.callCount(), calls);
  assert.equal("/api/media/" + saved[0].id, image);
  assert.equal(
    (
      await ok(
        call(
          "admin/products/p1",
          { revision: (await row()).revision, image },
          catalog,
          "PATCH",
        ),
      )
    ).image,
    image,
  );
  mock.mock.restore();
});
