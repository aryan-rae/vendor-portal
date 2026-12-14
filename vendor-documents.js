const $ = selector => document.querySelector(selector);
const characters = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => characters[char]);
const dateFormat = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone: 'Asia/Kolkata' });

export function createVendorLibrary() {
  const dialog = $('#vendor-file-dialog');
  const content = $('#vendor-file-body');
  const categoryPicker = $('#library-category');
  const search = $('#library-search');
  const status = $('#library-status');
  let state;
  let currentVendorId = '';
  let pending;

  function render() {
    $('#add-vendor-document').hidden = !state;
    $('.library-controls').hidden = !state;
    $('#library-table').hidden = !state;
    $('#library-vendor').textContent = state ? state.vendorName : 'Business, compliance and commercial files.';
    if (!state) return;
    const labels = new Map(state.categories.map(item => [item.id, item.name]));
    const query = search.value.trim().toLowerCase();
    const docs = state.documents.filter(doc => (
      (!categoryPicker.value || doc.category === categoryPicker.value)
      && [doc.title, labels.get(doc.category), doc.reference, doc.filename].some(value => value?.toLowerCase().includes(query))
    ));
    const vendorQuery = new URLSearchParams({ vendorId: state.vendorId });
    $('#library-rows').innerHTML = docs.map(doc => `<tr>
      <td><b>${esc(doc.title)}</b><br><small>${esc(doc.filename)}</small></td>
      <td>${esc(labels.get(doc.category))}</td><td>${esc(doc.reference || '—')}</td>
      <td>${dateFormat.format(new Date(doc.uploadedAt))}<br><small>${doc.uploadedBy === 'team' ? 'Licious team' : 'Vendor'}</small></td>
      <td><a class="order-link" href="/api/vendor-documents/${doc.id}?${vendorQuery}">Download</a></td>
    </tr>`).join('') || '<tr><td colspan="5">No matching documents.</td></tr>';
  }

  async function load(vendorId, enabled) {
    if (!enabled) {
      pending?.abort();
      state = undefined;
      currentVendorId = '';
      status.textContent = 'The live document library is pending a connection to your document system.';
      render();
      return;
    }
    if (!vendorId || (currentVendorId === vendorId && pending)) return;
    pending?.abort();
    const request = new AbortController();
    pending = request;
    if (currentVendorId !== vendorId) {
      state = undefined;
      search.value = '';
      render();
    }
    currentVendorId = vendorId;
    status.textContent = 'Loading vendor documents…';
    try {
      const response = await fetch(`/api/vendor-documents?${new URLSearchParams({ vendorId })}`, { signal: request.signal });
      if (response.status === 401) return location.assign('/login');
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      const oldCategory = state ? categoryPicker.value : '';
      state = result;
      categoryPicker.replaceChildren(new Option('All categories', ''),
        ...state.categories.map(category => new Option(category.name, category.id)));
      categoryPicker.value = oldCategory;
      status.textContent = '';
      render();
    } catch (error) {
      if (!request.signal.aborted) status.textContent = error.message;
    } finally {
      if (pending === request) pending = undefined;
    }
  }

  function showUpload() {
    const vendorId = state.vendorId;
    const requestId = crypto.randomUUID();
    content.innerHTML = `<h2 id="vendor-file-title">Upload vendor document</h2><p>${esc(state.vendorName)}</p>
      <form class="workflow-form">
        <label>Category<select name="category" required><option value="">Select category</option>
          ${state.categories.map(category => `<option value="${esc(category.id)}">${esc(category.name)}</option>`).join('')}
        </select></label>
        <label>Document title<input name="title" maxlength="120" required></label>
        <label><span id="document-reference-label">Reference (optional)</span><input name="reference" maxlength="100"></label>
        <label>File<input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png" required><small>PDF, JPG or PNG up to 5 MB.</small></label>
        <p class="workflow-error" role="alert"></p>
        <button class="workflow-primary" type="submit">Upload document</button>
      </form>`;
    dialog.showModal();
    const form = content.querySelector('form');
    form.elements.category.onchange = () => {
      $('#document-reference-label').textContent = form.elements.category.value === 'gst' ? 'GSTIN (optional)' : 'Reference (optional)';
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      const feedback = form.querySelector('[role="alert"]');
      button.disabled = true;
      feedback.textContent = '';
      try {
        const data = new FormData(form);
        data.append('requestId', requestId);
        const response = await fetch(`/api/vendor-documents?${new URLSearchParams({ vendorId })}`, { method: 'POST', body: data });
        if (response.status === 401) return location.assign('/login');
        const result = await response.json();
        if (!response.ok) throw new Error(result.error);
        state.documents = [result.document, ...state.documents.filter(doc => doc.id !== result.document.id)];
        search.value = '';
        categoryPicker.value = result.document.category;
        dialog.close();
        status.textContent = 'Document saved.';
        render();
      } catch (error) {
        feedback.textContent = error.message;
        button.disabled = false;
      }
    };
  }

  $('#add-vendor-document').onclick = showUpload;
  dialog.querySelector('.close').onclick = () => dialog.close();
  categoryPicker.onchange = render;
  search.oninput = render;
  return { load };
}
