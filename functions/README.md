# Firebase Cloud Functions

The Functions package validates product prices from Realtime Database and initializes Chapa checkout from server-computed totals. The Chapa webhook is treated only as a notification: it verifies each transaction directly with Chapa before marking an order paid. Ledger entries use the order ID as a deterministic key so webhook retries do not duplicate them.

## Configure and deploy

1. Enable Firebase Authentication (Email/Password) and configure restrictive Realtime Database rules. Clients must not be able to write orders, transactions, seller payout records, or payment status.
2. Set the Chapa secret with `firebase functions:secrets:set CHAPA_SECRET`.
3. Deploy the HTTPS webhook and use its deployed URL for `CHAPA_WEBHOOK_URL`. Set `APP_RETURN_URL` to the HTTPS URL of the hosted app. These environment variables must be available to the Functions runtime.
4. Install and deploy: `cd functions && npm install`, then from the repository root run `firebase deploy --only functions`.

## Deliberately not implemented

Automatic seller subaccounts, bank-account storage/verification, withdrawals, and payout transfers are not enabled. The supplied draft would trust webhook fields without querying Chapa, could create duplicate ledger entries on retries, and allowed concurrent withdrawal requests to spend the same balance. Implement payout flows only after reviewing Chapa's current API and adding idempotency, atomic balance reservations, strict authorization, and secure handling of banking data. Never store Chapa secret keys in source control or expose payment secrets in browser code.
