const pad = (n: number) => (n < 10 ? "0" + n : String(n));

/** The local calendar date of `ms` as "YYYY-MM-DD". The device's Date runs in its configured time zone. */
export function localDay(ms: number): string {
  const d = new Date(ms);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
