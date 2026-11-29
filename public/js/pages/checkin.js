// Door check-in for staff: pick the event, then paste or scan a ticket code.
// Scanning uses the browser's own BarcodeDetector where it exists (Chrome, Edge, Android); everywhere else
// the code can be pasted. Every result is shown in words AND colour, never by colour alone.
import { ApiError, checkIn, listEvents } from '../api.js';
import { formatDate } from '../format.js';
import { renderHeader } from '../layout.js';
import { getSession, loginUrl } from '../session.js';
import { clear, el, field, loading, showMessage } from '../ui.js';

renderHeader('checkin');
const view = document.getElementById('view');
const session = getSession();

if (!session) {
  location.href = loginUrl();
} else if (session.user.role !== 'staff') {
  clear(view, el('p', { class: 'message error', role: 'alert', text: 'This page is for door staff.' }));
} else {
  start();
}

async function start() {
  loading(view);
  try {
    const { events } = await listEvents({});
    if (events.length === 0) {
      clear(view, el('p', { text: 'There are no published events to check people in to.' }));
      return;
    }
    render(events);
  } catch (error) {
    clear(view, el('p', { class: 'message error', role: 'alert', text: `Could not load events: ${error.message}` }));
  }
}

const MESSAGES = {
  INVALID_TICKET: 'REJECTED: this code is not valid (forged, edited or not one of ours).',
  TICKET_CANCELLED: 'REJECTED: this booking was cancelled or refunded.',
  TICKET_NOT_PAID: 'REJECTED: this booking has not been paid.',
  RATE_LIMITED: 'Too many scans too fast. Wait a moment and try again.',
};

function render(events) {
  const result = el('div', { class: 'checkin-result', 'aria-live': 'assertive' });
  const eventSelect = el('select', { name: 'event' }, events.map((event) => el('option', { value: event.id, text: `${event.title} · ${formatDate(event.startsAt)}` })));
  const code = el('input', { type: 'text', name: 'code', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', maxlength: 300 });
  const submit = el('button', { type: 'submit', class: 'primary', text: 'Check in' });

  async function scan(value) {
    const text = value.trim();
    if (!text) {
      showMessage(result, 'error', 'Paste or scan a ticket code first.');
      return;
    }
    submit.disabled = true;
    showMessage(result, 'info', 'Checking…');
    try {
      const { ticket } = await checkIn({ code: text, eventId: eventSelect.value });
      showMessage(result, 'success', `ADMIT ${ticket.quantity} ${ticket.quantity === 1 ? 'person' : 'people'}: ${ticket.tierName}, ${ticket.event.title}. Reference ${ticket.reference}.`);
      code.value = '';
    } catch (error) {
      let message = MESSAGES[error.code] ?? error.message;
      if (error.code === 'DUPLICATE_SCAN') message = `REJECTED: already used at ${formatDate(error.details?.checkedInAt)}.`;
      if (error.code === 'WRONG_EVENT') message = `REJECTED: this ticket is for another event (${error.details?.ticket?.event?.title ?? 'unknown'}).`;
      if (error.code === 'FORBIDDEN' || error.code === 'UNAUTHENTICATED') message = 'You need a staff login to check people in.';
      showMessage(result, 'error', error instanceof ApiError ? message : 'Something went wrong. Try again.');
    } finally {
      submit.disabled = false;
      code.focus();
    }
  }

  const form = el('form', { class: 'stack-form', novalidate: true }, [field('Event at this door', eventSelect), field('Ticket code', code, { hint: 'Paste the code or use the camera' }), submit]);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    scan(code.value);
  });

  const camera = el('div', { class: 'camera-area' });
  if ('BarcodeDetector' in window && navigator.mediaDevices?.getUserMedia) {
    camera.append(el('button', { type: 'button', text: 'Scan with the camera', onclick: () => startCamera(camera, scan) }));
  } else {
    camera.append(el('p', { class: 'meta', text: 'This browser cannot scan with the camera. Paste the code instead.' }));
  }
  clear(view, form, camera, result);
  code.focus();
}

async function startCamera(area, onCode) {
  const video = el('video', { playsinline: true, muted: true, 'aria-label': 'Camera view' });
  const stop = el('button', { type: 'button', text: 'Stop camera' });
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch {
    clear(area, el('p', { class: 'message error', role: 'alert', text: 'The camera is not available. Paste the code instead.' }));
    return;
  }
  video.srcObject = stream;
  await video.play();
  clear(area, video, stop);
  const detector = new BarcodeDetector({ formats: ['qr_code'] });
  let last = '';
  let running = true;
  stop.onclick = () => {
    running = false;
    stream.getTracks().forEach((track) => track.stop());
    clear(area);
  };
  const loop = async () => {
    if (!running) return;
    try {
      const [found] = await detector.detect(video);
      if (found && found.rawValue !== last) {
        last = found.rawValue;
        await onCode(found.rawValue);
      }
    } catch {
      /* a frame that cannot be read is skipped */
    }
    setTimeout(loop, 400);
  };
  loop();
}
