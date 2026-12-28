/**
 * SEC-004: client IP behind the ALB.
 * The ALB appends the connecting address to X-Forwarded-For, so with N trusted proxies the real
 * client is the Nth entry from the right. Anything further left is client-controlled and ignored.
 */
export function getClientIp(
  headers: Pick<Headers, "get">,
  trustedProxyCount = 1,
  fallback = "unknown",
): string {
  const raw = headers.get("x-forwarded-for");
  if (!raw || trustedProxyCount < 1) return fallback;
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  const ip = parts[parts.length - trustedProxyCount];
  return ip ?? fallback;
}
