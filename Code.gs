/**
 * RTWT — Red Tag & White Tag Tracking System
 * Backend (Google Apps Script)
 */

// ====== CONFIG ======
var SPREADSHEET_ID = '1K_vRKFl9uDgmD-fl_dMqAU_gribn8XVVt9QWEGkUQ4k';
var DRIVE_FOLDER_ID = '1hc1Qjl4UJAy9Mqou5guqAFfhFQvzRnRL';
var SHEET_NAME = 'Data Formulir';

var HEADERS = [
  'ID', 'Timestamp Submit', 'Tanggal', 'Bulan', 'Week', 'Mesin', 'Nama Operator',
  'Jenis Tag', 'Klasifikasi', 'Temuan', 'Korelasi Produktivitas', 'Korelasi HSE',
  'Korelasi 5R', 'Dokumentasi Sebelum', 'Dokumentasi Sesudah', 'Penanggulangan',
  'No. WR', 'Tanggal Perbaikan', 'Status'
];

// Column index map (1-based, matches HEADERS order)
var COL = {
  ID: 1, TIMESTAMP: 2, TANGGAL: 3, BULAN: 4, WEEK: 5, MESIN: 6, OPERATOR: 7,
  JENIS_TAG: 8, KLASIFIKASI: 9, TEMUAN: 10, KOR_PRODUKTIVITAS: 11, KOR_HSE: 12,
  KOR_5R: 13, DOK_SEBELUM: 14, DOK_SESUDAH: 15, PENANGGULANGAN: 16, NO_WR: 17,
  TANGGAL_PERBAIKAN: 18, STATUS: 19
};

var REQUIRED_FIELDS = [
  'tanggal', 'bulan', 'week', 'mesin', 'namaOperator', 'jenisTag', 'klasifikasi',
  'temuan', 'korelasiProduktivitas', 'korelasiHSE', 'korelasi5R', 'penanggulangan',
  'noWR', 'tanggalPerbaikan', 'status'
];

// ====== WEB APP ENTRY (JSON API — dipanggil dari frontend GitHub Pages via fetch) ======
function doGet(e) {
  var action = e && e.parameter ? e.parameter.action : null;
  var result;
  try {
    if (action === 'getOpenForms') {
      result = getOpenForms();
    } else if (action === 'getAllForms') {
      result = getAllForms();
    } else if (action === 'getFormPhotos') {
      result = getFormPhotos(e.parameter.id);
    } else {
      result = { success: false, message: 'Unknown action: ' + action };
    }
  } catch (err) {
    result = { success: false, message: err.message };
  }
  return jsonOutput_(result);
}

function doPost(e) {
  var result;
  try {
    var body = JSON.parse(e.postData.contents);
    var action = body.action;
    if (action === 'submitNewForm') {
      result = submitNewForm(body.payload);
    } else if (action === 'updateOpenForm') {
      result = updateOpenForm(body.rowIndex, body.payload);
    } else {
      result = { success: false, message: 'Unknown action: ' + action };
    }
  } catch (err) {
    result = { success: false, message: err.message };
  }
  return jsonOutput_(result);
}

function jsonOutput_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ====== SHEET HELPERS ======
function getSheet_() {
  var ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold').setBackground('#eef2ff');
    sheet.setFrozenRows(1);
    for (var i = 1; i <= HEADERS.length; i++) sheet.autoResizeColumn(i);
  }
  return sheet;
}

function fmtDisplay_(value) {
  if (!value) return '';
  var d = (value instanceof Date) ? value : new Date(value);
  if (isNaN(d.getTime())) return String(value);
  return Utilities.formatDate(d, Session.getScriptTimeZone(), 'dd MMM yyyy, HH:mm');
}

// Mengambil tahun dari nilai Tanggal (dipakai untuk filter "Per Tahun" di Dashboard)
function getTahun_(value) {
  if (!value) return '';
  var d = (value instanceof Date) ? value : new Date(value);
  if (isNaN(d.getTime())) return '';
  return d.getFullYear();
}

function fmtInput_(value) {
  if (!value) return '';
  var d = (value instanceof Date) ? value : new Date(value);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd'T'HH:mm");
}

// ====== VALIDATION ======
function validateRequired_(data) {
  var missing = [];
  REQUIRED_FIELDS.forEach(function (key) {
    var val = data[key];
    if (val === undefined || val === null || String(val).trim() === '') {
      missing.push(key);
    }
  });
  if (!data.fotoSebelum || data.fotoSebelum.length === 0) missing.push('fotoSebelum');
  if (!data.fotoSesudah || data.fotoSesudah.length === 0) missing.push('fotoSesudah');
  if (missing.length > 0) {
    throw new Error('Field wajib belum diisi: ' + missing.join(', '));
  }
}

// ====== DRIVE HELPERS ======
function getSubmissionFolder_(id) {
  var mainFolder = DriveApp.getFolderById(DRIVE_FOLDER_ID);
  return mainFolder.createFolder(id);
}

function uploadPhotos_(files, parentFolder, subfolderName) {
  var subfolder = parentFolder.createFolder(subfolderName);
  files.forEach(function (f, idx) {
    var bytes = Utilities.base64Decode(f.data);
    var blob = Utilities.newBlob(bytes, f.mimeType || 'image/jpeg', f.name || (subfolderName + '_' + (idx + 1)));
    subfolder.createFile(blob);
  });
  try {
    // Sebagian akun (Google Workspace dengan kebijakan sharing dibatasi admin)
    // menolak permintaan "Anyone with link". Kalau gagal, jangan gagalkan
    // seluruh submit — folder & file tetap tersimpan, hanya saja mungkin
    // hanya bisa diakses oleh sesama pengguna dalam satu organisasi/domain.
    subfolder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (sharingErr) {
    // Diamkan — tidak menghentikan proses submit.
  }
  return subfolder.getUrl();
}

// ====== PUBLIC API: SUBMIT NEW FORM ======
function submitNewForm(data) {
  try {
    validateRequired_(data);

    var sheet = getSheet_();
    var id = 'RTWT-' + new Date().getTime();

    var submissionFolder = getSubmissionFolder_(id);
    var sebelumUrl = uploadPhotos_(data.fotoSebelum, submissionFolder, 'Dokumentasi Sebelum');
    var sesudahUrl = uploadPhotos_(data.fotoSesudah, submissionFolder, 'Dokumentasi Sesudah');

    var rowIndex = sheet.getLastRow() + 1;
    var row = [];
    row[COL.ID - 1] = id;
    row[COL.TIMESTAMP - 1] = new Date();
    row[COL.TANGGAL - 1] = new Date(data.tanggal);
    row[COL.BULAN - 1] = data.bulan;
    row[COL.WEEK - 1] = data.week;
    row[COL.MESIN - 1] = data.mesin;
    row[COL.OPERATOR - 1] = data.namaOperator;
    row[COL.JENIS_TAG - 1] = data.jenisTag;
    row[COL.KLASIFIKASI - 1] = data.klasifikasi;
    row[COL.TEMUAN - 1] = data.temuan;
    row[COL.KOR_PRODUKTIVITAS - 1] = data.korelasiProduktivitas;
    row[COL.KOR_HSE - 1] = data.korelasiHSE;
    row[COL.KOR_5R - 1] = data.korelasi5R;
    row[COL.DOK_SEBELUM - 1] = '';
    row[COL.DOK_SESUDAH - 1] = '';
    row[COL.PENANGGULANGAN - 1] = data.penanggulangan;
    row[COL.NO_WR - 1] = data.noWR;
    row[COL.TANGGAL_PERBAIKAN - 1] = new Date(data.tanggalPerbaikan);
    row[COL.STATUS - 1] = data.status;

    sheet.getRange(rowIndex, 1, 1, row.length).setValues([row]);
    sheet.getRange(rowIndex, COL.DOK_SEBELUM).setFormula('=HYPERLINK("' + sebelumUrl + '","LINK")');
    sheet.getRange(rowIndex, COL.DOK_SESUDAH).setFormula('=HYPERLINK("' + sesudahUrl + '","LINK")');

    return { success: true, id: id };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

// ====== PUBLIC API: GET OPEN FORMS ======
function getOpenForms() {
  var sheet = getSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var data = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  var result = [];

  data.forEach(function (r, i) {
    var status = String(r[COL.STATUS - 1]).trim();
    if (status === 'Open') {
      result.push({
        rowIndex: i + 2,
        id: r[COL.ID - 1],
        tanggal: fmtDisplay_(r[COL.TANGGAL - 1]),
        bulan: r[COL.BULAN - 1],
        week: r[COL.WEEK - 1],
        tahun: getTahun_(r[COL.TANGGAL - 1]),
        mesin: r[COL.MESIN - 1],
        namaOperator: r[COL.OPERATOR - 1],
        jenisTag: r[COL.JENIS_TAG - 1],
        klasifikasi: r[COL.KLASIFIKASI - 1],
        temuan: r[COL.TEMUAN - 1],
        korelasiProduktivitas: r[COL.KOR_PRODUKTIVITAS - 1],
        korelasiHSE: r[COL.KOR_HSE - 1],
        korelasi5R: r[COL.KOR_5R - 1],
        penanggulangan: r[COL.PENANGGULANGAN - 1],
        noWR: r[COL.NO_WR - 1],
        tanggalPerbaikanDisplay: fmtDisplay_(r[COL.TANGGAL_PERBAIKAN - 1]),
        tanggalPerbaikanInput: fmtInput_(r[COL.TANGGAL_PERBAIKAN - 1]),
        status: status
      });
    }
  });

  // Newest first
  result.sort(function (a, b) { return b.rowIndex - a.rowIndex; });
  return result;
}

// ====== PUBLIC API: GET ALL FORMS (RIWAYAT — DONE & OPEN) ======
function getAllForms() {
  var sheet = getSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  var data = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
  var result = [];

  data.forEach(function (r, i) {
    var status = String(r[COL.STATUS - 1]).trim();
    if (!status) return;
    result.push({
      rowIndex: i + 2,
      id: r[COL.ID - 1],
      tanggal: fmtDisplay_(r[COL.TANGGAL - 1]),
      bulan: r[COL.BULAN - 1],
      week: r[COL.WEEK - 1],
      tahun: getTahun_(r[COL.TANGGAL - 1]),
      mesin: r[COL.MESIN - 1],
      namaOperator: r[COL.OPERATOR - 1],
      jenisTag: r[COL.JENIS_TAG - 1],
      klasifikasi: r[COL.KLASIFIKASI - 1],
      temuan: r[COL.TEMUAN - 1],
      korelasiProduktivitas: r[COL.KOR_PRODUKTIVITAS - 1],
      korelasiHSE: r[COL.KOR_HSE - 1],
      korelasi5R: r[COL.KOR_5R - 1],
      penanggulangan: r[COL.PENANGGULANGAN - 1],
      noWR: r[COL.NO_WR - 1],
      tanggalPerbaikanDisplay: fmtDisplay_(r[COL.TANGGAL_PERBAIKAN - 1]),
      tanggalPerbaikanInput: fmtInput_(r[COL.TANGGAL_PERBAIKAN - 1]),
      status: status
    });
  });

  // Newest first
  result.sort(function (a, b) { return b.rowIndex - a.rowIndex; });
  return result;
}

// ====== PUBLIC API: GET FORM PHOTOS (untuk tombol "Lihat Foto") ======
function getFormPhotos(id) {
  try {
    if (!id) throw new Error('ID formulir tidak ditemukan.');
    var mainFolder = DriveApp.getFolderById(DRIVE_FOLDER_ID);
    var subIter = mainFolder.getFoldersByName(id);
    if (!subIter.hasNext()) {
      return { success: false, message: 'Folder dokumentasi tidak ditemukan.' };
    }
    var submissionFolder = subIter.next();
    return {
      success: true,
      sebelum: listPhotoUrls_(submissionFolder, 'Dokumentasi Sebelum'),
      sesudah: listPhotoUrls_(submissionFolder, 'Dokumentasi Sesudah')
    };
  } catch (err) {
    return { success: false, message: err.message };
  }
}

function listPhotoUrls_(parentFolder, subfolderName) {
  var iter = parentFolder.getFoldersByName(subfolderName);
  if (!iter.hasNext()) return [];
  var subfolder = iter.next();
  var files = subfolder.getFiles();
  var urls = [];
  while (files.hasNext()) {
    var f = files.next();
    urls.push({
      name: f.getName(),
      // Direct-view URL agar bisa langsung dipakai sebagai <img src="">
      url: 'https://drive.google.com/uc?export=view&id=' + f.getId()
    });
  }
  return urls;
}

// ====== PUBLIC API: UPDATE OPEN FORM ======
function updateOpenForm(rowIndex, updateObj) {
  try {
    if (!rowIndex || !updateObj) throw new Error('Data tidak lengkap.');
    if (!updateObj.penanggulangan || !updateObj.noWR || !updateObj.tanggalPerbaikan || !updateObj.status) {
      throw new Error('Semua field (Penanggulangan, No. WR, Tanggal Perbaikan, Status) wajib diisi.');
    }
    var sheet = getSheet_();
    sheet.getRange(rowIndex, COL.PENANGGULANGAN).setValue(updateObj.penanggulangan);
    sheet.getRange(rowIndex, COL.NO_WR).setValue(updateObj.noWR);
    sheet.getRange(rowIndex, COL.TANGGAL_PERBAIKAN).setValue(new Date(updateObj.tanggalPerbaikan));
    sheet.getRange(rowIndex, COL.STATUS).setValue(updateObj.status);
    return { success: true };
  } catch (err) {
    return { success: false, message: err.message };
  }
}
