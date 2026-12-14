const $ = selector => document.querySelector(selector);
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const quantity = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 });
const dayFormat = new Intl.DateTimeFormat('en-IN', { weekday: 'long', timeZone: 'Asia/Kolkata' });
const dateFormat = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const kg = grams => `${quantity.format(grams / 1000)} kg`;
const inr = paise => money.format(paise / 100);
const formatted = date => dateFormat.format(new Date(date));

const statusLabels = {
  raised: 'Awaiting acknowledgement',
  acknowledged: 'Awaiting delivery slot',
  scheduled: 'Delivery booked',
  received: 'Inward recorded · QC pending',
  qc_published: 'QC published · Payment pending',
  settled: 'Settled',
};

const podLabels = {
  pending: 'Awaiting Licious review',
  approved: 'POD approved',
  returned: 'Returned to vendor',
};

const nextActions = {
  vendor: { raised: ['acknowledge', 'Acknowledge PO'], acknowledged: ['schedule', 'Book delivery'] },
  team: {
    scheduled: ['receive', 'Record inward'],
    received: ['qc', 'Publish QC result'],
    qc_published: ['settle', 'Record payment'],
  },
};

const encoded = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => encoded[char]);
const value = (form, name) => form.elements.namedItem(name).value;
const btn = (label, action, id) => `<button type="button" class="order-link" data-action="${action}" data-po="${id}">${label}</button>`;

function canAcknowledgePayment(role, order) {
  return role === 'vendor' && order.settlement?.amountPaise > 0 && !order.settlement.acknowledgedAt;
}

function paymentStatus(order) {
  if (!order.settlement) return 'Awaiting settlement';
  if (!order.settlement.amountPaise) return 'Closed · No payment due';
  return order.settlement.acknowledgedAt ? 'Acknowledged by vendor' : 'Awaiting vendor acknowledgement';
}

function podStatus(order) {
  return podLabels[order.pods?.[0]?.status] ?? 'Awaiting vendor submission';
}

function podUrl(order, pod, vendorId) {
  return `/api/purchase-orders/${order.id}/pod/${pod.id}?${new URLSearchParams({ vendorId })}`;
}

function dateTime(value) {
  return new Intl.DateTimeFormat('en-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
  }).format(new Date(value));
}

function lineInputs(index) {
  return `<div class="po-line">
    <label>Item<input name="name" placeholder="Item name" maxlength="120" required></label>
    <label>Ordered kg<input name="ordered" type="number" min="0.001" max="1000000" step="0.001" required></label>
    <label>Rate (₹/kg)<input name="rate" type="number" min="0.01" max="100000" step="0.01" required></label>
    <button type="button" data-remove-line aria-label="Remove item ${index}">×</button>
  </div>`;
}

function orderSummary(order) {
  return `
    <div class="po-summary">
      <p><b>Status</b><br>${statusLabels[order.status]}</p>
      <p><b>Delivery location</b><br>${esc(order.location)}</p>
      <p><b>Delivery appointment (IST)</b><br>${order.delivery
        ? `${order.delivery.day}, ${formatted(order.delivery.date)} · ${order.delivery.slot}` : 'Awaiting booking'}</p>
      ${order.inward ? `<p><b>Inward reference</b><br>${esc(order.inward.reference)} · ${formatted(order.inward.receivedDate)}</p>` : ''}
      ${order.qc ? `<p><b>QC published</b><br>${formatted(order.qc.publishedAt)}</p>
        <p><b>Payable on accepted quantity</b><br>${inr(order.qc.totalPayablePaise)}</p>` : ''}
      ${order.settlement ? `<p><b>Settlement</b><br>${order.settlement.amountPaise
        ? `${inr(order.settlement.amountPaise)} · ${esc(order.settlement.reference)} · ${formatted(order.settlement.paymentDate)}`
        : 'No payment due'}</p>
        <p><b>Payment acknowledgement</b><br>${order.settlement.acknowledgedAt ? dateTime(order.settlement.acknowledgedAt) : paymentStatus(order)}</p>` : ''}
    </div>
    ${order.notes ? `<p class="po-note"><b>PO notes</b><br>${esc(order.notes)}</p>` : ''}
    <div class="table-wrap"><table class="po-detail-table">
      <thead><tr><th>ITEM</th><th>ORDERED</th><th>RATE PER KG</th>
      ${order.inward ? '<th>INWARD</th>' : ''}
      ${order.qc ? '<th>ACCEPTED</th><th>REJECTED</th><th>QC REASON</th><th>PAYABLE</th>' : ''}
      </tr></thead><tbody>${order.items.map((item, index) => {
        const qc = order.qc?.items[index];
        return `<tr><td>${esc(item.name)}</td><td>${kg(item.orderedGrams)}</td><td>${inr(item.ratePaise)}</td>
          ${order.inward ? `<td>${kg(order.inward.items[index].inwardGrams)}</td>` : ''}
          ${qc ? `<td>${kg(qc.acceptedGrams)}</td><td>${kg(qc.rejectedGrams)}</td>
            <td>${qc.reason ? esc(qc.reason) : '—'}</td><td>${inr(qc.payablePaise)}</td>` : ''}</tr>`;
      }).join('')}</tbody>
    </table></div>`;
}

function actionFields(action, order, slots) {
  if (action === 'acknowledge_payment') {
    return `<p>Confirm that you received <b>${inr(order.settlement.amountPaise)}</b>, recorded on
      ${formatted(order.settlement.paymentDate)} with reference <b>${esc(order.settlement.reference)}</b>.</p>`;
  }
  if (action === 'acknowledge') return '<p>Confirm that you have received this purchase order. You can book a delivery slot next.</p>';
  if (action === 'schedule') {
    return `<div class="po-fields">
      <label>Delivery date<input type="date" name="deliveryDate" min="${today()}" required><small id="delivery-weekday"></small></label>
      <label>Delivery slot (IST)<select name="slot" required><option value="">Select a slot</option>
      ${slots.map(slot => `<option>${esc(slot)}</option>`).join('')}</select></label>
    </div>`;
  }
  if (action === 'receive') {
    return `<div class="po-fields">
      <label>Inward date<input type="date" name="receivedDate" value="${today()}" max="${today()}" required></label>
      <label>Inward reference<input name="reference" maxlength="100" required></label>
    </div><div class="po-items">${order.items.map(item =>
      `<label>${esc(item.name)} · Inward kg<input type="number" name="inward" min="0" max="1000000" step="0.001" required></label>`
    ).join('')}</div>`;
  }
  if (action === 'qc') {
    return `<p>Accepted quantity equals inward quantity minus QC rejected quantity. The vendor can see the result as soon as you publish it.</p>
    <div class="po-items">${order.items.map((item, index) =>
      `<fieldset class="po-fields qc-line"><legend>${esc(item.name)} · ${kg(order.inward.items[index].inwardGrams)} inward</legend>
        <label>Rejected kg<input type="number" name="rejected" min="0" max="${order.inward.items[index].inwardGrams / 1000}" step="0.001" required></label>
        <label>Rejection reason<input name="reason" maxlength="180" placeholder="Required when quantity is rejected"></label>
      </fieldset>`).join('')}</div>`;
  }
  if (order.qc.totalPayablePaise === 0) return '<p>No payment is due. Close the settlement to make the proof of delivery available.</p>';
  return `<p>The amount due based on accepted quantities is <b>${inr(order.qc.totalPayablePaise)}</b>. Enter the payment reference after payment is made.</p>
    <div class="po-fields">
      <label>Payment date<input type="date" name="paymentDate" value="${today()}" max="${today()}" required></label>
      <label>Payment reference<input name="reference" maxlength="100" required></label>
    </div>`;
}

export function createPoWorkflow({ onInwardChange }) {
  const dialog = $('#po-dialog');
  const body = $('#po-dialog-body');
  let state;
  let pending;
  let activeVendor = '';
  let enabled = true;

  function setEnabled(value) {
    enabled = value;
    if (!enabled) {
      pending?.abort();
      state = undefined;
      paintExtras();
    }
  }

  function paintExtras() {
    const payments = $('#workflow-payments');
    const documents = $('#workflow-documents');
    payments.hidden = !state;
    documents.hidden = !state;
    if (!state) return;

    const settlements = state.orders.filter(order => order.qc);
    payments.innerHTML = `<div class="orders-head"><div><h2>PO settlements</h2><p>Payable amounts from published QC results.</p></div></div>
      <div class="table-wrap"><table><thead><tr><th>PO NUMBER</th><th>PAYABLE</th><th>STATUS</th><th>PAYMENT REFERENCE</th><th></th></tr></thead>
      <tbody>${settlements.map(order => `<tr><td>${btn(order.poNumber, 'details', order.id)}</td>
        <td>${inr(order.qc.totalPayablePaise)}</td><td>${paymentStatus(order)}
        ${order.settlement?.acknowledgedAt ? `<br><small>${dateTime(order.settlement.acknowledgedAt)}</small>` : ''}</td>
        <td>${esc(order.settlement?.reference || '—')}</td>
        <td>${canAcknowledgePayment(state.role, order) ? btn('Acknowledge payment', 'acknowledge_payment', order.id) : ''}</td></tr>`).join('')
        || '<tr><td colspan="5">No QC settlements yet.</td></tr>'}</tbody></table></div>`;
    const completed = settlements.filter(order => order.settlement);
    documents.innerHTML = `<div class="orders-head"><div><h2>Proof of delivery</h2><p>Vendor submissions and Licious review for settled POs.</p></div></div>
      <div class="report-list">${completed.map(order => {
        const approved = order.pods?.find(item => item.status === 'approved');
        return `<div><div><b>${order.poNumber}</b><p>${podStatus(order)} · Inward ${esc(order.inward.reference)}</p></div>
          <div class="workflow-actions">
            ${approved ? `<a class="download" href="${podUrl(order, approved, state.vendorId)}">Download approved POD</a>` : ''}
            <button type="button" class="download" data-action="proof" data-po="${order.id}">Open POD</button>
          </div></div>`;
      }).join('')
        || '<div><p>POD submission opens after settlement.</p></div>'}</div>`;
  }

  function paint() {
    $('#raise-po').hidden = state?.role !== 'team';
    $('#workflow-vendor').textContent = state ? state.vendorName + ' · ' + (state.role === 'team' ? 'Licious team' : 'Vendor account') : '';
    $('#workflow-rows').innerHTML = state?.orders.map(order => {
      const next = nextActions[state.role][order.status];
      let action = order.settlement ? btn('Open POD', 'proof', order.id) : '';
      if (next) {
        const [key, label] = next;
        action = btn(key === 'settle' && !order.qc.totalPayablePaise ? 'Close settlement' : label, key, order.id);
      }
      return `<tr>
        <td>${btn(order.poNumber, 'details', order.id)}</td>
        <td>${esc(order.location)}</td>
        <td>${order.delivery ? `${order.delivery.day}, ${formatted(order.delivery.date)}<br>${order.delivery.slot}` : '—'}</td>
        <td><span class="status ${order.status === 'settled' ? 'paid' : 'processing'}">${statusLabels[order.status]}</span>
          ${order.settlement ? `<br><small>${podStatus(order)}</small>` : ''}</td>
        <td>${order.qc ? inr(order.qc.totalPayablePaise) : '—'}</td><td>${action}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="6">No purchase orders have been raised for this vendor.</td></tr>';
    paintExtras();
  }

  async function load(vendorId, refresh = false) {
    if (!enabled || !vendorId || (!refresh && activeVendor === vendorId && (state || pending))) return;
    pending?.abort();
    const request = new AbortController();
    pending = request;
    if (activeVendor !== vendorId) {
      state = undefined;
      paint();
    }
    activeVendor = vendorId;
    $('#workflow-status').textContent = 'Loading purchase orders…';
    try {
      const response = await fetch(`/api/purchase-orders?${new URLSearchParams({ vendorId })}`, { signal: request.signal });
      if (response.status === 401) return location.assign('/login');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      state = result;
      $('#workflow-status').textContent = '';
      paint();
    } catch (error) {
      if (!request.signal.aborted) $('#workflow-status').textContent = error.message;
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  function open(title, content) {
    body.innerHTML = `<h2 id="po-dialog-title">${title}</h2>${content}`;
    if (!dialog.open) dialog.showModal();
  }

  function showDetails(order) {
    const next = nextActions[state.role][order.status];
    const action = next ? btn(next[1], next[0], order.id) : '';
    open(order.poNumber, orderSummary(order) + `<div class="workflow-actions">${action}
      ${canAcknowledgePayment(state.role, order) ? btn('Acknowledge payment', 'acknowledge_payment', order.id) : ''}
      ${order.settlement ? btn('Open proof of delivery', 'proof', order.id) : ''}</div>`);
  }

  function showProof(order) {
    const current = order.pods?.[0];
    const allowUpload = state.role === 'vendor' && (!current || current.status === 'returned');
    const allowReview = state.role === 'team' && current?.status === 'pending';
    const history = order.pods?.map((item, index, records) => `
      <li><b>Submission ${records.length - index} · ${podLabels[item.status]}</b>
        <p>Reference: ${esc(item.reference)} · Submitted ${dateTime(item.submittedAt)}</p>
        <a class="order-link" href="${podUrl(order, item, state.vendorId)}">Download ${esc(item.filename)}</a>
        ${item.reviewedAt ? `<p>Reviewed ${dateTime(item.reviewedAt)}${item.reviewNote ? ` · ${esc(item.reviewNote)}` : ''}</p>` : ''}
      </li>`).join('');
    open('Proof of delivery', `<p>${order.poNumber} · ${esc(state.vendorName)} · Inward ${esc(order.inward.reference)}</p>
      <p><b>${podStatus(order)}</b></p>
      ${history ? `<ul class="pod-history">${history}</ul>` : '<p>The vendor can attach the delivery proof for Licious to review.</p>'}
      <div class="workflow-actions">
        ${allowUpload ? btn(current ? 'Resubmit POD' : 'Upload POD', 'upload_pod', order.id) : ''}
        ${allowReview ? btn('Review POD', 'review_pod', order.id) : ''}
        ${btn('Print delivery summary', 'print_summary', order.id)}
      </div>`);
  }

  function printDeliverySummary(order) {
    const proof = $('#print-proof');
    proof.innerHTML = `<div class="proof-heading"><p>Licious Vendor Portal · Prototype</p><h2>Delivery summary</h2>
      <p>${order.poNumber} · ${esc(state.vendorName)} · ${podStatus(order)}</p></div>${orderSummary(order)}`;
    proof.hidden = false;
    window.addEventListener('afterprint', () => { proof.hidden = true; }, { once: true });
    window.print();
  }

  function showPodUpload(order) {
    const requestId = crypto.randomUUID();
    open('Upload proof of delivery', `<p>${order.poNumber} · ${esc(state.vendorName)}</p>
      <form class="workflow-form">
        <label>POD reference<input name="reference" maxlength="100" required></label>
        <label>Delivery proof<input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required>
          <small>PDF, JPG or PNG up to 5 MB.</small></label>
        <p class="workflow-error" role="alert"></p>
        <button type="submit" class="workflow-primary">Submit POD for review</button>
      </form>`);
    const form = body.querySelector('form');
    form.onsubmit = async event => {
      event.preventDefault();
      const data = new FormData(form);
      data.append('requestId', requestId);
      const query = new URLSearchParams({ vendorId: state.vendorId });
      await saveAction(form, () => fetch(`/api/purchase-orders/${order.id}/pod?${query}`, { method: 'POST', body: data }), showProof);
    };
  }

  function showPodReview(order) {
    const pod = order.pods[0];
    open('Review proof of delivery', `<p>${order.poNumber} · ${esc(pod.reference)}</p>
      <form class="workflow-form">
        <label>Decision<select name="decision" required>
          <option value="">Choose a decision</option><option value="approved">Approve POD</option>
          <option value="returned">Return to vendor</option></select></label>
        <label>Review note<textarea name="note" maxlength="500" rows="3"></textarea>
          <small>Required when returning a POD.</small></label>
        <p class="workflow-error" role="alert"></p>
        <button type="submit" class="workflow-primary">Save review</button>
      </form>`);
    const form = body.querySelector('form');
    form.elements.decision.onchange = () => {
      form.elements.note.required = form.elements.decision.value === 'returned';
    };
    form.onsubmit = event => {
      event.preventDefault();
      submitChange(form, { action: 'review_pod', id: order.id, podId: pod.id,
        decision: value(form, 'decision'), note: value(form, 'note') }, showProof);
    };
  }

  function submitChange(form, payload, show = showDetails) {
    const query = new URLSearchParams({ vendorId: state.vendorId });
    return saveAction(form, () => fetch(`/api/purchase-orders?${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }), order => {
      show(order);
      if (payload.action === 'qc') onInwardChange();
    });
  }

  async function saveAction(form, request, show) {
    const button = form.querySelector('button[type="submit"]');
    const feedback = form.querySelector('[role="alert"]');
    button.disabled = true;
    feedback.textContent = '';
    try {
      const response = await request();
      if (response.status === 401) return location.assign('/login');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      const order = result.order;
      state.orders = [order, ...state.orders.filter(item => item.id !== order.id)].sort((a, b) => b.id - a.id);
      paint();
      show(order);
    } catch (error) {
      feedback.textContent = error.message;
      button.disabled = false;
    }
  }

  function showRaise() {
    const requestId = crypto.randomUUID();
    open('Raise purchase order', `<p>Vendor: <b>${esc(state.vendorName)}</b></p>
      <form class="workflow-form">
        <label>Delivery location<input name="location" maxlength="120" required></label>
        <div class="po-items" id="po-lines">${lineInputs(1)}</div>
        <button type="button" class="order-link" id="add-po-line">+ Add item</button>
        <label>Notes <small>Optional</small><textarea name="notes" maxlength="500" rows="2"></textarea></label>
        <p class="workflow-error" role="alert"></p>
        <button type="submit" class="workflow-primary">Raise purchase order</button>
      </form>`);
    const form = body.querySelector('form');
    const lines = $('#po-lines');
    $('#add-po-line').onclick = () => {
      if (lines.children.length < 20) lines.insertAdjacentHTML('beforeend', lineInputs(lines.children.length + 1));
    };
    lines.onclick = event => {
      if (event.target.matches('[data-remove-line]') && lines.children.length > 1) event.target.closest('.po-line').remove();
    };
    form.onsubmit = event => {
      event.preventDefault();
      const items = [...lines.children].map(line => ({
        name: line.querySelector('[name="name"]').value,
        orderedKg: Number(line.querySelector('[name="ordered"]').value),
        ratePerKg: Number(line.querySelector('[name="rate"]').value),
      }));
      submitChange(form, { action: 'raise', requestId, location: value(form, 'location'), notes: value(form, 'notes'), items });
    };
  }

  function showAction(action, order) {
    const label = action === 'acknowledge_payment' ? 'Acknowledge payment' : nextActions[state.role][order.status][1];
    const title = action === 'settle' && !order.qc.totalPayablePaise ? 'Close settlement' : label;
    open(title, `<p>${order.poNumber} · ${esc(state.vendorName)}</p><form class="workflow-form">
      ${actionFields(action, order, state.deliverySlots)}
      <p class="workflow-error" role="alert"></p><button type="submit" class="workflow-primary">${title}</button></form>`);
    const form = body.querySelector('form');
    if (action === 'schedule') {
      form.elements.deliveryDate.oninput = () => {
        const day = form.elements.deliveryDate.value;
        $('#delivery-weekday').textContent = day ? dayFormat.format(new Date(day)) : '';
      };
    }
    form.onsubmit = event => {
      event.preventDefault();
      const payload = { action, id: order.id };
      if (action === 'schedule') {
        payload.deliveryDate = value(form, 'deliveryDate');
        payload.slot = value(form, 'slot');
      } else if (action === 'receive') {
        payload.receivedDate = value(form, 'receivedDate');
        payload.reference = value(form, 'reference');
        payload.items = [...form.querySelectorAll('[name="inward"]')].map(input => ({ inwardKg: Number(input.value) }));
      } else if (action === 'qc') {
        payload.items = [...form.querySelectorAll('.qc-line')].map(line => ({
          rejectedKg: Number(line.querySelector('[name="rejected"]').value),
          reason: line.querySelector('[name="reason"]').value,
        }));
      } else if (action === 'settle' && order.qc.totalPayablePaise) {
        payload.paymentDate = value(form, 'paymentDate');
        payload.reference = value(form, 'reference');
      }
      submitChange(form, payload);
    };
  }

  function useAction(event) {
    const button = event.target.closest('[data-po][data-action]');
    if (!button || !state) return;
    const order = state.orders.find(item => item.id === Number(button.dataset.po));
    if (!order) return;
    const action = button.dataset.action;
    if (action === 'details') showDetails(order);
    else if (action === 'proof' && order.settlement) showProof(order);
    else if (action === 'print_summary' && order.settlement) printDeliverySummary(order);
    else if (action === 'upload_pod' && order.settlement && state.role === 'vendor'
      && (!order.pods?.length || order.pods[0].status === 'returned')) showPodUpload(order);
    else if (action === 'review_pod' && order.pods?.[0]?.status === 'pending' && state.role === 'team') showPodReview(order);
    else if ((action === 'acknowledge_payment' && canAcknowledgePayment(state.role, order))
      || nextActions[state.role][order.status]?.[0] === action) showAction(action, order);
  }

  $('#raise-po').onclick = showRaise;
  $('#workflow-refresh').onclick = () => load(activeVendor, true);
  dialog.querySelector('.close').onclick = () => dialog.close();
  for (const element of [$('#workflow-rows'), $('#workflow-payments'), $('#workflow-documents'), body]) {
    element.addEventListener('click', useAction);
  }

  return { load, setEnabled };
}
