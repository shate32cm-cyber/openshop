import { before, after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import type { Server } from "node:http";
let server: Server,
  base: string,
  dir: string,
  db: typeof import("../src/db.js");
let memberToken: string;
before(async () => {
  dir = await mkdtemp(`${tmpdir()}/mall-test-`);
  process.env.DATA_DIR = dir;
  Object.assign(process.env, {
    DATABASE_URL: "",
    ALLOW_DEMO_ORDERS: "true",
    EMS_RATE: "4.5",
    EMS_PACKING: "0",
  });
  process.env.ADMIN_TOKEN = "test-only-token";
  db = await import("../src/db.js");
  await db.initialize();
  await (await import("../src/seed.js")).seed();
  const { app } = await import("../src/app.js");
  server = app.listen(0, "127.0.0.1");
  await new Promise<void>((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const login = await fetch(base + "/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "checkout",
      password: crypto.randomUUID(),
      register: true,
    }),
  });
  assert.equal(login.status, 200);
  memberToken = (await login.json()).token;
});
after(async () => {
  await new Promise<void>((r, j) => server.close((e) => (e ? j(e) : r())));
  await db.embedded?.close();
  await rm(dir, { recursive: true, force: true });
});
const customer = {
  name: "测试用户",
  phone: "13800000000",
  address: "测试省测试市测试路 1 号",
};
async function order(items: unknown, payment: "manual" | "demo" = "manual") {
  const quote = await fetch(base + "/api/quote", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ items }),
  });
  const expected = quote.ok ? (await quote.json()).total : 1;
  return fetch(base + "/api/orders", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(payment === "manual"
        ? { Authorization: "Bearer " + memberToken }
        : {}),
    },
    body: JSON.stringify({
      payment,
      customer,
      items,
      total: 1,
      expected,
      nonce: crypto.randomUUID(),
    }),
  });
}
test("server prices, stock decrement and immutable order snapshot", async () => {
  const r = await order([{ productId: "p1", quantity: 2 }]);
  assert.equal(r.status, 201);
  const data = await r.json();
  assert.equal(data.total, 17800 + 6525);
  const products = await (await fetch(base + "/api/products")).json();
  assert.equal(products.find((p: { id: string }) => p.id === "p1").stock, 40);
  const list = await (
    await fetch(base + "/api/admin/orders", {
      headers: { Authorization: "Bearer test-only-token" },
    })
  ).json();
  assert.equal(list[0].items[0].price, 8900);
  assert.equal(list[0].id, data.id);
});
test("invalid quantity and customer rejected", async () => {
  assert.equal((await order([{ productId: "p1", quantity: -1 }])).status, 400);
  assert.equal(
    (
      await fetch(base + "/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customer: { ...customer, phone: "invalid" },
          items: [{ productId: "p1", quantity: 1 }],
        }),
      })
    ).status,
    400,
  );
});
test("insufficient stock rolls back all products", async () => {
  const r = await order([
    { productId: "p1", quantity: 1 },
    { productId: "p2", quantity: 99 },
  ]);
  assert.equal(r.status, 409);
  const products = await (await fetch(base + "/api/products")).json();
  assert.equal(products.find((p: { id: string }) => p.id === "p1").stock, 40);
});
test("admin requires authentication", async () => {
  assert.equal((await fetch(base + "/api/admin/orders")).status, 401);
});
test("concurrent orders cannot oversell", async () => {
  const results = await Promise.all([
    order([{ productId: "p2", quantity: 12 }]),
    order([{ productId: "p2", quantity: 12 }]),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  const products = await (await fetch(base + "/api/products")).json();
  assert.equal(products.find((p: { id: string }) => p.id === "p2").stock, 6);
});
test("duplicates are merged and limited", async () => {
  assert.equal(
    (
      await order([
        { productId: "p3", quantity: 60 },
        { productId: "p3", quantity: 60 },
      ])
    ).status,
    409,
  );
});
test("order status follows allowed transitions", async () => {
  const list = await (
    await fetch(base + "/api/admin/orders", {
      headers: { Authorization: "Bearer test-only-token" },
    })
  ).json();
  const id = list[0].id;
  const patch = (status: string) =>
    fetch(base + `/api/admin/orders/${id}`, {
      method: "PATCH",
      headers: {
        Authorization: "Bearer test-only-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        status,
        receipt: "confirmed",
        tracking: "EE000000001JP",
        postage: 1450,
      }),
    });
  assert.equal((await patch("completed")).status, 409);
  assert.equal((await patch("shipped")).status, 409);
  assert.equal((await patch("pending")).status, 200);
  assert.equal((await patch("shipped")).status, 200);
  assert.equal((await patch("completed")).status, 200);
  assert.equal((await patch("shipped")).status, 409);
});

const catalogInput = {
  name: "条码测试",
  weight: 100,
  description: "分规格库存",
  category: "家居生活",
  image: "/products/cup.svg",
  active: true,
  price: 1,
  stock: 0,
  jan: "4901234567894",
  variants: [
    { sku: "M-1", label: "小号", price: 1200, stock: 4, jan: "12345670" },
    { sku: "M-2", label: "大号", price: 2150, stock: 1, jan: "" },
  ],
};
function saveProduct(data: unknown, id = "") {
  return fetch(base + "/api/admin/products" + (id ? "/" + id : ""), {
    method: id ? "PATCH" : "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer test-only-token",
    },
    body: JSON.stringify(data),
  });
}
test("JAN check digit and duplicate product variants", async () => {
  assert.equal(
    (await saveProduct({ ...catalogInput, jan: "4901234567895" })).status,
    400,
  );
  assert.equal(
    (
      await saveProduct({
        ...catalogInput,
        variants: [catalogInput.variants[0], catalogInput.variants[0]],
      })
    ).status,
    400,
  );
});
test("SKU transactions, price snapshots, edit conflict and oversell prevention", async () => {
  const r = await saveProduct(catalogInput);
  assert.equal(r.status, 201, await r.clone().text());
  const product = await r.json(),
    id = product.id;
  const current = async () =>
    (await (await fetch(base + "/api/products")).json()).find(
      (p: { id: string }) => p.id === id,
    );
  assert.equal(product.stock, 5);
  assert.equal(product.price, 1200);
  assert.equal((await saveProduct(catalogInput)).status, 409);
  assert.equal(
    (await saveProduct({ revision: 0, active: true }, id)).status,
    200,
  );
  assert.deepEqual(
    (await current()).variants,
    catalogInput.variants.map((v) => ({ ...v, weight: null, photo: "" })),
  );
  assert.equal((await current()).jan, catalogInput.jan);
  const small = { productId: id, sku: "M-1", quantity: 1 };
  const large = { productId: id, sku: "M-2", quantity: 1 };
  assert.equal((await order([{ productId: id, quantity: 1 }])).status, 409);
  assert.equal((await order([{ ...small, expectedPrice: 1 }])).status, 409);
  assert.equal((await order([small, { ...large, quantity: 2 }])).status, 409);
  assert.equal((await current()).stock, 5);
  assert.equal((await order([{ ...large, productId: "p1" }])).status, 409);
  const responses = await Promise.all([
    order([small, small, large]),
    order([small, small, large]),
  ]);
  assert.deepEqual(responses.map((x) => x.status).sort(), [201, 409]);
  const saved = await responses.find((x) => x.status === 201)!.json();
  assert.equal(saved.total, 4550 + 6525);
  const result = await current();
  assert.equal(result.stock, 2);
  assert.equal(result.variants[1].stock, 0);
  assert.equal(
    (await saveProduct({ revision: 1, variants: catalogInput.variants }, id))
      .status,
    409,
  );
  assert.equal(
    (
      await saveProduct(
        { revision: result.revision, variants: [result.variants[0]] },
        id,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await saveProduct(
        {
          revision: result.revision,
          variants: [
            { ...result.variants[0], price: 1500 },
            result.variants[1],
          ],
        },
        id,
      )
    ).status,
    200,
  );
  const list = await (
    await fetch(base + "/api/admin/orders", {
      headers: { authorization: "Bearer test-only-token" },
    })
  ).json();
  const line = list
    .find((o: { id: string }) => o.id === saved.id)
    .items.find((x: { sku: string }) => x.sku === "M-1");
  assert.deepEqual(
    [line.quantity, line.jan, line.label, line.price],
    [2, "12345670", "小号", 1200],
  );
});
test("simulated SKU checkout does not hold a variant or prevent its removal", async () => {
  const variants = catalogInput.variants.map((v) => ({
    ...v,
    sku: "demo-" + v.sku,
  }));
  const created = await saveProduct({ ...catalogInput, variants });
  assert.equal(created.status, 201);
  const { id, revision } = await created.json();
  const demo = await order(
    [{ productId: id, sku: variants[1].sku, quantity: 1 }],
    "demo",
  );
  assert.equal(demo.status, 201);
  const result = await (
    await fetch(base + "/api/admin/operations", {
      headers: { authorization: "Bearer test-only-token" },
    })
  ).json();
  const rows = result.inventory.filter(
    (x: { product: string }) => x.product === id,
  );
  assert.deepEqual(
    rows.map((x: { stock: number; reserved: number; revision: number }) => [
      x.stock,
      x.reserved,
      x.revision,
    ]),
    [
      [4, 0, revision],
      [1, 0, revision],
    ],
  );
  assert.equal(
    (await saveProduct({ revision, variants: [variants[0]] }, id)).status,
    200,
  );
  const refund = await fetch(
    base + "/api/admin/orders/" + (await demo.json()).id,
    {
      method: "PATCH",
      headers: {
        authorization: "Bearer test-only-token",
        "content-type": "application/json",
      },
      body: JSON.stringify({ status: "refunded", restock: true }),
    },
  );
  assert.equal(refund.status, 200);
  const current = (await (await fetch(base + "/api/products")).json()).find(
    (p: { id: string }) => p.id === id,
  );
  assert.equal(current.stock, 4);
  assert.equal(current.variants.length, 1);
});
test("PostgreSQL migration preserves old rows", async () => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { readFile } = await import("node:fs/promises");
  const pg = new PGlite();
  try {
    await pg.exec(await readFile("drizzle/0000_wealthy_synch.sql", "utf8"));
    await pg.exec(
      "INSERT INTO merchants VALUES ('default','test'); INSERT INTO products VALUES ('old','default','legacy','demo','test',510,8,'img',true)",
    );
    await pg.exec(await readFile("drizzle/0001_jan_sku.sql", "utf8"));
    await pg.exec(
      "insert into product_skus values ('OLD-1','old','small','12345670',510,8,0); insert into orders (id,merchant_id,customer,items,total) values ('A','default','{}','[]',510)",
    );
    await pg.exec(await readFile("drizzle/0002_operations.sql", "utf8"));
    await pg.exec(await readFile("drizzle/0003_demo_inventory.sql", "utf8"));
    assert.deepEqual(
      (await pg.query("select affects_stock from orders where id='A'")).rows,
      [{ affects_stock: true }],
    );
    assert.deepEqual(
      (
        await pg.query(
          "select total,status,payment,shipping from orders where id='A'",
        )
      ).rows,
      [{ total: 510, status: "pending", payment: "demo", shipping: 0 }],
    );
    assert.deepEqual(
      (
        await pg.query(
          "select stock,price,jan,cost,weight from product_skus where sku='OLD-1'",
        )
      ).rows,
      [{ stock: 8, price: 510, jan: "12345670", cost: null, weight: null }],
    );
    assert.deepEqual(
      (
        await pg.query(
          "select price,stock,jan,revision from products where id='old'",
        )
      ).rows,
      [{ price: 510, stock: 8, jan: "", revision: 0 }],
    );
  } finally {
    await pg.close();
  }
});
