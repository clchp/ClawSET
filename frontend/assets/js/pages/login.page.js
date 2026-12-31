import { redirectIfAuthenticated, resolvePostAuthRoute } from '../core/authGuard.js';
import {
  applyApiValidationErrors,
  bindPasswordToggles,
  clearFieldErrors,
  clearFormAlert,
  setButtonLoading,
  setFieldError,
  showFormAlert,
} from '../core/ui.js';
import { loginUser } from '../services/auth.service.js';

async function init() {
  const redirected = await redirectIfAuthenticated();
  if (redirected) return;

  bindPasswordToggles();

  const form = document.getElementById('login-form');
  const alertEl = document.getElementById('login-alert');
  const submitBtn = document.getElementById('login-submit');

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearFieldErrors(form);
    clearFormAlert(alertEl);

    const email = form.email.value.trim();
    // Nunca aplicar trim() a la contraseña
    const password = form.password.value;

    let hasClientError = false;
    if (!email) {
      setFieldError(form, 'email', 'Ingresa tu correo electrónico.');
      hasClientError = true;
    }
    if (!password) {
      setFieldError(form, 'password', 'Ingresa tu contraseña.');
      hasClientError = true;
    }
    if (hasClientError) return;

    setButtonLoading(submitBtn, true, 'Iniciando sesión...');
    try {
      const user = await loginUser({ email, password });
      window.location.replace(resolvePostAuthRoute(user));
    } catch (err) {
      const unmatched = applyApiValidationErrors(form, err.details);
      if (err.status === 429) {
        showFormAlert(
          alertEl,
          err.message || 'Demasiados intentos de inicio de sesión. Espera unos minutos e intenta nuevamente.',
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
