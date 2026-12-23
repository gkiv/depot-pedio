// =====================================================================
//  Depot Πεδίο: οι οθόνες της εφαρμογής του κινητού.
//
//  Ροή:  πακέτο από το laptop -> δουλειά στην αυλή (χωρίς σήμα) -> Εξαγωγή
//
//  Τρεις οθόνες, με «διεύθυνση» μετά το # (δεν χρειάζεται server):
//    #/            λίστα μονάδων
//    #/unit/42     μία μονάδα: φωτογραφίες, εξοπλισμός, σημείωση
//    #/new         νέα μονάδα (είναι στην αυλή αλλά όχι στη λίστα)
//    #/check/42    έλεγχος (handover) με ζημιές και φωτογραφίες
//    #/export      εξαγωγή προς το laptop
//    #/package     φόρτωση πακέτου, ρυθμίσεις
//
//  ΑΣΦΑΛΕΙΑ: η εφαρμογή ΔΕΝ στέλνει τίποτα στο internet. Ό,τι φεύγει από το
//  κινητό φεύγει μόνο όταν ΕΣΥ πατήσεις «Εξαγωγή» και διαλέξεις πού.
//  Κάθε κείμενο από το πακέτο μπαίνει στη σελίδα μέσω escapeHtml().
// =====================================================================

import * as db from './db.js';
import {
  allUnits, buildExport, countBy, countByKind, countEach, escapeHtml as h, exportFileName, fitWithin, INSPECTION_TYPES,
  inspectionPayload, inspectionProblem, inspectionSummary, installedNow, matchKey, missingNow, newId,
  newInspectionDraft, newLocalUnitId, newUnitCheck, oldestPendingHours, openChecks, pendingFor, resolveSerial, searchUnits,
  shortDateTime, suggestedStatus, suggestions, UNIT_STATUSES, validatePackage,
} from './logic.js';

const APP_VERSION = '0.17.0';
const PHOTO_MAX_SIDE = 1600;   // pixels: αρκετό για να διαβάζεται μια ετικέτα
const PHOTO_QUALITY = 0.8;     // JPEG: ~300-500 KB ανά φωτογραφία
const LIST_LIMIT = 150;        // πόσες μονάδες δείχνουμε μαζί (για ταχύτητα)

const state = {
  pkg: null,
  actions: [],
  filter: { query: '', facilityId: null, onlyMissing: false, unitType: null, sizeType: null, onlyChecks: false },
  newUnitCode: '',          // ό,τι είχες γράψει στην αναζήτηση, για τη «Νέα μονάδα»
  lastFacilityId: null,     // το depot της τελευταίας νέας μονάδας
  check: null,              // ο έλεγχος που γράφεις τώρα (σώζεται και στο κινητό, μήπως κλείσει η εφαρμογή)
  photoCategory: 'GENERAL', // v0.17: πού πάνε οι φωτογραφίες μονάδας: GENERAL (γενικές) ή CLEANING (καθαρισμού)
  persisted: null,
  busy: false,
};

const app = document.getElementById('app');
const toastBox = document.getElementById('toast');

// ================================================================ εκκίνηση

async function start() {
  try {
    state.pkg = (await db.getMeta('package')) ?? null;
    state.actions = await db.allActions();
    state.check = (await db.getMeta('checkDraft')) ?? null;
  } catch (error) {
    app.innerHTML = '<div class="alert alert-danger">Δεν ανοίγει η αποθήκευση του κινητού: '
      + h(error?.message) + '</div>';
    return;
  }
  await askForPersistentStorage();
  window.addEventListener('hashchange', render);
  app.addEventListener('click', onClick);
  app.addEventListener('input', onInput);
  app.addEventListener('change', onChange);
  render();
  registerServiceWorker();
}

/** Ζητάμε από το iOS να ΜΗΝ σβήσει μόνο του τα δεδομένα όταν θέλει χώρο. */
async function askForPersistentStorage() {
  if (!navigator.storage?.persist) {
    return;
  }
  try {
    state.persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
  } catch {
    state.persisted = null;
  }
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) {
    return;
  }
  // Αν ανέβει νέα έκδοση της εφαρμογής, ξαναφορτώνουμε μία φορά για να πάρουμε τα νέα αρχεία
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded) {
      reloaded = true;
      location.reload();
    }
  });
  navigator.serviceWorker.register('./sw.js').catch(() => {
    // Χωρίς service worker δουλεύει κανονικά όσο έχεις σήμα· απλώς όχι offline.
  });
}

// ================================================================ «δρομολόγηση»

function route() {
  const [page, id] = location.hash.replace(/^#\/?/, '').split('/');
  return { page: page || 'units', id };
}

function render() {
  const { page, id } = route();
  if (!state.pkg && page !== 'export') {
    renderPackagePage();
  } else if (page === 'unit') {
    renderUnitPage(Number(id));
  } else if (page === 'new') {
    renderNewUnitPage();
  } else if (page === 'check') {
    renderCheckPage(Number(id));
  } else if (page === 'export') {
    renderExportPage();
  } else if (page === 'package') {
    renderPackagePage();
  } else {
    renderUnitsPage();
  }
  updateTabs(state.pkg ? page : 'package');
}

function updateTabs(page) {
  const current = ['unit', 'new', 'check'].includes(page) ? 'units' : page;
  for (const tab of document.querySelectorAll('[data-tab]')) {
    tab.classList.toggle('active', tab.dataset.tab === current);
  }
  const waiting = state.actions.filter((a) => !a.exportedAt).length;
  const badge = document.getElementById('pending-badge');
  badge.textContent = waiting > 0 ? String(waiting) : '';
  badge.hidden = waiting === 0;
}

// ================================================================ οθόνη: μονάδες

function renderUnitsPage() {
  const { pkg } = state;
  const missingCount = searchUnits(pkg, state.actions, { onlyMissing: true }).length;
  const checksCount = searchUnits(pkg, state.actions, { onlyChecks: true }).length;
  // Φίλτρα «είδος» και «κωδικός τύπου»: μετράνε μέσα στην εγκατάσταση που διάλεξες
  const inFacility = searchUnits(pkg, state.actions, { facilityId: state.filter.facilityId });
  const typeCounts = new Map(countBy(inFacility, 'type'));
  const ofType = state.filter.unitType ? inFacility.filter((u) => u.type === state.filter.unitType) : inFacility;
  const sizeCounts = countBy(ofType, 'sizeType');
  if (state.filter.sizeType && !sizeCounts.some(([size]) => size === state.filter.sizeType)) {
    state.filter.sizeType = null; // π.χ. άλλαξες εγκατάσταση και εκεί δεν υπάρχει
  }
  const types = (pkg.unitTypes ?? []).filter((t) => typeCounts.has(t.code));
  app.innerHTML = `
    <header class="bar">
      <h1>Μονάδες</h1>
      <span class="muted">πακέτο ${h(shortDateTime(pkg.generatedAt))}</span>
    </header>
    ${warnings()}
    <input id="q" class="search" type="search" placeholder="Κωδικός ή τελευταία ψηφία"
           autocomplete="off" autocapitalize="characters" spellcheck="false" value="${h(state.filter.query)}">
    <button type="button" class="btn btn-small btn-new" data-action="new-unit">➕ Νέα μονάδα (δεν είναι στη λίστα)</button>
    <div class="chips">
      <button type="button" class="chip ${state.filter.facilityId == null ? 'active' : ''}" data-facility="">Όλα</button>
      ${pkg.facilities.map((f) => `
        <button type="button" class="chip ${state.filter.facilityId === f.id ? 'active' : ''}"
                data-facility="${f.id}">${h(f.name)}</button>`).join('')}
    </div>
    ${types.length > 1 || state.filter.unitType ? `
    <div class="chips">
      <button type="button" class="chip ${state.filter.unitType == null ? 'active' : ''}" data-unit-type="">Όλα τα είδη · ${inFacility.length}</button>
      ${types.map((t) => `
        <button type="button" class="chip ${state.filter.unitType === t.code ? 'active' : ''}"
                data-unit-type="${h(t.code)}">${h(t.icon)} ${h(t.plural ?? t.label)} · ${typeCounts.get(t.code)}</button>`).join('')}
    </div>` : ''}
    ${sizeCounts.length > 1 || state.filter.sizeType ? `
    <select id="size-filter" class="select-filter" aria-label="Κωδικός τύπου">
      <option value="">Όλοι οι κωδικοί τύπου</option>
      ${sizeCounts.map(([size, n]) => `
        <option value="${h(size)}" ${state.filter.sizeType === size ? 'selected' : ''}>${h(size)} · ${n}</option>`).join('')}
    </select>` : ''}
    <div class="chips">
      <button type="button" class="chip chip-warn ${state.filter.onlyMissing ? 'active' : ''}" data-missing>
        ⚠ Λείπει εξοπλισμός (${missingCount})</button>
      ${checksCount || state.filter.onlyChecks ? `
      <button type="button" class="chip chip-check ${state.filter.onlyChecks ? 'active' : ''}" data-checks>
        🔎 Προς έλεγχο (${checksCount})</button>` : ''}
    </div>
    <ul class="list" id="unit-list"></ul>`;
  renderUnitList();
}

/** Μόνο η λίστα (όχι όλη η σελίδα), για να μη χάνεται το πληκτρολόγιο όσο γράφεις. */
function renderUnitList() {
  const list = document.getElementById('unit-list');
  if (!list) {
    return;
  }
  const units = searchUnits(state.pkg, state.actions, state.filter);
  if (units.length === 0) {
    const typed = matchKey(state.filter.query);
    list.innerHTML = '<li class="empty">Καμία μονάδα.</li>'
      + (typed.length >= 3 ? `<li><button type="button" class="btn btn-primary btn-big" data-action="new-unit">
          ➕ Νέα μονάδα «${h(typed)}»</button></li>` : '');
    return;
  }
  const label = typeLabels();
  list.innerHTML = units.slice(0, LIST_LIMIT).map((u) => {
    const missing = missingNow(u, state.actions);
    const pending = pendingFor(u, state.actions).filter((a) => !a.exportedAt).length;
    return `
      <li><a class="row" href="#/unit/${u.id}">
        <span class="row-icon">${h(u.icon)}</span>
        <span class="row-main">
          <span class="row-code">${h(u.code)}</span>
          <span class="row-sub">${h([u.facility, u.location, u.sizeType].filter(Boolean).join(' · '))}</span>
        </span>
        <span class="row-badges">
          ${u.isNew ? '<span class="badge badge-info">➕ νέα</span>' : ''}
          ${openChecks(u, state.actions, state.pkg.generatedAt).length ? '<span class="badge badge-check">🔎 έλεγχος</span>' : ''}
          ${countEach(missing).map(([t, n]) => `<span class="badge badge-warn">${h(label[t] ?? t)}${n > 1 ? ' ×' + n : ''}</span>`).join('')}
          ${pending ? `<span class="badge badge-info">⏳ ${pending}</span>` : ''}
        </span>
      </a></li>`;
  }).join('')
    + (units.length > LIST_LIMIT
      ? `<li class="empty">+${units.length - LIST_LIMIT} ακόμα. Γράψε ψηφία για να βρεις.</li>` : '');
}

function warnings() {
  const parts = [];
  if (navigator.standalone === false) {
    parts.push(`<div class="alert alert-warn">Άνοιξε την εφαρμογή από το εικονίδιο στην οθόνη Αφετηρίας
      (Safari → Κοινοποίηση → «Προσθήκη στην οθόνη Αφετηρίας»). Μέσα στο Safari τα δεδομένα μπορεί να σβηστούν.</div>`);
  }
  const hours = oldestPendingHours(state.actions, new Date());
  if (hours != null && hours > 12) {
    parts.push(`<a class="alert alert-warn" href="#/export">⚠ Έχεις ενέργειες που δεν έχουν περάσει στο laptop
      εδώ και ${Math.floor(hours)} ώρες. Κάνε Εξαγωγή →</a>`);
  }
  const packageAge = (Date.now() - Date.parse(state.pkg.generatedAt)) / 86_400_000;
  if (packageAge > 3) {
    parts.push(`<a class="alert alert-info" href="#/package">Το πακέτο είναι ${Math.floor(packageAge)} ημερών.
      Φόρτωσε καινούργιο για σωστές ελλείψεις →</a>`);
  }
  return parts.join('');
}

function typeLabels() {
  return Object.fromEntries(state.pkg.equipmentTypes.map((t) => [t.code, t.label]));
}

// ================================================================ οθόνη: μία μονάδα

function findUnit(id) {
  return allUnits(state.pkg, state.actions).find((u) => u.id === id);
}

function renderUnitPage(id) {
  const unit = findUnit(id);
  if (!unit) {
    app.innerHTML = `<a class="back" href="#/">← Μονάδες</a>
      <div class="alert alert-warn">Η μονάδα δεν υπάρχει στο πακέτο. Φόρτωσε καινούργιο πακέτο.</div>`;
    return;
  }
  const label = typeLabels();
  const missing = missingNow(unit, state.actions);
  const installed = installedNow(unit, state.actions);
  const pending = pendingFor(unit, state.actions);
  const photos = pending.filter((a) => a.kind === 'PHOTO');
  const checks = openChecks(unit, state.actions, state.pkg.generatedAt);
  const verified = pending.some((a) => a.kind === 'VERIFY' && !a.exportedAt);

  app.innerHTML = `
    <a class="back" href="#/">← Μονάδες</a>
    <header class="unit-head">
      <h1>${h(unit.icon)} ${h(unit.code)}</h1>
      <p class="muted">${h([unit.typeLabel, unit.facility, unit.location, unit.sizeType].filter(Boolean).join(' · '))}</p>
      ${unit.isNew ? '<p><span class="badge badge-info">➕ Νέα: θα δημιουργηθεί στο laptop με την Εισαγωγή</span></p>' : ''}
      <p>${missing.length
        ? countEach(missing).map(([t, n]) => `<span class="badge badge-warn">Λείπει: ${h(label[t] ?? t)}${n > 1 ? ' ×' + n : ''}</span>`).join(' ')
        : '<span class="badge badge-ok">✓ Πλήρης εξοπλισμός</span>'}</p>
    </header>

    ${checks.length ? `
    <section class="card card-check">
      <h2>🔎 Προς έλεγχο</h2>
      <ul class="plain">${checks.map((c) => `<li>${h(c)}</li>`).join('')}</ul>
      <p class="hint">Δες την ετικέτα κάθε κομματιού: 📷 φωτογραφία με λεζάντα (π.χ. «ετικέτα κλιματιστικού»),
        🔧 τοποθέτηση ό,τι λείπει, και μετά «Διασταυρώθηκε».</p>
      <label for="verify-note">Τι βρήκες</label>
      <textarea id="verify-note" rows="2" maxlength="500" placeholder="π.χ. «σωστά: AC-12 και H-3»"></textarea>
      <button type="button" class="btn btn-primary btn-big" data-action="verify" data-unit="${unit.id}">✓ Διασταυρώθηκε</button>
    </section>` : verified ? `
    <section class="card card-check">
      <h2>🔎 Διασταυρώθηκε</h2>
      <p class="hint">Κλείνει στο laptop με την Εξαγωγή → Εισαγωγή.</p>
    </section>` : ''}

    <section class="card">
      <h2>📋 Έλεγχος / Ζημιές</h2>
      <p class="hint">Handover με ζημιές και φωτογραφίες: πάει στο ιστορικό της μονάδας στο laptop.</p>
      <a class="btn btn-primary btn-big" href="#/check/${unit.id}">${state.check?.unitId === unit.id ? '📋 Συνέχεια ελέγχου' : '📋 Νέος έλεγχος'}</a>
    </section>

    <section class="card">
      <h2>📷 Φωτογραφίες μονάδας</h2>
      <div class="chips" role="group" aria-label="Πού πάνε οι φωτογραφίες">
        <button type="button" class="chip ${state.photoCategory === 'GENERAL' ? 'active' : ''}" data-photo-category="GENERAL">📷 Γενικές</button>
        <button type="button" class="chip chip-clean ${state.photoCategory === 'CLEANING' ? 'active' : ''}" data-photo-category="CLEANING">🧽 Καθαρισμού</button>
      </div>
      <p class="hint">${state.photoCategory === 'CLEANING'
        ? 'Τι θέλει καθάρισμα: πάνε στον καθαριστή μαζί με την εντολή καθαρισμού.'
        : 'Πώς είναι φτιαγμένη (διάταξη, πόρτα, ετικέτες).'} Για ζημιές: 📋 Έλεγχος.</p>
      <input id="caption" type="text" maxlength="200"
             placeholder="${state.photoCategory === 'CLEANING' ? 'Λεζάντα (προαιρετικά), π.χ. «πάτωμα»' : 'Λεζάντα (προαιρετικά), π.χ. «πόρτα»'}">
      <label class="btn btn-primary btn-big">
        ${state.photoCategory === 'CLEANING' ? '🧽 Τράβηξε / διάλεξε (καθαρισμού)' : '📷 Τράβηξε / διάλεξε'}
        <input id="photo-input" class="visually-hidden" type="file" accept="image/*" multiple>
      </label>
      <div class="thumbs">
        ${photos.map((p) => `
          <figure class="thumb">
            <img src="${h(p.data)}" alt="${h(p.caption ?? 'φωτογραφία')}">
            <figcaption>${p.category === 'CLEANING' ? '🧽 ' : ''}${h(p.caption ?? '')}</figcaption>
          </figure>`).join('')}
      </div>
    </section>

    <section class="card">
      <h2>🔧 Εξοπλισμός</h2>
      <ul class="plain">
        ${installed.length ? installed.map((e) => `
          <li>${h(label[e.type] ?? e.label ?? 'Εξοπλισμός')} <strong>${h(e.serial ?? '')}</strong>
              ${e.pending ? '<span class="badge badge-info">⏳ από το κινητό</span>' : ''}</li>`).join('')
          : '<li class="muted">Τίποτα τοποθετημένο.</li>'}
      </ul>
      ${unit.allowed.length ? `
        <label for="serial">Αριθμός ετικέτας (αρκούν τα τελευταία ψηφία)</label>
        <input id="serial" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false"
               data-unit="${unit.id}" placeholder="π.χ. 0417">
        <div id="install-status"></div>
        <div id="install-suggestions" class="suggestions"></div>`
        : '<p class="muted">Σε αυτό το είδος μονάδας δεν μπαίνει εξοπλισμός.</p>'}
    </section>

    <section class="card">
      <h2>📝 Σημείωση</h2>
      <textarea id="note" rows="3" maxlength="500" placeholder="π.χ. Σπασμένο τζάμι στην πόρτα"></textarea>
      <button type="button" class="btn" data-action="save-note" data-unit="${unit.id}">Αποθήκευση σημείωσης</button>
    </section>

    <section class="card">
      <h2>⏳ Για το laptop <span class="count">${pending.length}</span></h2>
      ${pending.length ? `<ul class="plain">${pending.map((a) => pendingLine(a, label)).join('')}</ul>`
        : '<p class="muted">Τίποτα ακόμα για αυτή τη μονάδα.</p>'}
    </section>`;

  if (unit.allowed.length) {
    updateInstallPanel(unit);
  }
}

function pendingLine(action, label) {
  const what = action.kind === 'PHOTO'
    ? (action.category === 'CLEANING' ? '🧽 Φωτογραφία καθαρισμού' : '📷 Φωτογραφία') + (action.caption ? ': ' + action.caption : '')
    : action.kind === 'INSTALL' ? '🔧 ' + (label[action.equipmentType] ?? 'Εξοπλισμός') + ' ' + action.serial
      : action.kind === 'NEW_UNIT' ? '➕ Νέα μονάδα'
        : action.kind === 'INSPECTION' ? '📋 ' + inspectionSummary(action.inspection)
          : action.kind === 'VERIFY' ? '🔎 Διασταυρώθηκε' + (action.text ? ': ' + action.text : '')
            : '📝 ' + action.text;
  const tail = action.exportedAt
    ? '<span class="badge badge-ok">εξήχθη</span>'
    : `<button type="button" class="btn btn-small" data-undo="${h(action.id)}">Αναίρεση</button>`;
  return `<li class="pending"><span>${h(what)} <span class="muted">${h(shortDateTime(action.at))}</span></span>${tail}</li>`;
}

/** Ξαναγράφει ΜΟΝΟ το κομμάτι «τοποθέτηση», όσο πληκτρολογείς. */
function updateInstallPanel(unit) {
  const input = document.getElementById('serial');
  const statusBox = document.getElementById('install-status');
  const suggestionBox = document.getElementById('install-suggestions');
  if (!input || !statusBox || !suggestionBox) {
    return;
  }
  const typed = input.value;
  const label = typeLabels();
  const result = resolveSerial(state.pkg, unit, typed, state.actions);
  const item = result.item;
  const itemText = item ? `${label[item.type] ?? item.typeLabel} <strong>${h(item.serial)}</strong>` : '';

  const messages = {
    empty: '<p class="hint">Γράψε τα τελευταία ψηφία της ετικέτας ή πάτα ένα από κάτω.</p>',
    one: `<p class="ok">✓ ${itemText} <span class="muted">${h(item?.facility ?? '')}</span></p>
          <button type="button" class="btn btn-primary btn-big" data-action="install" data-unit="${unit.id}"
                  data-serial="${h(item?.serial ?? '')}">🔧 Τοποθέτηση</button>`,
    many: `<p class="warn">Ταιριάζουν ${result.matches?.length}. Γράψε περισσότερα ψηφία ή πάτα ένα από κάτω.</p>`,
    none: `<p class="warn">Δεν είναι στην αποθήκη του πακέτου.</p>
           ${matchKey(typed).length >= 4 ? `<button type="button" class="btn" data-action="install-typed" data-unit="${unit.id}">
             Σημείωσέ το όπως γράφτηκε (θα ελεγχθεί στο laptop)</button>` : ''}`,
    used: '<p class="warn">Αυτό το έβαλες ήδη σήμερα σε μονάδα (δες «Για το laptop»).</p>',
    elsewhere: `<p class="warn">Είναι πάνω στη ${h(result.unitCode)}. Βγάλ' το πρώτα από εκεί (στο laptop).</p>`,
    here: '<p class="ok">Είναι ήδη σε αυτή τη μονάδα.</p>',
    notAllowed: `<p class="warn">${itemText}: δεν μπαίνει σε ${h(unit.typeLabel)}.</p>`,
    full: `<p class="warn">Η μονάδα έχει ήδη ${h(label[item?.type] ?? '')}${(unit.limits?.[item?.type] ?? 1) > 1 ? ' (' + unit.limits[item.type] + ' από ' + unit.limits[item.type] + ')' : ''}. Αν αλλάζει, κάν' το στο laptop.</p>`,
  };
  statusBox.innerHTML = messages[result.status] ?? '';

  const list = suggestions(state.pkg, unit, typed, state.actions);
  suggestionBox.innerHTML = list.map((s) => `
    <button type="button" class="suggestion" data-suggest="${h(s.serial)}">
      <strong>${h(s.serial)}</strong> <span class="muted">${h(label[s.type] ?? s.typeLabel)} · ${h(s.facility ?? '')}</span>
    </button>`).join('');
}

// ================================================================ οθόνη: νέα μονάδα

function renderNewUnitPage() {
  const { pkg } = state;
  if (!pkg.unitTypes?.length) {
    app.innerHTML = `<a class="back" href="#/">← Μονάδες</a>
      <div class="alert alert-warn">Για νέες μονάδες χρειάζεται νεότερο πακέτο. Στο laptop: 📱 Κινητό → Κατέβασε πακέτο,
        και φόρτωσέ το εδώ (📦 Πακέτο).</div>`;
    return;
  }
  const facilityId = state.lastFacilityId ?? state.filter.facilityId ?? pkg.facilities[0]?.id;
  app.innerHTML = `
    <a class="back" href="#/">← Μονάδες</a>
    <header class="unit-head">
      <h1>➕ Νέα μονάδα</h1>
      <p class="hint">Είναι στην αυλή αλλά όχι στη λίστα (π.χ. γύρισε από ενοικίαση και δεν φαίνεται ακόμα στο σύστημα).
        Θα δημιουργηθεί στο laptop με την Εισαγωγή.</p>
    </header>
    <section class="card">
      <label for="new-code">Κωδικός, όπως στην πόρτα</label>
      <input id="new-code" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false"
             maxlength="40" placeholder="π.χ. TSTU1234565" value="${h(state.newUnitCode)}">
      <div id="new-code-status"></div>

      <label>Είδος</label>
      <div class="choices">
        ${pkg.unitTypes.map((t) => `
          <label class="choice"><input type="radio" name="new-type" value="${h(t.code)}">
            <span>${h(t.icon)} ${h(t.label)}</span></label>`).join('')}
      </div>

      <label for="new-facility">Depot</label>
      <select id="new-facility">
        ${pkg.facilities.map((f) => `<option value="${f.id}" ${f.id === facilityId ? 'selected' : ''}>${h(f.name)}</option>`).join('')}
      </select>

      <button type="button" class="btn btn-primary btn-big" data-action="create-unit">➕ Δημιουργία</button>
    </section>`;
  updateNewUnitStatus();
}

/** Ο έλεγχος του κωδικού όσο γράφεις (ψηφίο ελέγχου ISO, αν υπάρχει ήδη). */
function updateNewUnitStatus() {
  const box = document.getElementById('new-code-status');
  if (!box) {
    return null;
  }
  const result = newUnitCheck(state.pkg, state.actions, document.getElementById('new-code').value);
  const messages = {
    empty: '<p class="hint">Γράψε ολόκληρο τον κωδικό.</p>',
    greek: '<p class="warn">Έχει ελληνικά γράμματα. Γράψε με λατινικό πληκτρολόγιο.</p>',
    invalid: '<p class="warn">Μόνο λατινικά γράμματα, ψηφία και παύλα (3 έως 30).</p>',
    exists: `<p class="ok">Υπάρχει ήδη: <a href="#/unit/${result.unit?.id}">άνοιξέ τη →</a></p>`,
    ok: '<p class="ok">✓ Σωστό ψηφίο ελέγχου.</p>',
    badDigit: `<p class="warn">⚠ Το ψηφίο ελέγχου δεν ταιριάζει (θα ήταν ${result.expected}).
                Ξαναδιάβασε τον κωδικό στην πόρτα: μάλλον ένα ψηφίο διαβάστηκε λάθος.</p>`,
    notIso: '<p class="hint">Δεν έχει μορφή container (4 γράμματα + 7 ψηφία), οπότε δεν ελέγχεται. Αν είναι σωστός, προχώρα.</p>',
  };
  box.innerHTML = messages[result.status] ?? '';
  return result;
}

async function createUnit() {
  const result = updateNewUnitStatus();
  if (!result || !['ok', 'badDigit', 'notIso'].includes(result.status)) {
    toast(result?.status === 'exists' ? 'Η μονάδα υπάρχει ήδη.' : 'Διόρθωσε πρώτα τον κωδικό.');
    return;
  }
  const type = document.querySelector('input[name="new-type"]:checked')?.value;
  if (!type) {
    toast('Διάλεξε είδος (ψυγείο, οικίσκος, dry).');
    return;
  }
  if (result.status === 'badDigit'
    && !confirm('Ο κωδικός ' + result.code + ' δεν περνάει τον έλεγχο ISO.\n\nΤον ξαναδιάβασες στην πόρτα και είναι σωστός;')) {
    return;
  }
  const facilityId = Number(document.getElementById('new-facility').value);
  const localId = newLocalUnitId();
  await addAction({ id: localId, code: result.code }, { kind: 'NEW_UNIT', unitType: type, facilityId });
  state.lastFacilityId = facilityId;
  state.newUnitCode = '';
  state.filter.query = '';
  toast('➕ ' + result.code + ': τώρα φωτογραφίες, εξοπλισμός, σημειώσεις.');
  location.hash = '#/unit/' + localId;
}

// ================================================================ οθόνη: έλεγχος / ζημιές

function hasContent(draft) {
  return Boolean(draft && (draft.damages.length || draft.photos.length || draft.notes?.trim() || draft.customerName?.trim()));
}

function renderCheckPage(id) {
  const unit = findUnit(id);
  if (!unit) {
    app.innerHTML = '<a class="back" href="#/">← Μονάδες</a><div class="alert alert-warn">Η μονάδα δεν βρέθηκε.</div>';
    return;
  }
  if (!state.check || state.check.unitId !== id) {
    if (hasContent(state.check)
      && !confirm('Έχεις μισό έλεγχο για τη ' + state.check.unitCode + '. Να σβηστεί για να ξεκινήσεις νέο;')) {
      location.hash = '#/check/' + state.check.unitId;
      return;
    }
    state.check = newInspectionDraft(unit);
    persistCheck();
  }
  const d = state.check;
  app.innerHTML = `
    <a class="back" href="#/unit/${unit.id}">← ${h(unit.code)}</a>
    <header class="unit-head">
      <h1>📋 Έλεγχος</h1>
      <p class="muted">${h(unit.icon)} ${h(unit.code)} · ${h(unit.facility)}</p>
    </header>

    <section class="card">
      <label>Είδος</label>
      <div class="choices">
        ${INSPECTION_TYPES.map((t) => `
          <label class="choice"><input type="radio" name="check-type" value="${t.code}" ${d.type === t.code ? 'checked' : ''}>
            <span>${h(t.label)}</span></label>`).join('')}
      </div>
      <label class="choice"><input type="checkbox" id="check-clean" ${d.clean ? 'checked' : ''}><span>🧽 Καθαρή</span></label>
      <label for="check-status">Κατάσταση μετά</label>
      <select id="check-status">
        ${UNIT_STATUSES.map((st) => `<option value="${st.code}" ${d.statusAfter === st.code ? 'selected' : ''}>${h(st.label)}</option>`).join('')}
      </select>
      <label for="check-customer">Πελάτης (προαιρετικά)</label>
      <input id="check-customer" type="text" maxlength="150" value="${h(d.customerName)}">
    </section>

    <section class="card">
      <h2>⚠ Ζημιές <span class="count">${d.damages.length}</span></h2>
      ${d.damages.map((dm, i) => `
        <div class="damage">
          <div class="damage-head">
            <strong>Ζημιά ${i + 1}</strong>
            <button type="button" class="btn btn-small" data-remove-damage="${i}">Σβήσιμο</button>
          </div>
          <textarea rows="2" maxlength="500" data-damage="${i}" data-field="description"
                    placeholder="Τι ζημιά είναι (π.χ. σπασμένο τζάμι)">${h(dm.description)}</textarea>
          <input type="text" maxlength="100" data-damage="${i}" data-field="position"
                 placeholder="Θέση (π.χ. πόρτα αριστερά)" value="${h(dm.position)}">
          ${checkThumbs(dm.photos, 'd' + i)}
          <label class="btn btn-big">📷 Φωτογραφία ζημιάς
            <input class="visually-hidden" type="file" accept="image/*" multiple data-damage-photos="${i}"></label>
        </div>`).join('')}
      <button type="button" class="btn btn-big btn-new" data-action="add-damage">+ Ζημιά</button>
    </section>

    <section class="card">
      <h2>📷 Γενικές φωτογραφίες <span class="count">${d.photos.length}</span></h2>
      ${checkThumbs(d.photos, 'g')}
      <label class="btn btn-primary btn-big">📷 Τράβηξε / διάλεξε
        <input class="visually-hidden" type="file" accept="image/*" multiple id="check-photos"></label>
    </section>

    <section class="card">
      <h2>📝 Σημειώσεις</h2>
      <textarea id="check-notes" rows="3" maxlength="2000" placeholder="π.χ. γύρισε χωρίς κλειδί">${h(d.notes)}</textarea>
    </section>

    <button type="button" class="btn btn-primary btn-big" data-action="save-check">✓ Αποθήκευση ελέγχου</button>
    <button type="button" class="btn btn-big" data-action="discard-check">Ακύρωση ελέγχου</button>`;
}

function checkThumbs(photos, key) {
  if (!photos.length) {
    return '';
  }
  return `<div class="thumbs">${photos.map((p, j) => `
    <figure class="thumb">
      <img src="${h(p.data)}" alt="φωτογραφία ${j + 1}">
      <button type="button" class="thumb-remove" data-remove-photo="${key}:${j}" aria-label="Σβήσιμο">×</button>
    </figure>`).join('')}</div>`;
}

/** Ο έλεγχος σώζεται στο κινητό: αν το iOS κλείσει την εφαρμογή όσο είσαι στην κάμερα, δεν χάνεται. */
async function persistCheck() {
  try {
    await db.setMeta('checkDraft', state.check);
  } catch {
    toast('⚠ Ο έλεγχος δεν σώθηκε προσωρινά (γέμισε ο χώρος;).', 5000);
  }
}

let persistTimer = null;

function persistCheckSoon() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistCheck, 600);
}

/** Όσο δεν έχεις διαλέξει μόνος σου κατάσταση, την προτείνει η εφαρμογή. */
function refreshSuggestedStatus() {
  if (!state.check.statusTouched) {
    state.check.statusAfter = suggestedStatus(state.check);
  }
}

async function addCheckPhotos(files, damageIndex) {
  const target = damageIndex == null ? state.check.photos : state.check.damages[damageIndex]?.photos;
  if (!target) {
    return;
  }
  for (const [index, file] of [...files].entries()) {
    toast('Επεξεργασία ' + (index + 1) + '/' + files.length + '…', 60_000);
    target.push({
      fileName: (file.name || 'photo').replace(/\.[^.]*$/, '') + '.jpg',
      contentType: 'image/jpeg',
      data: await shrinkPhoto(file),
    });
  }
  await persistCheck();
  toast('📷 Προστέθηκαν ' + files.length + '.');
  renderCheckPage(state.check.unitId);
}

async function saveCheck() {
  const draft = state.check;
  const unit = draft && findUnit(draft.unitId);
  if (!unit) {
    return;
  }
  const problem = inspectionProblem(draft);
  if (problem) {
    toast('⚠ ' + problem, 5000);
    return;
  }
  await addAction(unit, { kind: 'INSPECTION', inspection: inspectionPayload(draft) });
  state.check = null;
  await db.setMeta('checkDraft', null);
  toast('📋 Ο έλεγχος σώθηκε. Θα γίνει handover στο laptop με την Εισαγωγή.');
  location.hash = '#/unit/' + unit.id;
}

async function discardCheck() {
  const unitId = state.check?.unitId;
  if (hasContent(state.check) && !confirm('Να σβηστεί αυτός ο έλεγχος; Οι φωτογραφίες του θα χαθούν.')) {
    return;
  }
  state.check = null;
  await db.setMeta('checkDraft', null);
  location.hash = unitId != null ? '#/unit/' + unitId : '#/';
}

/** Περίπου πόσα bytes θα πιάσει η ενέργεια στο αρχείο εξαγωγής. */
function actionSize(action) {
  const inspection = action.inspection;
  const photos = inspection
    ? [...(inspection.photos ?? []), ...(inspection.damages ?? []).flatMap((d) => d.photos ?? [])]
    : [];
  return 300 + (action.data?.length ?? 0) + photos.reduce((sum, p) => sum + (p.data?.length ?? 0), 0);
}

// ================================================================ οθόνη: εξαγωγή

function renderExportPage() {
  const waiting = state.actions.filter((a) => !a.exportedAt);
  const exported = state.actions.filter((a) => a.exportedAt);
  const counts = countByKind(waiting);
  const bytes = state.actions.reduce((sum, a) => sum + actionSize(a), 0);
  const size = bytes < 1_048_576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1_048_576).toFixed(1) + ' MB';

  app.innerHTML = `
    <header class="bar"><h1>Εξαγωγή</h1></header>
    <section class="card">
      <p class="big">${waiting.length} νέες ενέργειες</p>
      <p class="muted">${counts.VERIFY ? '🔎 ' + counts.VERIFY + ' · ' : ''}${counts.NEW_UNIT ? '➕ ' + counts.NEW_UNIT + ' · ' : ''}${counts.INSPECTION ? '📋 ' + counts.INSPECTION + ' · ' : ''}📷 ${counts.PHOTO} · 🔧 ${counts.INSTALL} · 📝 ${counts.NOTE}
        ${exported.length ? ` · και ${exported.length} που έχουν ήδη εξαχθεί` : ''}</p>
      <button type="button" class="btn btn-primary btn-big" data-action="export" ${state.actions.length ? '' : 'disabled'}>
        📤 Εξαγωγή αρχείου (${size})</button>
      <ol class="steps">
        <li>Διάλεξε <strong>Outlook / Mail</strong> (στο εταιρικό σου email) ή <strong>Αποθήκευση στα Αρχεία → OneDrive</strong>.</li>
        <li>Στο laptop: <strong>📱 Κινητό → Εισαγωγή</strong> → διάλεξε το αρχείο → <strong>✓ Πέρασέ τα</strong>.</li>
        <li>Όταν δεις «Πέρασαν», γύρνα εδώ και πάτα <strong>Καθάρισμα</strong>.</li>
      </ol>
      <p class="hint">Το αρχείο έχει και τις παλιότερες ενέργειες που δεν καθάρισες: το laptop τις αναγνωρίζει και δεν τις περνάει δεύτερη φορά.</p>
    </section>
    <section class="card">
      <h2>🧹 Καθάρισμα</h2>
      <p>Σβήνει από το κινητό ΜΟΝΟ όσες ενέργειες έχουν εξαχθεί (${exported.length}). Οι νέες μένουν.</p>
      <button type="button" class="btn btn-danger" data-action="clear" ${exported.length ? '' : 'disabled'}>
        Καθάρισμα εξαγμένων</button>
    </section>`;
}

// ================================================================ οθόνη: πακέτο

function renderPackagePage() {
  const { pkg } = state;
  app.innerHTML = `
    <header class="bar"><h1>Πακέτο</h1></header>
    ${pkg ? `
      <section class="card">
        <p>Φτιάχτηκε: <strong>${h(shortDateTime(pkg.generatedAt))}</strong></p>
        <p class="muted">${pkg.units.length} μονάδες · ${pkg.storage.length} κομμάτια στην αποθήκη ·
          ${h(pkg.facilities.map((f) => f.name).join(', '))}</p>
      </section>`
    : `<div class="alert alert-info">Καλώς ήρθες! Πρώτα φόρτωσε το πακέτο από το laptop.</div>`}
    <section class="card">
      <h2>📥 Φόρτωσε πακέτο</h2>
      <ol class="steps">
        <li>Laptop: <strong>📱 Κινητό → Κατέβασε πακέτο</strong> → σώσ' το στο OneDrive ή στείλ' το στο email σου.</li>
        <li>Εδώ: πάτα το κουμπί και διάλεξε το αρχείο <code>depot-pedio-paketo-….json</code>.</li>
      </ol>
      <label class="btn btn-primary btn-big">
        📥 Διάλεξε αρχείο πακέτου
        <input id="package-input" class="visually-hidden" type="file">
      </label>
      <p class="hint">Οι ενέργειες που δεν έχεις εξάγει ΔΕΝ χάνονται όταν φορτώνεις νέο πακέτο.</p>
    </section>
    <section class="card">
      <h2>ℹ️ Πληροφορίες</h2>
      <p>Αποθήκευση: ${state.persisted === true ? '<span class="badge badge-ok">μόνιμη</span>'
        : '<span class="badge badge-warn">όχι μόνιμη</span> <span class="muted">άνοιγε από την οθόνη Αφετηρίας και κάνε Εξαγωγή κάθε μέρα</span>'}</p>
      <p class="muted">Τα δεδομένα μένουν μόνο σε αυτό το κινητό. Δεν στέλνονται πουθενά χωρίς να πατήσεις «Εξαγωγή».</p>
      <p class="muted">Depot Πεδίο ${APP_VERSION}</p>
    </section>`;
}

// ================================================================ ενέργειες

async function addAction(unit, fields) {
  const action = {
    id: newId(),
    unitId: unit.id,
    unitCode: unit.code,
    at: new Date().toISOString(),
    exportedAt: null,
    ...fields,
  };
  try {
    await db.putAction(action);
  } catch (error) {
    throw new Error('Δεν σώθηκε στο κινητό (' + (error?.name ?? 'σφάλμα')
      + '). Αν γέμισε ο χώρος: Εξαγωγή και Καθάρισμα.');
  }
  state.actions.push(action);
  return action;
}

async function install(unitId, serial) {
  const unit = findUnit(unitId);
  const result = resolveSerial(state.pkg, unit, serial, state.actions);
  if (result.status !== 'one') {
    updateInstallPanel(unit);
    return;
  }
  await addAction(unit, {
    kind: 'INSTALL',
    equipmentType: result.item.type,
    equipmentLabel: result.item.typeLabel,
    serial: result.item.serial,            // ΟΛΟΚΛΗΡΟΣ ο αριθμός, όχι τα ψηφία που γράφτηκαν
  });
  toast('✓ ' + result.item.typeLabel + ' ' + result.item.serial + ' στη ' + unit.code);
  render(); // όλη η οθόνη + ο μετρητής στην καρτέλα «Εξαγωγή»
}

async function installAsTyped(unitId) {
  const unit = findUnit(unitId);
  const typed = matchKey(document.getElementById('serial')?.value);
  if (typed.length < 4) {
    return;
  }
  await addAction(unit, { kind: 'INSTALL', equipmentType: null, equipmentLabel: '', serial: typed });
  toast('Σημειώθηκε ' + typed + '. Θα ελεγχθεί στο laptop.');
  render(); // όλη η οθόνη + ο μετρητής στην καρτέλα «Εξαγωγή»
}

async function saveNote(unitId) {
  const unit = findUnit(unitId);
  const text = document.getElementById('note')?.value.trim();
  if (!text) {
    toast('Γράψε πρώτα τη σημείωση.');
    return;
  }
  await addAction(unit, { kind: 'NOTE', text });
  toast('📝 Σώθηκε.');
  render(); // όλη η οθόνη + ο μετρητής στην καρτέλα «Εξαγωγή»
}

/** v0.15: «✓ Διασταυρώθηκε»: είδες τη μονάδα. Στο laptop κλείνει τους 🔎 ελέγχους της. */
async function verifyUnit(unitId) {
  const unit = findUnit(unitId);
  const text = document.getElementById('verify-note')?.value.trim() ?? '';
  await addAction(unit, { kind: 'VERIFY', text: text || null });
  toast('🔎 Διασταυρώθηκε. Θα κλείσει στο laptop με την Εξαγωγή.');
  render(); // όλη η οθόνη + ο μετρητής στην καρτέλα «Εξαγωγή»
}

async function addPhotos(unitId, files) {
  const unit = findUnit(unitId);
  const caption = document.getElementById('caption')?.value.trim() || null;
  let saved = 0;
  for (const [index, file] of [...files].entries()) {
    toast('Επεξεργασία ' + (index + 1) + '/' + files.length + '…', 60_000);
    const data = await shrinkPhoto(file);
    await addAction(unit, {
      kind: 'PHOTO',
      category: state.photoCategory,
      caption,
      fileName: (file.name || 'photo').replace(/\.[^.]*$/, '') + '.jpg',
      contentType: 'image/jpeg',
      data,
    });
    saved++;
  }
  toast((state.photoCategory === 'CLEANING' ? '🧽' : '📷') + ' Σώθηκαν ' + saved + '.');
  render(); // όλη η οθόνη + ο μετρητής στην καρτέλα «Εξαγωγή»
}

/** Σμίκρυνση στο κινητό: 4-5 MB -> ~0,4 MB, για να χωράνε πολλές και να φεύγουν εύκολα. */
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Η φωτογραφία δεν ανοίγει.'));
      img.src = url;
    });
    const size = fitWithin(image.naturalWidth, image.naturalHeight, PHOTO_MAX_SIDE);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.getContext('2d').drawImage(image, 0, 0, size.width, size.height);
    const data = canvas.toDataURL('image/jpeg', PHOTO_QUALITY);
    canvas.width = 0;   // το iOS κρατάει μνήμη για κάθε canvas: την ελευθερώνουμε
    canvas.height = 0;
    return data;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function undo(actionId) {
  const action = state.actions.find((a) => a.id === actionId);
  if (!action || action.exportedAt) {
    return;
  }
  if (action.kind === 'NEW_UNIT') {
    const unit = findUnit(action.unitId);
    const others = unit ? pendingFor(unit, state.actions).filter((a) => a.id !== actionId) : [];
    if (others.length > 0) {
      toast('Σβήσε πρώτα τις άλλες ενέργειες αυτής της μονάδας (' + others.length + ').', 5000);
      return;
    }
  }
  if (!confirm('Να σβηστεί αυτή η ενέργεια από το κινητό;')) {
    return;
  }
  await db.deleteAction(actionId);
  state.actions = state.actions.filter((a) => a.id !== actionId);
  if (action.kind === 'NEW_UNIT') {
    location.hash = '#/';
  }
  render();
}

/**
 * Εξαγωγή. ΠΡΟΣΟΧΗ: το navigator.share() πρέπει να κληθεί αμέσως μετά το πάτημα,
 * χωρίς `await` πριν από αυτό, αλλιώς το iOS το αρνείται.
 */
async function exportActions() {
  if (state.actions.length === 0) {
    return;
  }
  const now = new Date();
  const payload = buildExport(state.actions, state.pkg, now.toISOString());
  const file = new File([JSON.stringify(payload)], exportFileName(now), { type: 'application/json' });

  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: 'Depot Πεδίο' });
    } catch (error) {
      if (error?.name === 'AbortError') {
        toast('Η εξαγωγή ακυρώθηκε. Δεν άλλαξε τίποτα.');
        return;
      }
      throw error;
    }
  } else {
    // Π.χ. σε υπολογιστή: απλό κατέβασμα
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  await db.markExported(payload.actions.map((a) => a.id), now.toISOString());
  state.actions = await db.allActions();
  render();
  toast('Έτοιμο. Στο laptop: Κινητό → Εισαγωγή.');
}

async function clearExported() {
  const count = state.actions.filter((a) => a.exportedAt).length;
  if (!confirm('Θα σβηστούν από το κινητό ' + count + ' ενέργειες που έχουν εξαχθεί.\n\n'
    + 'Τις πέρασες στο laptop και είδες «Πέρασαν»;')) {
    return;
  }
  await db.deleteExported();
  state.actions = await db.allActions();
  render();
  toast('🧹 Καθαρίστηκαν.');
}

async function loadPackage(file) {
  let pkg;
  try {
    pkg = JSON.parse(await file.text());
  } catch {
    toast('Το αρχείο δεν διαβάζεται. Είναι το πακέτο από το laptop;', 6000);
    return;
  }
  const problem = validatePackage(pkg);
  if (problem) {
    toast(problem, 8000);
    return;
  }
  await db.setMeta('package', pkg);
  state.pkg = pkg;
  toast('📥 Φορτώθηκε: ' + pkg.units.length + ' μονάδες, ' + pkg.storage.length + ' στην αποθήκη.');
  if (location.hash === '' || location.hash === '#/') {
    render();
  } else {
    location.hash = '#/';
  }
}

// ================================================================ συμβάντα (ένας «ακροατής» για όλη τη σελίδα)

function onClick(event) {
  const target = event.target.closest('button');
  if (!target || target.disabled) {
    return;
  }
  const unitId = Number(target.dataset.unit);
  if ('facility' in target.dataset) {
    state.filter.facilityId = target.dataset.facility === '' ? null : Number(target.dataset.facility);
    renderUnitsPage();
  } else if ('unitType' in target.dataset) {
    state.filter.unitType = target.dataset.unitType === '' ? null : target.dataset.unitType;
    state.filter.sizeType = null; // άλλο είδος, άλλοι κωδικοί τύπου
    renderUnitsPage();
  } else if ('missing' in target.dataset) {
    state.filter.onlyMissing = !state.filter.onlyMissing;
    renderUnitsPage();
  } else if (target.dataset.photoCategory) {
    state.photoCategory = target.dataset.photoCategory === 'CLEANING' ? 'CLEANING' : 'GENERAL';
    render();
  } else if ('checks' in target.dataset) {
    state.filter.onlyChecks = !state.filter.onlyChecks;
    renderUnitsPage();
  } else if (target.dataset.suggest) {
    const input = document.getElementById('serial');
    input.value = target.dataset.suggest;
    updateInstallPanel(findUnit(Number(input.dataset.unit)));
  } else if (target.dataset.undo) {
    guard(() => undo(target.dataset.undo));
  } else if (target.dataset.action === 'install') {
    guard(() => install(unitId, target.dataset.serial));
  } else if (target.dataset.action === 'install-typed') {
    guard(() => installAsTyped(unitId));
  } else if (target.dataset.action === 'save-note') {
    guard(() => saveNote(unitId));
  } else if (target.dataset.action === 'verify') {
    guard(() => verifyUnit(unitId));
  } else if (target.dataset.action === 'new-unit') {
    state.newUnitCode = state.filter.query;
    location.hash = '#/new';
  } else if (target.dataset.action === 'create-unit') {
    guard(createUnit);
  } else if (target.dataset.action === 'add-damage') {
    state.check.damages.push({ description: '', position: '', photos: [] });
    refreshSuggestedStatus();
    persistCheck();
    renderCheckPage(state.check.unitId);
    document.querySelector(`textarea[data-damage="${state.check.damages.length - 1}"]`)?.focus();
  } else if (target.dataset.removeDamage != null) {
    const index = Number(target.dataset.removeDamage);
    if (state.check.damages[index]?.photos.length && !confirm('Να σβηστεί η ζημιά ' + (index + 1) + ' με τις φωτογραφίες της;')) {
      return;
    }
    state.check.damages.splice(index, 1);
    refreshSuggestedStatus();
    persistCheck();
    renderCheckPage(state.check.unitId);
  } else if (target.dataset.removePhoto) {
    const [key, j] = target.dataset.removePhoto.split(':');
    const list = key === 'g' ? state.check.photos : state.check.damages[Number(key.slice(1))]?.photos;
    list?.splice(Number(j), 1);
    persistCheck();
    renderCheckPage(state.check.unitId);
  } else if (target.dataset.action === 'save-check') {
    guard(saveCheck);
  } else if (target.dataset.action === 'discard-check') {
    guard(discardCheck);
  } else if (target.dataset.action === 'export') {
    guard(exportActions);
  } else if (target.dataset.action === 'clear') {
    guard(clearExported);
  }
}

function onInput(event) {
  if (event.target.id === 'q') {
    state.filter.query = event.target.value;
    renderUnitList();
  } else if (event.target.id === 'serial') {
    updateInstallPanel(findUnit(Number(event.target.dataset.unit)));
  } else if (event.target.id === 'new-code') {
    state.newUnitCode = event.target.value;
    updateNewUnitStatus();
  } else if (state.check && event.target.dataset.damage != null) {
    const damage = state.check.damages[Number(event.target.dataset.damage)];
    if (damage) {
      damage[event.target.dataset.field] = event.target.value;
      persistCheckSoon();
    }
  } else if (state.check && event.target.id === 'check-customer') {
    state.check.customerName = event.target.value;
    persistCheckSoon();
  } else if (state.check && event.target.id === 'check-notes') {
    state.check.notes = event.target.value;
    persistCheckSoon();
  }
}

function onChange(event) {
  const input = event.target;
  if (input.id === 'size-filter') {
    state.filter.sizeType = input.value === '' ? null : input.value;
    renderUnitsPage();
  } else if (input.id === 'photo-input' && input.files?.length) {
    const files = [...input.files];
    input.value = '';
    guard(() => addPhotos(Number(route().id), files));
  } else if (state.check && input.name === 'check-type') {
    state.check.type = input.value;
    refreshSuggestedStatus();
    persistCheck();
    renderCheckPage(state.check.unitId);
  } else if (state.check && input.id === 'check-clean') {
    state.check.clean = input.checked;
    refreshSuggestedStatus();
    persistCheck();
    renderCheckPage(state.check.unitId);
  } else if (state.check && input.id === 'check-status') {
    state.check.statusAfter = input.value;
    state.check.statusTouched = true;
    persistCheck();
  } else if (state.check && (input.id === 'check-photos' || input.dataset.damagePhotos != null) && input.files?.length) {
    const files = [...input.files];
    const damageIndex = input.id === 'check-photos' ? null : Number(input.dataset.damagePhotos);
    input.value = '';
    guard(() => addCheckPhotos(files, damageIndex));
  } else if (input.id === 'package-input' && input.files?.length) {
    const file = input.files[0];
    input.value = '';
    guard(() => loadPackage(file));
  }
}

/** Μία ενέργεια τη φορά (όχι διπλό πάτημα) και κάθε λάθος φαίνεται στην οθόνη. */
async function guard(task) {
  if (state.busy) {
    return;
  }
  state.busy = true;
  try {
    await task();
  } catch (error) {
    toast('⚠ ' + (error?.message ?? 'Κάτι πήγε στραβά.'), 8000);
  } finally {
    state.busy = false;
  }
}

let toastTimer = null;

function toast(message, duration = 3000) {
  toastBox.textContent = message;
  toastBox.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastBox.hidden = true; }, duration);
}

start();
