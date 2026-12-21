// Japan Post, EMS zone 1, checked 2026-12-21
export const tariffUrl =
  "https://www.post.japanpost.jp/send/oversea/charge/list-ems/all.html";
export const defaults = { rate: 4.5, packing: 0, trial: true };
export function ems(g: number) {
  if (!Number.isSafeInteger(g) || g < 1 || g > 30000) return 0;
  if (g <= 500) return 1450;
  if (g <= 1000) return 1450 + Math.ceil((g - 500) / 100) * 150;
  if (g <= 2000) return 2200 + Math.ceil((g - 1000) / 250) * 300;
  if (g <= 6000) return 3400 + Math.ceil((g - 2000) / 500) * 500;
  return 7400 + Math.ceil((g - 6000) / 1000) * 800;
}
