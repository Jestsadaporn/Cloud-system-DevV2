const grid = document.querySelector('#animal-grid');
const filterButtons = [...document.querySelectorAll('[data-group]')];
const animalStatus = document.querySelector('#animal-status');
const retryAnimals = document.querySelector('#retry-animals');
const dialog = document.querySelector('#animal-dialog');
const template = document.querySelector('#animal-template');
let selectedGroup = 'All';
let profileTrigger;

function setPortrait(image, filename, alt) {
  image.parentElement.classList.remove('image-unavailable');
  image.hidden = false;
  image.alt = alt;
  image.src = 'assets/' + filename;
}

function imageFallback(image) {
  image.hidden = true;
  image.parentElement.classList.add('image-unavailable');
}

function showProfile(animal, trigger) {
  profileTrigger = trigger;
  setPortrait(dialog.querySelector('img'), animal.image, animal.alt);
  for (const field of ['name', 'species', 'scientific', 'guidance', 'care']) {
    document.querySelector('#profile-' + field).textContent = animal[field];
  }
  dialog.showModal();
}

dialog.querySelector('img').addEventListener('error', event => imageFallback(event.target));
dialog.addEventListener('close', () => profileTrigger?.focus());

function filterProfiles() {
  let visible = 0;
  for (const card of grid.children) {
    card.hidden = selectedGroup !== 'All' && card.dataset.animalGroup !== selectedGroup;
    if (!card.hidden) visible++;
  }
  if (grid.children.length) animalStatus.textContent = `${visible} animal ${visible === 1 ? 'profile' : 'profiles'} shown.`;
}

for (const button of filterButtons) {
  button.addEventListener('click', () => {
    selectedGroup = button.dataset.group;
    for (const item of filterButtons) item.setAttribute('aria-pressed', String(item === button));
    filterProfiles();
  });
}

async function loadAnimals() {
  retryAnimals.hidden = true;
  animalStatus.classList.remove('error');
  animalStatus.textContent = 'Loading animal profiles.';
  try {
    const response = await fetch('api/animals');
    if (!response.ok) throw new Error('Could not load profiles');
    const { animals } = await response.json();
    const cards = animals.map(animal => {
      const card = template.content.firstElementChild.cloneNode(true);
      card.dataset.animalGroup = animal.group;
      const image = card.querySelector('img');
      image.addEventListener('error', () => imageFallback(image));
      setPortrait(image, animal.image, animal.alt);
      card.querySelector('h3').textContent = animal.name;
      card.querySelector('.species').textContent = animal.species;
      card.querySelector('.animal-tag').textContent = animal.group;
      card.querySelector('.temperament').textContent = animal.temperament;
      card.querySelector('.guidance').textContent = animal.guidance;
      const trigger = card.querySelector('.profile-button');
      trigger.setAttribute('aria-label', `View ${animal.name}’s profile`);
      trigger.addEventListener('click', () => showProfile(animal, trigger));
      return card;
    });
    grid.replaceChildren(...cards);
    filterProfiles();
  } catch {
    animalStatus.classList.add('error');
    animalStatus.textContent = 'The animal profiles could not load. Please try again.';
    retryAnimals.hidden = false;
  }
}

retryAnimals.addEventListener('click', loadAnimals);
loadAnimals();

const heroImage = new Image();
heroImage.addEventListener('error', () => document.querySelector('.hero').classList.add('image-unavailable'));
heroImage.src = 'assets/hero.webp';

if ('IntersectionObserver' in window && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (entry.isIntersecting) {
        entry.target.classList.add('revealed');
        observer.unobserve(entry.target);
      }
    }
  }, { threshold: .14 });
  document.querySelectorAll('[data-reveal]').forEach(section => observer.observe(section));
}

const form = document.querySelector('#boarding-form');
const submit = document.querySelector('#submit-request');
const status = document.querySelector('#request-status');
const submitLabel = submit.innerHTML;
let submitting = false;
let lastAttempt;

function feedback(state, message) {
  status.dataset.state = state;
  status.textContent = message;
}

function showFieldErrors(errors) {
  let firstInvalid;
  for (const field of form.querySelectorAll('input, textarea')) {
    const message = errors[field.name];
    document.getElementById(field.name + '-error').textContent = message || '';
    if (message) {
      field.setAttribute('aria-invalid', 'true');
      firstInvalid ??= field;
    } else {
      field.removeAttribute('aria-invalid');
    }
  }
  return firstInvalid;
}

form.addEventListener('input', event => {
  const field = event.target;
  if (field.hasAttribute('aria-invalid')) {
    field.removeAttribute('aria-invalid');
    document.getElementById(field.name + '-error').textContent = '';
  }
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submitting) return;

  const controls = [...form.querySelectorAll('input, textarea')];
  const errors = {};
  for (const field of controls) {
    if (field.required && !field.value.trim()) errors[field.name] = 'Complete this field.';
    else if (field.validity.typeMismatch) errors[field.name] = 'Enter a valid email address.';
  }
  const { arrival, departure } = form.elements;
  if (arrival.value && departure.value && departure.value <= arrival.value) {
    errors.departure = 'Departure must be after arrival.';
  }
  const invalid = showFieldErrors(errors);
  if (invalid) {
    feedback('error', 'Check the highlighted fields.');
    invalid.focus();
    return;
  }

  const body = JSON.stringify(Object.fromEntries(new FormData(form)));
  if (lastAttempt?.body !== body) {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    lastAttempt = { body, key: Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('') };
  }

  submitting = true;
  submit.disabled = true;
  controls.forEach(field => { field.readOnly = true; });
  submit.textContent = 'Sending request…';
  feedback('loading', 'Sending your request for staff review.');
  let focusTarget = status;
  try {
    const response = await fetch('api/boarding-requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': lastAttempt.key },
      body,
      signal: AbortSignal.timeout(12000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      focusTarget = showFieldErrors(result.fields || {}) || status;
      feedback('error', result.message || 'The request could not be sent. Please try again.');
    } else {
      form.reset();
      lastAttempt = undefined;
      feedback('success', `Reference ${result.reference} · ${result.status}. Availability has yet to be confirmed.`);
    }
  } catch {
    feedback('error', 'The connection was interrupted. Retry with the same details to check whether your request was saved.');
  } finally {
    submitting = false;
    submit.disabled = false;
    controls.forEach(field => { field.readOnly = false; });
    submit.innerHTML = submitLabel;
    focusTarget.focus();
  }
});
submit.disabled = false;
