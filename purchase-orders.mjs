import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const db = new DatabaseSync(fileURLToPath(new URL('./.portal-data/purchase-orders.sqlite', import.meta.url)));
db.exec(`
  PRAGMA busy_timeout = 3000;
  CREATE TABLE IF NOT EXISTS purchase_orders (
    id INTEGER PRIMARY KEY,
    vendor_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    request_id TEXT NOT NULL,
    status TEXT NOT NULL,
    details TEXT NOT NULL,
    UNIQUE (created_by, request_id)
  );
  CREATE INDEX IF NOT EXISTS purchase_orders_vendor ON purchase_orders (vendor_id, id DESC);
`);

const list = db.prepare('SELECT * FROM purchase_orders WHERE vendor_id = ? ORDER BY id DESC');
const find = db.prepare('SELECT * FROM purchase_orders WHERE id = ? AND vendor_id = ?');
const existing = db.prepare('SELECT * FROM purchase_orders WHERE created_by = ? AND request_id = ?');
const insert = db.prepare(`
  INSERT INTO purchase_orders (vendor_id, created_by, request_id, status, details)
  VALUES (?, ?, ?, 'raised', ?)
  ON CONFLICT(created_by, request_id) DO NOTHING
  RETURNING *
`);
const update = db.prepare(`
  UPDATE purchase_orders SET status = ?, details = ?
  WHERE id = ? AND vendor_id = ? AND status = ? AND details = ?
  RETURNING *
`);

const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const weekday = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long' });
export const deliverySlots = ['06:00–09:00', '09:00–12:00', '12:00–15:00', '15:00–18:00'];

export class WorkflowError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function text(value, length, optional = false) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((!clean && !optional) || clean.length > length) {
    throw new WorkflowError('Check that all required fields are complete and within their length limits.');
  }
  return clean;
}

function grams(value, minimum = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum || value > 1_000_000
      || Math.abs(value * 1000 - Math.round(value * 1000)) > 0.00001) {
    throw new WorkflowError('Enter valid quantities in kg with up to 3 decimal places.');
  }
  return Math.round(value * 1000);
}

function ratePaise(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 100_000
      || Math.abs(value * 100 - Math.round(value * 100)) > 0.00001) {
    throw new WorkflowError('Enter a positive INR price per kg with up to two decimal places.');
  }
  return Math.round(value * 100);
}

function payablePaise(acceptedGrams, rate) {
  return Number((BigInt(acceptedGrams) * BigInt(rate) + 500n) / 1000n);
}

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new WorkflowError('Choose a valid date.');
  }
  return value;
}

function toOrder(row) {
  return { id: row.id, poNumber: `VP-PO-${String(row.id).padStart(5, '0')}`, vendorId: row.vendor_id,
    status: row.status, ...JSON.parse(row.details) };
}

export function getPurchaseOrder(vendorId, id) {
  const row = find.get(id, vendorId);
  return row ? toOrder(row) : undefined;
}

export function listPurchaseOrders(vendorId) {
  return list.all(vendorId).map(toOrder);
}

const actionsByStatus = {
  acknowledge: { role: 'vendor', from: 'raised', to: 'acknowledged' },
  schedule: { role: 'vendor', from: 'acknowledged', to: 'scheduled' },
  receive: { role: 'team', from: 'scheduled', to: 'received' },
  qc: { role: 'team', from: 'received', to: 'qc_published' },
  settle: { role: 'team', from: 'qc_published', to: 'settled' },
  acknowledge_payment: { role: 'vendor', from: 'settled', to: 'settled' },
};

export function changePurchaseOrder({ role, email }, vendorId, data) {
  if (!data || typeof data !== 'object') throw new WorkflowError('Enter valid order details.');
  const now = new Date();
  if (data.action === 'raise') {
    if (role !== 'team') throw new WorkflowError('Only the Licious team can raise purchase orders.', 403);
    if (typeof data.requestId !== 'string' || !/^[\da-f-]{36}$/i.test(data.requestId)) {
      throw new WorkflowError('Reopen the purchase order form and try again.');
    }
    if (!Array.isArray(data.items) || data.items.length < 1 || data.items.length > 20) {
      throw new WorkflowError('Add between 1 and 20 line items.');
    }

    const details = {
      location: text(data.location, 120),
      notes: text(data.notes, 500, true),
      items: data.items.map(item => ({
        name: text(item?.name, 120),
        orderedGrams: grams(item?.orderedKg, 0.001),
        ratePaise: ratePaise(item?.ratePerKg),
      })),
      createdAt: now.toISOString(),
    };
    const row = insert.get(vendorId, email, data.requestId, JSON.stringify(details))
      ?? existing.get(email, data.requestId);
    if (row.vendor_id !== vendorId) throw new WorkflowError('Reopen the purchase order form and try again.', 409);
    return toOrder(row);
  }

  const transition = Object.hasOwn(actionsByStatus, data.action) ? actionsByStatus[data.action] : undefined;
  if (!transition || !Number.isSafeInteger(data.id) || data.id < 1) {
    throw new WorkflowError('Choose a valid purchase order action.');
  }
  if (role !== transition.role) throw new WorkflowError('Your account cannot perform this action.', 403);
  const row = find.get(data.id, vendorId);
  if (!row) throw new WorkflowError('Purchase order not found.', 404);
  if (row.status !== transition.from) throw new WorkflowError('This order has already changed. Reload to see its current status.', 409);
  const details = JSON.parse(row.details);

  if (data.action === 'acknowledge') {
    details.acknowledgedAt = now.toISOString();
  } else if (data.action === 'schedule') {
    const deliveryDate = date(data.deliveryDate);
    if (deliveryDate < calendar.format(now)) throw new WorkflowError('Choose today or a future delivery date.');
    if (!deliverySlots.includes(data.slot)) throw new WorkflowError('Choose one of the listed delivery slots.');
    details.delivery = { date: deliveryDate, day: weekday.format(new Date(deliveryDate)), slot: data.slot, bookedAt: now.toISOString() };
  } else if (data.action === 'receive') {
    const receivedDate = date(data.receivedDate);
    if (receivedDate > calendar.format(now) || receivedDate < calendar.format(new Date(details.createdAt))) {
      throw new WorkflowError('Choose an inward date between the PO creation date and today.');
    }
    if (!Array.isArray(data.items) || data.items.length !== details.items.length) {
      throw new WorkflowError('Enter the inward quantity for each line.');
    }
    const items = data.items.map(item => ({ inwardGrams: grams(item?.inwardKg) }));
    if (!items.some(item => item.inwardGrams > 0)) throw new WorkflowError('Enter an inward quantity for at least one item.');
    details.inward = { receivedDate, reference: text(data.reference, 100), items, recordedAt: now.toISOString() };
  } else if (data.action === 'qc') {
    if (!Array.isArray(data.items) || data.items.length !== details.items.length) {
      throw new WorkflowError('Enter the rejected quantity for each item.');
    }
    const items = data.items.map((item, index) => {
      const rejectedGrams = grams(item?.rejectedKg);
      const inwardGrams = details.inward.items[index].inwardGrams;
      if (rejectedGrams > inwardGrams) throw new WorkflowError('Rejected quantity cannot exceed the inward quantity.');
      const acceptedGrams = inwardGrams - rejectedGrams;
      return {
        acceptedGrams,
        rejectedGrams,
        reason: rejectedGrams ? text(item?.reason, 180) : '',
        payablePaise: payablePaise(acceptedGrams, details.items[index].ratePaise),
      };
    });
    details.qc = { items, publishedAt: now.toISOString(), totalPayablePaise: items.reduce((sum, item) => sum + item.payablePaise, 0) };
  } else if (data.action === 'acknowledge_payment') {
    if (!details.settlement?.amountPaise) throw new WorkflowError('This PO has no payment to acknowledge.', 409);
    if (details.settlement.acknowledgedAt) return toOrder(row);
    details.settlement.acknowledgedAt = now.toISOString();
  } else {
    const amountPaise = details.qc.totalPayablePaise;
    const paymentDate = amountPaise ? date(data.paymentDate) : null;
    if (paymentDate && (paymentDate > calendar.format(now) || paymentDate < calendar.format(new Date(details.qc.publishedAt)))) {
      throw new WorkflowError('Choose a payment date between QC publication and today.');
    }
    details.settlement = {
      amountPaise,
      paymentDate,
      reference: amountPaise ? text(data.reference, 100) : '',
      recordedAt: now.toISOString(),
    };
  }

  const changed = update.get(transition.to, JSON.stringify(details), row.id, vendorId, transition.from, row.details);
  if (!changed) throw new WorkflowError('This order has already changed. Reload to see its current status.', 409);
  return toOrder(changed);
}

export function receivedReportRows(vendorId, from, to) {
  return listPurchaseOrders(vendorId)
    .filter(order => order.qc && order.inward.receivedDate >= from && order.inward.receivedDate <= to)
    .map(order => {
      const sum = (items, key) => items.reduce((total, item) => total + item[key], 0) / 1000;
      return {
        receiptId: `VP-GR-${String(order.id).padStart(5, '0')}`,
        poNumber: order.poNumber,
        receivedDate: order.inward.receivedDate,
        sentKg: sum(order.inward.items, 'inwardGrams'),
        acceptedKg: sum(order.qc.items, 'acceptedGrams'),
        rejectedKg: sum(order.qc.items, 'rejectedGrams'),
        invoices: [],
      };
    });
}
