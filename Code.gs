/**
 * BACKEND GOOGLE APPS SCRIPT — Pencarian SLS Enrekang (v2)
 * ----------------------------------------------------------
 * Cara pakai singkat ada di file CARA_DEPLOY.md.
 *
 * Sheet yang dipakai:
 *   - "SLS"     : data dusun/SLS
 *   - "DESA"    : data desa/kelurahan
 *   - "RIWAYAT" : dibuat OTOMATIS oleh script ini, mencatat setiap perubahan data.
 *
 * PENTING — kolom tambahan yang perlu Anda tambahkan MANUAL satu kali di sheet
 * "SLS" dan "DESA" (tambahkan sebagai kolom baru paling kanan, beri nama header
 * PERSIS seperti ini):
 *     status_verifikasi
 * Boleh dikosongkan untuk baris yang sudah ada (dianggap netral/terverifikasi).
 *
 * KEAMANAN — LOGIN DI SISI SERVER (v3)
 * Tidak ada lagi kata sandi atau kunci rahasia di file HTML. Akun disimpan di
 * Script Properties (tidak terlihat di spreadsheet maupun di GitHub), kata sandi
 * disimpan dalam bentuk hash. Alur:
 *   1. Browser mengirim aksi "login" (nama pengguna + kata sandi).
 *   2. Server memeriksa, lalu mengembalikan token sesi acak (berlaku SESSION_SECONDS).
 *   3. Setiap aksi tulis harus membawa token itu. Peran (admin / bps7316) dan nama
 *      pencatat riwayat ditentukan SERVER dari token, bukan dari kiriman browser.
 *   - admin   : semua aksi (add, update, delete, update_coords, verify)
 *   - bps7316 : HANYA "update_coords" (otomatis "BELUM DIVERIFIKASI" sampai dicek Admin)
 *   - Sheet RIWAYAT hanya bisa dibaca setelah login.
 *
 * MEMBUAT / MENGUBAH AKUN — lihat fungsi simpanAkun() di bagian bawah file ini.
 *
 * NOTIFIKASI EMAIL — isi ADMIN_EMAIL di bawah untuk menerima email setiap kali
 * ada perubahan data. Kosongkan ('') untuk menonaktifkan.
 */

const SESSION_SECONDS = 6 * 60 * 60; // masa berlaku login (maks. 21600 = 6 jam untuk CacheService)
const MAX_LOGIN_FAILS = 5;           // gagal login berturut-turut sebelum dikunci sementara
const LOCK_SECONDS = 10 * 60;        // lama penguncian (detik)
const ADMIN_EMAIL = 'ipdsekg@gmail.com'; // contoh: 'nama.anda@gmail.com'  (kosongkan untuk menonaktifkan notifikasi)

/**
 * BACKUP OTOMATIS KE DRIVE
 * ------------------------
 * BACKUP_FOLDER_NAME : nama folder di Google Drive tempat salinan backup disimpan
 *                       (dibuat otomatis kalau belum ada).
 * BACKUP_KEEP_DAYS    : salinan backup yang lebih tua dari sekian hari akan dihapus
 *                       otomatis supaya folder Drive tidak penuh. Set 0 untuk
 *                       menyimpan semua backup selamanya (tidak pernah dihapus).
 *
 * CARA MENGAKTIFKAN (hanya perlu dilakukan SEKALI):
 *   1. Buka project Apps Script ini di script.google.com.
 *   2. Di dropdown daftar fungsi (atas, sebelah tombol ▷ Jalankan), pilih fungsi
 *      "setupBackupTrigger".
 *   3. Klik ▷ Jalankan. Google akan meminta izin akses Drive — izinkan (klik akun
 *      Anda lalu "Lanjutkan"/"Allow").
 *   4. Selesai — mulai saat itu, backup akan berjalan otomatis setiap hari sekitar
 *      jam 02:00 dini hari (waktu zona skrip ini), tanpa perlu dibuka manual lagi.
 *   5. Untuk cek riwayat backup: buka folder "Backup Pencarian SLS Enrekang" di
 *      Google Drive Anda, atau lihat menu Triggers (ikon jam ⏰ di sisi kiri editor
 *      Apps Script) untuk memastikan trigger "backupSpreadsheetToDrive" aktif.
 *   6. Untuk backup manual kapan saja (di luar jadwal otomatis), pilih fungsi
 *      "backupSpreadsheetToDrive" lalu klik ▷ Jalankan.
 */
const BACKUP_FOLDER_NAME = 'Backup Pencarian SLS Enrekang';
const BACKUP_KEEP_DAYS = 30;

function sheetToRows_(sheet) {
  const values = sheet.getDataRange().getValues();
  const headers = values[0];
  return values.slice(1)
    .filter(row => row.some(cell => cell !== '' && cell !== null))
    .map(row => {
      const obj = {};
      headers.forEach((h, i) => obj[h] = row[i]);
      return obj;
    });
}

// doGet melayani data publik (SLS & DESA) dan daftar USULAN (nomor HP disamarkan untuk non-Admin). Sheet lain ditolak.
function doGet(e) {
  if (e && e.parameter && String(e.parameter.sheet || '').toLowerCase() === 'usulan') return usulanGet_(e);
  if (e && e.parameter && String(e.parameter.sheet || '').toLowerCase() === 'usulan_foto') return usulanFoto_(e);
  if (e && e.parameter && String(e.parameter.sheet || '').toLowerCase() === 'progres') return progresGet_(e);
  if (e && e.parameter && String(e.parameter.sheet || '').toLowerCase() === 'sejarah') return sejarahGet_(e);   // hanya untuk yang login
  if (e && e.parameter && String(e.parameter.sheet || '').toLowerCase() === 'sejarah_foto') return sejarahFoto_(e);   // hanya untuk yang login
  const wanted = ((e.parameter.sheet || 'sls') + '').toUpperCase();
  if (wanted !== 'SLS' && wanted !== 'DESA') {
    return jsonOutput({ error: 'Sheet tidak tersedia untuk akses publik.' });
  }
  const sheet = findSheet(wanted);
  if (!sheet) return jsonOutput({ error: 'Sheet "' + wanted + '" tidak ditemukan.' });
  return jsonOutput(sheetToRows_(sheet));
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); }
  catch (err) { return jsonOutput({ success: false, error: 'Permintaan tidak valid.' }); }

  // USULAN perubahan wilayah: kirim usulan terbuka tanpa login; ubah status dicek Admin di dalam usulanPost_.
  if (body.sheet === 'usulan') return usulanPost_(body);
  if (body.sheet === 'progres') return progresPost_(body);   // dicek login di dalam fungsinya
  if (body.sheet === 'sejarah') return sejarahPost_(body);   // Admin atau penyunting yang ditunjuk

  if (body.action === 'login') return handleLogin_(body);
  if (body.action === 'log_visit') return handleLogVisit_(body);

  const session = getSession_(body.token);
  if (!session) {
    return jsonOutput({ success: false, authError: true, error: 'Sesi login berakhir atau tidak valid. Silakan login ulang.' });
  }
  if (body.action === 'logout') {
    CacheService.getScriptCache().remove('tok:' + body.token);
    return jsonOutput({ success: true });
  }
  if (body.action === 'get_riwayat') {
    const rs = findSheet('RIWAYAT');
    return jsonOutput(rs ? sheetToRows_(rs) : []);
  }
  if (body.action === 'get_kunjungan') {
    const vs = findSheet('KUNJUNGAN');
    return jsonOutput(vs ? sheetToRows_(vs) : []);
  }

  const isAdmin = session.role === 'admin';
  const isBps = session.role === 'bps7316';
  if (!isAdmin && !isBps) {
    return jsonOutput({ success: false, error: 'Unauthorized: peran tidak dikenal.' });
  }
  const bpsAllowedActions = ['update_coords'];
  if (isBps && bpsAllowedActions.indexOf(body.action) === -1) {
    return jsonOutput({ success: false, error: 'Unauthorized: peran ini hanya diizinkan memperbarui titik koordinat.' });
  }

  const wanted = (body.sheet === 'desa') ? 'DESA' : 'SLS';
  const idKey = (body.sheet === 'desa') ? 'iddesa' : 'id';
  const nameKey = (body.sheet === 'desa') ? 'nmdesa' : 'nmsls';
  const sheet = findSheet(wanted);
  if (!sheet) {
    return jsonOutput({ success: false, error: 'Sheet "' + wanted + '" tidak ditemukan.', sheets_tersedia: listSheetNames() });
  }
  const lastCol = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const verifColIdx = headers.indexOf('status_verifikasi'); // -1 kalau kolomnya belum ditambahkan

  const who = session.username;   // dari sesi server, bukan dari kiriman browser
  const role = session.role;

  if (body.action === 'add') {
    const row = headers.map(h => (body.data && body.data[h] !== undefined) ? body.data[h] : '');
    if (verifColIdx > -1 && row[verifColIdx] === '') row[verifColIdx] = 'TERVERIFIKASI';
    sheet.appendRow(row);
    logAndNotify({
      sheetName: body.sheet, aksi: 'TAMBAH', id: body.data[idKey], nama_item: body.data[nameKey],
      kecamatan: body.data.nmkec, ringkasan: 'Data baru ditambahkan.', who, role
    });

  } else if (body.action === 'update') {
    const idColIdx = headers.indexOf(idKey);
    const values = sheet.getDataRange().getValues();
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][idColIdx]) === String(body.data[idKey])) {
        const oldRow = values[i];
        const row = headers.map((h, colIdx) =>
          (body.data[h] !== undefined) ? body.data[h] : oldRow[colIdx]
        );
        sheet.getRange(i + 1, 1, 1, headers.length).setValues([row]);
        const ringkasan = buildDiffSummary(headers, oldRow, row);
        logAndNotify({
          sheetName: body.sheet, aksi: 'EDIT', id: body.data[idKey], nama_item: body.data[nameKey] || oldRow[headers.indexOf(nameKey)],
          kecamatan: body.data.nmkec || oldRow[headers.indexOf('nmkec')], ringkasan, who, role
        });
        break;
      }
    }

  } else if (body.action === 'update_coords') {
    const idColIdx = headers.indexOf(idKey);
    const latColIdx = headers.indexOf('lat');
    const lngColIdx = headers.indexOf('lng');
    if (idColIdx === -1 || latColIdx === -1 || lngColIdx === -1) {
      return jsonOutput({ success: false, error: 'Kolom id/lat/lng tidak ditemukan di sheet.' });
    }
    const values = sheet.getDataRange().getValues();
    let found = false;
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][idColIdx]) === String(body.data[idKey])) {
        sheet.getRange(i + 1, latColIdx + 1).setValue(body.data.lat);
        sheet.getRange(i + 1, lngColIdx + 1).setValue(body.data.lng);
        if (verifColIdx > -1) {
          sheet.getRange(i + 1, verifColIdx + 1).setValue(isAdmin ? 'TERVERIFIKASI' : 'BELUM DIVERIFIKASI');
        }
        found = true;
        break;
      }
    }
    if (!found) {
      return jsonOutput({ success: false, error: 'Data dengan id tersebut tidak ditemukan.' });
    }
    const ringkasan = `Koordinat diubah dari (${body.data.old_lat}, ${body.data.old_lng}) ke (${body.data.lat}, ${body.data.lng})`
      + (isBps ? ' — status: BELUM DIVERIFIKASI' : '');
    logAndNotify({
      sheetName: body.sheet, aksi: 'UPDATE KOORDINAT', id: body.data[idKey], nama_item: body.data.nama_item,
      kecamatan: body.data.nmkec, ringkasan, who, role
    });

  } else if (body.action === 'verify') {
    const idColIdx = headers.indexOf(idKey);
    if (verifColIdx === -1) {
      return jsonOutput({ success: false, error: 'Kolom status_verifikasi belum ada di sheet. Tambahkan dulu kolomnya.' });
    }
    const values = sheet.getDataRange().getValues();
    let found = false;
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][idColIdx]) === String(body.data[idKey])) {
        sheet.getRange(i + 1, verifColIdx + 1).setValue('TERVERIFIKASI');
        found = true;
        break;
      }
    }
    if (!found) return jsonOutput({ success: false, error: 'Data dengan id tersebut tidak ditemukan.' });
    logAndNotify({
      sheetName: body.sheet, aksi: 'VERIFIKASI', id: body.data[idKey], nama_item: body.data.nama_item,
      kecamatan: body.data.nmkec, ringkasan: 'Ditandai TERVERIFIKASI oleh Admin.', who, role
    });

  } else if (body.action === 'delete') {
    const idColIdx = headers.indexOf(idKey);
    const values = sheet.getDataRange().getValues();
    for (let i = 1; i < values.length; i++) {
      if (String(values[i][idColIdx]) === String(body.id)) {
        const oldRow = values[i];
        sheet.deleteRow(i + 1);
        logAndNotify({
          sheetName: body.sheet, aksi: 'HAPUS', id: body.id, nama_item: oldRow[headers.indexOf(nameKey)],
          kecamatan: oldRow[headers.indexOf('nmkec')], ringkasan: 'Data dihapus.', who, role
        });
        break;
      }
    }
  }

  return jsonOutput({ success: true });
}

/** Bandingkan baris lama vs baru, kembalikan ringkasan field yang berubah. */
function buildDiffSummary(headers, oldRow, newRow) {
  const changes = [];
  headers.forEach((h, i) => {
    const a = oldRow[i], b = newRow[i];
    if (String(a) !== String(b)) {
      changes.push(`${h}: "${a}" → "${b}"`);
    }
  });
  return changes.length ? changes.join('; ') : 'Tidak ada perubahan nilai.';
}

/** Catat ke sheet RIWAYAT (buat otomatis kalau belum ada) + kirim email kalau ADMIN_EMAIL diisi. */
function logAndNotify(entry) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = findSheet('RIWAYAT');
  if (!sheet) {
    sheet = ss.insertSheet('RIWAYAT');
    sheet.appendRow(['waktu', 'sheet', 'aksi', 'id', 'nama_item', 'kecamatan', 'ringkasan', 'diperbarui_oleh', 'peran']);
  }
  sheet.appendRow([
    new Date(), entry.sheetName || '', entry.aksi || '', entry.id || '',
    entry.nama_item || '', entry.kecamatan || '', entry.ringkasan || '',
    entry.who || '(tidak diisi)', entry.role || ''
  ]);

  if (ADMIN_EMAIL) {
    try {
      const subject = `[Pencarian SLS] ${entry.aksi} — ${entry.nama_item || entry.id}`;
      const message = [
        `Aksi: ${entry.aksi}`,
        `Data: ${entry.sheetName === 'desa' ? 'Desa/Kelurahan' : 'Dusun/SLS'}`,
        `Nama: ${entry.nama_item || '-'}`,
        `Kecamatan: ${entry.kecamatan || '-'}`,
        `Detail: ${entry.ringkasan || '-'}`,
        `Oleh: ${entry.who} (${entry.role})`,
        `Waktu: ${new Date().toLocaleString('id-ID')}`
      ].join('\n');
      MailApp.sendEmail(ADMIN_EMAIL, subject, message);
    } catch (err) {
      // Diamkan saja kalau gagal kirim email (mis. kuota harian habis) — jangan sampai
      // menggagalkan penyimpanan data hanya karena email gagal terkirim.
    }
  }
}

/**
 * Catat satu kunjungan situs ke sheet "KUNJUNGAN" (dibuat otomatis kalau belum ada).
 * TIDAK memerlukan login — dipanggil oleh semua pengunjung (Umum/petugas/Admin) saat
 * membuka halaman, supaya Admin/petugas bisa melihat statistik pemakaian situs.
 * Catatan: Google Apps Script tidak menyediakan alamat IP pengunjung ke web app untuk
 * alasan privasi, jadi yang dicatat adalah ID perangkat (dibuat acak & disimpan di
 * browser pengunjung), bukan IP.
 */
const VISIT_LOG_MIN_GAP_SECONDS = 240; // batas server: maksimal 1 catatan per ~4 menit per deviceId,
                                        // jaga-jaga kalau localStorage pengirim dihapus/dipalsukan
function handleLogVisit_(body) {
  try {
    const deviceId = String(body.deviceId || '-').slice(0, 60);
    const cache = CacheService.getScriptCache();
    const rateKey = 'visitrl:' + deviceId;
    if (cache.get(rateKey)) {
      // Sudah tercatat baru-baru ini dari deviceId yang sama — anggap sukses tanpa menulis baris baru.
      return jsonOutput({ success: true, throttled: true });
    }
    cache.put(rateKey, '1', VISIT_LOG_MIN_GAP_SECONDS);

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = findSheet('KUNJUNGAN');
    if (!sheet) {
      sheet = ss.insertSheet('KUNJUNGAN');
      sheet.appendRow(['waktu', 'deviceId', 'peran', 'tab']);
    }
    sheet.appendRow([
      new Date(),
      deviceId,
      String(body.role || 'umum').slice(0, 20),
      String(body.tab || '-').slice(0, 30)
    ]);
    return jsonOutput({ success: true });
  } catch (err) {
    // Jangan sampai kegagalan pencatatan kunjungan mengganggu pengalaman pengunjung.
    return jsonOutput({ success: false });
  }
}

/** Cari sheet berdasarkan nama, tidak peduli huruf besar/kecil atau spasi berlebih. */
function findSheet(wantedName) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const target = wantedName.trim().toLowerCase();
  const all = ss.getSheets();
  for (let i = 0; i < all.length; i++) {
    if (all[i].getName().trim().toLowerCase() === target) return all[i];
  }
  return null;
}

function listSheetNames() {
  return SpreadsheetApp.getActiveSpreadsheet().getSheets().map(s => s.getName());
}

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* =========================================================================
 * BACKUP OTOMATIS SPREADSHEET KE GOOGLE DRIVE
 * =========================================================================
 * Jalankan "setupBackupTrigger" SEKALI SAJA (lihat instruksi di bagian atas
 * file ini) untuk memasang jadwal harian. Fungsi ini AMAN dijalankan berkali-
 * kali — ia akan membersihkan trigger lama dengan nama fungsi yang sama dulu
 * sebelum memasang yang baru, supaya tidak dobel.
 */
function setupBackupTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backupSpreadsheetToDrive') {
      ScriptApp.deleteTrigger(t);
    }
  });
  ScriptApp.newTrigger('backupSpreadsheetToDrive')
    .timeBased()
    .everyDays(1)
    .atHour(2) // sekitar jam 02:00 dini hari, waktu zona skrip (lihat Project Settings > Time zone)
    .create();

  // Langsung jalankan satu kali sekarang juga supaya ada backup pertama tanpa menunggu jadwal.
  backupSpreadsheetToDrive();
}

/** Hapus jadwal backup otomatis (kalau suatu saat ingin dimatikan). */
function removeBackupTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'backupSpreadsheetToDrive') {
      ScriptApp.deleteTrigger(t);
    }
  });
}

/** Salin spreadsheet ini ke folder backup di Drive, lalu bersihkan backup yang sudah kedaluwarsa. */
function backupSpreadsheetToDrive() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sourceFile = DriveApp.getFileById(ss.getId());
    const folder = getOrCreateBackupFolder();

    const timestamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Makassar', 'yyyy-MM-dd_HHmm');
    const backupName = ss.getName() + ' - backup ' + timestamp;
    sourceFile.makeCopy(backupName, folder);

    if (BACKUP_KEEP_DAYS > 0) {
      cleanupOldBackups(folder, BACKUP_KEEP_DAYS);
    }
  } catch (err) {
    // Kalau backup gagal (mis. kuota Drive penuh), catat ke RIWAYAT dan kirim email
    // supaya Admin tahu, tapi jangan sampai melempar error yang menghentikan trigger.
    try {
      logAndNotify({
        sheetName: '-', aksi: 'BACKUP GAGAL', id: '-', nama_item: '-',
        kecamatan: '-', ringkasan: 'Backup otomatis ke Drive gagal: ' + err.message,
        who: 'Sistem (trigger otomatis)', role: 'sistem'
      });
    } catch (e2) { /* diamkan kalau pencatatan pun gagal */ }
  }
}

/** Cari folder backup di Drive berdasarkan nama, buat baru kalau belum ada. */
function getOrCreateBackupFolder() {
  const existing = DriveApp.getFoldersByName(BACKUP_FOLDER_NAME);
  if (existing.hasNext()) return existing.next();
  return DriveApp.createFolder(BACKUP_FOLDER_NAME);
}

/** Hapus (pindah ke sampah) salinan backup yang lebih tua dari BACKUP_KEEP_DAYS hari. */
function cleanupOldBackups(folder, keepDays) {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - keepDays);
  const files = folder.getFiles();
  while (files.hasNext()) {
    const f = files.next();
    if (f.getDateCreated() < cutoff) {
      f.setTrashed(true);
    }
  }
}


/* =========================================================================
 * AUTENTIKASI & MANAJEMEN AKUN
 * ========================================================================= */
function hashPassword_(pw, salt) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + ':' + pw, Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function getUsers_() {
  const raw = PropertiesService.getScriptProperties().getProperty('USERS');
  return raw ? JSON.parse(raw) : {};
}

function saveUsers_(users) {
  PropertiesService.getScriptProperties().setProperty('USERS', JSON.stringify(users));
}

function handleLogin_(body) {
  const uname = String(body.username || '').trim();
  const key = uname.toLowerCase();
  const cache = CacheService.getScriptCache();
  const failKey = 'fail:' + key;
  const fails = Number(cache.get(failKey) || 0);
  if (fails >= MAX_LOGIN_FAILS) {
    return jsonOutput({ success: false, error: 'Terlalu banyak percobaan gagal. Coba lagi sekitar 10 menit lagi.' });
  }
  const u = key ? getUsers_()[key] : null;
  if (!u || hashPassword_(String(body.password || ''), u.salt) !== u.hash) {
    cache.put(failKey, String(fails + 1), LOCK_SECONDS);
    return jsonOutput({ success: false, error: 'Nama pengguna atau kata sandi salah.' });
  }
  cache.remove(failKey);
  const token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  cache.put('tok:' + token, JSON.stringify({ username: u.username, role: u.role }), SESSION_SECONDS);
  return jsonOutput({ success: true, token: token, username: u.username, role: u.role });
}

function getSession_(token) {
  if (!token) return null;
  const raw = CacheService.getScriptCache().get('tok:' + String(token));
  return raw ? JSON.parse(raw) : null;
}

/**
 * MEMBUAT / MENGUBAH AKUN — jalankan dari editor Apps Script (bukan dari web).
 *  1. Isi daftar AKUN di bawah (role: 'admin' atau 'bps7316').
 *  2. Pilih fungsi "simpanAkun" lalu klik ▷ Jalankan.
 *  3. SETELAH BERHASIL, HAPUS kata sandi dari daftar ini lalu simpan (Ctrl+S)
 *     supaya tidak tertinggal di kode. Akun yang sudah tersimpan tetap berlaku.
 * Menjalankan ulang dengan nama pengguna yang sama = mengganti kata sandi/peran.
 */
function simpanAkun() {
  const AKUN = [
    { username: 'Admin Utama',      password: 'ISI-SANDI-KUAT-DI-SINI', role: 'admin' },
    { username: 'Petugas BPS 7316', password: 'ISI-SANDI-KUAT-DI-SINI', role: 'bps7316' }
  ];
  const users = getUsers_();
  AKUN.forEach(function (a) {
    if (!a.password || a.password.indexOf('ISI-SANDI') === 0) return; // lewati yang belum diisi
    if (a.role !== 'admin' && a.role !== 'bps7316') throw new Error('Role tidak valid untuk ' + a.username);
    const salt = Utilities.getUuid();
    users[a.username.trim().toLowerCase()] = {
      username: a.username.trim(), role: a.role, salt: salt, hash: hashPassword_(a.password, salt)
    };
  });
  saveUsers_(users);
  Logger.log('Akun tersimpan: ' + Object.keys(users).join(', '));
}

/** Hapus satu akun: ubah nama di bawah lalu jalankan. */
function hapusAkun() {
  const NAMA = 'nama pengguna yang dihapus';
  const users = getUsers_();
  delete users[NAMA.trim().toLowerCase()];
  saveUsers_(users);
  Logger.log('Akun tersisa: ' + Object.keys(users).join(', '));
}

/** Lihat daftar nama akun & perannya (kata sandi tidak pernah bisa dilihat). */
function daftarAkun() {
  const users = getUsers_();
  Object.keys(users).forEach(function (k) { Logger.log(users[k].username + ' — ' + users[k].role); });
}


/* =========================================================================
 * USULAN PERUBAHAN WILAYAH (tab 'usulan' dibuat otomatis)
 * ========================================================================= */
const USULAN_SHEET = 'usulan';
const USULAN_COLS = ['id','waktu','jenis','nmkec','nmdesa','nama_sls','kode_sls','nama_baru','kd_sls_baru','kd_sub_baru','ubah_batas','muatan','jml_kk','jml_btt','jml_bbtt','jml_btt_kosong','jml_bku','koordinat',
  'keterangan','pengusul','jabatan','kontak','mfd','status','catatan_admin','diperbarui_oleh','diperbarui_waktu','ketua_sls','geometri','kegiatan','tautan','cid','foto'];

function usulanSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(USULAN_SHEET);
  if (!sh) {
    sh = ss.insertSheet(USULAN_SHEET);
    sh.appendRow(USULAN_COLS);
    sh.setFrozenRows(1);
    return sh;
  }
  // Tambahkan kolom baru (jika ada) di ujung kanan header, tanpa mengubah urutan kolom yang sudah ada.
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var head = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  USULAN_COLS.forEach(function (n) {
    if (head.indexOf(n) < 0) { sh.getRange(1, head.length + 1).setValue(n); head.push(n); }
  });
  return sh;
}
// Gambar batas (GeoJSON Feature) dari petugas lapangan: hanya diterima bila JSON valid, tipe garis/poligon, dan tidak terlalu besar.
function usulanGeom_(g) {
  try {
    if (!g) return '';
    var f = typeof g === 'string' ? JSON.parse(g) : g;
    if (!f || f.type !== 'Feature' || !f.geometry) return '';
    var t = f.geometry.type;
    if (t !== 'LineString' && t !== 'Polygon') return '';
    var s = JSON.stringify(f);
    return s.length > 45000 ? '' : s;
  } catch (e) { return ''; }
}
var USULAN_FOTO_FOLDER = 'Foto Usulan SLS Enrekang';
function usulanFotoFolder_() {
  var it = DriveApp.getFoldersByName(USULAN_FOTO_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(USULAN_FOTO_FOLDER);  // folder pribadi: tidak dibagikan
}
// Simpan foto kiriman (data URL JPEG, maks. 3) ke folder Drive. Mengembalikan daftar ID berkas.
function usulanSimpanFoto_(usulanId, list) {
  var ids = [];
  try {
    if (!list || !list.length) return ids;
    var folder = usulanFotoFolder_();
    for (var i = 0; i < Math.min(3, list.length); i++) {
      var s = String(list[i] || '');
      var m = s.match(/^data:image\/jpeg;base64,([A-Za-z0-9+\/=]+)$/);
      if (!m || m[1].length > 1000000) continue;   // hanya JPEG, maks. sekitar 750 KB per foto
      var blob = Utilities.newBlob(Utilities.base64Decode(m[1]), 'image/jpeg', usulanId + '_' + (i + 1) + '.jpg');
      ids.push(folder.createFile(blob).getId());
    }
  } catch (err) { /* foto gagal tersimpan tidak boleh menggagalkan usulan */ }
  return ids;
}
// Ambil satu foto (khusus Admin) sebagai data URL; hanya berkas di dalam folder foto usulan.
function usulanFoto_(e) {
  if (!cekTokenAdmin_(e.parameter.token)) return usulanJson_({ success: false, authError: true, error: 'Hanya Admin' });
  try {
    var f = DriveApp.getFileById(String(e.parameter.id || ''));
    var folder = usulanFotoFolder_(), ok = false, ps = f.getParents();
    while (ps.hasNext()) { if (ps.next().getId() === folder.getId()) ok = true; }
    if (!ok) return usulanJson_({ success: false, error: 'Berkas tidak termasuk foto usulan' });
    return usulanJson_({ success: true, data: 'data:image/jpeg;base64,' + Utilities.base64Encode(f.getBlob().getBytes()) });
  } catch (err) { return usulanJson_({ success: false, error: 'Foto tidak ditemukan' }); }
}
function usulanJson_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
// Admin = sesi login valid dengan peran 'admin' (memakai getSession_ yang sudah ada di atas).
function cekTokenAdmin_(token) {
  const s = getSession_(token);
  return !!(s && s.role === 'admin');
}
function maskKontak_(k) {
  k = String(k == null ? '' : k).trim();
  if (!k) return '';
  var tail = k.length > 4 ? k.slice(-4) : '';
  return new Array(Math.max(k.length - tail.length, 4) + 1).join('x') + tail;  // mis. 081234567890 -> xxxxxxxx7890
}
function usulanGet_(e) {
  var isAdmin = !!(e && e.parameter && cekTokenAdmin_(e.parameter.token));
  var v = usulanSheet_().getDataRange().getValues();
  var head = v.shift(), out = [];
  v.forEach(function (r) {
    var o = {}; head.forEach(function (h, i) { o[h] = r[i] instanceof Date ? r[i].toISOString() : r[i]; });
    if (!isAdmin) { o.kontak = maskKontak_(o.kontak); }  // non-Admin: hanya 4 digit terakhir terlihat
    // Foto hanya untuk Admin: pengunjung lain hanya melihat jumlahnya, bukan ID berkasnya.
    var fids = []; try { fids = o.foto ? JSON.parse(o.foto) : []; } catch (e0) { fids = []; }
    o.foto_n = fids.length;
    if (!isAdmin) { delete o.foto; }
    out.push(o);
  });
  return usulanJson_(out);
}
function usulanPost_(p) {
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = usulanSheet_(), d = p.data || {};
    if (p.action === 'usulan_add') {
      var clip = function (x, n) { x = String(x == null ? '' : x).trim().slice(0, n); return /^[=+\-@]/.test(x) ? "'" + x : x; };
      // Pengaman spam: kolom jebakan harus kosong + batas kiriman per perangkat dan global.
      if (d.hp) return usulanJson_({ success: true, id: 'ok' });  // bot: pura-pura sukses, tidak disimpan
      var cache = CacheService.getScriptCache();
      var dev = String(d.device || 'x').slice(0, 60);
      var kDev = 'usl:' + dev, kAll = 'usl:all';
      if (Number(cache.get(kDev) || 0) >= 5) return usulanJson_({ success: false, error: 'Terlalu banyak usulan dari perangkat ini. Coba lagi sekitar 30 menit.' });
      if (Number(cache.get(kAll) || 0) >= 60) return usulanJson_({ success: false, error: 'Server sedang menerima terlalu banyak usulan. Coba lagi nanti.' });
      cache.put(kDev, String(Number(cache.get(kDev) || 0) + 1), 1800);
      cache.put(kAll, String(Number(cache.get(kAll) || 0) + 1), 3600);
      if (!d.jenis || !d.pengusul || !d.keterangan) return usulanJson_({ success: false, error: 'Data wajib belum lengkap' });
      // Cegah ganda bila HP mengirim ulang (antrian offline): cid yang sama dikembalikan sebagai sukses.
      var cidIn = clip(d.cid, 40);
      if (cidIn) {
        var all0 = sh.getDataRange().getValues(), h0 = all0[0], ic = h0.indexOf('cid'), ii = h0.indexOf('id');
        if (ic > -1) for (var q = 1; q < all0.length; q++) { if (String(all0[q][ic]) === cidIn) return usulanJson_({ success: true, id: all0[q][ii], dup: true }); }
      }
      var id = 'U' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyMMddHHmmss') + Math.floor(Math.random() * 90 + 10);
      var row = {
        id: id, waktu: Utilities.formatDate(new Date(), 'Asia/Makassar', "yyyy-MM-dd'T'HH:mm:ss"),
        jenis: clip(d.jenis, 60), nmkec: clip(d.nmkec, 80), nmdesa: clip(d.nmdesa, 80), nama_sls: clip(d.nama_sls, 120),
        kode_sls: clip(d.kode_sls, 40), nama_baru: clip(d.nama_baru, 150), kd_sls_baru: clip(d.kd_sls_baru, 4), kd_sub_baru: clip(d.kd_sub_baru, 2), ubah_batas: clip(d.ubah_batas, 5), muatan: clip(d.muatan, 3), jml_kk: clip(d.jml_kk, 8), jml_btt: clip(d.jml_btt, 8), jml_bbtt: clip(d.jml_bbtt, 8), jml_btt_kosong: clip(d.jml_btt_kosong, 8), jml_bku: clip(d.jml_bku, 8), koordinat: clip(d.koordinat, 50),
        keterangan: clip(d.keterangan, 2000), pengusul: clip(d.pengusul, 100), jabatan: clip(d.jabatan, 100),
        geometri: usulanGeom_(d.geometri), kegiatan: clip(d.kegiatan, 60), tautan: (/^https?:\/\//i.test(String(d.tautan||'')) ? clip(d.tautan, 300) : ''), cid: cidIn, kontak: clip(d.kontak, 50), ketua_sls: clip(d.ketua_sls, 100), mfd: clip(d.mfd, 10), status: 'Baru', catatan_admin: '', diperbarui_oleh: '', diperbarui_waktu: ''
      };
      var hdr = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      sh.appendRow(hdr.map(function (c) { return row[c] === undefined ? '' : row[c]; }));
      if (ADMIN_EMAIL) {
        try {
          MailApp.sendEmail(ADMIN_EMAIL, '[Pencarian SLS] Usulan baru: ' + row.jenis + ' — ' + row.nmdesa, [
            'Jenis: ' + row.jenis, 'Wilayah: ' + row.nmdesa + ', Kec. ' + row.nmkec, 'SLS: ' + (row.nama_sls || '-'),
            'Usulan nama/kode: ' + (row.nama_baru || '-') + ' ' + (row.kd_sls_baru || ''), 'Perubahan batas: ' + (row.ubah_batas || '-'),
            'Titik: ' + (row.koordinat || '-'), 'Uraian: ' + row.keterangan,
            'Pengusul: ' + row.pengusul + (row.jabatan ? ' (' + row.jabatan + ')' : '') + ' / HP ' + (row.kontak || '-'),
            'ID: ' + id, 'Tinjau di tab "Usulan Perubahan" pada aplikasi atau sheet "usulan".'
          ].join('\n'));
        } catch (err) { /* jangan gagalkan penyimpanan karena email */ }
      }
      var fotoIds = usulanSimpanFoto_(id, d.foto_data);
      if (fotoIds.length) {
        var hdF = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0], cF = hdF.indexOf('foto');
        if (cF > -1) sh.getRange(sh.getLastRow(), cF + 1).setValue(JSON.stringify(fotoIds));
      }
      return usulanJson_({ success: true, id: id, foto: fotoIds.length });
    }
    if (p.action === 'usulan_status') {
      if (!cekTokenAdmin_(p.token)) return usulanJson_({ success: false, authError: true, error: 'Hanya Admin' });
      var vals = sh.getDataRange().getValues(), head = vals[0];
      var ci = function (n) { return head.indexOf(n); };
      for (var i = 1; i < vals.length; i++) {
        if (String(vals[i][ci('id')]) === String(d.id)) {
          sh.getRange(i + 1, ci('status') + 1).setValue(d.status);
          sh.getRange(i + 1, ci('catatan_admin') + 1).setValue(String(d.catatan_admin || '').slice(0, 500));
          sh.getRange(i + 1, ci('diperbarui_oleh') + 1).setValue(String((getSession_(p.token) || {}).username || ''));
          sh.getRange(i + 1, ci('diperbarui_waktu') + 1).setValue(new Date());
          return usulanJson_({ success: true });
        }
      }
      return usulanJson_({ success: false, error: 'ID tidak ditemukan' });
    }
    if (p.action === 'usulan_edit' || p.action === 'usulan_delete') {
      if (!cekTokenAdmin_(p.token)) return usulanJson_({ success: false, authError: true, error: 'Hanya Admin' });
      var who = String((getSession_(p.token) || {}).username || '');
      var vs = sh.getDataRange().getValues(), hd = vs[0];
      var cx = function (n) { return hd.indexOf(n); };
      var cl = function (x, n) { x = String(x == null ? '' : x).trim().slice(0, n); return /^[=+\-@]/.test(x) ? "'" + x : x; };
      for (var j = 1; j < vs.length; j++) {
        if (String(vs[j][cx('id')]) !== String(d.id)) continue;
        var ket = String(vs[j][cx('jenis')]) + ' — ' + String(vs[j][cx('nmdesa')]) + ' (' + String(vs[j][cx('pengusul')]) + ')';
        if (p.action === 'usulan_delete') {
          try { JSON.parse(String(vs[j][cx('foto')] || '[]')).forEach(function (fid) { try { DriveApp.getFileById(fid).setTrashed(true); } catch (e1) {} }); } catch (e2) {}
          sh.deleteRow(j + 1);
          logAndNotify({ sheetName: 'usulan', aksi: 'HAPUS USULAN', id: d.id, nama_item: ket, kecamatan: vs[j][cx('nmkec')], ringkasan: 'Usulan dihapus.', who: who, role: 'admin' });
          return usulanJson_({ success: true });
        }
        var batas = { jenis: 60, nmkec: 80, nmdesa: 80, nama_sls: 120, kode_sls: 40, nama_baru: 150, kd_sls_baru: 4, kd_sub_baru: 2,
          ubah_batas: 5, muatan: 3, jml_kk: 8, jml_btt: 8, jml_bbtt: 8, jml_btt_kosong: 8, jml_bku: 8, koordinat: 50,
          keterangan: 2000, pengusul: 100, jabatan: 100, kontak: 50, ketua_sls: 100, kegiatan: 60, tautan: 300, catatan_admin: 500 };
        var ubah = [];
        Object.keys(batas).forEach(function (k) {
          if (d[k] === undefined || cx(k) < 0) return;
          var baru = cl(d[k], batas[k]), lama = String(vs[j][cx(k)]);
          if (baru !== lama) { sh.getRange(j + 1, cx(k) + 1).setValue(baru); ubah.push(k + ': "' + lama.slice(0, 40) + '" → "' + baru.slice(0, 40) + '"'); }
        });
        sh.getRange(j + 1, cx('diperbarui_oleh') + 1).setValue(who);
        sh.getRange(j + 1, cx('diperbarui_waktu') + 1).setValue(new Date());
        logAndNotify({ sheetName: 'usulan', aksi: 'EDIT USULAN', id: d.id, nama_item: ket, kecamatan: vs[j][cx('nmkec')], ringkasan: ubah.length ? ubah.join('; ') : 'Tidak ada perubahan nilai.', who: who, role: 'admin' });
        return usulanJson_({ success: true });
      }
      return usulanJson_({ success: false, error: 'ID tidak ditemukan' });
    }
    return usulanJson_({ success: false, error: 'Aksi tidak dikenal' });
  } finally { lock.releaseLock(); }
}


/* =========================================================================
 * PROGRES KEGIATAN PER SLS (tab 'progres' dibuat otomatis)
 * Satu baris per (SLS, kegiatan). Hanya pengguna yang login yang boleh membaca;
 * hanya Admin dan petugas bps7316 yang boleh mengubah. Kegiatan baru hanya oleh Admin.
 * ========================================================================= */
const PROGRES_SHEET = 'progres';
const PROGRES_COLS = ['key', 'kegiatan', 'status', 'petugas', 'tanggal', 'catatan', 'diperbarui_oleh', 'diperbarui_waktu'];
const PROGRES_MARK = '0-0-0-0';   // baris penanda untuk mendaftarkan nama kegiatan baru
const PROGRES_STATUS = ['Belum', 'Sedang', 'Selesai'];

function progresSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(PROGRES_SHEET);
  if (!sh) {
    sh = ss.insertSheet(PROGRES_SHEET);
    sh.getRange(1, 1, 1, PROGRES_COLS.length).setValues([PROGRES_COLS]);
    sh.getRange(1, 1, sh.getMaxRows(), PROGRES_COLS.length).setNumberFormat('@');  // semua teks, supaya tanggal tidak berubah jadi Date
    sh.setFrozenRows(1);
  }
  return sh;
}
function progresStr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Makassar', "yyyy-MM-dd'T'HH:mm:ss");
  return v == null ? '' : String(v);
}
function progresGet_(e) {
  if (!getSession_(e.parameter.token)) return usulanJson_({ success: false, authError: true, error: 'Sesi login berakhir atau tidak valid. Silakan login ulang.' });
  var v = progresSheet_().getDataRange().getValues(), head = v.shift(), out = [];
  v.forEach(function (r) {
    if (!r[0] && !r[1]) return;
    var o = {}; head.forEach(function (h, i) { o[h] = progresStr_(r[i]); });
    out.push(o);
  });
  return usulanJson_(out);
}
function progresPost_(p) {
  var s = getSession_(p.token);
  if (!s) return usulanJson_({ success: false, authError: true, error: 'Sesi login berakhir atau tidak valid. Silakan login ulang.' });
  if (s.role !== 'admin' && s.role !== 'bps7316') return usulanJson_({ success: false, error: 'Peran ini tidak boleh mengubah progres.' });
  if (p.action !== 'progres_set') return usulanJson_({ success: false, error: 'Aksi tidak dikenal' });
  var d = p.data || {};
  var clip = function (x, n) { x = String(x == null ? '' : x).trim().slice(0, n); return /^[=+\-@]/.test(x) ? "'" + x : x; };
  var kegiatan = clip(d.kegiatan, 60), status = String(d.status || '');
  if (!kegiatan) return usulanJson_({ success: false, error: 'Nama kegiatan wajib diisi.' });
  if (PROGRES_STATUS.indexOf(status) < 0) return usulanJson_({ success: false, error: 'Status tidak valid.' });
  var keys = (d.keys || []).map(String).filter(function (k) { return /^\d+-\d+-\d+-\d+$/.test(k); });
  if (!keys.length || keys.length > 800) return usulanJson_({ success: false, error: 'Jumlah SLS tidak valid (1–800).' });
  var daftarkan = keys.indexOf(PROGRES_MARK) > -1;
  if (daftarkan && s.role !== 'admin') return usulanJson_({ success: false, error: 'Kegiatan baru hanya bisa dibuat Admin.' });
  var tanggal = /^\d{4}-\d{2}-\d{2}$/.test(String(d.tanggal || '')) ? String(d.tanggal) : '';
  var petugas = clip(d.petugas, 100), catatan = clip(d.catatan, 300);
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = progresSheet_();
    var values = sh.getDataRange().getValues();
    var idx = {};
    for (var i = 1; i < values.length; i++) idx[progresStr_(values[i][0]) + '|' + progresStr_(values[i][1])] = i;
    var now = Utilities.formatDate(new Date(), 'Asia/Makassar', "yyyy-MM-dd'T'HH:mm:ss");
    var n = 0;
    keys.forEach(function (k) {
      var row = [k, kegiatan, status, petugas, tanggal, catatan, s.username, now];
      var at = idx[k + '|' + kegiatan];
      if (at !== undefined) {
        // pertahankan petugas/tanggal/catatan lama bila tidak dikirim
        var old = values[at];
        row[3] = d.petugas === undefined ? progresStr_(old[3]) : petugas;
        row[4] = d.tanggal === undefined ? progresStr_(old[4]) : tanggal;
        row[5] = d.catatan === undefined ? progresStr_(old[5]) : catatan;
        values[at] = row;
      } else { values.push(row); idx[k + '|' + kegiatan] = values.length - 1; }
      n++;
    });
    sh.getRange(1, 1, values.length, PROGRES_COLS.length).setNumberFormat('@').setValues(values.map(function (r) { return r.slice(0, PROGRES_COLS.length); }));
    // catatan di RIWAYAT (tanpa email, supaya perubahan massal tidak membanjiri kotak masuk)
    try {
      var rs = findSheet('RIWAYAT');
      if (!rs) { rs = SpreadsheetApp.getActiveSpreadsheet().insertSheet('RIWAYAT'); rs.appendRow(['waktu', 'sheet', 'aksi', 'id', 'nama_item', 'kecamatan', 'ringkasan', 'diperbarui_oleh', 'peran']); }
      rs.appendRow([new Date(), 'progres', daftarkan ? 'KEGIATAN BARU' : 'PROGRES', daftarkan ? '' : (keys.length === 1 ? keys[0] : keys.length + ' SLS'),
        kegiatan, '', daftarkan ? 'Kegiatan didaftarkan.' : (n + ' SLS → ' + status + (petugas ? ', petugas ' + petugas : '')), s.username, s.role]);
    } catch (e2) {}
    return usulanJson_({ success: true, n: n });
  } finally { lock.releaseLock(); }
}


/* =========================================================================
 * CATATAN SEJARAH WILAYAH (tab 'sejarah' dibuat otomatis)
 * Satu baris per wilayah historis (maiwa / enrekang / duri): nama kampung, pusat kerajaan,
 * pusat pemerintahan dari dulu sampai sekarang. Boleh dibaca yang sudah login; hanya Admin yang boleh mengubah.
 * ========================================================================= */
const SEJARAH_SHEET = 'sejarah';
const SEJARAH_COLS = ['wilayah', 'teks', 'diperbarui_oleh', 'diperbarui_waktu'];
const SEJARAH_WILAYAH = ['maiwa', 'enrekang', 'duri'];

function sejarahSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SEJARAH_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SEJARAH_SHEET);
    sh.getRange(1, 1, 1, SEJARAH_COLS.length).setValues([SEJARAH_COLS]);
    sh.getRange(1, 1, sh.getMaxRows(), SEJARAH_COLS.length).setNumberFormat('@');
    sh.setFrozenRows(1);
  }
  return sh;
}
function sejarahGet_(e) {
  if (!getSession_(e && e.parameter && e.parameter.token)) return usulanJson_({ success: false, authError: true, error: 'Login diperlukan.' });
  var v = sejarahSheet_().getDataRange().getValues(); v.shift();
  var out = v.filter(function (r) { return r[0]; }).map(function (r) {
    return { wilayah: progresStr_(r[0]), teks: progresStr_(r[1]), diperbarui_oleh: progresStr_(r[2]), diperbarui_waktu: progresStr_(r[3]) };
  });
  return usulanJson_(out);
}
function sejarahPenyunting_() {
  var v = sejarahSheet_().getDataRange().getValues();
  for (var i = 1; i < v.length; i++) if (progresStr_(v[i][0]) === '_penyunting')
    return progresStr_(v[i][1]).split(',').map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean);
  return [];
}
function sejarahPenyuntingSet_(d, s) {
  var daftar = String(d.teks || '').replace(/[^A-Za-z0-9_.,@\- ]/g, '').split(',').map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean).slice(0, 50).join(',');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = sejarahSheet_(), values = sh.getDataRange().getValues();
    var now = Utilities.formatDate(new Date(), 'Asia/Makassar', "yyyy-MM-dd'T'HH:mm:ss");
    var at = -1;
    for (var i = 1; i < values.length; i++) if (progresStr_(values[i][0]) === '_penyunting') { at = i; break; }
    var row = ['_penyunting', daftar, s.username, now];
    if (at < 0) values.push(row); else values[at] = row;
    sh.getRange(1, 1, values.length, SEJARAH_COLS.length).setNumberFormat('@').setValues(values.map(function (r) { return r.slice(0, SEJARAH_COLS.length); }));
    try {
      var rs = findSheet('RIWAYAT');
      if (rs) rs.appendRow([new Date(), 'sejarah', 'PENYUNTING SEJARAH', '_penyunting', daftar, '', 'Daftar penyunting sejarah diubah: ' + daftar, s.username, s.role]);
    } catch (e2) {}
    return usulanJson_({ success: true, waktu: now });
  } finally { lock.releaseLock(); }
}
function sejarahPost_(p) {
  var s = getSession_(p.token);
  if (!s) return usulanJson_({ success: false, authError: true, error: 'Sesi login berakhir atau tidak valid. Silakan login ulang.' });
  if (p.action === 'sejarah_penyunting_set') {
    if (s.role !== 'admin') return usulanJson_({ success: false, error: 'Hanya Admin yang boleh menunjuk penyunting.' });
    return sejarahPenyuntingSet_(p.data || {}, s);
  }
  if (s.role !== 'admin' && sejarahPenyunting_().indexOf(String(s.username || '').toLowerCase()) < 0)
    return usulanJson_({ success: false, error: 'Anda belum ditunjuk sebagai penyunting sejarah. Hubungi Admin.' });
  if (p.action === 'sejarah_foto_add') return sejarahFotoAdd_(p.data || {});
  if (p.action === 'sejarah_foto_del') return sejarahFotoDel_(p.data || {});
  if (p.action !== 'sejarah_set') return usulanJson_({ success: false, error: 'Aksi tidak dikenal' });
  var d = p.data || {};
  var wil = String(d.wilayah || '');
  if (SEJARAH_WILAYAH.indexOf(wil) < 0) return usulanJson_({ success: false, error: 'Wilayah tidak valid.' });
  var teks = String(d.teks == null ? '' : d.teks).replace(/\r/g, '').trim().slice(0, 40000);
  if (/^[=+\-@]/.test(teks)) teks = "'" + teks;   // cegah rumus
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    var sh = sejarahSheet_();
    var values = sh.getDataRange().getValues();
    var now = Utilities.formatDate(new Date(), 'Asia/Makassar', "yyyy-MM-dd'T'HH:mm:ss");
    var at = -1;
    for (var i = 1; i < values.length; i++) if (progresStr_(values[i][0]) === wil) { at = i; break; }
    var row = [wil, teks, s.username, now];
    if (at < 0) values.push(row); else values[at] = row;
    sh.getRange(1, 1, values.length, SEJARAH_COLS.length).setNumberFormat('@').setValues(values.map(function (r) { return r.slice(0, SEJARAH_COLS.length); }));
    try {
      var rs = findSheet('RIWAYAT');
      if (!rs) { rs = SpreadsheetApp.getActiveSpreadsheet().insertSheet('RIWAYAT'); rs.appendRow(['waktu', 'sheet', 'aksi', 'id', 'nama_item', 'kecamatan', 'ringkasan', 'diperbarui_oleh', 'peran']); }
      rs.appendRow([new Date(), 'sejarah', 'SEJARAH WILAYAH', wil, wil, '', 'Catatan sejarah wilayah ' + wil + ' diperbarui (' + teks.length + ' karakter).', s.username, s.role]);
    } catch (e2) {}
    return usulanJson_({ success: true, waktu: now });
  } finally { lock.releaseLock(); }
}


/* Foto sejarah: folder Drive pribadi; dibaca lewat Apps Script (wajib login) supaya tampil di aplikasi. */
var SEJARAH_FOTO_FOLDER = 'Foto Sejarah Wilayah Enrekang';
function sejarahFotoFolder_() {
  var it = DriveApp.getFoldersByName(SEJARAH_FOTO_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(SEJARAH_FOTO_FOLDER);
}
function sejarahFotoDiFolder_(f) {
  var folder = sejarahFotoFolder_(), ps = f.getParents();
  while (ps.hasNext()) { if (ps.next().getId() === folder.getId()) return true; }
  return false;
}
function sejarahFotoAdd_(d) {
  var wil = String(d.wilayah || '');
  if (SEJARAH_WILAYAH.indexOf(wil) < 0) return usulanJson_({ success: false, error: 'Wilayah tidak valid.' });
  var m = String(d.data || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+\/=]+)$/);
  if (!m || m[1].length > 1000000) return usulanJson_({ success: false, error: 'Foto harus JPEG dan maksimal sekitar 750 KB.' });
  var blob = Utilities.newBlob(Utilities.base64Decode(m[1]), 'image/jpeg', wil + '_' + new Date().getTime() + '.jpg');
  return usulanJson_({ success: true, id: sejarahFotoFolder_().createFile(blob).getId() });
}
function sejarahFotoDel_(d) {
  try {
    var f = DriveApp.getFileById(String(d.id || ''));
    if (!sejarahFotoDiFolder_(f)) return usulanJson_({ success: false, error: 'Berkas bukan foto sejarah.' });
    f.setTrashed(true);
    return usulanJson_({ success: true });
  } catch (err) { return usulanJson_({ success: false, error: 'Foto tidak ditemukan.' }); }
}
function sejarahFoto_(e) {
  if (!getSession_(e && e.parameter && e.parameter.token)) return usulanJson_({ success: false, authError: true, error: 'Login diperlukan.' });
  try {
    var f = DriveApp.getFileById(String(e.parameter.id || ''));
    if (!sejarahFotoDiFolder_(f)) return usulanJson_({ success: false, error: 'Berkas bukan foto sejarah.' });
    return usulanJson_({ success: true, data: 'data:image/jpeg;base64,' + Utilities.base64Encode(f.getBlob().getBytes()) });
  } catch (err) { return usulanJson_({ success: false, error: 'Foto tidak ditemukan.' }); }
}

/* =========================================================================
 * CADANGAN OTOMATIS TIAP 2 MINGGU
 * Menyalin seluruh spreadsheet ke folder Drive 'Cadangan Cari SLS' dan menyimpan 6 salinan terakhir.
 * Pasang sekali: pilih fungsi pasangCadanganMingguan di editor Apps Script, klik Run, lalu beri izin.
 * ========================================================================= */
var CADANGAN_FOLDER = 'Cadangan Cari SLS';
var CADANGAN_SIMPAN = 6;

function cadanganSekarang() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var it = DriveApp.getFoldersByName(CADANGAN_FOLDER);
  var folder = it.hasNext() ? it.next() : DriveApp.createFolder(CADANGAN_FOLDER);
  var tgl = Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyyy-MM-dd_HHmm');
  DriveApp.getFileById(ss.getId()).makeCopy(ss.getName() + ' - cadangan ' + tgl, folder);
  // hapus salinan terlama bila lebih dari CADANGAN_SIMPAN
  var files = [], fi = folder.getFiles();
  while (fi.hasNext()) files.push(fi.next());
  files.sort(function (a, b) { return b.getDateCreated() - a.getDateCreated(); });
  files.slice(CADANGAN_SIMPAN).forEach(function (f) { f.setTrashed(true); });
}
function pasangCadanganMingguan() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (t.getHandlerFunction() === 'cadanganSekarang') ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('cadanganSekarang').timeBased().everyWeeks(2).onWeekDay(ScriptApp.WeekDay.SUNDAY).atHour(2).create();   // tiap 2 minggu; untuk bulanan ganti dengan .onMonthDay(1).atHour(2)
  cadanganSekarang();   // buat salinan pertama sekarang
}
