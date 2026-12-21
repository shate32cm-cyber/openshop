import { initialize, embedded } from "./db.js";
import { seed } from "./seed.js";
import { app } from "./app.js";
await initialize();
if (embedded) await seed();
app.listen(Number(process.env.PORT) || 4000, "0.0.0.0", () =>
  console.log("商城 API: http://localhost:4000"),
);

import { releaseExpired } from "./sales.js";
const sweep = () =>
  releaseExpired().catch(() => console.error("待收款订单释放失败"));
void sweep();
setInterval(sweep, 60000).unref();
