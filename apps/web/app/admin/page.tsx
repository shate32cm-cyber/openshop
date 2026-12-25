"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { useDialogFocus } from "../use-dialog-focus";
import { X, Plus, ArrowLeft } from "lucide-react";
import type { Variant } from "../variant";
import { Panels, Actions } from "./panels";
import { states } from "../member";
type Physical = { weight?: number | null; cost?: number | null };
function Measures({ id, item }: { id: string; item: Physical }) {
  return (
    <div className="form-row">
      <label>
        整盒重量（克）
        <input
          name={"weight" + id}
          type="number"
          min={1}
          max={30000}
          defaultValue={item.weight ?? ""}
        />
      </label>
      <label>
        单件进价（日元）
        <input
          name={"cost" + id}
          type="number"
          min={1}
          max={10000000}
          defaultValue={item.cost ?? ""}
        />
      </label>
    </div>
  );
}
type Product = Physical & {
  revision: number;
  jan: string;
  variants: Variant[];
  id: string;
  name: string;
  description: string;
  category: string;
  price: number;
  stock: number;
  image: string;
  active: boolean;
};
type Order = {
  affectsStock: boolean;
  payment: string;
  shipping: number;
  grams: number | null;
  tracking?: string;
  id: string;
  customer: { name: string; phone: string; address: string };
  items: {
    name: string;
    quantity: number;
    sku?: string;
    label?: string;
    jan?: string;
  }[];
  total: number;
  status: string;
  createdAt: string;
};
const money = (n: number) => `¥${(n / 100).toFixed(2)}`;
export default function Admin() {
  const [role, setRole] = useState(""),
    [counter, bump] = useState(0);
  const [photos, setPhotos] = useState<{ id: string; key: string }[]>([]);
  const nextKey = useRef(0);
  const [token, setToken] = useState(""),
    [authorized, setAuthorized] = useState(false),
    [tab, setTab] = useState("products"),
    [products, setProducts] = useState<Product[]>([]),
    [orders, setOrders] = useState<Order[]>([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [editing, beginEdit] = useState<Partial<Product> | null>(null);
  const [rows, setRows] = useState<(Partial<Variant> & { key: string })[]>([]);
  function setEditing(p: Partial<Product> | null) {
    setRows((p?.variants || []).map((v, i) => ({ ...v, key: String(i) })));
    beginEdit(p);
  }
  useDialogFocus(Boolean(editing));
  async function request(path: string, method = "GET", body?: unknown) {
    const r = await fetch("/api/admin/" + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const data = await r.json();
    if (!r.ok) throw Error(data.error || "操作失败");
    return data;
  }
  async function refresh() {
    const { role: r } = await request("me");
    const [p, o, images] = await Promise.all([
      r === "orders" ? [] : request("products"),
      r === "catalog" ? [] : request("orders"),
      r === "orders" ? [] : request("gallery/saved"),
    ]);
    setRole(r);
    setPhotos(images);
    if (!authorized) setTab(r === "orders" ? "orders" : "products");
    setProducts(p);
    setOrders(o);
  }
  async function act(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const value = (key: string) =>
      form.get(key) ? Number(form.get(key)) : null;
    const variants = rows.map((r) => ({
      weight: value("weight" + r.key),
      cost: value("cost" + r.key),
      photo: String(form.get("photo" + r.key) || ""),
      sku: String(form.get("sku" + r.key)),
      jan: String(form.get("jan" + r.key)),
      label: String(form.get("label" + r.key)),
      price: Math.round(Number(form.get("price" + r.key)) * 100),
      stock: Number(form.get("stock" + r.key)),
    }));
    const price = Number(form.get("price"));
    await act(async () => {
      await request(
        editing?.id ? `products/${editing.id}` : "products",
        editing?.id ? "PATCH" : "POST",
        {
          name: form.get("name"),
          description: form.get("description"),
          category: form.get("category"),
          revision: editing?.revision,
          jan: form.get("jan"),
          weight: value("weight"),
          cost: value("cost"),
          variants,
          price: variants.length
            ? Math.min(...variants.map((v) => v.price))
            : Math.round(price * 100),
          stock: variants.length ? 0 : Number(form.get("stock")),
          image: form.get("image"),
          active: form.get("active") === "on",
        },
      );
      await refresh();
      setEditing(null);
    });
  }
  const real = orders.filter((o) => o.payment === "manual");
  const demos = orders.filter((o) => o.payment === "demo");
  const visible = tab === "demos" ? demos : real;
  const legacy = demos.filter(
    (o) => o.affectsStock && o.status === "pending",
  ).length;
  if (!authorized)
    return (
      <main className="admin">
        <Link href="/">← 返回商城</Link>
        <form
          className="admin-login"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await refresh();
              setAuthorized(true);
            });
          }}
        >
          <p className="eyebrow">EVERYDAY / 管理后台</p>
          <h1>欢迎回来。</h1>
          <p className="muted">
            请输入店主密钥或员工凭证。密钥只在当前页面内存中保存。
          </p>
          <input
            aria-label="管理密钥"
            type="password"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            required
            placeholder="管理密钥"
          />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary wide" disabled={busy}>
            {busy ? "验证中…" : "进入管理后台"}
          </button>
        </form>
      </main>
    );
  return (
    <main className="admin">
      <div className="admin-head">
        <div>
          <p className="eyebrow">EVERYDAY / WORKSPACE</p>
          <h1>商城管理</h1>
          <p>管理日常好物，照顾每一份订单。</p>
        </div>
        <Link href="/">
          <ArrowLeft size={14} /> 返回商城
        </Link>
        <button
          onClick={() => {
            setToken("");
            setEditing(null);
            setPhotos([]);
            setError("");
            setAuthorized(false);
            setProducts([]);
            setOrders([]);
          }}
        >
          退出
        </button>
      </div>
      <div className="admin-nav">
        {[
          ...(role === "orders"
            ? []
            : [
                ["products", "商品 · " + products.length],
                ["gallery", "图库"],
              ]),
          ...(role === "catalog"
            ? []
            : [
                ["orders", "人工订单 · " + real.length],
                [
                  "demos",
                  "模拟订单 · " +
                    demos.length +
                    (legacy ? "（待核 " + legacy + "）" : ""),
                ],
              ]),
          ...(role === "owner"
            ? [
                ["operations", "采购与库存"],
                ["members", "会员"],
                ["staff", "员工"],
                ["report", "月报"],
              ]
            : []),
        ].map(([id, label]) => (
          <button
            key={id}
            className={tab === id ? "selected" : ""}
            disabled={busy}
            onClick={() => {
              setTab(id);
              setError("");
            }}
          >
            {label}
          </button>
        ))}
        <button
          disabled={busy}
          onClick={() =>
            void act(async () => {
              await refresh();
              bump((x) => x + 1);
            })
          }
        >
          刷新
        </button>
        {tab === "products" && (
          <button
            disabled={busy}
            onClick={() =>
              setEditing({
                active: true,
                category: "家居生活",
                image: "/products/cup.svg",
                stock: 10,
              })
            }
          >
            <Plus size={13} /> 新增商品
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {tab === "demos" && (
        <p className="demo-note">
          模拟单不实际发货，不计入销售额。新模拟单不影响库存。
          {legacy > 0 &&
            "旧模拟单中有 " +
              legacy +
              " 笔仍预留库存，请店主核对实物后逐笔处理。"}
        </p>
      )}
      {["products", "orders", "demos"].includes(tab) ? (
        <div className="table-wrap">
          {tab === "products" ? (
            <table>
              <thead>
                <tr>
                  <th>商品</th>
                  <th>分类</th>
                  <th>售价</th>
                  <th>库存</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {products.map((p) => (
                  <tr key={p.id}>
                    <td>
                      {p.name}
                      {p.jan && <small> · {p.jan}</small>}
                      {p.variants.length > 0 && (
                        <small> · {p.variants.length} 个规格</small>
                      )}
                    </td>
                    <td>{p.category}</td>
                    <td>{money(p.price)}</td>
                    <td>{p.stock}</td>
                    <td>{p.active ? "在售" : "下架"}</td>
                    <td>
                      <button disabled={busy} onClick={() => setEditing(p)}>
                        编辑
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await request(`products/${p.id}`, "PATCH", {
                              active: !p.active,
                              revision: p.revision,
                            });
                            await refresh();
                          })
                        }
                      >
                        {p.active ? "下架" : "上架"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>订单 / 时间</th>
                  <th>收货信息</th>
                  <th>商品</th>
                  <th>金额</th>
                  <th>状态</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((o) => (
                  <tr key={o.id}>
                    <td title={o.id}>
                      {o.id.slice(0, 8)}
                      <br />
                      {new Date(o.createdAt).toLocaleString("zh-CN")}
                    </td>
                    <td>
                      {o.customer.name} · {o.customer.phone}
                      <br />
                      {o.customer.address}
                    </td>
                    <td>
                      {o.items.map((i, n) => (
                        <div key={n}>
                          {i.name} {i.label} {i.sku} {i.jan} × {i.quantity}
                        </div>
                      ))}
                    </td>
                    <td>{money(o.total)}</td>
                    <td>
                      <span className="status">
                        {states[o.status]} ·{" "}
                        {o.payment === "manual"
                          ? "人工"
                          : o.affectsStock
                            ? "旧模拟单"
                            : "模拟 · 不占库存"}
                      </span>
                      {o.grams != null && (
                        <div>
                          {o.grams} g · 运费 {money(o.shipping)}
                        </div>
                      )}
                      {o.tracking}
                    </td>
                    <td>
                      <Actions
                        order={o}
                        owner={role === "owner"}
                        busy={busy}
                        send={(body) =>
                          void act(async () => {
                            await request("orders/" + o.id, "PATCH", body);
                            await refresh();
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ) : (
        <Panels
          key={tab + counter}
          tab={tab}
          request={request}
          refresh={refresh}
        />
      )}{" "}
      {(tab === "orders" || tab === "demos") && !visible.length && (
        <div className="empty">
          {tab === "demos" ? "还没有模拟订单。" : "还没有人工订单。"}
        </div>
      )}
      <p className="admin-note">
        试用版 · 收款和退款只做线下凭证登记，不会转账。发货只记录物流信息。
      </p>
      {editing && (
        <div className="overlay">
          <form
            className="modal product-form"
            role="dialog"
            aria-modal="true"
            aria-label="商品编辑"
            onSubmit={save}
          >
            <button
              type="button"
              className="close"
              disabled={busy}
              onClick={() => setEditing(null)}
              aria-label="关闭"
            >
              <X />
            </button>
            <h2>{editing.id ? "编辑商品" : "新增商品"}</h2>
            <label>
              商品名称
              <input
                name="name"
                required
                maxLength={100}
                defaultValue={editing.name}
              />
            </label>
            <label>
              商品介绍
              <textarea
                name="description"
                required
                maxLength={1000}
                defaultValue={editing.description}
              />
            </label>
            <label>
              商品 JAN（选填）
              <input
                inputMode="numeric"
                name="jan"
                maxLength={13}
                defaultValue={editing.jan}
                placeholder="8 位或 13 位条码"
              />
            </label>
            <Measures item={editing} id="" />
            <small>规格留空时沿用商品的重量和进价。缺少重量时无法结算。</small>
            <h3>规格与库存</h3>
            {rows.map((v, i) => (
              <fieldset className="sku-edit" key={v.key}>
                <legend>规格 {i + 1}</legend>
                <div className="form-row">
                  <label>
                    SKU 编码
                    <input
                      name={"sku" + v.key}
                      required
                      maxLength={64}
                      defaultValue={v.sku}
                    />
                  </label>
                  <label>
                    规格名称
                    <input
                      name={"label" + v.key}
                      required
                      maxLength={80}
                      defaultValue={v.label}
                      placeholder="例如 30 粒装"
                    />
                  </label>
                </div>
                <label>
                  规格 JAN（选填）
                  <input
                    name={"jan" + v.key}
                    inputMode="numeric"
                    maxLength={13}
                    defaultValue={v.jan}
                  />
                </label>
                <Measures id={v.key} item={v} />
                <label>
                  规格图片
                  <select name={"photo" + v.key} defaultValue={v.photo || ""}>
                    <option value="">沿用商品主图</option>
                    {photos.map((x) => (
                      <option key={x.id} value={"/api/media/" + x.id}>
                        {x.key}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="form-row">
                  <label>
                    售价（元）
                    <input
                      name={"price" + v.key}
                      type="number"
                      min=".01"
                      max="1000000"
                      step=".01"
                      required
                      defaultValue={v.price ? v.price / 100 : undefined}
                    />
                  </label>
                  <label>
                    库存
                    <input
                      name={"stock" + v.key}
                      type="number"
                      min="0"
                      max="100000"
                      required
                      defaultValue={v.stock}
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => setRows(rows.filter((x) => x.key !== v.key))}
                >
                  移除此规格
                </button>
              </fieldset>
            ))}
            <button
              type="button"
              className="sku-new"
              disabled={busy || rows.length >= 50}
              onClick={() =>
                setRows([
                  ...rows,
                  {
                    key: "new" + ++nextKey.current,
                    stock:
                      !rows.length && !editing?.variants?.length
                        ? (editing?.stock ?? 0)
                        : 0,
                    price:
                      !rows.length && !editing?.variants?.length
                        ? editing?.price
                        : undefined,
                  },
                ])
              }
            >
              添加规格
            </button>
            {rows.length ? (
              <p>商品显示最低售价，库存为各规格之和。请按规格填写实际库存。</p>
            ) : (
              <div className="form-row">
                <label>
                  售价（元）
                  <input
                    name="price"
                    type="number"
                    required
                    min="0.01"
                    max="1000000"
                    step="0.01"
                    defaultValue={
                      editing.price ? editing.price / 100 : undefined
                    }
                  />
                </label>
                <label>
                  库存
                  <input
                    name="stock"
                    type="number"
                    required
                    min="0"
                    max="100000"
                    step="1"
                    defaultValue={editing.stock}
                  />
                </label>
              </div>
            )}
            <div className="form-row">
              <label>
                分类
                <select name="category" defaultValue={editing.category}>
                  {["家居生活", "餐厨器皿", "随身好物"].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </label>
              <label>
                商品主图
                <select name="image" defaultValue={editing.image}>
                  {photos.map((x) => (
                    <option key={x.id} value={"/api/media/" + x.id}>
                      {x.key}
                    </option>
                  ))}
                  {["cup", "lamp", "bag", "book", "scent", "pitcher"].map(
                    (c) => (
                      <option key={c} value={`/products/${c}.svg`}>
                        {
                          {
                            cup: "陶瓷杯",
                            lamp: "小夜灯",
                            bag: "托特包",
                            book: "笔记本",
                            scent: "香薰",
                            pitcher: "玻璃水壶",
                          }[c]
                        }
                      </option>
                    ),
                  )}
                </select>
              </label>
            </div>
            <label className="check">
              <input
                type="checkbox"
                name="active"
                defaultChecked={editing.active}
              />{" "}
              上架销售
            </label>
            {error && <p className="error">{error}</p>}
            <button className="primary wide" disabled={busy}>
              {busy ? "保存中…" : "保存商品"}
            </button>
          </form>
        </div>
      )}
    </main>
  );
}
