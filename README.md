# IgirePay — Idempotency Gateway

> A production-grade **Pay-Once Protocol** built for IgirePay Technologies Ltd.
> This service guarantees that no matter how many times a client retries a
> payment request due to network timeouts, **the customer is charged exactly once**.

---

## Table of Contents

1. [Architecture Diagram — Sequence Diagram](#1-architecture-diagram--sequence-diagram)
2. [Architecture Diagram — Middleware Flowchart](#2-architecture-diagram--middleware-flowchart)
3. [Setup Instructions](#3-setup-instructions)
4. [API Documentation](#4-api-documentation)
5. [Design Decisions](#5-design-decisions)
6. [Developer's Choice — Key Expiry TTL](#6-developers-choice--key-expiry-ttl)
7. [Project Structure](#7-project-structure)

---

## 1. Architecture Diagram — Sequence Diagram

The diagram below shows how requests flow through the system across all
four scenarios: first request, duplicate retry, fraud attempt, and
concurrent race condition.

![Sequence Diagram](docs/sequence_diagram.png)

**How to read this diagram:**

- Green arrows — successful new payments processed
- Blue dashed arrows — cached/replayed responses (no charge)
- Red dashed arrows — blocked/rejected requests (error returned)
- Amber dashed arrows — concurrent request waiting for in-flight result

---

## 2. Architecture Diagram — Middleware Flowchart

The flowchart below shows the exact decision tree the idempotency
middleware follows on every incoming request.

![Flowchart](docs/flowchart.png)

| Decision | YES path | NO path |
|---|---|---|
| Idempotency-Key present? | Continue | 400 Bad Request |
| Key found in store? | Check status | Lock key then Process |
| Status = PROCESSING? | Check body hash then Wait | Check body hash for DONE |
| Body hash matches (DONE)? | Replay cached response | 422 Conflict |
| Body hash matches (PROCESSING)? | Wait for result | 422 Conflict |

---

## 3. Setup Instructions

### Prerequisites

- Node.js **v20 LTS** or higher
- npm v9 or higher

### Installation

```bash
# 1. Clone the repository
git clone https://github.com/<your-username>/igire-pay-idempotency-gateway.git
cd igire-pay-idempotency-gateway

# 2. Install dependencies
npm install

# 3. Start the server
npm start
```

The server starts on **http://localhost:3000**

### Run Tests

```bash
npm test
```
---

## 4. API Documentation

### Base URL
---

### POST /api/process-payment

Processes a payment. Safe to retry — idempotent by design.

#### Request Headers

| Header | Required | Description |
|---|---|---|
| `Idempotency-Key` | Yes | Unique string identifying this payment attempt |
| `Content-Type` | Yes | Must be `application/json` |

#### Request Body

```json
{
  "amount": 100,
  "currency": "GHS"
}
```

| Field | Type | Required | Description |
|---|---|---|---|
| `amount` | number | Yes | Positive number — amount to charge |
| `currency` | string | Yes | ISO currency code (GHS, USD, RWF, EUR) |

#### Responses

**201 Created — First successful payment**

```json
{
  "transactionId": "e3d4f7a2-1234-5678-abcd-ef0123456789",
  "status": "success",
  "message": "Charged 100 GHS",
  "processedAt": "2025-07-15T10:30:00.000Z"
}
```

**201 OK — Duplicate request (replayed, not reprocessed)**

Same body as above plus response header:
**400 Bad Request — Missing Idempotency-Key**

```json
{
  "error": "Missing required header: Idempotency-Key"
}
```

**422 Unprocessable Entity — Same key, different body**

```json
{
  "error": "Idempotency key already used for a different request body."
}
```

---

### GET /health

Health check endpoint.

```json
{
  "status": "ok",
  "service": "IgirePay Idempotency Gateway"
}
```

---

### Example cURL Requests

**First payment:**
```bash
curl -X POST http://localhost:3000/api/process-payment \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-12345" \
  -d '{"amount": 100, "currency": "GHS"}'
```

**Safe retry — same key, same body:**
```bash
curl -v -X POST http://localhost:3000/api/process-payment \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-12345" \
  -d '{"amount": 100, "currency": "GHS"}'
```

**Fraud attempt — same key, different amount:**
```bash
curl -X POST http://localhost:3000/api/process-payment \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-12345" \
  -d '{"amount": 500, "currency": "GHS"}'
```

**Missing key:**
```bash
curl -X POST http://localhost:3000/api/process-payment \
  -H "Content-Type: application/json" \
  -d '{"amount": 100, "currency": "GHS"}'
```

---

## 5. Design Decisions

### Decision 1 — In-Memory Map as Store

A native JavaScript Map was chosen as the backing store. This keeps the
service completely dependency-free for evaluation while remaining trivially
swappable for Redis in production. Because the store is abstracted behind
a clean class interface (get, lock, resolve, wait), only the store
implementation needs to change — zero changes to middleware or routes.

### Decision 2 — SHA-256 Body Hashing

Request bodies are hashed with SHA-256 before being stored. Raw payment
data is never stored in plaintext, and body comparison is always O(1)
regardless of payload size.

### Decision 3 — Response Interception Pattern

res.json() is monkey-patched inside the middleware to transparently
intercept and cache the response after the route handler finishes. Route
handlers require zero modification to become idempotent. The idempotency
layer is completely decoupled from business logic.

### Decision 4 — Waiter Queue for Race Conditions

When two identical requests arrive simultaneously, the second request
registers a callback on a waiters array inside the store record. When the
first request finishes, it drains the queue and all waiters receive the
identical result — preventing double charges from concurrent retries.

### Decision 5 — Clean Separation of Concerns

- routes/ — URL definitions only
- controllers/ — business logic
- middleware/ — idempotency enforcement
- store/ — state management

---

## 6. Developer's Choice — Key Expiry TTL

### What Was Added

Every idempotency key is assigned a **24-hour Time-To-Live (TTL)**.
After 24 hours the key is automatically expired and removed from the store.
A background sweep runs every 10 minutes to evict stale keys without
blocking the event loop.

### Why This Matters in Fintech

**Memory Exhaustion** — An in-memory store without eviction will exhaust
available RAM over time. Even in a Redis-backed production system,
unbounded key accumulation creates operational risk.

**Regulatory Compliance** — PCI DSS and many central bank frameworks
require that payment retry windows be time-bounded. A payment retry
arriving 30 days later is not a retry — it is a new transaction and must
be treated as one.

**Correct Retry Semantics** — Idempotency keys protect short-lived retry
windows (seconds to minutes). TTL enforces this contract and prevents keys
from being held open indefinitely by bugs in client systems.

### Configuration

```javascript
// Default: 24 hours
const store = new IdempotencyStore(24 * 60 * 60 * 1000);

// Shorter window for testing: 5 minutes
const store = new IdempotencyStore(5 * 60 * 1000);
```

---

## 7. Project Structure

igire-pay-idempotency-gateway/
├── docs/
│   ├── sequence_diagram.png     Architecture sequence diagram
│   └── flowchart.png            Middleware decision flowchart
├── src/
│   ├── app.js                   Express app setup
│   ├── server.js                Entry point
│   ├── routes/
│   │   └── payment.js           Route definitions
│   ├── controllers/
│   │   └── paymentController.js Payment logic
│   ├── middleware/
│   │   └── idempotency.js       Idempotency enforcement
│   └── store/
│       └── idempotencyStore.js  In-memory store with TTL
├── tests/
│   └── payment.test.js          Full test suite (8 tests)
├── .gitignore
├── jest.config.json
├── package.json
└── README.md
