import { PASSWORD_RULES, ROUTES } from '../config.js';
import { redirectIfAuthenticated } from '../core/authGuard.js';
import {
  applyApiValidationErrors,
  bindPasswordToggles,
  clearFieldErrors,
  clearFormAlert,
  setButtonLoading,
  setFieldError,
  showFormAlert,
} from '../core/ui.js';
import { registerUser } from '../services/auth.service.js';

async function init() {
  const redirected = await redirectIfAuthenticated();
  if (redirected) return;

  bindPasswordToggles();

  const form = document.getElementById('register-form');
  const alertEl = document.getElementById('register-alert');
  const submitBtn = document.getElementById('register-submit');
  const passwordInput = document.getElementById('register-password');
  const lengthBadge = document.getElementById('password-length-badge');

  passwordInput.addEventListener('input', () => {
    const len = passwordInput.value.length;
    lengthBadge.textContent = `${len} / ${PASSWORD_RULES.MIN_LENGTH}+`;
    lengthBadge.style.color =
      len >= PASSWORD_RULES.MIN_LENGTH && len <= PASSWORD_RULES.MAX_LENGTH
        ? 'var(--color-success)'
        : 'var(--color-outline)';
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    clearFormAlert(alertEl);

    const name = form.name.value.trim();
    const lastName = form.lastName.value.trim();
    const email = form.email.value.trim();
    // Política oficial: nunca aplicar trim() a la contraseña
    const password = form.password.value;
    const confirmPassword = form.confirmPassword.value;

    let hasClientError = false;
    if (!name) {
      setFieldError(form, 'name', 'El nombre es obligatorio.');
      hasClientError = true;
    }
    if (!lastName) {
      setFieldError(form, 'lastName', 'El apellido es obligatorio.');
      hasClientError = true;
    }
    if (!email) {
      setFieldError(form, 'email', 'El correo electrónico es obligatorio.');
      hasClientError = true;
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFieldError(form, 'email', 'Ingresa un correo electrónico con formato válido.');
      hasClientError = true;
    }
    if (password.length < PASSWORD_RULES.MIN_LENGTH) {
      setFieldError(
        form,
        'password',
        `La contraseña debe tener al menos ${PASSWORD_RULES.MIN_LENGTH} caracteres.`
      );
      hasClientError = true;
    } else if (password.length > PASSWORD_RULES.MAX_LENGTH) {
      setFieldError(
        form,
        'password',
        `La contraseña no puede superar los ${PASSWORD_RULES.MAX_LENGTH} caracteres.`
      );
      hasClientError = true;
    }
    if (confirmPassword !== password) {
      setFieldError(form, 'confirmPassword', 'Las contraseñas no coinciden.');
      hasClientError = true;
    }

    if (hasClientError) return;

    setButtonLoading(submitBtn, true, 'Creando cuenta...');
    try {
      await registerUser({ name, lastName, email, password });
      window.location.replace(ROUTES.ONBOARDING);
    } catch (err) {
      const unmatched = applyApiValidationErrors(form, err.details);
      if (err.code === 'EMAIL_ALREADY_REGISTERED') {
        setFieldError(form, 'email', err.message);
        showFormAlert(alertEl, err.message, 'error');
      } else if (err.status === 429) {
        showFormAlert(
          alertEl,
          err.message || 'Demasiados intentos de registro. Espera unos minutos e intenta nuevamente.',
          'warning'
        );
      } else if (unmatched.length > 0 || !err.details?.length) {
        showFormAlert(alertEl, unmatched[0] || err.message, 'error');
      }
    } finally {
      setButtonLoading(submitBtn, false);
    }
  });
}

init();
