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
    jan: text("jan").notNull().default(""),
    price: integer("price").notNull(),
    stock: integer("stock").notNull(),
    position: integer("position").notNull(),
  },
  (t) => [
    index("sku_parent").on(t.productId),
    unique("sku_label").on(t.productId, t.label),
    check("sku_values", sql`${t.price} > 0 AND ${t.stock} >= 0`),
  ],
);
export type OrderItem = {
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
  total: integer("total").notNull(),
  status: text("status").notNull().default("pending"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});
