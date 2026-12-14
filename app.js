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
    return matchesSearch && (!paymentFilter || orderStatus(order) === paymentFilter);
  });
  $('#rows').innerHTML = visibleOrders.map((order, index) => {
    const status = orderStatus(order);
    const statusClass = ['Paid', 'Processing'].includes(status) ? status.toLowerCase() : 'pending';
    return `<tr>
      <td><button type="button" class="order-link" data-order="${index}">${escapeHtml(order.poNumber)}</button></td>
      <td>${fullDate(order.receivedDate)}</td><td>${formatKg(order.sentKg)}</td>
      <td>${formatKg(order.acceptedKg)}</td><td>${formatKg(order.rejectedKg)}</td>
      <td>${order.invoices.length ? formatKg(invoiceQuantity(order.invoices)) : '—'}</td>
      <td>${order.invoices.length ? money.format(invoiceValue(order.invoices) / 100) : '—'}</td>
      <td><span class="status ${statusClass}">${status}</span></td><td></td>
    </tr>`;
  }).join('') || '<tr><td colspan="9">No receipts to show.</td></tr>';
  $('#download').disabled = !visibleOrders.length;
  $('#count').textContent = visibleOrders.length;
  $('#total-count').textContent = new Set(orders.map(order => order.receiptId)).size;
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
}

async function loadReport(days) {
  activeRequest?.abort();
  const request = new AbortController();
  activeRequest = request;
  report = null;
  renderReport();
  $('#report-status').textContent = 'Loading purchase orders…';
  $('.sync').textContent = 'Loading report…';

  try {
    const response = await fetch(`/api/orders?days=${days}`, { signal: request.signal });
    if (response.status === 401) {
      location.assign('/login');
      return;
    }
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    if (request.signal.aborted) return;

    report = data;
    $('#vendor-name').textContent = data.vendorName;
    $('#vendor-id').textContent = `Vendor ID · ${data.vendorId}`;
    $('.sync').textContent = data.source === 'sap' ? 'Source: SAP portal' : 'Sample data';
    $('#source-note').textContent = data.source === 'sap' ? 'Data from the SAP portal' : 'Sample data · SAP portal connection pending';
    $('#report-status').textContent = '';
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

$('#download').onclick = () => {
  const data = visibleOrders.map(order => [
    order.poNumber, order.receiptId, order.receivedDate, order.sentKg, order.acceptedKg,
    order.rejectedKg, order.invoices.length ? invoiceQuantity(order.invoices) : '',
    order.invoices.length ? invoiceValue(order.invoices) / 100 : '', orderStatus(order),
  ]);
  const csv = [columns, ...data].map(row => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'licious-vendor-orders.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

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

document.querySelectorAll('nav button,[data-link]').forEach(button => {
  button.onclick = () => {
    const view = button.dataset.view || button.dataset.link;
    document.querySelectorAll('nav button').forEach(tab => tab.classList.toggle('active', tab.dataset.view === view));
    $('#crumb').textContent = view;
    $('#title').textContent = view;
    const section = { Payments: '.payment', 'Purchase orders': '.orders', Invoices: '.orders' }[view];
    if (section) $(section).scrollIntoView({ block: 'start', behavior: 'smooth' });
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

loadReport(30);
