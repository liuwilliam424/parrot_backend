type TokenBucket = {
  capacity: number;
  tokens: number;
  refillIntervalMs: number;
  lastRefillAt: number;
};

function createTokenBucket(capacity: number, refillIntervalMs: number): TokenBucket {
  return {
    capacity,
    tokens: capacity,
    refillIntervalMs,
    lastRefillAt: Date.now(),
  };
}

function refill(bucket: TokenBucket): void {
  const now = Date.now();
  const elapsed = now - bucket.lastRefillAt;
  if (elapsed >= bucket.refillIntervalMs) {
    const steps = Math.floor(elapsed / bucket.refillIntervalMs);
    bucket.tokens = Math.min(bucket.capacity, bucket.tokens + steps);
    bucket.lastRefillAt = bucket.lastRefillAt + steps * bucket.refillIntervalMs;
  }
}

function tryRemoveToken(bucket: TokenBucket): boolean {
  refill(bucket);
  if (bucket.tokens > 0) {
    bucket.tokens -= 1;
    return true;
  }
  return false;
}

export function rateLimitersForSocket() {
  const messageBucket = createTokenBucket(1, 500); // 1 per 500ms
  const moodBucket = createTokenBucket(1, 300); // 1 per 300ms
  return {
    message: {
      tryRemoveToken: () => tryRemoveToken(messageBucket),
    },
    mood: {
      tryRemoveToken: () => tryRemoveToken(moodBucket),
    },
  } as const;
}


