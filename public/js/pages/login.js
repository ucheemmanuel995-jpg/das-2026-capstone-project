// Log in or create an account. After success the person goes back to where they were headed.
import { ApiError, login, signup } from '../api.js';
import { renderHeader } from '../layout.js';
import { getSession, safeNext } from '../session.js';
import { clear, el, field, showMessage } from '../ui.js';

renderHeader('login');
const view = document.getElementById('view');
const next = safeNext(new URLSearchParams(location.search).get('next'));

if (getSession()) {
  clear(view, el('p', { class: 'message info', role: 'status', text: 'You are already logged in.' }), el('p', {}, [el('a', { href: next, text: 'Continue' })]));
} else {
  render('login');
}

function render(mode) {
  const isLogin = mode === 'login';
  const status = el('div', { class: 'message-area' });
  const email = el('input', { type: 'email', name: 'email', autocomplete: 'email', required: true });
  const password = el('input', { type: 'password', name: 'password', autocomplete: isLogin ? 'current-password' : 'new-password', required: true });
  const name = el('input', { type: 'text', name: 'name', autocomplete: 'name', maxlength: 100 });
  const role = el('select', { name: 'role' }, [
    el('option', { value: 'attendee', text: 'Attendee (buy tickets)' }),
    el('option', { value: 'organizer', text: 'Organizer (run events)' }),
  ]);
  const submit = el('button', { type: 'submit', class: 'primary', text: isLogin ? 'Log in' : 'Create account' });

  const form = el('form', { class: 'stack-form', novalidate: true }, [
    field('Email', email),
    field('Password', password, isLogin ? {} : { hint: '8 to 128 characters' }),
    isLogin ? null : field('Your name (optional)', name),
    isLogin ? null : field('I want to', role),
    submit,
  ]);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!email.value.trim() || !password.value) {
      showMessage(status, 'error', 'Enter your email and password.');
      return;
    }
    submit.disabled = true;
    showMessage(status, 'info', isLogin ? 'Logging in…' : 'Creating your account…');
    try {
      const body = { email: email.value.trim(), password: password.value };
      if (!isLogin) {
        body.role = role.value;
        if (name.value.trim()) body.name = name.value.trim();
      }
      await (isLogin ? login(body) : signup(body));
      location.href = next;
    } catch (error) {
      showMessage(status, 'error', error instanceof ApiError ? error.message : 'Something went wrong. Try again.');
      password.value = '';
      password.focus();
      submit.disabled = false;
    }
  });

  const switcher = el('button', { type: 'button', text: isLogin ? 'I need an account' : 'I already have an account', onclick: () => render(isLogin ? 'signup' : 'login') });
  clear(view, el('h2', { text: isLogin ? 'Welcome back' : 'Create an account' }), form, status, el('p', {}, [switcher]));
  email.focus();
}
