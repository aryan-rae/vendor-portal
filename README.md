# Licious Vendor Portal prototype

A vendor workspace for reviewing received purchase orders, invoices and payment status. The dashboard reads from the configured SAP portal reporting endpoint. It uses fictional records when the endpoint is unconfigured.

## Start the portal

Use Node.js 24. Copy `.env.example` to `.env` and set `VENDOR_EMAIL` and `VENDOR_PASSWORD`. Then run:

```sh
node server.mjs
```

Open [the local portal](http://localhost:4173/) and sign in with the configured vendor account. The server loads the repo’s local `.env` at startup. Any browser profile on the same Mac can use the configured account and receives its own session. The server binds to the loopback interface. Keep `.env` private.

The prototype supports one configured demo account. The server checks credentials, limits repeated attempts and keeps sessions in memory. Sessions expire after eight hours, on sign-out, or when the server restarts. Production use needs vendor identity provisioning, per-vendor data access, and HTTPS.

## Explore the workspace

- See sent, accepted and rejected quantities, invoice values and payment status.
- Search received POs, open order details and download a sample CSV.
- Filter receipts, totals and CSV exports to the last 7, 30 or 90 days.

## Connect the SAP portal

Set `SAP_GATEWAY_URL` to the HTTPS reporting endpoint exposed by the SAP portal, or by its approved API adapter if the portal has no suitable endpoint. Set `SAP_GATEWAY_TOKEN` to the server's bearer credential. Map the configured vendor account to `VENDOR_SAP_ID` and set `VENDOR_NAME` to its display name. The browser calls the vendor portal server and the server calls the SAP portal endpoint.

The server sends `GET` with `vendorId`, `from` and `to` as query parameters. The dates are inclusive calendar dates in Asia/Kolkata and filter on receipt date. The endpoint must return the complete result for that vendor and period in this shape:

```json
{
  "vendorId": "DEMO-VENDOR",
  "orders": [
    {
      "vendorId": "DEMO-VENDOR",
      "receiptId": "DEMO-GR-001",
      "poNumber": "DEMO-PO-001",
      "receivedDate": "2026-12-14",
      "sentKg": 100,
      "acceptedKg": 95,
      "rejectedKg": 5,
      "invoices": [
        {
          "invoiceId": "DEMO-INV-001",
          "quantityKg": 95,
          "valuePaise": 1425000,
          "status": "Paid"
        }
      ]
    }
  ]
}
```

- Return one row per receipt, with a unique receipt ID. For each invoice, return only the quantity and INR amount attributable to that receipt. If an invoice covers several receipts, split the allocation at the source so the totals do not double count it.
- Use an empty invoice array before invoicing. Supported payment statuses are `Paid`, `Processing`, `Pending`, `Partially paid` and `Unknown`. The payment summary groups invoice face value by status. It does not calculate outstanding balances.
- Enforce vendor scoping in the SAP endpoint. The local server also checks that the response and each receipt match the signed-in account's vendor mapping.
- A configured endpoint failure appears as a report error. Sample data is available only when the SAP endpoint setting is absent.

To enable the live connection, confirm the portal's endpoint, service auth mechanism and SAP field mappings. Bearer auth and the receipt allocation schema above are the current integration contract. Live operation has not been validated against an SAP environment.
