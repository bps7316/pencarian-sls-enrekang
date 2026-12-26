/**
 * SERVICE WORKER — Pencarian SLS & Desa Enrekang (PWA)
 * -----------------------------------------------------
 * Tujuan: agar situs bisa di-"Add to Home Screen" dan tetap bisa dibuka saat
 * offline, menampilkan data dusun/SLS & desa terakhir yang tersimpan di
 * dalam file index.html itu sendiri (karena datanya sudah tertanam langsung
 * di HTML, bukan diambil lewat request terpisah).
 *
 * CATATAN PENTING (v4): halaman utama (index.html) sekarang memakai strategi
 * NETWORK-FIRST, bukan cache-first lagi. Jadi setiap kali index.html diganti
 * di GitHub, pengguna yang online akan SELALU mendapat versi terbaru secara
 * otomatis — tidak perlu lagi mengingat-ingat menaikkan CACHE_VERSION di
 * bawah ini setiap upload. Cache hanya dipakai sebagai cadangan saat benar-
 * benar offline (tidak ada koneksi sama sekali).
 *
 * Menaikkan CACHE_VERSION tetap berguna sesekali (misalnya kalau mengganti
 * ikon/manifest), karena itu akan membersihkan cache lama yang menumpuk.
 */
const CACHE_VERSION = 'v8';
const CACHE_NAME = 'sls-enrekang-' + CACHE_VERSION;

// Berkas inti aplikasi (app shell) yang wajib tersedia offline.
// Path relatif terhadap lokasi service-worker.js ini di GitHub Pages.
const CORE_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
  './peta_wilayah_enrekang.svg',
  './batas_desa.geojson'          // batas desa untuk publik (batas SLS hanya untuk yang login, tidak di-cache di sini)
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.all(
        CORE_ASSETS.map((url) =>
          cache.add(url).catch((err) => {
            // Jangan gagalkan instalasi SW hanya karena satu file gagal di-cache
            // (misalnya peta_wilayah_enrekang.svg belum diupload ke folder yang sama).
            console.warn('[SW] Gagal cache:', url, err);
          })
        )
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Hanya tangani request GET ke origin sendiri (file-file aplikasi ini).
  // Request ke luar (tile peta MapLibre/OpenFreeMap/Esri, Google Sheets Apps
  // Script, Google Fonts, Photon, dsb.) dibiarkan berjalan langsung lewat
  // jaringan seperti biasa — supaya data selalu yang terbaru saat online, dan
  // tidak membuat aplikasi terlihat "nyangkut" pakai data basi saat offline.
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) {
    return;
  }

  const url = new URL(req.url);
  const isHtmlDocument = req.mode === 'navigate'
    || url.pathname.endsWith('/')
    || url.pathname.endsWith('/index.html')
    || url.pathname.endsWith('.html');

  // Berkas batas wilayah (.geojson) juga NETWORK-FIRST (v6): kalau cache-first, perangkat
  // yang pernah memuat batas lama akan menampilkan batas LAMA dulu setelah file diganti di GitHub.
  // v7: peta statis (.svg) juga network-first, jadi peta baru dari Affinity langsung terlihat tanpa naik versi.
  const isBoundaryGeojson = url.pathname.endsWith('.geojson') || url.pathname.endsWith('.svg');

  if (isHtmlDocument || isBoundaryGeojson) {
    // NETWORK-FIRST untuk halaman utama & berkas batas: setiap update langsung
    // terlihat begitu pengguna online, tanpa jeda cache sama sekali.
    // Cache lama dipakai HANYA kalau jaringan benar-benar tidak terjangkau.
    event.respondWith(
      (isBoundaryGeojson ? fetch(req.url, { cache: 'no-cache' }) : fetch(req))
        .then((res) => {
          if (res && res.status === 200) {
            const resClone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, resClone));
          }
          return res;
        })
        .catch(() => caches.match(req))
    );
    return;
  }

  // Selain halaman utama (ikon, manifest, svg, geojson batas wilayah, dsb.):
  // cache-first supaya tetap cepat & bisa offline, sambil tetap memperbarui
  // cache di latar belakang untuk kunjungan berikutnya.
  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req)
        .then((res) => {
          if (res && res.status === 200) {
            const resClone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, resClone));
          }
          return res;
        })
        .catch(() => cached); // offline & belum ada di cache -> gagal total, tidak apa

      return cached || networkFetch;
    })
  );
});
