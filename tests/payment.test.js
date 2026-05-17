const request = require('supertest');
const app = require('../src/app');
const store = require('../src/store/idempotencyStore');

// Clean store between tests
afterEach(() => {
  store.store.clear();
});

afterAll(() => {
  store.destroy();
});

describe('POST /api/process-payment', () => {

  // ─── User Story 1: Happy Path ───────────────────────────────────────────
  describe('User Story 1 – First Transaction (Happy Path)', () => {
    it('processes a new payment and returns 201 with correct message', async () => {
      const res = await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', 'key-happy-001')
        .send({ amount: 100, currency: 'GHS' });

      expect(res.status).toBe(201);
      expect(res.body.message).toBe('Charged 100 GHS');
      expect(res.body.transactionId).toBeDefined();
      expect(res.body.status).toBe('success');
    }, 10000);

    it('returns 400 if Idempotency-Key header is missing', async () => {
      const res = await request(app)
        .post('/api/process-payment')
        .send({ amount: 100, currency: 'GHS' });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Idempotency-Key/);
    });

    it('returns 400 if amount is missing', async () => {
      const res = await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', 'key-validation-001')
        .send({ currency: 'GHS' });

      expect(res.status).toBe(400);
    });

    it('returns 400 if amount is negative', async () => {
      const res = await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', 'key-validation-002')
        .send({ amount: -50, currency: 'GHS' });

      expect(res.status).toBe(400);
    });
  });

  // ─── User Story 2: Duplicate Detection ────────────────────────────────
  describe('User Story 2 – Duplicate Attempt (Idempotency Logic)', () => {
    it('returns the same response on retry without reprocessing', async () => {
      const key = 'key-duplicate-001';
      const body = { amount: 250, currency: 'USD' };

      // First request
      const first = await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', key)
        .send(body);

      expect(first.status).toBe(201);

      // Duplicate request
      const second = await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', key)
        .send(body);

      expect(second.status).toBe(201);
      expect(second.body).toEqual(first.body); // Exact same response
      expect(second.headers['x-cache-hit']).toBe('true');
    }, 10000);

    it('does NOT add X-Cache-Hit on first request', async () => {
      const res = await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', 'key-cache-header-001')
        .send({ amount: 50, currency: 'EUR' });

      expect(res.headers['x-cache-hit']).toBeUndefined();
    }, 10000);
  });

  // ─── User Story 3: Conflict Detection ────────────────────────────────
  describe('User Story 3 – Different Request, Same Key (Fraud/Error Check)', () => {
    it('returns 422 when same key is reused with a different body', async () => {
      const key = 'key-conflict-001';

      // First request
      await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', key)
        .send({ amount: 100, currency: 'GHS' });

      // Second request with DIFFERENT amount
      const second = await request(app)
        .post('/api/process-payment')
        .set('Idempotency-Key', key)
        .send({ amount: 500, currency: 'GHS' });

      expect(second.status).toBe(422);
      expect(second.body.error).toMatch(/different request body/i);
    }, 10000);
  });

  // ─── Bonus: Race Condition (In-Flight Check) ──────────────────────────
  describe('Bonus – In-Flight / Race Condition', () => {
    it('concurrent duplicate requests both return the same result', async () => {
      const key = 'key-race-001';
      const body = { amount: 999, currency: 'RWF' };

      // Fire both requests simultaneously
      const [first, second] = await Promise.all([
        request(app)
          .post('/api/process-payment')
          .set('Idempotency-Key', key)
          .send(body),
        request(app)
          .post('/api/process-payment')
          .set('Idempotency-Key', key)
          .send(body),
      ]);

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);

      // Both must return the same transactionId (same response replayed)
      expect(first.body.transactionId).toBe(second.body.transactionId);

      // At least one of them must be a cache hit
      const cacheHits = [first, second].filter(
        (r) => r.headers['x-cache-hit'] === 'true'
      );
      expect(cacheHits.length).toBeGreaterThanOrEqual(1);
    }, 15000);
  });

});
