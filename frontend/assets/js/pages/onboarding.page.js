import { createQuestionnaireState } from '../components/questionnaireWizard.js';
import {
  COMFORT_LEVEL_LABELS,
  DESIRED_FEELINGS_LABELS,
  FREQUENT_OCCASIONS_LABELS,
  PREFERRED_FITS_LABELS,
  ROUTES,
  getColorLabel,
  getStyleLabel,
} from '../config.js';
import { requireAuthenticatedPage } from '../core/authGuard.js';
import {
  clear,
  clearFormAlert,
  createColorDot,
  el,
  setButtonLoading,
  showFormAlert,
} from '../core/ui.js';
import {
  getProfile,
  getQuestionnaire,
  skipOnboarding,
  submitQuestionnaireResponses,
} from '../services/profile.service.js';

function renderProfileSummary(container, profile) {
  clear(container);
  const prefs = profile?.declaredPreferences || {};

  const rows = [
    {
      title: 'Estilo principal',
      content: el('span', {
        className: 'badge badge-primary',
        style: 'font-size: var(--text-sm); padding: 0.4rem 0.9rem;',
        text: getStyleLabel(profile?.mainStyle),
      }),
    },
  ];

  if (Array.isArray(profile?.secondaryStyles) && profile.secondaryStyles.length > 0) {
    rows.push({
      title: 'Estilos secundarios',
      content: el(
        'div',
        { className: 'chip-group' },
        profile.secondaryStyles.map((s) =>
          el('span', { className: 'chip chip-readonly', text: getStyleLabel(s) })
        )
      ),
    });
  }

  if (Array.isArray(prefs.desiredFeelings) && prefs.desiredFeelings.length > 0) {
    rows.push({
      title: 'Sensaciones deseadas',
      content: el(
        'div',
        { className: 'chip-group' },
        prefs.desiredFeelings.map((f) =>
          el('span', { className: 'chip chip-readonly', text: DESIRED_FEELINGS_LABELS[f] || f })
        )
      ),
    });
  }

  if (Array.isArray(prefs.preferredColors) && prefs.preferredColors.length > 0) {
    rows.push({
      title: 'Colores favoritos',
      content: el(
        'div',
        { className: 'chip-group' },
        prefs.preferredColors.map((c) =>
          el('span', { className: 'chip chip-readonly' }, [
            createColorDot(c),
            el('span', { text: getColorLabel(c) }),
          ])
        )
      ),
    });
  }

  if (Array.isArray(prefs.avoidedColors) && prefs.avoidedColors.length > 0) {
    rows.push({
      title: 'Colores evitados',
      content: el(
        'div',
        { className: 'chip-group' },
        prefs.avoidedColors.map((c) =>
          el('span', { className: 'chip chip-readonly' }, [
            createColorDot(c),
            el('span', { text: getColorLabel(c) }),
          ])
        )
      ),
    });
  }

  if (Array.isArray(prefs.avoidedStyles) && prefs.avoidedStyles.length > 0) {
    rows.push({
      title: 'Estilos evitados',
      content: el(
        'div',
        { className: 'chip-group' },
        prefs.avoidedStyles.map((s) =>
          el('span', { className: 'chip chip-readonly', text: getStyleLabel(s) })
        )
      ),
    });
  }

  if (prefs.comfortLevel) {
    rows.push({
      title: 'Importancia de la comodidad',
      content: el('p', {
        className: 'text-sm text-muted',
        text: COMFORT_LEVEL_LABELS[prefs.comfortLevel] || prefs.comfortLevel,
      }),
    });
  }

  if (Array.isArray(prefs.preferredFits) && prefs.preferredFits.length > 0) {
    rows.push({
      title: 'Cortes y ajustes preferidos',
      content: el(
        'div',
        { className: 'chip-group' },
        prefs.preferredFits.map((fit) =>
          el('span', { className: 'chip chip-readonly', text: PREFERRED_FITS_LABELS[fit] || fit })
        )
      ),
    });
  }

  if (Array.isArray(prefs.frequentOccasions) && prefs.frequentOccasions.length > 0) {
    rows.push({
      title: 'Ocasiones frecuentes',
      content: el(
        'div',
        { className: 'chip-group' },
        prefs.frequentOccasions.map((o) =>
          el('span', { className: 'chip chip-readonly', text: FREQUENT_OCCASIONS_LABELS[o] || o })
        )
      ),
    });
  }

  if (prefs.avoidedDetails) {
    rows.push({
      title: 'Detalles o prendas a evitar',
      content: el('p', { className: 'text-sm text-muted', text: prefs.avoidedDetails }),
    });
  }

  if (prefs.styleGoal) {
    rows.push({
      title: 'Objetivo de estilo',
      content: el('p', { className: 'text-sm text-muted', text: prefs.styleGoal }),
    });
  }

  for (const row of rows) {
    container.appendChild(
      el('div', { className: 'card-tonal stack-sm', style: 'padding: var(--space-4);' }, [
        el('span', { className: 'text-xs eyebrow', text: row.title }),
        row.content,
      ])
    );
  }
}

async function init() {
  const user = await requireAuthenticatedPage({ allowPendingOnboarding: true });
  if (!user) return;

  const alertEl = document.getElementById('onboarding-alert');
  const stepBadge = document.getElementById('onboarding-step-badge');
  const welcomeHeading = document.getElementById('welcome-heading');

  const stepWelcome = document.getElementById('step-welcome');
  const stepQuestionnaire = document.getElementById('step-questionnaire');
  const stepSummary = document.getElementById('step-summary');
  const stepComplete = document.getElementById('step-complete');

  const btnSkip = document.getElementById('btn-skip-onboarding');
  const btnSkipQuiz = document.getElementById('btn-skip-from-quiz');
  const btnStart = document.getElementById('btn-start-questionnaire');
  const btnPrev = document.getElementById('btn-q-prev');
  const btnNext = document.getElementById('btn-q-next');
  const btnSubmit = document.getElementById('btn-q-submit');
  const btnToComplete = document.getElementById('btn-to-complete');

  const qCounter = document.getElementById('q-counter');
  const qProgressbar = document.getElementById('q-progressbar');
  const qProgressFill = document.getElementById('q-progress-fill');
  const qContainer = document.getElementById('q-container');
  const qInlineError = document.getElementById('q-inline-error');
  const summaryContent = document.getElementById('summary-content');

  welcomeHeading.textContent = `¡Hola, ${user.name}! Vamos a conocer tu estilo.`;

  let wizard = null;
  let currentIndex = 0;

  function showStep(stepNumber) {
    stepWelcome.hidden = stepNumber !== 1;
    stepQuestionnaire.hidden = stepNumber !== 2;
    stepSummary.hidden = stepNumber !== 3;
    stepComplete.hidden = stepNumber !== 4;
    stepBadge.textContent = `Paso ${stepNumber} de 4`;
    clearFormAlert(alertEl);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderCurrentQuestion() {
    if (!wizard) return;
    const total = wizard.questions.length;
    const question = wizard.questions[currentIndex];
    const pct = Math.round(((currentIndex + 1) / total) * 100);

    qCounter.textContent = `Pregunta ${currentIndex + 1} de ${total}`;
    qProgressFill.style.width = `${pct}%`;
    qProgressbar.setAttribute('aria-valuenow', String(pct));

    clearFormAlert(qInlineError);
    wizard.renderQuestion(qContainer, question, {
      onChange: () => clearFormAlert(qInlineError),
    });

    btnPrev.disabled = currentIndex === 0;
    const isLast = currentIndex === total - 1;
    btnNext.hidden = isLast;
    btnSubmit.hidden = !isLast;
  }

  async function handleSkip(triggerBtn) {
    clearFormAlert(alertEl);
    setButtonLoading(triggerBtn, true, 'Omitiendo...');
    try {
      await skipOnboarding();
      window.location.replace(ROUTES.DASHBOARD);
    } catch (err) {
      showFormAlert(alertEl, err.message, 'error');
      setButtonLoading(triggerBtn, false);
    }
  }

  btnSkip.addEventListener('click', () => handleSkip(btnSkip));
  btnSkipQuiz.addEventListener('click', () => handleSkip(btnSkipQuiz));

  btnStart.addEventListener('click', async () => {
    clearFormAlert(alertEl);
    setButtonLoading(btnStart, true, 'Cargando cuestionario...');
    try {
      const questionnaireDto = await getQuestionnaire();
      wizard = createQuestionnaireState(questionnaireDto);
      currentIndex = 0;
      showStep(2);
      renderCurrentQuestion();
    } catch (err) {
      showFormAlert(alertEl, err.message, 'error');
    } finally {
      setButtonLoading(btnStart, false);
    }
  });

  btnPrev.addEventListener('click', () => {
    if (currentIndex > 0) {
      currentIndex -= 1;
      renderCurrentQuestion();
    }
  });

  btnNext.addEventListener('click', () => {
    if (!wizard) return;
    const currentQ = wizard.questions[currentIndex];
    const errMsg = wizard.validateQuestion(currentQ);
    if (errMsg) {
      showFormAlert(qInlineError, errMsg, 'error');
      return;
    }
    if (currentIndex < wizard.questions.length - 1) {
      currentIndex += 1;
      renderCurrentQuestion();
    }
  });

  btnSubmit.addEventListener('click', async () => {
    if (!wizard) return;
    clearFormAlert(qInlineError);
    clearFormAlert(alertEl);

    const validationIssue = wizard.validateAll();
    if (validationIssue) {
      currentIndex = validationIssue.index;
      renderCurrentQuestion();
      showFormAlert(qInlineError, validationIssue.message, 'error');
      return;
    }

    const payload = wizard.buildSubmissionPayload();
    setButtonLoading(btnSubmit, true, 'Guardando...');
    try {
      await submitQuestionnaireResponses(payload);
      const savedProfile = await getProfile();
      renderProfileSummary(summaryContent, savedProfile);
      showStep(3);
    } catch (err) {
      const detailMsg = err.details?.[0]?.message || err.message;
      showFormAlert(qInlineError, detailMsg, 'error');
    } finally {
      setButtonLoading(btnSubmit, false);
    }
  });

  btnToComplete.addEventListener('click', () => {
    showStep(4);
  });
}

init();
