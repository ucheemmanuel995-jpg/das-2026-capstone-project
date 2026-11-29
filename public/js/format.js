// All number and date formatting lives here, so a price looks the same on every page.

// Money is whole cents everywhere. 250000 -> "₦2,500", 250050 -> "₦2,500.50", 0 -> "Free".
export function formatMoney(cents, { freeLabel = 'Free' } = {}) {
  if (!Number.isInteger(cents) || cents < 0) throw new TypeError('Money must be a whole number of cents, 0 or more');
  if (cents === 0) return freeLabel;
  const naira = Math.floor(cents / 100);
  const kobo = cents % 100;
  const grouped = String(naira).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `₦${grouped}${kobo === 0 ? '' : `.${String(kobo).padStart(2, '0')}`}`;
}

// What a person types in a "maximum price" box (whole naira) -> cents. Returns null when it is empty.
export function nairaToCents(text) {
  const trimmed = String(text ?? '').trim();
  if (trimmed === '') return null;
  if (!/^\d{1,12}$/.test(trimmed)) throw new RangeError('Enter a whole number of naira, for example 5000');
  return Number(trimmed) * 100;
}

// Seconds left -> "09:05" (never negative).
export function formatCountdown(milliseconds) {
  const total = Math.max(0, Math.ceil(milliseconds / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function formatDate(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return String(iso);
  return date.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

export function plural(count, singular, pluralForm = `${singular}s`) {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}
