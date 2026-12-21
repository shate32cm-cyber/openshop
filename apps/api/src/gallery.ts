import { AwsClient } from "aws4fetch";

export type GalleryEnv = {
  R2_ENDPOINT?: string;
  R2_BUCKET?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
};
export function configured(env: GalleryEnv) {
  return Boolean(
    env.R2_ACCESS_KEY_ID &&
    env.R2_SECRET_ACCESS_KEY &&
    env.R2_BUCKET &&
    env.R2_ENDPOINT,
  );
}
function validKey(key: string) {
  return (
    /^products\/.+\.(webp|jpe?g|png)$/i.test(key) &&
    key.startsWith("products/") &&
    !/[\\\x00-\x1f\x7f]/.test(key) &&
    !key.split("/").some((part) => !part || part === "." || part === "..") &&
    new TextEncoder().encode(key).length <= 1024
  );
}
function field(xml: string, key: string) {
  const v =
    xml.match(new RegExp("<" + key + ">([^<]*)</" + key + ">"))?.[1] || "";
  return v
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}
// Only GET requests under the configured bucket. Never accept an endpoint from the browser.
export async function gallery(
  env: GalleryEnv,
  op: string,
  body: { key?: unknown; etag?: unknown; cursor?: unknown },
) {
  const error = (message: string, status = 400) =>
    Response.json(
      { error: message },
      { status, headers: { "Cache-Control": "no-store" } },
    );
  if (!configured(env))
    return error("商城未配置原图库只读连接，请配置 R2 只读凭证。", 503);
  const origin = env.R2_ENDPOINT!.replace(/\/$/, "");
  if (
    !/^https:\/\/[a-f0-9]{32}(\.(eu|us|fedramp))?\.r2\.cloudflarestorage\.com$/.test(
      origin,
    ) ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(env.R2_BUCKET!)
  )
    return error("请检查图库端点和桶名", 503);
  const url = new URL(origin + "/" + env.R2_BUCKET);
  const listing = op === "list";
  const headers: Record<string, string> = {};
  if (listing) {
    if (typeof body?.cursor !== "string" || body.cursor.length > 4096)
      return error("图库分页参数无效");
    url.searchParams.set("list-type", "2");
    url.searchParams.set("encoding-type", "url");
    url.searchParams.set("max-keys", "500");
    url.searchParams.set("prefix", "products/");
    if (body.cursor) url.searchParams.set("continuation-token", body.cursor);
  } else {
    const key = body?.key,
      etag = body?.etag;
    if (
      typeof key !== "string" ||
      !validKey(key) ||
      typeof etag !== "string" ||
      !/^"[a-fA-F0-9-]{1,100}"$/.test(etag)
    )
      return error("图片路径或版本无效");
    url.pathname +=
      "/" +
      key
        .split("/")
        .map((s) =>
          encodeURIComponent(s).replace(
            /[!'()*]/g,
            (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
          ),
        )
        .join("/");
    headers["If-Match"] = etag;
  }
  try {
    const client = new AwsClient({
      accessKeyId: env.R2_ACCESS_KEY_ID!,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY!,
      service: "s3",
      region: "auto",
      retries: 0,
    });
    const response = await client.fetch(url.toString(), {
      method: "GET",
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      if (response.status === 412 || response.status === 404)
        return error("原图已变化，请重新扫描", 409);
      return error("读取图库失败，请检查只读权限和连接", 502);
    }
    if (!listing) {
      if (response.headers.get("etag") !== body.etag) {
        await response.body?.cancel();
        return error("图片版本已变化，请重新扫描", 409);
      }
      return response;
    }
    const xml = await response.text();
    if (!xml.includes("<ListBucketResult")) throw Error();
    const items = [],
      encoded = field(xml, "EncodingType") === "url";
    for (const m of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = field(m[1], "Key"),
        path = encoded ? decodeURIComponent(key) : key;
      const size = Number(field(m[1], "Size")),
        etag = field(m[1], "ETag");
      if (validKey(path) && etag && size > 0)
        items.push({ key: path, size, etag });
    }
    const cursor = field(xml, "NextContinuationToken");
    if (!cursor && field(xml, "IsTruncated") === "true") throw Error();
    return Response.json(
      { items, cursor },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return error("读取图库失败，请检查网络和只读配置", 502);
  }
}
