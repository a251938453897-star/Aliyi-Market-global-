# Aliyi Market Global

A mobile-friendly marketplace PWA built with HTML, CSS, JavaScript modules, and Firebase Authentication/Realtime Database.

## Included

- Responsive marketplace with search, categories, and sorting
- Email/password registration, sign-in, email verification, and password reset
- Product publishing, editing, and deletion for verified users
- Local shopping cart
- Installable PWA manifest, icon, and service worker

## Firebase setup

The frontend uses the Firebase project configuration supplied for this app. Enable Email/Password in Firebase Authentication and configure Realtime Database rules before deployment. Rules must restrict product writes to authenticated, verified users and ensure sellers can only update/delete records they own. Never rely on client-side checks as authorization.

## Not enabled yet

Checkout, Chapa payments, seller payouts, bank-account verification, orders, and transaction balances are not implemented. Add secure, authenticated Cloud Functions and provider-side payment verification before enabling any real payments or withdrawals. Database-backed balances must never be trusted from the browser.

Serve this app over HTTPS (or localhost during development) for service-worker/PWA features.
