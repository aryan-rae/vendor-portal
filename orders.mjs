const gatewayUrl = process.env.SAP_GATEWAY_URL;
const token = process.env.SAP_GATEWAY_TOKEN;
const vendorId = process.env.VENDOR_SAP_ID?.trim();
const vendorName = process.env.VENDOR_NAME?.trim();
const periods = new Set([7, 30, 90]);
const statuses = new Set(['Paid', 'Processing', 'Pending', 'Partially paid', 'Unknown']);
const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const day = 86_400_000;

let gateway;
if (gatewayUrl) {
  gateway = new URL(gatewayUrl);
  if (gateway.protocol !== 'https:' || gateway.username || gateway.password || !token || !vendorId || !vendorName) {
    throw new Error('SAP mode requires an HTTPS gateway URL, token, vendor ID and vendor name.');
  }
}

function isoDate(timestamp) {
  return new Date(timestamp).toISOString().slice(0, 10);
}

function demoOrders(end) {
  const samples = [
    [0, 2480, 2390, 'Processing'],
    [2, 1860, 1800, 'Paid'],
    [4, 3120, 2960, 'Paid'],
    [7, 2240, 2160, 'Pending'],
    [11, 2780, 2610, 'Paid'],
    [36, 2150, 2140, 'Paid'],
    [63, 1920, 1860, 'Paid'],
    [82, 1220, 1190, 'Paid'],
  ];
  return samples.map(([age, sentKg, acceptedKg, status], i) => ({
    receiptId: `GR-${80320 - i}`,
    poNumber: `PO-${45008291 - i * 107}`,
    receivedDate: isoDate(Date.parse(end) - age * day),
    sentKg,
    acceptedKg,
    rejectedKg: sentKg - acceptedKg,
    invoices: [{ invoiceId: `INV-${80241 - i}`, quantityKg: acceptedKg, valuePaise: acceptedKg * 15000, status }],
  }));
}

function isLabel(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 120;
}

function isQuantity(value) {
  return Number.isFinite(value) && value >= 0;
}

function normalizeOrders(payload, from, to) {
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

export async function getOrders(days) {
  const to = dateFormat.format(new Date());
  const from = isoDate(Date.parse(to) - (days - 1) * day);
  if (!gateway) {
    return {
      source: 'demo', vendorId: 'VEN-20481', vendorName: 'Fresh Farms Co.', from, to,
      orders: demoOrders(to).filter(order => order.receivedDate >= from),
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
  const orders = normalizeOrders(await response.json(), from, to);
  return { source: 'sap', vendorId, vendorName, from, to, orders };
}
