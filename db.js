// =====================================================================
//  Η «βάση» του κινητού: IndexedDB, μέσα στο ίδιο το iPhone.
//
//  Δύο «ράφια» (object stores):
//    meta    : το πακέτο από το laptop (κλειδί "package")
//    actions : ό,τι έκανες στην αυλή (φωτογραφίες, τοποθετήσεις, σημειώσεις)
//
//  Η IndexedDB δουλεύει με callbacks. Τα τυλίγουμε σε Promise για να γράφουμε
//  `await db.allActions()` αντί για φωλιασμένες συναρτήσεις.
// =====================================================================

const DB_NAME = 'depot-pedio';
const DB_VERSION = 1;

let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      // Τρέχει μόνο την πρώτη φορά (ή όταν ανέβει το DB_VERSION): φτιάχνει τα «ράφια»
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta');
        }
        if (!db.objectStoreNames.contains('actions')) {
          db.createObjectStore('actions', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  return dbPromise;
}

/** Τρέχει fn μέσα σε transaction και περιμένει να ΟΛΟΚΛΗΡΩΘΕΙ (να γραφτεί στον δίσκο). */
async function run(storeName, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const store = tx.objectStore(storeName);
    let result;
    const request = fn(store);
    if (request) {
      request.onsuccess = () => { result = request.result; };
    }
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Η αποθήκευση ακυρώθηκε (γέμισε ο χώρος;)'));
  });
}

export function getMeta(key) {
  return run('meta', 'readonly', (store) => store.get(key));
}

export function setMeta(key, value) {
  return run('meta', 'readwrite', (store) => store.put(value, key));
}

export function allActions() {
  return run('actions', 'readonly', (store) => store.getAll()).then((list) => list ?? []);
}

export function putAction(action) {
  return run('actions', 'readwrite', (store) => store.put(action));
}

export function deleteAction(id) {
  return run('actions', 'readwrite', (store) => store.delete(id));
}

/** Σημειώνει ως «εξαγμένες» (ΔΕΝ τις σβήνει: σβήνονται μόνο με το «Καθάρισμα»). */
export function markExported(ids, when) {
  const wanted = new Set(ids);
  return run('actions', 'readwrite', (store) => {
    const cursorRequest = store.openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) {
        return;
      }
      if (wanted.has(cursor.value.id) && !cursor.value.exportedAt) {
        cursor.update({ ...cursor.value, exportedAt: when });
      }
      cursor.continue();
    };
    return null;
  });
}

/** Σβήνει ΜΟΝΟ όσες έχουν εξαχθεί. Ό,τι δεν έχει φύγει από το κινητό μένει. */
export function deleteExported() {
  return run('actions', 'readwrite', (store) => {
    const cursorRequest = store.openCursor();
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) {
        return;
      }
      if (cursor.value.exportedAt) {
        cursor.delete();
      }
      cursor.continue();
    };
    return null;
  });
}
