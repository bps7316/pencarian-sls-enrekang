/**
 * TAMBAHAN Apps Script — fitur "Usulan Perubahan Wilayah"
 * Tab Sheets: "usulan" (dibuat otomatis).
 *
 * LANGKAH:
 * 1) Tempel seluruh isi file ini ke proyek Apps Script Anda (file baru, mis. Usulan.gs).
 * 2) Di doGet(e) yang sudah ada, TAMBAHKAN di baris paling atas:
 *      if (e && e.parameter && e.parameter.sheet === 'usulan') return usulanGet_();
 * 3) Di doPost(e) yang sudah ada, setelah payload di-parse (JSON.parse(e.postData.contents)),
 *    TAMBAHKAN:
 *      if (payload.sheet === 'usulan') return usulanPost_(payload);
 * 4) Ubah fungsi cekTokenAdmin_ di bawah agar memakai pemeriksaan token admin yang SUDAH ada
 *    di skrip Anda (dipakai juga untuk aksi 'verify'/'update').
 * 5) Deploy > Kelola deployment > Edit > Versi baru > Deploy.
 */
var USULAN_SHEET = 'usulan';
var USULAN_COLS = ['id','waktu','jenis','nmkec','nmdesa','nama_sls','kode_sls','nama_baru','koordinat',
  'keterangan','pengusul','jabatan','kontak','mfd','status','catatan_admin','diperbarui_oleh','diperbarui_waktu'];

function usulanSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(USULAN_SHEET);
  if (!sh) {
    sh = ss.insertSheet(USULAN_SHEET);
    sh.appendRow(USULAN_COLS);
    sh.setFrozenRows(1);
  }
  return sh;
}
function usulanJson_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}
// GANTI isi fungsi ini dengan pemeriksaan token admin yang sudah ada di skrip Anda.
function cekTokenAdmin_(token) {
  // contoh: return !!token && validasiToken_(token).role === 'admin';
  return false; // aman secara bawaan: tidak ada yang bisa ubah status sampai Anda sambungkan
}
function usulanGet_() {
  var v = usulanSheet_().getDataRange().getValues();
  var head = v.shift(), out = [];
  v.forEach(function (r) {
    var o = {}; head.forEach(function (h, i) { o[h] = r[i] instanceof Date ? r[i].toISOString() : r[i]; });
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
      if (!d.jenis || !d.pengusul || !d.keterangan) return usulanJson_({ success: false, error: 'Data wajib belum lengkap' });
      var id = 'U' + Utilities.formatDate(new Date(), 'Asia/Makassar', 'yyMMddHHmmss') + Math.floor(Math.random() * 90 + 10);
      var row = {
        id: id, waktu: Utilities.formatDate(new Date(), 'Asia/Makassar', "yyyy-MM-dd'T'HH:mm:ss"),
        jenis: clip(d.jenis, 60), nmkec: clip(d.nmkec, 80), nmdesa: clip(d.nmdesa, 80), nama_sls: clip(d.nama_sls, 120),
        kode_sls: clip(d.kode_sls, 40), nama_baru: clip(d.nama_baru, 150), koordinat: clip(d.koordinat, 50),
        keterangan: clip(d.keterangan, 2000), pengusul: clip(d.pengusul, 100), jabatan: clip(d.jabatan, 100),
        kontak: clip(d.kontak, 50), mfd: clip(d.mfd, 10), status: 'Baru', catatan_admin: '', diperbarui_oleh: '', diperbarui_waktu: ''
      };
      sh.appendRow(USULAN_COLS.map(function (c) { return row[c]; }));
      return usulanJson_({ success: true, id: id });
    }
    if (p.action === 'usulan_status') {
      if (!cekTokenAdmin_(p.token)) return usulanJson_({ success: false, authError: true, error: 'Hanya Admin' });
      var vals = sh.getDataRange().getValues(), head = vals[0];
      var ci = function (n) { return head.indexOf(n); };
      for (var i = 1; i < vals.length; i++) {
        if (String(vals[i][ci('id')]) === String(d.id)) {
          sh.getRange(i + 1, ci('status') + 1).setValue(d.status);
          sh.getRange(i + 1, ci('catatan_admin') + 1).setValue(String(d.catatan_admin || '').slice(0, 500));
          sh.getRange(i + 1, ci('diperbarui_oleh') + 1).setValue(String(d.updated_by || ''));
          sh.getRange(i + 1, ci('diperbarui_waktu') + 1).setValue(new Date());
          return usulanJson_({ success: true });
        }
      }
      return usulanJson_({ success: false, error: 'ID tidak ditemukan' });
    }
    return usulanJson_({ success: false, error: 'Aksi tidak dikenal' });
  } finally { lock.releaseLock(); }
}
