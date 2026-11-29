// Tiny helpers for building the page. Data is ALWAYS put on the page with textContent or text nodes,
// never innerHTML, so a title like "<img src=x onerror=...>" is shown as plain text and cannot run.

const BOOLEAN_PROPERTIES = new Set(['disabled', 'checked', 'selected', 'hidden', 'required', 'open', 'multiple', 'readOnly']);

// el('button', { type: 'button', class: 'primary', onclick: save }, ['Save'])
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = String(value);
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key === 'value') node.value = String(value);
    else if (BOOLEAN_PROPERTIES.has(key)) node[key] = Boolean(value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (value !== false) node.setAttribute(key, value === true ? '' : String(value));
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  for (const child of [children].flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node, ...children) {
  node.replaceChildren();
  append(node, children);
  return node;
}

// A label tied to its control, so screen readers read it and a click on the label focuses the control.
let fieldCounter = 0;
export function field(labelText, control, { hint } = {}) {
  fieldCounter += 1;
  const id = control.id || `field-${fieldCounter}`;
  control.id = id;
  const wrapper = el('div', { class: 'field' }, [el('label', { for: id, text: labelText }), control]);
  if (hint) {
    const hintId = `${id}-hint`;
    control.setAttribute('aria-describedby', hintId);
    wrapper.append(el('small', { id: hintId, class: 'hint', text: hint }));
  }
  return wrapper;
}

// Status area: kind is 'info' | 'error' | 'success'. Errors use role="alert" so they are announced at once.
export function showMessage(container, kind, message) {
  const live = kind === 'error' ? { role: 'alert' } : { role: 'status' };
  clear(container, message ? el('p', { class: `message ${kind}`, ...live, text: message }) : null);
}

export function loading(container, message = 'Loading…') {
  clear(container, el('p', { class: 'message info', role: 'status', text: message }));
}

export function badge(text, kind = 'neutral') {
  return el('span', { class: `badge ${kind}`, text });
}

export function setTitle(text) {
  document.title = `${text} · Event Ticketing`;
}
