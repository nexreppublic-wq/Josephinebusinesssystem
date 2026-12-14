export function validTimezone(value) {
  if (typeof value !== "string" || !/^(?:UTC|GMT|[A-Za-z_]+\/[A-Za-z_+\-/0-9]+)$/.test(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }).format(0); return true; } catch { return false; }
}
export function resolveGreetingTimezone(configured, browserTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone) {
  return validTimezone(configured) ? configured : validTimezone(browserTimezone) ? browserTimezone : "UTC";
}
export function greetingTime(now = new Date(), configured, browserTimezone) {
  const timezone = resolveGreetingTimezone(configured, browserTimezone);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", hourCycle: "h23" }).format(now));
  return { timezone, hour, key: hour < 5 ? "header.lateNight" : hour < 12 ? "header.morning" : hour < 18 ? "header.afternoon" : "header.evening" };
}
