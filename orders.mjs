const gatewayUrl = process.env.SAP_GATEWAY_URL;
const token = process.env.SAP_GATEWAY_TOKEN;
export const sapVendor = {
  vendorId: process.env.VENDOR_SAP_ID?.trim(),
  vendorName: process.env.VENDOR_NAME?.trim(),
};

export const demoVendors = [
  { vendorId: 'VEN-20481', vendorName: 'Fresh Farms Co.', email: 'freshfarms@example.com', passwordSetting: 'DEMO_FRESH_FARMS_PASSWORD' },
  { vendorId: 'VEN-20482', vendorName: 'Dummy Vendor-Protac', email: 'protac@example.com', passwordSetting: 'DEMO_PROTAC_PASSWORD' },
  { vendorId: 'VEN-20483', vendorName: 'Dummy Vendor-Pragathi', email: 'pragathi@example.com', passwordSetting: 'DEMO_PRAGATHI_PASSWORD' },
  { vendorId: 'VEN-20484', vendorName: process.env.DEMO_VENDOR_4_NAME?.trim() || 'Demo Vendor 4', email: 'vendor4@example.com', passwordSetting: 'DEMO_VENDOR_4_PASSWORD' },
];
const periods = new Set([7, 30, 90]);
const statuses = new Set(['Paid', 'Processing', 'Pending', 'Partially paid', 'Unknown']);
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const day = 86_400_000;

export const sapMode = Boolean(gatewayUrl);
let gateway;
if (sapMode) {
  gateway = new URL(gatewayUrl);
  if (gateway.protocol !== 'https:' || gateway.username || gateway.password || !token || !sapVendor.vendorId || !sapVendor.vendorName) {
    throw new Error('SAP mode requires an HTTPS gateway URL, token, vendor ID and vendor name.');
  }
}

function isoDate(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

const demoOrdersByVendor = {
  'VEN-20481': { start: 80320, po: 45008291, rate: 15000, samples: [
    [0, 2480, 2390, 'Processing'],
    [2, 1860, 1800, 'Paid'],
    [4, 3120, 2960, 'Paid'],
    [7, 2240, 2160, 'Pending'],
    [11, 2780, 2610, 'Paid'],
    [36, 2150, 2140, 'Paid'],
    [63, 1920, 1860, 'Paid'],
    [82, 1220, 1190, 'Paid'],
  ] },
  'VEN-20482': { start: 81520, po: 45018311, rate: 18200, samples: [
    [1, 640, 632, 'Paid'],
    [5, 1260, 1200, 'Processing'],
    [10, 920, 870, 'Pending'],
    [21, 780, 780, null],
    [39, 1140, 1120, 'Paid'],
  ] },
  'VEN-20483': { start: 82640, po: 45029635, rate: 13800, samples: [
    [0, 1550, 1525, 'Pending'],
    [3, 1320, 1260, 'Partially paid'],
    [9, 2100, 2020, 'Paid'],
    [18, 1460, 1460, 'Processing'],
    [23, 1670, 1600, 'Paid'],
    [48, 1350, 1290, 'Paid'],
    [77, 2210, 2110, 'Paid'],
  ] },
  'VEN-20484': { start: 83210, po: 45036782, rate: 21400, samples: [
    [1, 740, 712, 'Processing'],
    [4, 980, 962, 'Paid'],
    [6, 1210, 1120, 'Pending'],
    [15, 860, 838, 'Paid'],
    [26, 1325, 1285, 'Partially paid'],
    [58, 1080, 1068, 'Paid'],
  ] },
};

function demoOrders(vendorId, end) {
  const { start, po, rate, samples } = demoOrdersByVendor[vendorId];
  return samples.map(([age, sentKg, acceptedKg, status], i) => ({
    receiptId: `GR-${start - i}`,
    poNumber: `PO-${po - i * 107}`,
    receivedDate: isoDate(Date.parse(end) - age * day),
    sentKg,
    acceptedKg,
    rejectedKg: sentKg - acceptedKg,
    invoices: status ? [{
      invoiceId: `INV-${start - 79 - i}`, quantityKg: acceptedKg, valuePaise: acceptedKg * rate, status,
    }] : [],
  }));
}

function isLabel(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 120;
}

function isQuantity(value) {
  return Number.isFinite(value) && value >= 0;
}

function normalizeOrders(payload, vendorId, from, to) {
  if (payload?.vendorId !== vendorId || !Array.isArray(payload.orders)) {
    throw new Error('Invalid SAP gateway response or vendor scope.');
  }

  const receiptIds = new Set();
  return payload.orders.map(order => {
    if (order?.vendorId !== vendorId || !isLabel(order.receiptId) || receiptIds.has(order.receiptId)
        || !isLabel(order.poNumber) || !/^\d{4}-\d{2}-\d{2}$/.test(order.receivedDate)
        || !Number.isFinite(Date.parse(order.receivedDate)) || isoDate(Date.parse(order.receivedDate)) !== order.receivedDate
        || order.receivedDate < from || order.receivedDate > to
        || ![order.sentKg, order.acceptedKg, order.rejectedKg].every(isQuantity)
        || !Array.isArray(order.invoices)) {
      throw new Error('Invalid purchase order receipt in SAP gateway response.');
    }
    receiptIds.add(order.receiptId);
    const invoiceIds = new Set();
    const invoices = order.invoices.map(invoice => {
      if (!isLabel(invoice?.invoiceId) || invoiceIds.has(invoice.invoiceId) || !isQuantity(invoice.quantityKg)
          || !Number.isSafeInteger(invoice.valuePaise) || invoice.valuePaise < 0 || !statuses.has(invoice.status)) {
        throw new Error('Invalid invoice allocation in SAP gateway response.');
      }
      invoiceIds.add(invoice.invoiceId);
      const { invoiceId, quantityKg, valuePaise, status } = invoice;
      return { invoiceId, quantityKg, valuePaise, status };
    });
    const { receiptId, poNumber, receivedDate, sentKg, acceptedKg, rejectedKg } = order;
    return { receiptId, poNumber, receivedDate, sentKg, acceptedKg, rejectedKg, invoices };
  });
}

export function isReportingPeriod(days) {
  return periods.has(days);
}

export async function getOrders(days, { vendorId, vendorName }) {
  const to = dateFormat.format(new Date());
  const from = isoDate(Date.parse(to) - (days - 1) * day);
  if (!gateway) {
    return {
      source: 'demo', vendorId, vendorName, from, to,
      orders: demoOrders(vendorId, to).filter(order => order.receivedDate >= from),
    };
  }

  const url = new URL(gateway);
  url.searchParams.set('vendorId', vendorId);
  url.searchParams.set('from', from);
  url.searchParams.set('to', to);
  const response = await fetch(url, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error(`SAP gateway returned HTTP ${response.status}.`);
  const orders = normalizeOrders(await response.json(), vendorId, from, to);
  return { source: 'sap', vendorId, vendorName, from, to, orders };
}
