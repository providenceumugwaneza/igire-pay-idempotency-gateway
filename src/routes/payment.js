const express = require('express');
const router = express.Router();
const idempotencyMiddleware = require('../middleware/idempotency');
const { processPayment } = require('../controllers/paymentController');

// Apply idempotency middleware only to this route
router.post('/process-payment', idempotencyMiddleware, processPayment);

module.exports = router;
