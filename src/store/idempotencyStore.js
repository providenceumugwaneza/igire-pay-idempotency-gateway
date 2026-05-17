/**
 * IdempotencyStore
 * ----------------
 * In-memory key-value store that holds:
 *  - The hashed request body
 *  - The saved response (status + body)
 *  - A "lock" state to handle in-flight (concurrent) requests
 *  - TTL (time-to-live) for automatic key expiry
 *
 * Each record looks like:
 * {
 *   bodyHash: string,
 *   status: 'processing' | 'done',
 *   response: { statusCode, body } | null,
 *   createdAt: number,
 *   expiresAt: number,
 *   waiters: Function[]   // callbacks waiting on an in-flight result
 * }
 */

const crypto = require('crypto');

// Default TTL: 24 hours (in ms)
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

class IdempotencyStore {
  constructor(ttlMs = DEFAULT_TTL_MS) {
    this.store = new Map();
    this.ttlMs = ttlMs;

    // Periodically sweep expired keys every 10 minutes
    this._sweepInterval = setInterval(() => this._sweep(), 10 * 60 * 1000);
  }

  /**
   * Hash a request body object for comparison.
   */
  hashBody(body) {
    return crypto
      .createHash('sha256')
      .update(JSON.stringify(body))
      .digest('hex');
  }

  /**
   * Retrieve an existing record by idempotency key.
   * Returns null if not found or expired.
   */
  get(key) {
    const record = this.store.get(key);
    if (!record) return null;

    // Lazy expiry
    if (Date.now() > record.expiresAt) {
      this.store.delete(key);
      return null;
    }

    return record;
  }

  /**
   * Create a new record in "processing" state (acts as a lock).
   */
  lock(key, bodyHash) {
    const now = Date.now();
    const record = {
      bodyHash,
      status: 'processing',
      response: null,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      waiters: [],
    };
    this.store.set(key, record);
    return record;
  }

  /**
   * Resolve a locked record with the final response.
   * Notifies all waiters (concurrent duplicate requests).
   */
  resolve(key, statusCode, body) {
    const record = this.store.get(key);
    if (!record) return;

    record.status = 'done';
    record.response = { statusCode, body };

    // Wake up all waiting requests
    const waiters = record.waiters.splice(0);
    waiters.forEach((resolve) => resolve(record.response));
  }

  /**
   * Register a waiter on an in-flight key.
   * Returns a Promise that resolves when the original request finishes.
   */
  wait(key) {
    const record = this.store.get(key);
    if (!record) return Promise.reject(new Error('Key not found'));

    return new Promise((resolve) => {
      record.waiters.push(resolve);
    });
  }

  /**
   * Remove expired keys from the store.
   */
  _sweep() {
    const now = Date.now();
    for (const [key, record] of this.store.entries()) {
      if (now > record.expiresAt) {
        this.store.delete(key);
      }
    }
  }

  /**
   * Stop the background sweep (useful in tests).
   */
  destroy() {
    clearInterval(this._sweepInterval);
  }
}

// Export a singleton instance
module.exports = new IdempotencyStore();
