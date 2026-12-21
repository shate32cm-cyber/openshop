CREATE TABLE "product_skus" (
	"sku" text PRIMARY KEY NOT NULL,
	"product_id" text NOT NULL,
	"label" text NOT NULL,
	"jan" text DEFAULT '' NOT NULL,
	"price" integer NOT NULL,
	"stock" integer NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "sku_label" UNIQUE("product_id","label"),
	CONSTRAINT "sku_values" CHECK ("product_skus"."price" > 0 AND "product_skus"."stock" >= 0)
);
--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "jan" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "product_skus" ADD CONSTRAINT "product_skus_product_id_products_id_fk" FOREIGN KEY ("product_id") REFERENCES "public"."products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sku_parent" ON "product_skus" USING btree ("product_id");