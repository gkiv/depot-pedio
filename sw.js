// =====================================================================
//  Service worker: κρατάει ΑΝΤΙΓΡΑΦΟ των αρχείων της εφαρμογής στο κινητό,
//  ώστε να ανοίγει στην αυλή ΧΩΡΙΣ σήμα.
//
//  ΚΑΝΟΝΑΣ: κάθε φορά που αλλάζεις ΟΠΟΙΟΔΗΠΟΤΕ αρχείο της εφαρμογής,
//  άλλαξε και το VERSION εδώ. Αλλιώς το κινητό συνεχίζει με τα παλιά.
//
//  Δεν αγγίζει τα δεδομένα σου (αυτά είναι στην IndexedDB). Αποθηκεύει μόνο κώδικα.
// =====================================================================

const VERSION = '0.15.0';
const CACHE = 'depot-pedio-' + VERSION;
const FILES = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './logic.js',
  './db.js',
  './manifest.webmanifest',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

// 1. Εγκατάσταση: κατεβάζουμε όλα τα αρχεία (cache: 'reload' = όχι από παλιά προσωρινή μνήμη)
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(FILES.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

// 2. Ενεργοποίηση: σβήνουμε τα αντίγραφα παλιών εκδόσεων
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('depot-pedio-') && key !== CACHE)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

// 3. Κάθε αίτημα: πρώτα από το αντίγραφο (δουλεύει χωρίς σήμα), αλλιώς από το internet
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) {
    return;
  }
  event.respondWith(
    caches.match(request, { ignoreSearch: true })
      .then((cached) => cached || fetch(request)),
  );
});
