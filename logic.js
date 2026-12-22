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

// ---------------------------------------------------------------- εξοπλισμός μιας μονάδας

function installsOn(unit, actions) {
  return actions.filter((a) => a.kind === 'INSTALL' && a.unitId === unit.id);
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

/** Τι λείπει ΤΩΡΑ: ό,τι έλειπε στο πακέτο μείον ό,τι τοποθέτησες στο κινητό. */
export function missingNow(unit, actions) {
  const added = new Set(installsOn(unit, actions).map((a) => a.equipmentType));
  return (unit.missing ?? []).filter((type) => !added.has(type));
}

/** Αριθμοί που χρησιμοποίησες ήδη στο κινητό: δεν ξαναπροτείνονται. */
export function usedSerials(actions) {
  return new Set(actions.filter((a) => a.kind === 'INSTALL').map((a) => matchKey(a.serial)));
}

function typeInfo(pkg, code) {
  return (pkg.equipmentTypes ?? []).find((t) => t.code === code);
}

/** Χωράει άλλο ένα αυτού του είδους; (π.χ. μόνο ΕΝΑ κλιματιστικό ανά οικίσκο) */
function isFull(pkg, unit, type, actions) {
  const info = typeInfo(pkg, type);
  if (!info || !info.maxPerUnit) {
    return false; // 0 = χωρίς όριο (έπιπλα, πόδια)
  }
  const count = installedNow(unit, actions).filter((e) => e.type === type).length;
  return count >= info.maxPerUnit;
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
  return pkg.units
    .filter((u) => facilityId == null || u.facilityId === facilityId)
    .filter((u) => !onlyMissing || missingNow(u, actions).length > 0)
    .filter((u) => !key
      || matchKey(u.code).includes(key)
      || matchKey(u.location).includes(key)
      || matchKey(u.sizeType).includes(key))
    .sort((a, b) => a.code.localeCompare(b.code));
}

export function pendingFor(unitId, actions) {
  return actions.filter((a) => a.unitId === unitId);
}

export function countByKind(actions) {
  const counts = { PHOTO: 0, INSTALL: 0, NOTE: 0 };
  for (const a of actions) {
    counts[a.kind] = (counts[a.kind] ?? 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------- εξαγωγή

/** Το αρχείο για το laptop. Όλες οι ενέργειες (και όσες στάλθηκαν ξανά: το laptop τις παραλείπει). */
export function buildExport(actions, pkg, nowIso) {
  const fields = ['id', 'kind', 'unitId', 'unitCode', 'equipmentType', 'serial', 'caption',
    'fileName', 'contentType', 'data', 'text', 'at'];
  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: nowIso,
    packageGeneratedAt: pkg?.generatedAt ?? null,
    actions: [...actions]
      .sort((a, b) => a.at.localeCompare(b.at))
      .map((a) => Object.fromEntries(fields.filter((f) => a[f] != null).map((f) => [f, a[f]]))),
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
