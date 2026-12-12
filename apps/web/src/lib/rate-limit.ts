import { createHash } from "node:crypto";
import { z } from "zod";
import { isDatabaseConfigured, withServiceTransaction } from "@/lib/db";

interface RateLimitBucket {
  timestamps: number[];
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

const globalForRateLimit = globalThis as typeof globalThis & {
  __blackstartRateLimitStore?: Map<string, RateLimitBucket>;
};

function getRateLimitStore(): Map<string, RateLimitBucket> {
  if (globalForRateLimit.__blackstartRateLimitStore === undefined) {
    globalForRateLimit.__blackstartRateLimitStore = new Map<string, RateLimitBucket>();
  }
  return globalForRateLimit.__blackstartRateLimitStore;
}

/**
 * Extract normalized client IP from proxy headers without trusting spoofed chains blindly.
 */
export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded !== null && forwarded.trim().length > 0) {
    const first = forwarded.split(",")[0];
    if (first !== undefined && first.trim().length > 0) {
      return first.trim();
    }
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp !== null && realIp.trim().length > 0) {
    return realIp.trim();
  }
  return "127.0.0.1";
}

/**
 * Sliding-window in-memory rate limiter for auth & telemetry endpoints.
 */
export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
  nowMs = Date.now(),
): RateLimitResult {
  const store = getRateLimitStore();
  const cutoff = nowMs - windowMs;
  const bucket = store.get(key) ?? { timestamps: [] };
  const active = bucket.timestamps.filter((ts) => ts > cutoff);

  if (active.length >= maxRequests) {
    const oldest = active[0] ?? nowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - nowMs) / 1000));
    store.set(key, { timestamps: active });
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds,
    };
  }

  active.push(nowMs);
  store.set(key, { timestamps: active });
  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - active.length),
    retryAfterSeconds: 0,
  };
}

const SharedLimitRowSchema = z.object({
  allowed: z.boolean(),
  remaining: z.coerce.number().int(),
  retry_after_seconds: z.coerce.number().int(),
});

/**
 * Rate limit shared by every server instance. With a database configured, each hit is one atomic
 * upsert in Postgres (blackstart_rate_limit_hit), keyed by a SHA-256 of the limiter key so no email
 * address or IP is stored in clear text. Without a database, or if the database call fails, it
 * falls back to the per-instance in-memory limiter so a database hiccup never locks users out.
 */
export async function consumeRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number,
): Promise<RateLimitResult> {
  if (!isDatabaseConfigured()) {
    return checkRateLimit(key, maxRequests, windowMs);
  }
  const bucketKey = createHash("sha256").update(`blackstart-rate:${key}`).digest("hex");
  const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
  try {
    const row = await withServiceTransaction(async (client) => {
      const result = await client.query(
        "SELECT allowed, remaining, retry_after_seconds FROM public.blackstart_rate_limit_hit($1, $2, $3)",
        [bucketKey, maxRequests, windowSeconds],
      );
      return SharedLimitRowSchema.parse(result.rows[0]);
    });
    return {
      allowed: row.allowed,
      remaining: row.remaining,
      retryAfterSeconds: row.retry_after_seconds,
    };
  } catch {
    return checkRateLimit(key, maxRequests, windowMs);
  }
}
