import { sql } from "drizzle-orm";
import {
  pgTable,
  index,
  unique,
  check,
  text,
  integer,
  timestamp,
  jsonb,
  boolean,
} from "drizzle-orm/pg-core";
export const merchants = pgTable("merchants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
});
export const products = pgTable("products", {
  id: text("id").primaryKey(),
  merchantId: text("merchant_id")
    .notNull()
    .references(() => merchants.id),
  name: text("name").notNull(),
  description: text("description").notNull(),
  category: text("category").notNull(),
  price: integer("price").notNull(),
  stock: integer("stock").notNull(),
  image: text("image").notNull(),
  weight: integer("weight"),
  cost: integer("cost"),
  jan: text("jan").notNull().default(""),
  revision: integer("revision").notNull().default(0),
  active: boolean("active").notNull().default(true),
});
export const skus = pgTable(
  "product_skus",
  {
    sku: text("sku").primaryKey(),
    productId: text("product_id")
      .notNull()
      .references(() => products.id),
    label: text("label").notNull(),
    weight: integer("weight"),
    cost: integer("cost"),
    jan: text("jan").notNull().default(""),
    price: integer("price").notNull(),
    stock: integer("stock").notNull(),
    photo: text("photo").notNull().default(""),
    position: integer("position").notNull(),
  },
  (t) => [
    index("sku_parent").on(t.productId),
    unique("sku_label").on(t.productId, t.label),
    check("sku_values", sql`${t.price} > 0 AND ${t.stock} >= 0`),
  ],
);
export type OrderItem = {
  weight?: number;
  cost?: number | null;
  sku?: string;
  label?: string;
  jan?: string;
  productId: string;
  merchantId: string;
  name: string;
  price: number;
  quantity: number;
};
export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  merchantId: text("merchant_id")
    .notNull()
    .references(() => merchants.id),
  customer: jsonb("customer")
    .$type<{ name: string; phone: string; address: string }>()
    .notNull(),
  items: jsonb("items").$type<OrderItem[]>().notNull(),
  account: text("account"),
  nonce: text("nonce").unique(),
  payment: text("payment").notNull().default("demo"),
  affectsStock: boolean("affects_stock").notNull().default(true),
  grams: integer("grams"),
  shipping: integer("shipping").notNull().default(0),
  rate: integer("rate"),
  yen: integer("yen"),
  expires: timestamp("expires", { withTimezone: true }),
  tracking: text("tracking"),
  postage: integer("postage"),
  restocked: boolean("restocked").notNull().default(false),
  total: integer("total").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
const stamp = () =>
  timestamp("at", { withTimezone: true }).defaultNow().notNull();
export const members = pgTable("members", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  digest: text("digest").notNull(),
  at: stamp(),
});
export const sessions = pgTable("member_sessions", {
  digest: text("digest").primaryKey(),
  account: text("account")
    .notNull()
    .references(() => members.id),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
});
export const staff = pgTable("staff", {
  id: text("id").primaryKey(),
  name: text("name").notNull().unique(),
  role: text("role").notNull(),
  digest: text("digest").notNull().unique(),
  active: boolean("active").notNull().default(true),
});
export const ledger = pgTable("ledger", {
  id: text("id").primaryKey(),
  ref: text("ref").notNull(),
  kind: text("kind").notNull(),
  yen: integer("yen").notNull().default(0),
  cents: integer("cents").notNull(),
  receipt: text("receipt").unique(),
  actor: text("actor").notNull(),
  at: stamp(),
});
export const movements = pgTable("movements", {
  id: text("id").primaryKey(),
  product: text("product").notNull(),
  sku: text("sku").notNull(),
  delta: integer("delta").notNull(),
  reason: text("reason").notNull(),
  actor: text("actor").notNull(),
  at: stamp(),
});
export const purchases = pgTable("purchases", {
  id: text("id").primaryKey(),
  vendor: text("vendor").notNull(),
  product: text("product").notNull(),
  sku: text("sku").notNull(),
  qty: integer("qty").notNull(),
  cost: integer("cost").notNull(),
  received: integer("received").notNull().default(0),
  paid: integer("paid").notNull().default(0),
  at: stamp(),
});
export const media = pgTable(
  "media",
  {
    id: text("id").primaryKey(),
    key: text("key").notNull(),
    etag: text("etag").notNull(),
    mime: text("mime").notNull(),
    data: text("data").notNull(),
    at: stamp(),
  },
  (t) => [unique("media_version").on(t.key, t.etag)],
);
