import { createPoWorkflow } from './po-workflow.js';
import { createVendorLibrary } from './vendor-documents.js';

const $ = selector => document.querySelector(selector);
const quantity = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const dateLabel = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const paymentStatuses = ['Paid', 'Processing', 'Pending', 'Partially paid', 'Unknown'];
const colors = ['#2c9a69', '#f0b447', '#cbd0d4', '#1971c2', '#8b7381'];
const columns = ['PO number', 'Receipt ID', 'Received date', 'Sent kg', 'Accepted kg', 'Rejected kg', 'Invoice kg', 'Invoice value (INR)', 'Payment status'];
const day = 86_400_000;
let report;
let activeRequest;
let visibleOrders = [];
let paymentFilter = '';
let selectedDays = 30;
let selectedVendorId = '';
let activeView = 'Overview';
let demoWorkflow = true;
let purchaseTab = 'workflow';
let invoiceRows = [];
let paymentRows = [];

const views = {
  Overview: ['overview', 'See your recent receipts and invoice activity with Licious.'],
  'Purchase orders': ['purchase-orders', 'Raise and track vendor POs from acknowledgement through inward, QC and settlement.'],
  Invoices: ['invoices', 'Review invoice quantities and values against your purchase orders.'],
  Payments: ['payments', 'Track which invoices are paid, processing or still pending.'],
  Documents: ['documents', 'Manage vendor documents, delivery proofs and reports.'],
};
const exportView = { Overview: 'orders', 'Purchase orders': 'orders', Invoices: 'invoices', Payments: 'payments' };
const openStatuses = ['Processing', 'Pending', 'Partially paid'];

function escapeHtml(value) {
  const node = document.createElement('span');
  node.textContent = value;
  return node.innerHTML;
}

function invoiceValue(invoices) {
  return invoices.reduce((sum, invoice) => sum + invoice.valuePaise, 0);
}

function invoiceQuantity(invoices) {
  return invoices.reduce((sum, invoice) => sum + invoice.quantityKg, 0);
}

function orderStatus(order) {
  const statuses = new Set(order.invoices.map(invoice => invoice.status));
  if (statuses.size === 0) return 'Not invoiced';
  return statuses.size === 1 ? order.invoices[0].status : 'Mixed';
}

function formatKg(value) {
  return `${quantity.format(value)} kg`;
}

function fullDate(value) {
  return dateLabel.format(new Date(value));
}

function renderOrders() {
  const search = $('#search').value.trim().toLowerCase();
  const orders = report?.orders ?? [];
  visibleOrders = orders.filter(order => {
    const matchesSearch = [order.poNumber, order.receiptId].some(value => value.toLowerCase().includes(search));
    return activeView === 'Overview' || (matchesSearch && (!paymentFilter || orderStatus(order) === paymentFilter));
  });
  if (activeView === 'Overview') visibleOrders = visibleOrders.slice(0, 5);
  $('#rows').innerHTML = visibleOrders.map((order, index) => {
    const status = orderStatus(order);
    const statusClass = ['Paid', 'Processing'].includes(status) ? status.toLowerCase() : 'pending';
    return `<tr>
      <td><button type="button" class="order-link" data-order="${index}">${escapeHtml(order.poNumber)}</button></td>
      <td>${escapeHtml(order.receiptId)}</td><td>${fullDate(order.receivedDate)}</td><td>${formatKg(order.sentKg)}</td>
      <td>${formatKg(order.acceptedKg)}</td><td>${formatKg(order.rejectedKg)}</td>
      <td>${order.invoices.length ? formatKg(invoiceQuantity(order.invoices)) : '—'}</td>
      <td>${order.invoices.length ? money.format(invoiceValue(order.invoices) / 100) : '—'}</td>
      <td><span class="status ${statusClass}">${status}</span></td>
    </tr>`;
  }).join('') || '<tr><td colspan="9">No receipts to show.</td></tr>';
  $('#count').textContent = visibleOrders.length;
  $('#total-count').textContent = new Set(orders.map(order => order.receiptId)).size;
  updateDownloads();
}

function invoiceRegister() {
  const byInvoice = new Map();
  for (const order of report?.orders ?? []) {
    for (const invoice of order.invoices) {
      if (!byInvoice.has(invoice.invoiceId)) {
        byInvoice.set(invoice.invoiceId, {
          invoiceId: invoice.invoiceId, purchaseOrders: new Set(), receipts: new Set(),
          statuses: new Set(), quantityKg: 0, valuePaise: 0,
        });
      }
      const entry = byInvoice.get(invoice.invoiceId);
      entry.purchaseOrders.add(order.poNumber);
      entry.receipts.add(order.receiptId);
      entry.statuses.add(invoice.status);
      entry.quantityKg += invoice.quantityKg;
      entry.valuePaise += invoice.valuePaise;
    }
  }
  return [...byInvoice.values()].map(entry => ({
    ...entry,
    purchaseOrders: [...entry.purchaseOrders].join(', '),
    receiptCount: entry.receipts.size,
    status: entry.statuses.size === 1 ? [...entry.statuses][0] : 'Mixed',
  }));
}

function updateDownloads() {
  const visibleCount = { orders: visibleOrders.length, invoices: invoiceRows.length, payments: paymentRows.length };
  const exportKind = exportView[activeView];
  $('#download').disabled = !exportKind || !visibleCount[exportKind];
  const allOrders = report?.orders ?? [];
  const invoiceCount = allOrders.some(order => order.invoices.length > 0);
  document.querySelectorAll('[data-export]').forEach(button => {
    button.disabled = button.dataset.export === 'orders' ? !allOrders.length : !invoiceCount;
  });
}

function paymentBadge(status) {
  const color = ['Paid', 'Processing'].includes(status) ? status.toLowerCase() : 'pending';
  return `<span class="status ${color}">${status}</span>`;
}

function renderInvoices() {
  const all = invoiceRegister();
  const query = $('#invoice-search').value.trim().toLowerCase();
  const paymentStatus = $('#payment-filter').value;
  invoiceRows = all.filter(invoice => [invoice.invoiceId, invoice.purchaseOrders].some(value => value.toLowerCase().includes(query)));
  paymentRows = all.filter(invoice => !paymentStatus || invoice.status === paymentStatus);
  $('#invoice-rows').innerHTML = invoiceRows.map(invoice => `<tr>
    <td class="po">${escapeHtml(invoice.invoiceId)}</td><td>${escapeHtml(invoice.purchaseOrders)}</td>
    <td>${invoice.receiptCount}</td><td>${formatKg(invoice.quantityKg)}</td>
    <td>${money.format(invoice.valuePaise / 100)}</td><td>${paymentBadge(invoice.status)}</td>
  </tr>`).join('') || '<tr><td colspan="6">No invoices to show.</td></tr>';
  $('#payment-rows').innerHTML = paymentRows.map(invoice => `<tr>
    <td class="po">${escapeHtml(invoice.invoiceId)}</td><td>${escapeHtml(invoice.purchaseOrders)}</td>
    <td>${money.format(invoice.valuePaise / 100)}</td><td>${paymentBadge(invoice.status)}</td>
  </tr>`).join('') || '<tr><td colspan="4">No payments to show.</td></tr>';
  $('#invoice-count').textContent = `Showing ${invoiceRows.length} of ${all.length} invoices`;
  $('#payment-count').textContent = `Showing ${paymentRows.length} of ${all.length} invoices`;
  const paid = all.filter(invoice => invoice.status === 'Paid');
  const inProgress = all.filter(invoice => openStatuses.includes(invoice.status));
  const other = all.filter(invoice => ['Unknown', 'Mixed'].includes(invoice.status));
  $('#payment-metrics').innerHTML = [
    ['Total invoice value', all], ['Paid', paid], ['Pending or in progress', inProgress], ['Unknown or mixed', other],
  ].map(([label, entries]) => `<article class="metric">
    <div class="metric-label">${label}</div><strong>${report ? money.format(invoiceValue(entries) / 100) : '—'}</strong>
    <footer>${entries.length} ${entries.length === 1 ? 'invoice' : 'invoices'}</footer>
  </article>`).join('');
  updateDownloads();
}

function renderChart(data) {
  const paths = $('.plot svg').querySelectorAll('path');
  const ticks = $('.xaxis');
  const axis = $('.yaxis');
  for (const path of paths) path.setAttribute('d', '');
  ticks.replaceChildren();
  axis.replaceChildren();
  if (!data?.orders.length) return;

  const start = Date.parse(data.from);
  const days = Math.round((Date.parse(data.to) - start) / day) + 1;
  const bucketDays = Math.ceil(days / 7);
  const buckets = Array.from({ length: Math.ceil(days / bucketDays) }, () => ({ sent: 0, accepted: 0 }));
  for (const order of data.orders) {
    const bucket = buckets[Math.floor((Date.parse(order.receivedDate) - start) / day / bucketDays)];
    bucket.sent += order.sentKg;
    bucket.accepted += order.acceptedKg;
  }
  const step = Math.max(1, Math.ceil(Math.max(...buckets.flatMap(item => [item.sent, item.accepted])) / 4));
  const points = key => buckets.map((item, index) =>
    `${index * 720 / (buckets.length - 1)} ${190 * (1 - item[key] / (step * 4))}`).join(' L');
  const sent = points('sent');
  paths[0].setAttribute('d', `M${sent} L720 190 L0 190 Z`);
  paths[1].setAttribute('d', `M${sent}`);
  paths[2].setAttribute('d', `M${points('accepted')}`);
  axis.innerHTML = [4, 3, 2, 1, 0].map(i => `<span>${quantity.format(i * step)}</span>`).join('');
  ticks.innerHTML = buckets.map((_, i) => `<span>${fullDate(start + i * bucketDays * day)}</span>`).join('');
}

function renderReport(data) {
  const orders = data?.orders ?? [];
  const invoices = orders.flatMap(order => order.invoices);
  const total = invoiceValue(invoices);
  const values = ['sentKg', 'acceptedKg', 'rejectedKg'].map(key =>
    formatKg(orders.reduce((sum, order) => sum + order[key], 0)));
  values.push(money.format(total / 100));
  document.querySelectorAll('.metric > strong').forEach((card, index) => {
    card.textContent = data ? values[index] : '—';
  });
  $('.pay-total b').textContent = data ? money.format(total / 100) : '—';

  const breakdown = paymentStatuses.map((status, index) => ({
    status, color: colors[index], value: invoiceValue(invoices.filter(invoice => invoice.status === status)),
  }));
  $('#payment-breakdown').innerHTML = data ? breakdown.map(({ status, color, value }) => `
    <div class="payrow"><span><i class="bullet" style="background:${color}"></i>${status}</span>
    <b>${money.format(value / 100)}</b><small>${total ? Math.round(value * 100 / total) : 0}%</small></div>`).join('') : '';
  $('.paybar').innerHTML = total ? breakdown.filter(item => item.value > 0).map(({ color, value }) =>
    `<span style="background:${color};flex:${value}"></span>`).join('') : '';
  $('.periods .date').textContent = data ? `${fullDate(data.from)} – ${fullDate(data.to)}` : 'Reporting dates';
  renderChart(data);
  renderOrders();
  renderInvoices();
}

async function loadReport(days) {
  selectedDays = days;
  activeRequest?.abort();
  const request = new AbortController();
  activeRequest = request;
  report = null;
  renderReport();
  $('#report-status').textContent = 'Loading purchase orders…';
  $('.sync').textContent = 'Loading report…';

  try {
    const query = new URLSearchParams({ days });
    if (selectedVendorId) query.set('vendorId', selectedVendorId);
    const response = await fetch(`/api/orders?${query}`, { signal: request.signal });
    if (response.status === 401) {
      location.assign('/login');
      return;
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    if (request.signal.aborted) return;

    data.orders.sort((first, second) => second.receivedDate.localeCompare(first.receivedDate));
    report = data;
    demoWorkflow = data.demoWorkflow;
    workflow.setEnabled(demoWorkflow);
    selectedVendorId = data.vendorId;
    const picker = $('#vendor-switch');
    picker.replaceChildren(...data.availableVendors.map(vendor => new Option(vendor.vendorName, vendor.vendorId)));
    picker.value = selectedVendorId;
    picker.closest('label').hidden = data.availableVendors.length < 2;
    $('#vendor-name').textContent = data.vendorName;
    $('#vendor-id').textContent = `Vendor ID · ${data.vendorId}`;
    $('.sync').textContent = data.source === 'sap' ? 'Source: SAP portal' : 'Sample data';
    $('#source-note').textContent = data.source === 'sap' ? 'Data from the SAP portal' : 'Sample data · SAP portal connection pending';
    $('#report-status').textContent = '';
    showView({ scroll: false });
    renderReport(data);
  } catch (error) {
    if (request.signal.aborted) return;
    $('.sync').textContent = 'Report unavailable';
    $('#source-note').textContent = '';
    const status = $('#report-status');
    status.textContent = error instanceof TypeError ? 'Could not load purchase orders.' : error.message;
    const retry = document.createElement('button');
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => loadReport(days));
    status.append(' ', retry);
  }
}

function showDetails(order) {
  const invoices = order.invoices.map(invoice =>
    `<li>${escapeHtml(invoice.invoiceId)} · ${formatKg(invoice.quantityKg)} · ${money.format(invoice.valuePaise / 100)} · ${invoice.status}</li>`).join('');
  $('#detail-body').innerHTML = `
    <div class="detail-kicker">PURCHASE ORDER DETAILS</div>
    <h2 class="detail-title">${escapeHtml(order.poNumber)}</h2>
    <p>Receipt ${escapeHtml(order.receiptId)} · Received ${fullDate(order.receivedDate)}</p>
    <div class="detail-grid">
      <div><small>Sent</small><b>${formatKg(order.sentKg)}</b></div>
      <div><small>Accepted</small><b>${formatKg(order.acceptedKg)}</b></div>
      <div><small>Rejected</small><b>${formatKg(order.rejectedKg)}</b></div>
      <div><small>Payment status</small><b>${orderStatus(order)}</b></div>
    </div>
    <h3>Invoices</h3>${invoices ? `<ul>${invoices}</ul>` : '<p>No invoice available.</p>'}`;
  $('#detail').showModal();
}

function csvCell(value) {
  const str = String(value);
  const safe = typeof value === 'string' && /^[\s]*[=+@-]/.test(str) ? "'" + str : str;
  return '"' + safe.replaceAll('"', '""') + '"';
}

function exportCsv(kind, useVisible = false) {
  const invoiceColumns = ['Invoice number', 'Purchase orders', 'Receipts', 'Invoice kg', 'Invoice value (INR)', 'Payment status'];
  const paymentColumns = ['Invoice number', 'Purchase orders', 'Invoice value (INR)', 'Payment status'];
  const allInvoices = invoiceRegister();
  const invoiceData = useVisible ? invoiceRows : allInvoices;
  const paymentData = useVisible ? paymentRows : allInvoices;
  const ordersData = useVisible && activeView === 'Purchase orders' ? visibleOrders : report.orders;
  const files = {
    orders: [columns, ordersData.map(order => [
      order.poNumber, order.receiptId, order.receivedDate, order.sentKg, order.acceptedKg,
      order.rejectedKg, order.invoices.length ? invoiceQuantity(order.invoices) : '',
      order.invoices.length ? invoiceValue(order.invoices) / 100 : '', orderStatus(order),
    ])],
    invoices: [invoiceColumns, invoiceData.map(invoice => [
      invoice.invoiceId, invoice.purchaseOrders, invoice.receiptCount, invoice.quantityKg, invoice.valuePaise / 100, invoice.status,
    ])],
    payments: [paymentColumns, paymentData.map(invoice => [
      invoice.invoiceId, invoice.purchaseOrders, invoice.valuePaise / 100, invoice.status,
    ])],
  };
  const [head, data] = files[kind];
  const csv = [head, ...data].map(row => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `licious-${kind}-${report.from}-${report.to}.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('#download').onclick = () => exportCsv(exportView[activeView], true);
document.querySelectorAll('[data-export]').forEach(button => {
  button.onclick = () => exportCsv(button.dataset.export);
});

$('#search').addEventListener('input', renderOrders);
$('#rows').addEventListener('click', event => {
  const clicked = event.target.closest('[data-order]');
  if (clicked) showDetails(visibleOrders[Number(clicked.dataset.order)]);
});
$('.close').onclick = () => $('#detail').close();
document.querySelectorAll('.periods [data-days]').forEach(button => {
  button.onclick = () => {
    document.querySelectorAll('.periods [data-days]').forEach(tab => {
      tab.classList.toggle('selected', tab === button);
      tab.setAttribute('aria-pressed', String(tab === button));
    });
    loadReport(Number(button.dataset.days));
  };
});

function showView({ scroll = true } = {}) {
  activeView = Object.keys(views).find(view => `#${views[view][0]}` === location.hash) ?? 'Overview';
  const overview = activeView === 'Overview';
  const purchase = activeView === 'Purchase orders';
  const documents = activeView === 'Documents';
  const showWorkflow = purchase && demoWorkflow && purchaseTab === 'workflow';
  $('#purchase-tabs').hidden = !purchase || !demoWorkflow;
  $('#report-toolbar').hidden = showWorkflow;
  $('#po-workflow').hidden = !showWorkflow;
  document.querySelectorAll('[data-purchase-tab]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.purchaseTab === purchaseTab));
  });
  if (selectedVendorId && (showWorkflow || documents || activeView === 'Payments')) workflow.load(selectedVendorId);
  if (documents && selectedVendorId) library.load(selectedVendorId, demoWorkflow);
  $('#crumb').textContent = activeView;
  $('#title').textContent = activeView;
  $('#view-description').textContent = purchase && !showWorkflow
    ? 'Find received POs and compare sent, accepted and rejected quantities.'
    : views[activeView][1];
  $('#period-heading').textContent = overview ? 'Performance overview' : 'Reporting period';
  $('.period-label').hidden = !overview;
  $('#overview-metrics').hidden = !overview;
  $('#overview-panels').hidden = !overview;
  $('#purchase-view').hidden = !overview && (!purchase || showWorkflow);
  $('#purchase-view .table-actions').hidden = overview;
  $('#all-orders').hidden = !overview;
  $('#orders-heading').textContent = overview ? 'Recently received orders' : 'Received purchase orders';
  $('#orders-description').textContent = 'Purchase orders received at Licious facilities';
  $('#invoice-view').hidden = activeView !== 'Invoices';
  $('#payment-view').hidden = activeView !== 'Payments';
  $('#documents-page').hidden = !documents;
  $('#download').hidden = documents || showWorkflow;
  document.querySelectorAll('nav button').forEach(tab => {
    const selected = tab.dataset.view === activeView;
    tab.classList.toggle('active', selected);
    if (selected) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  renderOrders();
  renderInvoices();
  if (scroll) window.scrollTo(0, 0);
}

document.querySelectorAll('nav button,[data-link]').forEach(button => {
  const view = button.dataset.view ?? button.dataset.link;
  button.setAttribute('aria-label', view);
  button.onclick = () => { location.hash = views[view][0]; };
});
window.addEventListener('hashchange', () => showView());
document.querySelectorAll('[data-purchase-tab]').forEach(button => {
  button.onclick = () => {
    purchaseTab = button.dataset.purchaseTab;
    showView({ scroll: false });
  };
});

const filter = document.createElement('select');
filter.className = 'filter';
filter.setAttribute('aria-label', 'Payment status');
const filterOptions = ['All payment statuses', ...paymentStatuses, 'Not invoiced', 'Mixed'];
for (const [index, label] of filterOptions.entries()) filter.append(new Option(label, index ? label : ''));
$('.table-actions .filter').replaceWith(filter);
filter.onchange = () => {
  paymentFilter = filter.value;
  renderOrders();
};
const paymentDropdown = $('#payment-filter');
for (const [index, label] of ['All statuses', ...paymentStatuses, 'Mixed'].entries()) {
  paymentDropdown.append(new Option(label, index ? label : ''));
}
paymentDropdown.onchange = renderInvoices;
$('#invoice-search').addEventListener('input', renderInvoices);

const library = createVendorLibrary();
const workflow = createPoWorkflow({ onInwardChange: () => loadReport(selectedDays) });

$('#vendor-switch').addEventListener('change', event => {
  selectedVendorId = event.target.value;
  if (demoWorkflow) workflow.load(selectedVendorId);
  if (activeView === 'Documents') library.load(selectedVendorId, demoWorkflow);
  $('#search').value = '';
  filter.value = '';
  paymentFilter = '';
  $('#invoice-search').value = '';
  paymentDropdown.value = '';
  loadReport(selectedDays);
});

showView();
loadReport(selectedDays);
