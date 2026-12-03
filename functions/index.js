const admin = require('firebase-admin');
const axios = require('axios');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { randomUUID } = require('crypto');

admin.initializeApp();
const db = admin.database();
const CHAPA_SECRET = defineSecret('CHAPA_SECRET');
const CHAPA_API = 'https://api.chapa.co/v1';
const COMMISSION_RATE = 0.05;
const MAX_ITEMS = 30;

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function httpsUrl(value, label) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') throw new Error();
    return url.href;
  } catch {
    throw new HttpsError('failed-precondition', `${label} must be configured as an HTTPS URL.`);
  }
}

exports.createOrder = onCall({ secrets: [CHAPA_SECRET] }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Sign in required.');
  if (request.auth.token.email_verified !== true) {
    throw new HttpsError('permission-denied', 'Verify your email first.');
  }
  if (!request.auth.token.email) throw new HttpsError('failed-precondition', 'Account email is missing.');

  const items = request.data?.items;
  const address = cleanText(request.data?.address, 300);
  const phone = cleanText(request.data?.phone, 30);
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) {
    throw new HttpsError('invalid-argument', 'Cart must contain between 1 and 30 products.');
  }
  if (!address || !phone) throw new HttpsError('invalid-argument', 'Delivery address and phone are required.');

  const seen = new Set();
  for (const item of items) {
    if (!item || typeof item.productId !== 'string' || item.productId.length > 200 || seen.has(item.productId)) {
      throw new HttpsError('invalid-argument', 'Invalid or duplicate product in cart.');
    }
    seen.add(item.productId);
    const quantity = Number(item.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new HttpsError('invalid-argument', 'Product quantity must be between 1 and 99.');
    }
  }

  const snapshots = await Promise.all(items.map(item => db.ref(`products/${item.productId}`).get()));
  let subtotalCents = 0;
  let sellerId = null;
  const orderItems = [];
  for (let index = 0; index < items.length; index += 1) {
    const product = snapshots[index].val();
    if (!product || typeof product !== 'object') throw new HttpsError('not-found', 'A product in your cart no longer exists.');
    const price = Number(product.price);
    const quantity = Number(items[index].quantity);
    if (!Number.isFinite(price) || price <= 0 || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new HttpsError('failed-precondition', 'A product has invalid pricing or quantity.');
    }
    if (typeof product.userId !== 'string' || !product.userId) {
      throw new HttpsError('failed-precondition', 'A product has no valid seller.');
    }
    if (sellerId !== null && sellerId !== product.userId) {
      throw new HttpsError('invalid-argument', 'Checkout must contain products from one seller only.');
    }
    sellerId = product.userId;
    const unitPriceCents = Math.round(price * 100);
    if (unitPriceCents <= 0) throw new HttpsError('failed-precondition', 'A product has invalid pricing.');
    subtotalCents += unitPriceCents * quantity;
    orderItems.push({
      productId: items[index].productId,
      name: cleanText(product.name, 100) || 'Product',
      price: unitPriceCents / 100,
      quantity,
      sellerId,
      sellerName: cleanText(product.sellerName, 100) || 'Seller'
    });
  }

  if (!Number.isSafeInteger(subtotalCents) || subtotalCents <= 0) {
    throw new HttpsError('failed-precondition', 'Order total is invalid.');
  }

  const subtotal = subtotalCents / 100;
  const commission = Math.round(subtotalCents * COMMISSION_RATE) / 100;
  const txRef = `AMG-${randomUUID()}`;
  const orderRef = db.ref('orders').push();
  const order = {
    buyerId: request.auth.uid,
    buyerEmail: cleanText(request.auth.token.email, 254),
    sellerId,
    items: orderItems,
    subtotal,
    commission,
    total: subtotal,
    currency: 'ETB',
    status: 'pending_payment',
    txRef,
    address,
    phone,
    createdAt: Date.now()
  };

  try {
    await orderRef.set(order);
    const projectId = process.env.GCLOUD_PROJECT;
    const returnUrl = httpsUrl(process.env.APP_RETURN_URL || `https://${projectId}.web.app/`, 'APP_RETURN_URL');
    const callbackUrl = httpsUrl(process.env.CHAPA_WEBHOOK_URL, 'CHAPA_WEBHOOK_URL');
    const nameParts = cleanText(request.auth.token.name, 100).split(/\s+/).filter(Boolean);
    const response = await axios.post(`${CHAPA_API}/transaction/initialize`, {
      amount: subtotal.toFixed(2),
      currency: 'ETB',
      email: request.auth.token.email,
      first_name: nameParts[0] || 'Buyer',
      last_name: nameParts.slice(1).join(' ') || 'Customer',
      tx_ref: txRef,
      callback_url: callbackUrl,
      return_url: returnUrl,
      customization: { title: 'Aliyi Market Global', description: 'Order payment' }
    }, {
      headers: { Authorization: `Bearer ${CHAPA_SECRET.value()}` },
      timeout: 15000
    });

    const checkoutUrl = response.data?.data?.checkout_url;
    let parsedCheckout;
    try { parsedCheckout = new URL(checkoutUrl); } catch { parsedCheckout = null; }
    if (!parsedCheckout || parsedCheckout.protocol !== 'https:' || !parsedCheckout.hostname.endsWith('chapa.co')) {
      throw new Error('Invalid checkout URL from payment provider.');
    }
    return { checkoutUrl: parsedCheckout.href, txRef, orderId: orderRef.key };
  } catch (error) {
    console.error('Chapa initialization failed:', error.response?.data || error.message);
    await orderRef.update({ status: 'payment_failed', failedAt: Date.now() }).catch(() => {});
    if (error instanceof HttpsError) throw error;
    throw new HttpsError('unavailable', 'Payment initialization failed. Please try again later.');
  }
});

// Treat the webhook only as a notification. Confirm the transaction directly with
// Chapa before changing an order or writing its ledger entry.
exports.chapaWebhook = onRequest({ secrets: [CHAPA_SECRET] }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('Method not allowed');
  const txRef = cleanText(req.body?.tx_ref || req.body?.data?.tx_ref, 200);
  if (!txRef) return res.status(400).send('Missing transaction reference');

  try {
    const orderSnapshot = await db.ref('orders').orderByChild('txRef').equalTo(txRef).get();
    if (!orderSnapshot.exists()) return res.status(404).send('Order not found');
    const [orderId, order] = Object.entries(orderSnapshot.val())[0];

    const verification = await axios.get(`${CHAPA_API}/transaction/verify/${encodeURIComponent(txRef)}`, {
      headers: { Authorization: `Bearer ${CHAPA_SECRET.value()}` },
      timeout: 15000
    });
    const payment = verification.data?.data;
    if (!payment || String(payment.tx_ref) !== txRef || String(payment.status).toLowerCase() !== 'success') {
      return res.status(200).send('Payment not confirmed');
    }
    if (String(payment.currency).toUpperCase() !== order.currency ||
        !Number.isFinite(Number(payment.amount)) ||
        Math.round(Number(payment.amount) * 100) !== Math.round(Number(order.total) * 100)) {
      await db.ref(`orders/${orderId}`).transaction(current => {
        if (current && current.status === 'pending_payment') {
          current.status = 'amount_mismatch';
          current.checkedAt = Date.now();
        }
        return current;
      });
      return res.status(400).send('Payment details do not match order');
    }

    const paidAt = Date.now();
    const result = await db.ref(`orders/${orderId}`).transaction(current => {
      if (!current || current.txRef !== txRef) return;
      if (current.status === 'pending_payment') {
        current.status = 'paid';
        current.paidAt = paidAt;
        current.chapaReference = cleanText(payment.reference, 200);
      }
      return current;
    });
    if (!result.committed || !result.snapshot.exists()) return res.status(404).send('Order unavailable');

    // Deterministic key makes webhook retries idempotent; no duplicate sale ledger rows.
    if (result.snapshot.val().status === 'paid') {
      await db.ref(`transactions/${orderId}`).set({
        orderId,
        txRef,
        sellerId: order.sellerId,
        amount: Number(order.total),
        commission: Number(order.commission),
        sellerPayout: Number(order.subtotal) - Number(order.commission),
        type: 'sale',
        createdAt: result.snapshot.val().paidAt || paidAt
      });
    }
    return res.status(200).send('OK');
  } catch (error) {
    console.error('Chapa webhook processing failed:', error.response?.data || error.message);
    return res.status(500).send('Verification temporarily unavailable');
  }
});
