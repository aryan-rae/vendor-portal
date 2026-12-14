import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { WorkflowError } from './purchase-orders.mjs';

const db = new DatabaseSync(fileURLToPath(new URL('./.portal-data/vendor-documents.sqlite', import.meta.url)));
db.exec(`
  PRAGMA busy_timeout = 3000;
  CREATE TABLE IF NOT EXISTS vendor_documents (
    id INTEGER PRIMARY KEY,
    vendor_id TEXT NOT NULL,
    category TEXT NOT NULL,
    title TEXT NOT NULL,
    reference TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    uploaded_by TEXT NOT NULL,
    uploaded_at TEXT NOT NULL,
    request_id TEXT NOT NULL,
    UNIQUE (vendor_id, request_id)
  );
  CREATE INDEX IF NOT EXISTS vendor_documents_vendor ON vendor_documents (vendor_id, id DESC);
  CREATE TABLE IF NOT EXISTS pod_submissions (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL,
    vendor_id TEXT NOT NULL,
    reference TEXT NOT NULL,
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    bytes BLOB NOT NULL,
    submitted_at TEXT NOT NULL,
    request_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'returned')),
    reviewed_at TEXT,
    review_note TEXT NOT NULL DEFAULT '',
    UNIQUE (order_id, request_id)
  );
  CREATE INDEX IF NOT EXISTS pod_submissions_vendor ON pod_submissions (vendor_id, order_id, id DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS pod_single_pending ON pod_submissions (order_id) WHERE status = 'pending';
`);

export const maxFileBytes = 5 * 1024 * 1024;
export const categories = [
  { id: 'gst', name: 'GST registration' },
  { id: 'pan', name: 'PAN' },
  { id: 'fssai', name: 'FSSAI licence' },
  { id: 'business', name: 'Business registration' },
  { id: 'bank', name: 'Bank proof' },
  { id: 'agreement', name: 'Agreement or contract' },
  { id: 'insurance', name: 'Insurance' },
  { id: 'quality', name: 'Quality or audit certificate' },
  { id: 'permit', name: 'Other licence or permit' },
  { id: 'commercial', name: 'Commercial document' },
  { id: 'other', name: 'Other document' },
];
const categoryIds = new Set(categories.map(category => category.id));

const fileMetadata = 'id, category, title, reference, filename, uploaded_by AS uploadedBy, uploaded_at AS uploadedAt, length(bytes) AS size';
const podMetadata = 'id, order_id AS orderId, reference, filename, status, submitted_at AS submittedAt, reviewed_at AS reviewedAt, review_note AS reviewNote';
const listFiles = db.prepare(`SELECT ${fileMetadata} FROM vendor_documents WHERE vendor_id = ? ORDER BY id DESC`);
const findFile = db.prepare('SELECT bytes, mime FROM vendor_documents WHERE id = ? AND vendor_id = ?');
const saveFile = db.prepare(`
  INSERT INTO vendor_documents
    (vendor_id, category, title, reference, filename, mime, bytes, uploaded_by, uploaded_at, request_id)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(vendor_id, request_id) DO NOTHING RETURNING ${fileMetadata}
`);
const findFileRequest = db.prepare(`SELECT ${fileMetadata} FROM vendor_documents WHERE vendor_id = ? AND request_id = ?`);
const listPods = db.prepare(`SELECT ${podMetadata} FROM pod_submissions WHERE vendor_id = ? ORDER BY id DESC`);
const listOrderPods = db.prepare(`SELECT ${podMetadata} FROM pod_submissions WHERE order_id = ? AND vendor_id = ? ORDER BY id DESC`);
const latestPod = db.prepare('SELECT id, status FROM pod_submissions WHERE order_id = ? AND vendor_id = ? ORDER BY id DESC LIMIT 1');
const findPodRequest = db.prepare('SELECT id FROM pod_submissions WHERE order_id = ? AND vendor_id = ? AND request_id = ?');
const savePod = db.prepare(`
  INSERT INTO pod_submissions (order_id, vendor_id, reference, filename, mime, bytes, submitted_at, request_id, status)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')
`);
const findPodFile = db.prepare('SELECT bytes, mime FROM pod_submissions WHERE id = ? AND order_id = ? AND vendor_id = ?');
const setReview = db.prepare(`
  UPDATE pod_submissions
  SET status = ?, reviewed_at = ?, review_note = ?
  WHERE id = ? AND order_id = ? AND vendor_id = ? AND status = 'pending'
`);

function field(value, max, required, label) {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if ((!normalized && required) || normalized.length > max) {
    throw new WorkflowError(`Enter ${label} (up to ${max} characters).`);
  }
  return normalized;
}

function requestKey(value) {
  if (typeof value !== 'string' || !/^[\da-f-]{36}$/i.test(value)) throw new WorkflowError('Reopen the upload form and try again.');
  return value;
}

export async function validateDocument(file) {
  if (!(file instanceof File) || file.size <= 0) throw new WorkflowError('Choose a document to upload.');
  if (file.size > maxFileBytes) throw new WorkflowError('The file must be 5 MB or smaller.', 413);
  const bytes = Buffer.from(await file.arrayBuffer());
  let mime;
  if (bytes.subarray(0, 5).toString('ascii') === '%PDF-') mime = 'application/pdf';
  else if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) mime = 'image/png';
  else if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) mime = 'image/jpeg';
  else throw new WorkflowError('Upload a PDF, JPG or PNG file.');
  const filename = file.name.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 160) || 'Uploaded file';
  return { filename, mime, bytes };
}

export function listVendorDocuments(vendorId) {
  return listFiles.all(vendorId);
}

export function uploadVendorDocument(vendorId, role, form, { filename, mime, bytes }) {
  const category = form.get('category');
  if (!categoryIds.has(category)) throw new WorkflowError('Choose a document category.');
  const title = field(form.get('title'), 120, true, 'a document title');
  let reference = field(form.get('reference'), 100, false, 'a document reference');
  if (category === 'gst' && reference) {
    reference = reference.toUpperCase();
    if (!/^[A-Z0-9]{15}$/.test(reference)) throw new WorkflowError('Enter a 15-character GSTIN or leave it blank.');
  }
  const key = requestKey(form.get('requestId'));
  return saveFile.get(vendorId, category, title, reference, filename, mime, bytes, role, new Date().toISOString(), key)
    ?? findFileRequest.get(vendorId, key);
}

export function downloadVendorDocument(vendorId, id) {
  return findFile.get(id, vendorId);
}

export function podsForVendor(vendorId) {
  const byOrder = new Map();
  for (const row of listPods.all(vendorId)) {
    if (!byOrder.has(row.orderId)) byOrder.set(row.orderId, []);
    byOrder.get(row.orderId).push(row);
  }
  return byOrder;
}

export function submitPod(vendorId, orderId, form, { filename, mime, bytes }) {
  const reference = field(form.get('reference'), 100, true, 'a POD reference');
  const key = requestKey(form.get('requestId'));
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!findPodRequest.get(orderId, vendorId, key)) {
      const current = latestPod.get(orderId, vendorId);
      if (current && current.status !== 'returned') throw new WorkflowError('A POD is already awaiting review or has been approved.', 409);
      savePod.run(orderId, vendorId, reference, filename, mime, bytes, new Date().toISOString(), key);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return listOrderPods.all(orderId, vendorId);
}

export function reviewPod(vendorId, orderId, id, decision, note) {
  if (!Number.isSafeInteger(id) || id < 1 || !['approved', 'returned'].includes(decision)) {
    throw new WorkflowError('Choose a POD review decision.');
  }
  const reviewNote = field(note, 500, decision === 'returned', 'a review note');
  if (!setReview.run(decision, new Date().toISOString(), reviewNote, id, orderId, vendorId).changes) {
    throw new WorkflowError('This POD is no longer awaiting review. Refresh to see the current status.', 409);
  }
  return listOrderPods.all(orderId, vendorId);
}

export function downloadPod(vendorId, orderId, id) {
  return findPodFile.get(id, orderId, vendorId);
}
