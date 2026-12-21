"use client";
import { useState, useEffect } from "react";
import { useDialogFocus } from "./use-dialog-focus";
export type Session = { name: string; token: string };
export const states: Record<string, string> = {
  unpaid: "待人工确认",
  pending: "待发货",
  shipped: "已发货",
  completed: "已完成",
  refunded: "已退款",
  cancelled: "已取消",
};
export function nonce() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return [...bytes]
    .map(
      (x, i) =>
        ([4, 6, 8, 10].includes(i) ? "-" : "") +
        x.toString(16).padStart(2, "0"),
    )
    .join("");
}
type Sale = {
  id: string;
  status: string;
  total: number;
  payment: string;
  tracking: string;
  items: { name: string; quantity: number; label?: string }[];
};
export function Member({
  session,
  update,
  close,
}: {
  session: Session | null;
  update: (s: Session | null) => void;
  close: () => void;
}) {
  const [newUser, register] = useState(false),
    [error, tell] = useState(""),
    [busy, set] = useState(false),
    [rows, list] = useState<Sale[]>([]);
  useDialogFocus(true);
  useEffect(() => {
    if (!session) return;
    let active = true;
    fetch("/api/member", {
      headers: { Authorization: "Bearer " + session.token },
    })
      .then(async (r) => {
        const d = await r.json();
        if (!active) return;
        if (r.ok) list(d.orders);
        else {
          tell(d.error);
          update(null);
        }
      })
      .catch(() => tell("订单加载失败"));
    return () => {
      active = false;
    };
  }, [session]);
  return (
    <div className="overlay">
      <section
        role="dialog"
        aria-modal="true"
        aria-label="会员中心"
        className="modal product-form"
      >
        <button
          type="button"
          className="close"
          aria-label="关闭"
          onClick={close}
        >
          关闭
        </button>
        <h2>{session ? "我的订单" : newUser ? "注册会员" : "会员登录"}</h2>
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {session ? (
          <>
            <p>{session.name}</p>
            {!rows.length && <p>暂无订单</p>}
            {rows.map((o) => (
              <article className="sku-edit" key={o.id}>
                <strong>
                  {states[o.status]} · ¥{(o.total / 100).toFixed(2)} ·{" "}
                  {o.payment === "manual" ? "人工收款" : "模拟"}
                </strong>
                <p>
                  {o.items
                    .map(
                      (i) =>
                        i.name + " " + (i.label || "") + " × " + i.quantity,
                    )
                    .join("、")}
                </p>
                <small>{o.id}</small>
                {o.tracking && <p>物流单号 {o.tracking}</p>}
              </article>
            ))}
            <button
              onClick={async () => {
                try {
                  await fetch("/api/logout", {
                    method: "POST",
                    headers: { Authorization: "Bearer " + session.token },
                  });
                } finally {
                  update(null);
                  close();
                }
              }}
            >
              退出登录
            </button>
          </>
        ) : (
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              set(true);
              tell("");
              try {
                const r = await fetch("/api/login", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    name: f.get("name"),
                    password: f.get("password"),
                    register: newUser,
                  }),
                });
                const d = await r.json();
                if (!r.ok) throw Error(d.error || "请稍后再试");
                update(d);
                close();
              } catch (e) {
                tell((e as Error).message);
              } finally {
                set(false);
              }
            }}
          >
            <label>
              账号
              <input
                name="name"
                autoComplete="username"
                minLength={3}
                maxLength={64}
                required
              />
            </label>
            <label>
              密码（至少 10 位）
              <input
                type="password"
                name="password"
                minLength={10}
                maxLength={100}
                autoComplete={newUser ? "new-password" : "current-password"}
                required
              />
            </label>
            <p>登录仅在本页有效，刷新后需重新登录。</p>
            <button className="primary wide" disabled={busy}>
              {newUser ? "注册并登录" : "登录"}
            </button>
            <button
              type="button"
              className="text-button"
              onClick={() => register(!newUser)}
            >
              {newUser ? "已有账号，去登录" : "创建账号"}
            </button>
          </form>
        )}
      </section>
    </div>
  );
}
