/**
 * Small bounded in-memory rate limiter for single-process deployments.
 * For multiple API instances, replace the backing store with Redis or another
 * shared store so limits are consistent across instances.
 */
export function createRateLimiter({
  windowMs = 60_000,
  max = 300,
  maxEntries = 10_000,
  message = 'Too many requests. Please try again shortly.',
  keyGenerator = (req) => req.ip || req.socket?.remoteAddress || 'unknown',
} = {}) {
  const buckets = new Map();
  let operations = 0;

  function prune(now) {
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
    while (buckets.size >= maxEntries) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  const rateLimit = function rateLimit(req, res, next) {
    const fullPath = `${req.baseUrl || ''}${req.path || ''}`;
    if (req.method === 'OPTIONS' || !fullPath.startsWith('/api/')) return next();

    const now = Date.now();
    if (++operations % 256 === 0 || buckets.size >= maxEntries) prune(now);

    const key = String(keyGenerator(req) || 'unknown');
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
    }
    bucket.count += 1;
    buckets.delete(key);
    buckets.set(key, bucket);

    const remaining = Math.max(0, max - bucket.count);
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(remaining));
    res.setHeader('RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return res.status(429).json({ message });
    }
    return next();
  };

  rateLimit.getStoreSize = () => buckets.size;
  return rateLimit;
}
