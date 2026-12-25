"use client";
import { useState, useEffect } from "react";
import { nonce, states } from "../member";

type Requester = (
  path: string,
  method?: string,
  body?: unknown,
) => Promise<any>;
type Stock = {
  product: string;
  name: string;
  sku: string;
  jan: string;
  revision: number;
  stock: number;
  reserved: number;
};
type Buy = {
  id: string;
  product: string;
  sku: string;
  vendor: string;
  qty: number;
  received: number;
  cost: number;
  paid: number;
};
type Entry = {
  at: string;
  kind: string;
  ref: string;
  receipt: string;
  cents: number;
  yen: number;
};
type Photo = { id: string; key: string; etag: string; size: number };
type Data = {
  inventory: Stock[];
  purchases: Buy[];
  moves: {
    product: string;
    sku: string;
    at: string;
    delta: number;
    reason: string;
  }[];
  entries: Entry[];
  results: {
    id: string;
    status: string;
    income: number;
    goods: number | null;
    post: number | null;
    margin: number | null;
  }[];
  net: number;
  expense: number;
  missing: number;
  items: Photo[];
  saved: Photo[];
  cursor: string;
  configured: boolean;
};
type Staff = {
  at: string;
  id: string;
  role: string;
  active: boolean;
  name: string;
  count: number;
  total: number;
};
const cash = (x: number) => "¥" + (x / 100).toFixed(2);
const yen = (x: number | null) =>
  x == null ? "待核" : x.toLocaleString() + " 日元";
const date = (x: string) =>
  new Date(x).toLocaleString("zh-CN", { timeZone: "Asia/Tokyo" });
const form = (e: React.FormEvent<HTMLFormElement>) => {
  e.preventDefault();
  return Object.fromEntries(new FormData(e.currentTarget)) as Record<
    string,
    string
  >;
};
function amount(label: string) {
  const v = prompt(label);
  return v && /^\d+(\.\d{1,2})?$/.test(v.trim())
    ? Math.round(Number(v) * 100)
    : 0;
}
export function Panels({
  tab,
  request,
  refresh,
}: {
  tab: string;
  request: Requester;
  refresh: () => Promise<void>;
}) {
  const [month, pick] = useState(
      new Date(Date.now() + 32400000).toISOString().slice(0, 7),
    ),
    [data, save] = useState<Data>(),
    [list, people] = useState<Staff[]>([]),
    [busy, lock] = useState(false),
    [message, tell] = useState(""),
    [secret, show] = useState(""),
    [filter, find] = useState(""),
    [cursor, next] = useState(""),
    [limit, more] = useState(30);
  const route =
    tab === "report"
      ? "report?month=" + month
      : tab === "gallery"
        ? "gallery?cursor=" + encodeURIComponent(cursor)
        : tab;
  function accept(v: Data | Staff[]) {
    if (Array.isArray(v)) people(v);
    else save(v);
  }
  useEffect(() => {
    let active = true;
    tell("");
    save(undefined);
    lock(true);
    request(route)
      .then((v) => {
        if (active) accept(v);
      })
      .catch((e) => {
        if (active) tell(e.message);
      })
      .finally(() => {
        if (active) lock(false);
      });
    return () => {
      active = false;
    };
  }, [route]);
  async function run(body: unknown, path = tab, method = "POST") {
    if (busy) return;
    lock(true);
    tell("");
    let done = false;
    try {
      const v = await request(path, method, body);
      done = true;
      if (v.token) show(v.token);
      accept(await request(route));
      await refresh();
      tell(v.image ? "已加入图片库，可在商品编辑中选择。" : "已保存");
    } catch (e) {
      tell(done ? "操作已保存，请刷新核对。" : (e as Error).message);
    } finally {
      lock(false);
    }
  }
  const stocks = data?.inventory || [];
  const options = stocks.filter((s) =>
    [s.name, s.sku, s.jan]
      .join(" ")
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  const name = (b: { product: string; sku: string }) =>
    [
      stocks.find((s) => s.product === b.product)?.name || b.product,
      b.sku,
    ].join(" ");
  const balances = new Map<string, number>();
  for (const b of data?.purchases || [])
    balances.set(
      b.vendor,
      (balances.get(b.vendor) || 0) + b.received * b.cost - b.paid,
    );
  return (
    <div className="port">
      {tab === "report" && (
        <label>
          日本月份{" "}
          <input
            type="month"
            value={month}
            disabled={busy}
            onChange={(e) => {
              if (e.target.value) pick(e.target.value);
            }}
          />
        </label>
      )}
      {message && (
        <p className="demo-note" role="status">
          {message}
        </p>
      )}
      {busy && <p>处理中…</p>}
      {tab === "staff" && (
        <>
          <h2>员工权限</h2>
          <p>
            商品员可维护商品、成本和图库。订单员可查看订单、登记发货及完成。仅店主可处理账款、退款和员工授权。
          </p>
          <form
            onSubmit={(e) => {
              const f = form(e);
              if (confirm("确认创建员工凭证？仅显示一次。")) void run(f);
            }}
          >
            <input required name="name" placeholder="员工名称" />
            <select name="role">
              <option value="catalog">商品员</option>
              <option value="orders">订单员</option>
            </select>
            <button disabled={busy}>创建凭证</button>
          </form>
          {secret && (
            <p className="demo-note">
              请单独保存凭证 <code>{secret}</code>{" "}
              <button onClick={() => show("")}>隐藏</button>
            </p>
          )}
          {list.map((x) => (
            <div className="line" key={x.id}>
              {x.name} · {x.role === "catalog" ? "商品员" : "订单员"}{" "}
              {x.active ? (
                <button
                  disabled={busy}
                  onClick={() => {
                    if (confirm("立即停用此凭证？")) {
                      show("");
                      void run(undefined, "staff/" + x.id, "DELETE");
                    }
                  }}
                >
                  停用
                </button>
              ) : (
                "已停用"
              )}
            </div>
          ))}
        </>
      )}
      {tab === "members" && (
        <>
          <h2>会员 · {list.length}</h2>
          <p>仅统计已完成的人工收款订单。</p>
          {list.map((x) => (
            <div className="line" key={x.name}>
              {x.name} · {date(x.at)}
              <strong>
                {x.count} 单 · {cash(x.total)}
              </strong>
            </div>
          ))}
        </>
      )}
      {tab === "gallery" && data && (
        <>
          <h2>R2 商品图库</h2>
          <p>
            只读扫描
            products/。选择后会复制到商城，图片可通过链接公开读取。单张限 5 MB。
          </p>
          {!data.configured && (
            <p className="demo-note">尚未配置 R2 只读连接。</p>
          )}
          <input
            placeholder="按文件名或 JAN 过滤本页"
            value={filter}
            onChange={(e) => find(e.target.value)}
          />
          {data.items
            .filter((x) => x.key.includes(filter))
            .map((x) => (
              <div key={x.key} className="line">
                {x.key} · {Math.ceil(x.size / 1024)} KB{" "}
                <button
                  disabled={busy || x.size > 5242880}
                  onClick={() => {
                    if (confirm("确认将此图片复制到商城公开图库？"))
                      void run({ key: x.key, etag: x.etag });
                  }}
                >
                  导入
                </button>
              </div>
            ))}
          {cursor && <button onClick={() => next("")}>首页</button>}
          {data.cursor && (
            <button onClick={() => next(data.cursor)}>下一页</button>
          )}
          <h3>已导入 · {data.saved.length}</h3>
          {data.saved.map((x) => (
            <div key={x.id} className="line">
              <img alt="" width="60" src={"/api/media/" + x.id} />
              {x.key}
            </div>
          ))}
        </>
      )}
      {tab === "operations" && data && (
        <>
          <h2>采购与入库</h2>
          <form
            key={JSON.stringify(data.purchases.map((x) => x.id))}
            onSubmit={(e) => {
              const f = form(e),
                s = stocks.find(
                  (x) => JSON.stringify([x.product, x.sku]) === f.item,
                );
              if (s && confirm("确认采购 " + name(s) + " × " + f.qty + "？"))
                void run({
                  type: "purchase",
                  id: nonce(),
                  vendor: f.vendor,
                  product: s.product,
                  sku: s.sku,
                  cost: +f.cost,
                  qty: +f.qty,
                });
            }}
          >
            <input name="vendor" required placeholder="供应商" />
            <select required name="item">
              <option value="">商品规格</option>
              {stocks.map((x) => (
                <option
                  key={JSON.stringify([x.product, x.sku])}
                  value={JSON.stringify([x.product, x.sku])}
                >
                  {name(x)}
                </option>
              ))}
            </select>
            <input
              required
              type="number"
              name="qty"
              min={1}
              placeholder="件数"
            />
            <input
              type="number"
              required
              min={1}
              name="cost"
              placeholder="单件进价（日元）"
            />
            <button disabled={busy}>创建采购单</button>
          </form>
          <h3>供应商应付</h3>
          <p>按实收计账。在途不计应付，付款只记录线下凭证。</p>
          {[...balances].map(([v, n]) => (
            <div key={v} className="line">
              <b>{v}</b>
              {yen(n)}
            </div>
          ))}
          {data.purchases.map((b) => (
            <div key={b.id} className="line">
              <span>
                {b.vendor} · {name(b)} · {b.id.slice(0, 8)}
                <br />
                已收 {b.received}/{b.qty} · 单价 {yen(b.cost)} · 已付{" "}
                {yen(b.paid)}
              </span>
              <div>
                {b.received < b.qty && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      const n = Number(
                        prompt(
                          "本次到货件数，确认后更新库存和进价",
                          String(b.qty - b.received),
                        ),
                      );
                      if (n > 0 && confirm("确认入库 " + n + " 件？"))
                        void run({
                          type: "receive",
                          id: b.id,
                          before: b.received,
                          qty: n,
                        });
                    }}
                  >
                    分批收货
                  </button>
                )}
                {b.paid < b.received * b.cost && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      const n = Number(
                        prompt(
                          "本次支付日元数",
                          String(b.received * b.cost - b.paid),
                        ),
                      );
                      if (!n) return;
                      const cents = amount("折合人民币（元）");
                      if (!cents) return;
                      const receipt = prompt("唯一付款凭证号");
                      if (
                        receipt &&
                        confirm(
                          "登记 " + yen(n) + " 折合 " + cash(cents) + "？",
                        )
                      )
                        void run({
                          type: "pay",
                          id: b.id,
                          before: b.paid,
                          yen: n,
                          cents,
                          receipt,
                        });
                    }}
                  >
                    待付 {yen(b.received * b.cost - b.paid)}
                  </button>
                )}
              </div>
            </div>
          ))}
          <h2>库存盘点</h2>
          <p>实物数量包括待收款及待发货的预留件数。</p>
          <input
            value={filter}
            placeholder="搜索 JAN、SKU 或商品名"
            onChange={(e) => {
              find(e.target.value);
              more(30);
            }}
          />
          {options.slice(0, limit).map((x) => (
            <div key={JSON.stringify([x.product, x.sku])} className="line">
              <span>
                {name(x)} · {x.jan}
                <br />
                可售 {x.stock} · 预留 {x.reserved} · 实物 {x.stock + x.reserved}
              </span>
              <button
                disabled={busy}
                onClick={() => {
                  const n = prompt("填写实盘总件数（含预留）");
                  if (!n?.trim()) return;
                  const note = prompt("盘点说明");
                  if (
                    note &&
                    confirm("确认调整 " + (+n - x.stock - x.reserved) + " 件？")
                  )
                    void run({ type: "count", ...x, actual: +n, note });
                }}
              >
                盘点
              </button>
            </div>
          ))}
          {options.length > limit && (
            <button onClick={() => more(limit + 30)}>显示更多</button>
          )}
          <details>
            <summary>最近 100 条库存流水</summary>
            {data.moves.map((x, i) => (
              <p key={i}>
                {date(x.at)} · {name(x)} · {x.delta} · {x.reason}
              </p>
            ))}
          </details>
        </>
      )}
      {tab === "report" && data && (
        <>
          <h2>月度经营报表</h2>
          <p>
            人工订单按下单月份汇总。已完成订单扣下单进价和实付邮费，退款追溯原月，回库不计商品损失。公共费用按登记月扣除，采购付款不重复扣减。
          </p>
          <div className="totals">
            <div>
              总计 {data.results.length} 单
              <strong>待核 {data.missing} 单</strong>
            </div>
            <div>
              经营费用<strong>{cash(data.expense)}</strong>
            </div>
            <div>
              已核毛利减费用<strong>{cash(data.net)}</strong>
            </div>
          </div>
          {data.results.map((r) => (
            <div key={r.id} className="line">
              <span>
                {r.id.slice(0, 8)} · {states[r.status]} · 收入 {cash(r.income)}
                <br />
                商品 {yen(r.goods)} · 邮费 {yen(r.post)}
              </span>
              <b>{r.margin === null ? "待核" : cash(r.margin)}</b>
            </div>
          ))}
          <h3>收支流水</h3>
          <form
            onSubmit={(e) => {
              const f = form(e);
              if (confirm("登记当月公共费用 " + f.cny + " 元？"))
                void run({
                  type: "expense",
                  cents: Math.round(+f.cny * 100),
                  note: f.note,
                  receipt: f.receipt,
                });
            }}
          >
            <input name="note" placeholder="公共费用用途" required />
            <input
              type="number"
              name="cny"
              min=".01"
              step=".01"
              placeholder="人民币（元）"
              required
            />
            <input name="receipt" placeholder="唯一凭证号" required />
            <button
              disabled={
                busy ||
                month !==
                  new Date(Date.now() + 32400000).toISOString().slice(0, 7)
              }
            >
              记当月费用
            </button>
          </form>
          {data.entries.map((e, i) => (
            <div key={i} className="line">
              <span>
                {date(e.at)} · {e.kind} · {e.receipt} ·{" "}
                {e.kind === "经营费用" ? e.ref : e.ref.slice(0, 8)}
              </span>
              <b>{cash(e.cents)}</b>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export function Actions({
  order: o,
  owner,
  busy,
  send,
}: {
  order: {
    status: string;
    payment: string;
    total: number;
    affectsStock: boolean;
  };
  owner: boolean;
  busy: boolean;
  send: (body: unknown) => void;
}) {
  function action(status: string) {
    const manual = o.payment === "manual";
    if (!manual && !o.affectsStock) {
      if (
        confirm(
          "确认模拟" +
            states[status] +
            "？仅变更演练状态，不收付款、不发货、不调整库存。",
        )
      )
        send({ status });
      return;
    }
    let receipt, tracking, postage, restock;
    if (status === "pending" || (status === "refunded" && manual)) {
      receipt = prompt(
        "线下" +
          (status === "pending" ? "收款" : "退款") +
          "凭证号，系统仅记账",
      );
      if (!receipt) return;
    }
    if (manual && status === "shipped") {
      tracking = prompt("填写 EMS 单号");
      if (!tracking) return;
      const n = prompt("实际整单邮费（日元）");
      if (!n?.trim()) return;
      postage = +n;
    }
    if (status === "refunded" && o.status !== "pending") {
      const result = prompt("是否将商品退回库存？填写 回库 或 不回库");
      if (result !== "回库" && result !== "不回库") return;
      restock = result === "回库";
    }
    if (
      confirm(
        (manual
          ? "确认登记"
          : "旧模拟单已扣过库存，请先核实是否已手工补回。确认登记模拟") +
          states[status] +
          " · " +
          cash(o.total) +
          "？" +
          (status === "refunded"
            ? o.status === "pending" || restock
              ? "将退回库存。"
              : "不回库。"
            : ""),
      )
    )
      send({ status, receipt, tracking, postage, restock });
  }
  const button = (s: string, l: string) => (
    <button disabled={busy} onClick={() => action(s)}>
      {l}
    </button>
  );
  if (o.payment === "demo" && o.affectsStock) {
    return owner && ["pending", "shipped", "completed"].includes(o.status)
      ? button(
          "refunded",
          o.status === "pending" ? "释放旧单库存" : "核对旧单回库",
        )
      : null;
  }
  const prefix = o.payment === "demo" ? "模拟" : "";
  return (
    <>
      {owner && o.status === "unpaid" && (
        <>
          {button("pending", "确认已收款")}
          {button("cancelled", "取消订单")}
        </>
      )}
      {o.status === "pending" && button("shipped", prefix + "发货")}
      {o.status === "shipped" && button("completed", prefix + "标记完成")}
      {owner &&
        ["pending", "shipped", "completed"].includes(o.status) &&
        button("refunded", prefix + "全额退款登记")}
    </>
  );
}
