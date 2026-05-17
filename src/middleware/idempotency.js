/**
 * idempotencyMiddleware
 * ---------------------
 * Intercepts every incoming request and enforces the Pay-Once protocol.
 *
 * Flow:
 *  1. Extract Idempotency-Key from header — reject if missing.
 *  2. Look up key in store.
 *     a. NOT FOUND  → lock the key, let request proceed.
 *     b. FOUND + DONE + same body  → replay cached response.
 *     c. FOUND + DONE + diff body  → 422 conflict.
 *     d. FOUND + PROCESSING (same body) → wait for original, then replay.
 *  3. After the route handler runs, intercept the response and save it.
 */

const store = require('../store/idempotencyStore');

const WAIT_TIMEOUT_MS = 30_000; // 30s max wait for an in-flight request

function idempotencyMiddleware(req, res, next) {
  const idempotencyKey = req.headers['idempotency-key'];

  // --- Guard: key must be present ---
  if (!idempotencyKey) {
    return res.status(400).json({
      error: 'Missing required header: Idempotency-Key',
    });
  }

  const incomingBodyHash = store.hashBody(req.body);
  const existing = store.get(idempotencyKey);

  // ----------------------------------------------------------------
  // CASE 1: Key never seen before — lock it and let the request flow
  // ----------------------------------------------------------------
  if (!existing) {
    store.lock(idempotencyKey, incomingBodyHash);

    // Intercept the response so we can cache it after the handler runs
    _interceptResponse(req, res, idempotencyKey);
    return next();
  }

  // ----------------------------------------------------------------
  // CASE 2: Key exists and is already DONE
  // ----------------------------------------------------------------
  if (existing.status === 'done') {
    // Same body → replay
    if (existing.bodyHash === incomingBodyHash) {
      return _replayResponse(res, existing.response);
    }

    // Different body → reject
    return res.status(422).json({
      error: 'Idempotency key already used for a different request body.',
    });
  }

  // ----------------------------------------------------------------
  // CASE 3: Key is still PROCESSING (race condition / concurrent retry)
  // ----------------------------------------------------------------
  if (existing.status === 'processing') {
    // Different body on an in-flight request → reject immediately
    if (existing.bodyHash !== incomingBodyHash) {
      return res.status(422).json({
        error: 'Idempotency key already used for a different request body.',
      });
    }

    // Same body → wait for the original to finish, then replay its result
    const timeout = new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error('Timeout waiting for in-flight request')),
        WAIT_TIMEOUT_MS
      )
    );

    Promise.race([store.wait(idempotencyKey), timeout])
      .then((savedResponse) => {
        _replayResponse(res, savedResponse);
      })
      .catch((err) => {
        res.status(503).json({
          error: 'Could not complete request. Please retry.',
          detail: err.message,
        });
      });

    return; // Do NOT call next() — we are waiting
  }
}

/**
 * Monkey-patch res.json() so we can intercept the response and persist it
 * in the store after the route handler has finished.
 */
function _interceptResponse(req, res, idempotencyKey) {
  const originalJson = res.json.bind(res);

  res.json = function (body) {
    // Persist to store
    store.resolve(idempotencyKey, res.statusCode, body);

    // Continue with the normal response
    return originalJson(body);
  };
}

/**
 * Send a cached (replayed) response with the X-Cache-Hit header.
 */
function _replayResponse(res, savedResponse) {
  res.set('X-Cache-Hit', 'true');
  return res.status(savedResponse.statusCode).json(savedResponse.body);
}

module.exports = idempotencyMiddleware;
