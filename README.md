# Licious Vendor Portal prototype

A vendor workspace for reviewing received purchase orders, invoices and payment status. All records are fictional. SAP is pending integration.

## Start the portal

Use Node.js 24. Copy `.env.example` to `.env` and set `VENDOR_EMAIL` and `VENDOR_PASSWORD`. Choose a password of at least 16 characters. Then run:

```sh
node --env-file=.env server.mjs
```

Open [the local portal](http://localhost:4173/) and sign in with the configured vendor account. The server binds to the loopback interface. Keep `.env` private.

The prototype supports one configured demo account. The server checks credentials, limits repeated attempts and keeps sessions in memory. Sessions expire after eight hours, on sign-out, or when the server restarts. Production use needs vendor identity provisioning, per-vendor data access, and HTTPS.

## Explore the workspace

- See sent, accepted and rejected quantities, invoice values and payment status.
- Search received POs, open order details and download a sample CSV.
- Explore the 7, 30 and 90 day controls, which currently illustrate the reporting UI.
