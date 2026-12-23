"use strict";

/**
 * Receipts Route — Child Trade Scoped Encrypted Receipt Upload
 *
 * V3'te dekont parent order'a değil, gerçek child trade'e yazılır.
 * Bu yüzden bütün guard'lar onchainEscrowId / taker_address / LOCKED child trade state'i üstünde uygulanır.
 */

const express = require("express");
const { parsePositiveOnchainId: _parsePositiveOnchainId } = require("../utils/onchain");
const multer = require("multer");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const { pipeline } = require("stream");
const os = require("os");
const { asyncHandler } = require("../utils/asyncHandler");
const router = express.Router();

const { requireAuth: _requireAuth, requireSessionWalletMatch: _requireSessionWalletMatch } = require("../middleware/auth");
// [TR] B2-17: async auth middleware'leri de reddi next(err)'e iletecek şekilde sarılır.
const requireAuth = asyncHandler(_requireAuth);
const requireSessionWalletMatch = asyncHandler(_requireSessionWalletMatch);
const { receiptUploadLimiter } = require("../middleware/rateLimiter");
const { encryptField } = require("../services/encryption");
const Trade = require("../models/Trade");
const { escrowScopeFilter } = require("../services/escrowScope");
const logger = require("../utils/logger");
const { promises: fsp } = fs;

const tmpDir = path.join(os.tmpdir(), "araf-receipts");
// [TR] B3-03: düz (şifresiz) dekont geçici dizini yalnız süreç sahibine açık (0700); eski dizin de daraltılır.
if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
try { fs.chmodSync(tmpDir, 0o700); } catch { /* paylaşımlı/salt-okunur FS: en iyi çaba */ }

// [TR] B3-03: SIGKILL/OOM sonrası kalan düz dekontlar açılışta (varsayılan >1 saat) silinir.
const STALE_RECEIPT_TMP_MS = 60 * 60 * 1000;
function sweepStaleReceiptTmp(dir = tmpDir, maxAgeMs = STALE_RECEIPT_TMP_MS, now = Date.now()) {
  let removed = 0;
  let names;
  try { names = fs.readdirSync(dir); } catch { return 0; }
  for (const name of names) {
    const full = path.join(dir, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && now - st.mtimeMs > maxAgeMs) { fs.unlinkSync(full); removed += 1; }
    } catch { /* yarışta silinmiş olabilir */ }
  }
  return removed;
}
sweepStaleReceiptTmp();

const STALE_RECEIPT_SWEEP_INTERVAL_MS = 15 * 60 * 1000;
// [TR] Süpürme yalnız açılışta kalmaz; app.js döndürülen interval'ı kapanışta temizler.
function startReceiptTmpSweeper() {
  const timer = setInterval(() => sweepStaleReceiptTmp(), STALE_RECEIPT_SWEEP_INTERVAL_MS);
  timer.unref();
  return timer;
}

// [TR] multer.diskStorage, gövde yarıda kalınca yazma akışını kapatmaz (fd sızar, düz dosya diskte kalır).
//      pipeline iki akışı da kapatır; her geçici dosya istek üzerinde izlenir.
// [EN] multer.diskStorage leaks the fd and the plaintext file on truncated bodies; pipeline closes both.
const storage = {
  _handleFile(req, file, cb) {
    const filename = `${Date.now()}-${crypto.randomBytes(8).toString("hex")}`;
    const filePath = path.join(tmpDir, filename);
    const out = fs.createWriteStream(filePath, { mode: 0o600 });
    const entry = { path: filePath, source: file.stream, written: false, discarded: false };
    req.receiptTmpFiles.push(entry);
    pipeline(file.stream, out, (err) => {
      if (!err && !entry.discarded) {
        entry.written = true;
        return cb(null, { destination: tmpDir, filename, path: filePath, size: out.bytesWritten });
      }
      // Akış kapandıktan sonra silinir. Kaynak akış hatasını multer kendisi işler (ikinci cb yok).
      // İptal yazma bittikten sonra geldiyse pipeline hatasızdır; multer'a yine hata verilir.
      const failure = err || Object.assign(new Error("Yükleme iptal edildi."), { statusCode: 400 });
      _unlinkTmp(filePath).then(() => { if (!file.stream.errored) cb(failure); });
    });
  },
  _removeFile(_req, file, cb) {
    _unlinkTmp(file.path).then(() => cb(null));
  },
};

async function _unlinkTmp(filePath) {
  try { await fsp.unlink(filePath); } catch (err) { if (err.code !== "ENOENT") logger.warn(`[Receipts] Geçici dosya silinemedi: ${filePath}`); }
}

// [TR] Yarım kalan yüklemeyi iptal eder: açık yazma akışı kapatılır (pipeline dosyayı siler), biten dosya silinir.
function _discardTmpFiles(req) {
  for (const entry of req.receiptTmpFiles) {
    entry.discarded = true;
    if (entry.written) _unlinkTmp(entry.path);
    else entry.source.destroy();
  }
}

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"];
    if (!allowed.includes(file.mimetype)) {
      const err = new Error("UNSUPPORTED_MIME");
      err.code = "UNSUPPORTED_MIME";
      return cb(err);
    }
    cb(null, true);
  },
});

const MAGIC_BYTES_BY_MIME = {
  "image/jpeg": [(buf) => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff],
  "image/png": [(buf) => buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))],
  "image/webp": [(buf) => buf.length >= 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP"],
  "image/gif": [(buf) => buf.length >= 6 && (buf.subarray(0, 6).toString("ascii") === "GIF87a" || buf.subarray(0, 6).toString("ascii") === "GIF89a")],
  "application/pdf": [(buf) => buf.length >= 5 && buf.subarray(0, 5).toString("ascii") === "%PDF-"],
};



function _buildIdentityLookup(idString) {
  // [TR] Escrow kapsamı: eski kontratın aynı numaralı trade'ine dekont yazılamaz/okunamaz (404).
  return { ...escrowScopeFilter(), onchain_escrow_id: idString };
}

function _receiptRejection(existing, onchainId, wallet) {
  if (!existing) return { status: 404, body: { error: `#${onchainId} numaralı trade bulunamadı.` } };
  if (existing.taker_address !== wallet) return { status: 403, body: { error: "Yalnızca taker dekont yükleyebilir." } };
  if (existing.evidence?.receipt_encrypted) return { status: 409, body: { error: "Bu işlem için dekont zaten yüklendi. Üzerine yazılamaz." } };
  if (existing.status !== "LOCKED") {
    return { status: 400, body: { error: `Dekont yalnızca LOCKED durumunda yüklenebilir (mevcut: ${existing.status}).` } };
  }
  return null;
}

async function validateFileMagicBytes(filePath, mimeType) {
  const validators = MAGIC_BYTES_BY_MIME[mimeType];
  if (!validators?.length) return false;
  const handle = await fsp.open(filePath, "r");
  try {
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    const used = header.subarray(0, bytesRead);
    return validators.some((fn) => fn(used));
  } finally { await handle.close(); }
}

async function encryptFileFromDisk(filePath, wallet) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const stream = fs.createReadStream(filePath, { encoding: "base64" });
    stream.on("data", (chunk) => chunks.push(chunk));
    stream.on("end", async () => {
      try {
        const base64Content = chunks.join("");
        const encryptedHex = await encryptField(base64Content, wallet);
        const sha256Hash = crypto.createHash("sha256").update(encryptedHex).digest("hex");
        resolve({ encryptedHex, sha256Hash });
      } catch (err) { reject(err); }
    });
    stream.on("error", reject);
  });
}

const parseReceipt = upload.single("receipt");

// [TR] İstemci yarıda koparsa multer callback'i hiç çağrılmaz ve handler'a ulaşılmaz; temizlik burada yapılır.
// [EN] A client abort never reaches the handler, so temp files are discarded here.
function receiveReceipt(req, res, next) {
  if (req.aborted || (req.destroyed && !req.complete)) return;
  req.receiptTmpFiles = [];
  const onAbort = () => _discardTmpFiles(req);
  req.once("aborted", onAbort);
  res.once("close", onAbort);
  parseReceipt(req, res, (err) => {
    req.removeListener("aborted", onAbort);
    res.removeListener("close", onAbort);
    if (req.aborted) return _discardTmpFiles(req);
    if (err) _discardTmpFiles(req);
    return next(err);
  });
}

// [TR] Receipt upload write-adjacent coordination yüzeyidir; generic trade-room bucket'tan ayrıdır.
// [EN] Receipt upload is write-adjacent coordination, isolated from generic room-read bucket.
router.post("/upload", requireAuth, requireSessionWalletMatch, receiptUploadLimiter, receiveReceipt, asyncHandler(async (req, res, next) => {
  const tempFilePath = req.file?.path;
  try {
    if (!req.file) return res.status(400).json({ error: "Dekont dosyası eksik veya boş." });

    const onchainId = _parsePositiveOnchainId(req.body?.onchainEscrowId);
    if (!onchainId) {
      return res.status(400).json({ error: "Geçersiz veya eksik onchainEscrowId." });
    }

    // [TR] B3-02: yetki/durum kontrolü dosya işlenmeden (magic byte, base64, şifreleme) ÖNCE yapılır.
    //      Atomik findOneAndUpdate yarış için aşağıda kalır; hata kodları/mesajları aynıdır.
    const precheck = await Trade.findOne(_buildIdentityLookup(onchainId))
      .select("taker_address status evidence.receipt_encrypted")
      .lean();
    const rejection = _receiptRejection(precheck, onchainId, req.wallet);
    if (rejection) return res.status(rejection.status).json(rejection.body);

    const signatureOk = await validateFileMagicBytes(tempFilePath, req.file.mimetype);
    if (!signatureOk) return res.status(415).json({ error: "Dosya içeriği bildirilen MIME tipiyle eşleşmiyor." });

    const { encryptedHex, sha256Hash } = await encryptFileFromDisk(tempFilePath, req.wallet);

    let updatedTrade;
    try {
      updatedTrade = await Trade.findOneAndUpdate(
        {
          ..._buildIdentityLookup(onchainId),
          taker_address: req.wallet,
          status: "LOCKED",
          "evidence.receipt_encrypted": null,
        },
        {
          $set: {
            "evidence.receipt_encrypted": encryptedHex,
            "evidence.ipfs_receipt_hash": sha256Hash,
            "evidence.receipt_timestamp": new Date(),
            "evidence.receipt_delete_at": new Date(Date.now() + 30 * 24 * 3600 * 1000),
          },
        },
        { returnDocument: 'before' }
      );
    } catch (writeErr) {
      // [TR] B3-04: BSON 16MB sınırı aşımı 500 yerine 413 (RECEIPT_TOO_LARGE) olarak bildirilir.
      if (writeErr?.code === 10334 || writeErr?.name === "BSONObjectTooLargeError" || /BSONObj size/i.test(String(writeErr?.message))) {
        return res.status(413).json({ error: "Dekont kaydedilemeyecek kadar büyük.", code: "RECEIPT_TOO_LARGE" });
      }
      throw writeErr;
    }

    if (!updatedTrade) {
      const existing = await Trade.findOne(_buildIdentityLookup(onchainId))
        .select("taker_address status evidence.receipt_encrypted")
        .lean();
      const rejection2 = _receiptRejection(existing, onchainId, req.wallet);
      if (rejection2) return res.status(rejection2.status).json(rejection2.body);
      return res.status(500).json({ error: "Dekont kaydedilemedi. Lütfen tekrar deneyin." });
    }

    logger.info(`[Receipts] Dekont kaydedildi: trade=#${onchainId} mime=${req.file.mimetype} hash=${sha256Hash.slice(0, 8)}...`);
    return res.status(201).json({ hash: sha256Hash });
  } catch (err) {
    // [TR] B3-01: multer hataları handler'a girmez; globalErrorHandler 413/415/400 + sabit kod döner.
    next(err);
  } finally {
    if (tempFilePath) {
      try { await fsp.unlink(tempFilePath); } catch (cleanupErr) { if (cleanupErr.code !== "ENOENT") logger.warn(`[Receipts] Geçici dosya silinemedi: ${tempFilePath}`); }
    }
  }
}));

module.exports = router;
module.exports.sweepStaleReceiptTmp = sweepStaleReceiptTmp;
module.exports.startReceiptTmpSweeper = startReceiptTmpSweeper;
