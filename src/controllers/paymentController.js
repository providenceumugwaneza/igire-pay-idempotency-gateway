/**
 * Payment Controller
 * ------------------
 * Simulates a real payment processor.
 *
 * In production this would call a payment gateway (Stripe, Paystack, etc.).
 * Here we simulate a 2-second processing delay and return a success response.
 */

const { v4: uuidv4 } = require('uuid');

/**
 * Simulate processing delay
 */
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * POST /process-payment
 *
 * Body: { amount: number, currency: string }
 */
async function processPayment(req, res) {
  const { amount, currency } = req.body;

  // --- Input validation ---
  if (amount === undefined || !currency) {
    return res.status(400).json({
      error: 'Request body must include "amount" and "currency".',
    });
  }

  if (typeof amount !== 'number' || amount <= 0) {
    return res.status(400).json({
      error: '"amount" must be a positive number.',
    });
  }

  if (typeof currency !== 'string' || currency.trim().length === 0) {
    return res.status(400).json({
      error: '"currency" must be a non-empty string.',
    });
  }

  // --- Simulate payment processing (2-second delay) ---
  await delay(2000);

  // --- Return success ---
  return res.status(201).json({
    transactionId: uuidv4(),
    status: 'success',
    message: `Charged ${amount} ${currency.toUpperCase()}`,
    processedAt: new Date().toISOString(),
  });
}

module.exports = { processPayment };
