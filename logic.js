// =====================================================================
//  Depot Πεδίο: η «λογική» της εφαρμογής του κινητού.
//
//  Εδώ ΜΟΝΟ καθαρές συναρτήσεις: παίρνουν δεδομένα, επιστρέφουν δεδομένα.
//  Δεν αγγίζουν οθόνη, βάση ή δίκτυο. Γι' αυτό τις ελέγχουμε με tests στον
//  υπολογιστή (test/logic.test.mjs), χωρίς iPhone.
//
//  Οι κανόνες εδώ ΑΚΟΛΟΥΘΟΥΝ τους κανόνες του laptop (EquipmentService):
//  πρώτα ακριβής αριθμός, αλλιώς τα τελευταία ψηφία. Το laptop ελέγχει
//  ξανά τα πάντα στην εισαγωγή· εδώ απλώς σε προειδοποιούμε νωρίς.
// =====================================================================

export const PACKAGE_FORMAT = 'depot-pedio-package';
export const EXPORT_FORMAT = 'depot-pedio-export';
export const EXPORT_VERSION = 1;

/** "ab 12 3" -> "AB123": κενά και πεζά δεν μετράνε (όπως PlatformCodes.matchKey). */
export function matchKey(value) {
  return value == null ? '' : String(value).replace(/\s+/g, '').toUpperCase();
}

/** Για να μπει κείμενο με ασφάλεια μέσα σε HTML (π.χ. "<b>" δεν γίνεται έντονο). */
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** null = εντάξει· αλλιώς τι δεν πάει καλά με το αρχείο που φόρτωσες. */
export function validatePackage(pkg) {
  if (pkg == null || typeof pkg !== 'object') {
    return 'Το αρχείο δεν είναι πακέτο.';
  }
  if (pkg.format === EXPORT_FORMAT) {
    return 'Αυτό είναι αρχείο ΕΞΑΓΩΓΗΣ του κινητού. Εδώ θέλει το «πακέτο» από το laptop (Κινητό → Κατέβασε πακέτο).';
  }
  if (pkg.format !== PACKAGE_FORMAT) {
    return 'Δεν είναι πακέτο της εφαρμογής. Κατέβασέ το από το laptop: Κινητό → Κατέβασε πακέτο.';
  }
  if (pkg.version !== 1) {
    return 'Το πακέτο είναι από άλλη έκδοση (' + pkg.version + '). Ενημέρωσε την εφαρμογή.';
  }
  for (const list of ['facilities', 'equipmentTypes', 'units', 'storage']) {
    if (!Array.isArray(pkg[list])) {
      return 'Το πακέτο είναι ελλιπές (λείπει το «' + list + '»).';
    }
  }
  return null;
}

// ---------------------------------------------------------------- μονάδες (του πακέτου + νέες)

/**
 * Μια ενέργεια ανήκει στη μονάδα αν ταιριάζει το id Η ο κωδικός. Ο κωδικός χρειάζεται για
 * τις νέες μονάδες: όταν φτάσει νέο πακέτο, η μονάδα έχει πια κανονικό id από το laptop.
 */
export function sameUnit(action, unit) {
  return action.unitId === unit.id
    || (Boolean(action.unitCode) && matchKey(action.unitCode) === matchKey(unit.code));
}

/** Οι μονάδες του πακέτου ΚΑΙ όσες έφτιαξες στο κινητό (αν δεν ήρθαν ήδη με νέο πακέτο). */
export function allUnits(pkg, actions) {
  const known = new Set(pkg.units.map((u) => matchKey(u.code)));
  const created = actions
    .filter((a) => a.kind === 'NEW_UNIT' && !known.has(matchKey(a.unitCode)))
    .map((a) => newUnitFrom(pkg, a));
  return [...pkg.units, ...created];
}

function newUnitFrom(pkg, action) {
  const type = (pkg.unitTypes ?? []).find((t) => t.code === action.unitType);
  const facility = pkg.facilities.find((f) => f.id === action.facilityId);
  return {
    id: action.unitId,
    code: action.unitCode,
    type: action.unitType,
    typeLabel: type?.label ?? action.unitType,
    icon: type?.icon ?? '▢',
    facilityId: action.facilityId,
    facility: facility?.name ?? '',
    location: null,
    sizeType: null,
    sizeDescription: null,
    allowed: type?.allowed ?? [],
    missing: type?.expected ?? [],
    installed: [],
    isNew: true,
  };
}

// ---------------------------------------------------------------- ISO 6346 (όπως το ContainerNumber του laptop)

const ISO_SHAPE = /^[A-Z]{3}[UJZ][0-9]{7}$/;

/** A=10, B=12 (όχι 11), ..., K=21, L=23 (όχι 22)...: πηδάμε τα πολλαπλάσια του 11. */
const LETTER_VALUES = (() => {
  const values = {};
  let value = 10;
  for (const letter of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
    if (value % 11 === 0) {
      value++;
    }
    values[letter] = value++;
  }
  return values;
})();

/** Το ψηφίο ελέγχου για τους 10 πρώτους χαρακτήρες ("CSQU305438" -> 3). */
export function isoCheckDigit(first10) {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const c = first10[i];
    const value = c >= '0' && c <= '9' ? Number(c) : LETTER_VALUES[c];
    sum += value * 2 ** i;
  }
  const remainder = sum % 11;
  return remainder === 10 ? 0 : remainder;
}

const NEW_UNIT_CODE = /^[A-Z0-9-]{3,30}$/;

/**
 * Έλεγχος κωδικού για νέα μονάδα. Επιστρέφει { status, ... }:
 *   empty     : δεν γράφτηκε τίποτα
 *   greek     : έχει ελληνικά γράμματα (μοιάζουν με λατινικά, αλλά δεν είναι)
 *   invalid   : άλλοι χαρακτήρες ή λάθος μήκος
 *   exists    : υπάρχει ήδη (unit) -> άνοιξέ τη
 *   ok        : μορφή ISO με σωστό ψηφίο ελέγχου
 *   badDigit  : μορφή ISO, λάθος ψηφίο ελέγχου (expected) -> μάλλον λάθος ανάγνωση
 *   notIso    : άλλη μορφή (π.χ. οικίσκος με δικό του κωδικό): δεν ελέγχεται
 */
export function newUnitCheck(pkg, actions, typed) {
  const code = matchKey(typed);
  if (!code) {
    return { status: 'empty', code };
  }
  if (/[Α-Ωα-ωΆ-Ώά-ώ]/.test(code)) {
    return { status: 'greek', code };
  }
  if (!NEW_UNIT_CODE.test(code)) {
    return { status: 'invalid', code };
  }
  const existing = allUnits(pkg, actions).find((u) => matchKey(u.code) === code);
  if (existing) {
    return { status: 'exists', code, unit: existing };
  }
  const iso = code.replaceAll('-', '');
  if (!ISO_SHAPE.test(iso)) {
    return { status: 'notIso', code };
  }
  const expected = isoCheckDigit(iso.slice(0, 10));
  return expected === Number(iso[10]) ? { status: 'ok', code } : { status: 'badDigit', code, expected };
}

/** Αρνητικό id για νέα μονάδα: δεν μπερδεύεται ποτέ με τα id του laptop (θετικά). */
export function newLocalUnitId(now = Date.now(), random = Math.random()) {
  return -(now * 1000 + Math.floor(random * 1000));
}

// ---------------------------------------------------------------- εξοπλισμός μιας μονάδας

function installsOn(unit, actions) {
  return actions.filter((a) => a.kind === 'INSTALL' && sameUnit(a, unit));
}

/** Ό,τι έχει η μονάδα: από το πακέτο + ό,τι τοποθέτησες στο κινητό (pending). */
export function installedNow(unit, actions) {
  const fromPackage = (unit.installed ?? []).map((e) => ({ ...e, pending: false }));
  // Αν η τοποθέτηση πέρασε ήδη στο laptop και φόρτωσες νέο πακέτο, μην τη δείχνεις δύο φορές
  const known = new Set(fromPackage.map((e) => matchKey(e.serial)));
  const fromPhone = installsOn(unit, actions)
    .filter((a) => !known.has(matchKey(a.serial)))
    .map((a) => ({
      type: a.equipmentType, label: a.equipmentLabel ?? '', serial: a.serial, pending: true, actionId: a.id,
    }));
  return [...fromPackage, ...fromPhone];
}

/**
 * Τι λείπει ΤΩΡΑ: ό,τι έλειπε στο πακέτο μείον ό,τι τοποθέτησες στο κινητό.
 * Μετράει ΚΟΜΜΑΤΙΑ: ένα SP2086S χωρίς κλιματιστικά έχει ['AIR_CONDITIONER', 'AIR_CONDITIONER'],
 * και μετά από μία τοποθέτηση μένει ένα.
 */
export function missingNow(unit, actions) {
  const remaining = [...(unit.missing ?? [])];
  for (const added of installedNow(unit, actions).filter((e) => e.pending)) {
    const index = remaining.indexOf(added.type);
    if (index >= 0) {
      remaining.splice(index, 1);
    }
  }
  return remaining;
}

/** ['A', 'A', 'B'] -> [['A', 2], ['B', 1]]: για «Κλιματιστικό ×2». */
export function countEach(list) {
  const counts = new Map();
  for (const item of list) {
    counts.set(item, (counts.get(item) ?? 0) + 1);
  }
  return [...counts.entries()];
}

/** Αριθμοί που χρησιμοποίησες ήδη στο κινητό: δεν ξαναπροτείνονται. */
export function usedSerials(actions) {
  return new Set(actions.filter((a) => a.kind === 'INSTALL').map((a) => matchKey(a.serial)));
}

function typeInfo(pkg, code) {
  return (pkg.equipmentTypes ?? []).find((t) => t.code === code);
}

/**
 * Μέχρι πόσα χωράει η μονάδα. Πρώτα το όριο της ΜΟΝΑΔΑΣ από το πακέτο (με τους κανόνες
 * τύπου: SP2086S = 2 κλιματιστικά), αλλιώς το γενικό του είδους. 0 στο είδος = χωρίς όριο.
 */
export function maxFor(pkg, unit, type) {
  if (unit.limits && type in unit.limits) {
    return unit.limits[type];
  }
  const max = typeInfo(pkg, type)?.maxPerUnit;
  return max ? max : null;
}

/** Χωράει άλλο ένα αυτού του είδους; */
function isFull(pkg, unit, type, actions) {
  const max = maxFor(pkg, unit, type);
  if (max == null) {
    return false; // χωρίς όριο (έπιπλα, πόδια)
  }
  const count = installedNow(unit, actions).filter((e) => e.type === type).length;
  return count >= max;
}

function available(pkg, unit, actions) {
  const used = usedSerials(actions);
  return pkg.storage.filter((item) => (unit.allowed ?? []).includes(item.type) && !used.has(matchKey(item.serial)));
}

/** Πρώτα ό,τι λείπει από τη μονάδα, μετά ό,τι είναι στο ίδιο depot, μετά αλφαβητικά. */
function byUsefulness(unit, actions) {
  const missing = new Set(missingNow(unit, actions));
  return (a, b) =>
    Number(missing.has(b.type)) - Number(missing.has(a.type))
    || Number(b.facilityId === unit.facilityId) - Number(a.facilityId === unit.facilityId)
    || a.serial.localeCompare(b.serial);
}

/**
 * Προτάσεις καθώς γράφεις: κομμάτια της αποθήκης που ΧΩΡΑΝΕ στη μονάδα και ο
 * αριθμός τους ΤΕΛΕΙΩΝΕΙ σε αυτό που γράφεις. Κενό πεδίο = ό,τι λείπει.
 */
export function suggestions(pkg, unit, typed, actions, limit = 8) {
  const key = matchKey(typed);
  let items = available(pkg, unit, actions);
  if (key) {
    items = items.filter((item) => matchKey(item.serial).endsWith(key));
  } else {
    const missing = new Set(missingNow(unit, actions));
    items = items.filter((item) => missing.has(item.type));
  }
  return items.sort(byUsefulness(unit, actions)).slice(0, limit);
}

/**
 * Από αυτό που γράφτηκε, στο κομμάτι. Επιστρέφει { status, ... }:
 *   empty       : δεν γράφτηκε τίποτα
 *   one         : βρέθηκε ακριβώς ένα (item)
 *   many        : ταιριάζουν πολλά (matches) -> γράψε περισσότερα ψηφία
 *   none        : δεν είναι στο πακέτο (ίσως είναι καινούργιο: το ελέγχει το laptop)
 *   used        : το έβαλες ήδη κάπου σήμερα (item)
 *   elsewhere   : είναι ήδη πάνω σε άλλη μονάδα (item, unitCode)
 *   here        : είναι ήδη σε αυτή τη μονάδα
 *   notAllowed  : δεν μπαίνει σε τέτοια μονάδα (item)
 *   full        : η μονάδα έχει ήδη ό,τι χωράει από αυτό το είδος (item)
 */
export function resolveSerial(pkg, unit, typed, actions) {
  const key = matchKey(typed);
  if (!key) {
    return { status: 'empty' };
  }

  // 1. Ακριβώς ο αριθμός
  const exact = pkg.storage.find((item) => matchKey(item.serial) === key);
  if (exact) {
    if (usedSerials(actions).has(key)) {
      return { status: 'used', item: exact };
    }
    return checkFits(pkg, unit, exact, actions);
  }
  for (const other of pkg.units) {
    if ((other.installed ?? []).some((e) => matchKey(e.serial) === key)) {
      return other.id === unit.id ? { status: 'here' } : { status: 'elsewhere', unitCode: other.code };
    }
  }

  // 2. Τα τελευταία ψηφία, μόνο σε ό,τι χωράει σε αυτή τη μονάδα
  const matches = available(pkg, unit, actions)
    .filter((item) => matchKey(item.serial).endsWith(key))
    .sort(byUsefulness(unit, actions));
  if (matches.length === 0) {
    return usedSerials(actions).has(key) ? { status: 'used' } : { status: 'none' };
  }
  if (matches.length > 1) {
    return { status: 'many', matches };
  }
  return checkFits(pkg, unit, matches[0], actions);
}

function checkFits(pkg, unit, item, actions) {
  if (!(unit.allowed ?? []).includes(item.type)) {
    return { status: 'notAllowed', item };
  }
  if (isFull(pkg, unit, item.type, actions)) {
    return { status: 'full', item };
  }
  return { status: 'one', item };
}

// ---------------------------------------------------------------- λίστα μονάδων

/** Αναζήτηση: κωδικός (και μόνο ψηφία), θέση, κωδικός τύπου. Φίλτρα: depot, «λείπει κάτι». */
export function searchUnits(pkg, actions, { query = '', facilityId = null, onlyMissing = false } = {}) {
  const key = matchKey(query);
  return allUnits(pkg, actions)
    .filter((u) => facilityId == null || u.facilityId === facilityId)
    .filter((u) => !onlyMissing || missingNow(u, actions).length > 0)
    .filter((u) => !key
      || matchKey(u.code).includes(key)
      || matchKey(u.location).includes(key)
      || matchKey(u.sizeType).includes(key))
    .sort((a, b) => a.code.localeCompare(b.code));
}

export function pendingFor(unit, actions) {
  return actions.filter((a) => sameUnit(a, unit));
}

export function countByKind(actions) {
  const counts = { PHOTO: 0, INSTALL: 0, NOTE: 0, NEW_UNIT: 0 };
  for (const a of actions) {
    counts[a.kind] = (counts[a.kind] ?? 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------- εξαγωγή

/** Το αρχείο για το laptop. Όλες οι ενέργειες (και όσες στάλθηκαν ξανά: το laptop τις παραλείπει). */
export function buildExport(actions, pkg, nowIso) {
  const fields = ['id', 'kind', 'unitId', 'unitCode', 'equipmentType', 'serial', 'caption',
    'fileName', 'contentType', 'data', 'text', 'at', 'unitType', 'facilityId'];
  // Νέα μονάδα: το id της είναι μόνο του κινητού (αρνητικό). Το laptop τη βρίσκει από τον κωδικό.
  const keep = (a, f) => a[f] != null && !(f === 'unitId' && a[f] < 0);
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: nowIso,
    packageGeneratedAt: pkg?.generatedAt ?? null,
    actions: [...actions]
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((a) => Object.fromEntries(fields.filter((f) => keep(a, f)).map((f) => [f, a[f]]))),
  };
}

/** depot-pedio-20261222-1530.json */
export function exportFileName(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return 'depot-pedio-' + date.getFullYear() + pad(date.getMonth() + 1) + pad(date.getDate())
    + '-' + pad(date.getHours()) + pad(date.getMinutes()) + '.json';
}

/** Πόσες ώρες περιμένει η παλιότερη ενέργεια που ΔΕΝ έχει εξαχθεί. null αν καμία. */
export function oldestPendingHours(actions, now) {
  const waiting = actions.filter((a) => !a.exportedAt).map((a) => Date.parse(a.at)).filter(Number.isFinite);
  if (waiting.length === 0) {
    return null;
  }
  return (now.getTime() - Math.min(...waiting)) / 3_600_000;
}

/** Μοναδικό αναγνωριστικό ενέργειας (το laptop το θυμάται για να μη διπλοπερνάει). */
export function newId(randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto)) {
  if (randomUUID) {
    return 'm-' + randomUUID();
  }
  return 'm-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
}

/** "22/12 15:30" */
export function shortDateTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/** Το νέο μέγεθος μιας φωτογραφίας ώστε η μεγάλη πλευρά να είναι το πολύ max. */
export function fitWithin(width, height, max) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}
