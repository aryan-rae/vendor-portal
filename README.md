# Licious Vendor Portal prototype

A vendor workspace for reviewing received purchase orders, invoices and payment status. The dashboard reads from the configured SAP portal reporting endpoint. It uses fictional records when the endpoint is unconfigured.

## Start the portal

Use Node.js 24. Copy `.env.example` to `.env` and set `VENDOR_EMAIL` and `VENDOR_PASSWORD`. Then run:

```sh
node server.mjs
```

Open [the local portal](http://localhost:4173/) and sign in with the configured vendor account. The server loads the repo’s local `.env` at startup. Any browser profile on the same Mac can use the configured account and receives its own session. The server binds to the loopback interface. Keep `.env` private.

In demo mode, the primary account can switch between the sample vendors in the sidebar. Setting the optional demo vendor passwords enables separate sign-ins that can access only their own records. In SAP mode, the configured account is scoped to its SAP vendor ID. The server checks credentials, limits repeated attempts and stores sessions in a local SQLite database. Sessions survive browser and server restarts. They expire after eight hours by default, or after 30 days when **Keep me signed in** is selected on the local demo sign-in page. Sign-out and changes to account credentials or vendor access end the session. Production use needs vendor identity provisioning, per-vendor data access, and HTTPS.

## Explore the workspace

- **Overview** shows receipt quantities, the settlement summary and the latest five receipts.
- **Purchase orders** lists received POs with a search, payment status filter and receipt details.
- **Invoices** lists unique invoices with their associated POs, quantities and values.
- **Payments** shows invoice values grouped by settlement status and a filterable list of invoices.
- **Documents** contains vendor files, POD submissions, and separate purchase order, invoice and payment CSV exports.
- The vendor and 7, 30 or 90 day period apply across all five views.

| Optional demo login | Local password setting |
| --- | --- |
| `protac@example.com` | `DEMO_PROTAC_PASSWORD` |
| `pragathi@example.com` | `DEMO_PRAGATHI_PASSWORD` |
| `vendor4@example.com` | `DEMO_VENDOR_4_PASSWORD` |

Set `DEMO_VENDOR_4_NAME` to choose the label shown for the fourth vendor.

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

## Raise and fulfil a demo purchase order

1. Sign in with the primary Licious team account. Choose the vendor in the sidebar, then open **Purchase orders → PO workflow**. Add the delivery location, items, quantities and rates.
2. Open another browser profile with the vendor's demo login. Acknowledge the PO and choose a delivery date and slot. The weekday comes from the chosen date. Slots use India Standard Time.
3. On the team account, refresh the workflow and record the inward reference, date and quantity per item. Publish QC by entering the rejected quantity and reason per affected item. The vendor can review accepted and rejected quantities and reasons on the PO.
4. The portal calculates the payable amount from accepted quantity × PO rate, rounded per line to the nearest paise. After paying outside the portal, enter the payment date and reference. Orders with no payable amount can be closed without payment.
5. The vendor opens **Payments → PO settlements** and acknowledges a recorded payment. The team can see the acknowledgement timestamp. Acknowledgement does not change the recorded amount.
6. After settlement, the vendor opens **Documents → Proof of delivery** and uploads the POD. The team downloads and approves it or returns it with a reason. The vendor can resubmit returned proof and both sides retain access to prior submissions. The portal can also print a delivery summary with the appointment, inward, QC and settlement details.

The Fresh Farms demo login is `freshfarms@example.com` and its local password setting is `DEMO_FRESH_FARMS_PASSWORD`. Additional vendor logins are listed above. The workflow is local and stores its records in SQLite. The portal's read connection to SAP does not provide write operations for PO creation, inward, QC or settlements. The printable delivery summary is a prototype record. The submitted POD is stored separately.

## Vendor document library

Open **Documents → Vendor documents** and select the vendor. Either account can upload and download files within its vendor scope. The library supports GST registration with an optional GSTIN, PAN, FSSAI licence, registration documents, bank proof, agreements, insurance, quality certificates, permits, commercial documents and other documents. These are filing categories. Requirements depend on the vendor and onboarding policy.

Uploads accept PDF, JPG and PNG files up to 5 MB. Use sample files in this preview. Uploaded files and their metadata are stored in the local SQLite database. Connecting to the production document system is pending.
