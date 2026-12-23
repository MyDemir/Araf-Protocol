"use strict";

// BLG-KD-0001: yarım kalan dekont yüklemesi geçici (şifresiz) dosya ya da açık fd bırakmamalı.

jest.mock("../../backend/scripts/middleware/auth", () => ({
  requireAuth: (req, _res, next) => { req.wallet = "0x" + "1".repeat(40); next(); },
  requireSessionWalletMatch: (_req, _res, next) => next(),
}));
jest.mock("../../backend/scripts/middleware/rateLimiter", () => ({
  receiptUploadLimiter: (_req, _res, next) => next(),
}));
jest.mock("../../backend/scripts/services/encryption", () => ({ encryptField: jest.fn(async () => "enc") }));
jest.mock("../../backend/scripts/models/Trade", () => ({ findOneAndUpdate: jest.fn(), findOne: jest.fn() }));
jest.mock("../../backend/scripts/utils/logger", () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }));
// Geçici dizin bu dosyaya özel: paylaşılan /tmp/araf-receipts'e paralel worker'lar da yazar,
// newFiles() onların dosyalarını da sayardı.
jest.mock("os", () => {
  const os = jest.requireActual("os");
  const dir = jest.requireActual("fs").mkdtempSync(jest.requireActual("path").join(os.tmpdir(), "araf-abort-test-"));
  return { ...os, tmpdir: () => dir };
});

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const express = require("express");
const receipts = require("../../backend/scripts/routes/receipts");
const Trade = require("../../backend/scripts/models/Trade");
const { globalErrorHandler } = require("../../backend/scripts/middleware/errorHandler");

const tmpDir = path.join(os.tmpdir(), "araf-receipts");
const BOUNDARY = "arafboundary";
const HEAD = Buffer.from(
  `--${BOUNDARY}\r\nContent-Disposition: form-data; name="receipt"; filename="a.pdf"\r\n` +
  "Content-Type: application/pdf\r\n\r\n"
);
const CONTENT = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(128 * 1024, 0x41)]);

let server;
let port;
let before;

beforeAll((done) => {
  const app = express();
  app.use("/api/receipts", receipts);
  app.use(globalErrorHandler);
  server = app.listen(0, "127.0.0.1", () => { port = server.address().port; done(); });
});
afterAll((done) => {
  server.closeAllConnections();
  server.close(() => { fs.rmSync(os.tmpdir(), { recursive: true, force: true }); done(); });
});
beforeEach(() => { before = new Set(fs.readdirSync(tmpDir)); });

const newFiles = () => fs.readdirSync(tmpDir).filter((n) => !before.has(n));

// Silinmiş ama açık kalan dosyalar da "... (deleted)" olarak burada görünür (Linux).
function openTmpFds() {
  if (!fs.existsSync("/proc/self/fd")) return [];
  return fs.readdirSync("/proc/self/fd").flatMap((fd) => {
    try {
      const target = fs.readlinkSync(`/proc/self/fd/${fd}`);
      const name = path.basename(target).replace(" (deleted)", "");
      return target.startsWith(tmpDir + path.sep) && !before.has(name) ? [target] : [];
    } catch { return []; }
  });
}

async function waitFor(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 10));
  }
  return true;
}

function startUpload(contentLength) {
  const req = http.request({
    host: "127.0.0.1", port, method: "POST", path: "/api/receipts/upload",
    headers: { "content-type": `multipart/form-data; boundary=${BOUNDARY}`, "content-length": contentLength },
  });
  req.on("error", () => {});
  return req;
}

describe("BLG-KD-0001: yarım dekont yüklemesi", () => {
  it("istemci dosyanın ortasında koparsa dosya ve fd kalmaz", async () => {
    const req = startUpload(HEAD.length + CONTENT.length + 1024 * 1024);
    req.write(Buffer.concat([HEAD, CONTENT]));
    expect(await waitFor(() => newFiles().length === 1)).toBe(true);
    req.destroy();
    await waitFor(() => newFiles().length === 0 && openTmpFds().length === 0);
    expect(newFiles()).toEqual([]);
    expect(openTmpFds()).toEqual([]);
    expect(Trade.findOne).not.toHaveBeenCalled();
  });

  it("dosya parçası bittikten sonra, gövde tamamlanmadan koparsa dosya kalmaz", async () => {
    const tail = Buffer.from(`\r\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="onchainEscrowId"\r\n\r\n`);
    const req = startUpload(HEAD.length + CONTENT.length + tail.length + 100);
    req.write(Buffer.concat([HEAD, CONTENT, tail]));
    expect(await waitFor(() => newFiles().length === 1
      && fs.statSync(path.join(tmpDir, newFiles()[0])).size === CONTENT.length)).toBe(true);
    req.destroy();
    await waitFor(() => newFiles().length === 0);
    expect(newFiles()).toEqual([]);
    expect(openTmpFds()).toEqual([]);
  });

  it("yazma bittikten sonra, pipeline geri çağrısından önce koparsa dosya kalmaz", async () => {
    // Codex P2: yazma akışının kapanışı tutulur; kopma "kaynak bitti, geri çağrı henüz çalışmadı" anına denk gelir.
    const createWriteStream = fs.createWriteStream;
    let release;
    let held;
    const spy = jest.spyOn(fs, "createWriteStream").mockImplementation((...args) => {
      const out = createWriteStream(...args);
      const destroy = out._destroy;
      out._destroy = (err, cb) => { held = out; release = () => destroy.call(out, err, cb); };
      return out;
    });
    let aborted = false;
    server.once("request", (_req, res) => res.once("close", () => { aborted = true; }));
    try {
      const tail = Buffer.from(`\r\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="onchainEscrowId"\r\n\r\n`);
      const req = startUpload(HEAD.length + CONTENT.length + tail.length + 100);
      req.write(Buffer.concat([HEAD, CONTENT, tail]));
      expect(await waitFor(() => Boolean(release))).toBe(true);
      expect(held.writableFinished).toBe(true);
      req.destroy();
      expect(await waitFor(() => aborted)).toBe(true);
    } finally {
      spy.mockRestore();
      release?.();
    }
    await waitFor(() => newFiles().length === 0 && openTmpFds().length === 0);
    expect(newFiles()).toEqual([]);
    expect(openTmpFds()).toEqual([]);
    expect(Trade.findOne).not.toHaveBeenCalled();
  });

  it("eksik gövde (kapanış sınırı yok) hata döner; dosya ve fd kalmaz", async () => {
    // Yanıt, geçici dosya açılmadan/silinmeden önce gelebilir; "henüz oluşmadı" hali temizlik sayılmasın
    // diye route'un yazma akışı izlenir ve kapanması beklenir.
    const spy = jest.spyOn(fs, "createWriteStream");
    const body = Buffer.concat([HEAD, CONTENT]);
    const req = startUpload(body.length);
    const status = new Promise((resolve) => req.on("response", (res) => { res.resume(); resolve(res.statusCode); }));
    req.end(body);
    expect(await status).toBeGreaterThanOrEqual(400);
    const streams = spy.mock.results.map((r) => r.value);
    spy.mockRestore();
    expect(streams).toHaveLength(1);
    expect(await waitFor(() => streams[0].closed)).toBe(true);
    await waitFor(() => newFiles().length === 0 && openTmpFds().length === 0);
    expect(newFiles()).toEqual([]);
    expect(openTmpFds()).toEqual([]);
  });
});

describe("BLG-KD-0001: periyodik süpürme", () => {
  afterEach(() => jest.useRealTimers());

  it("15 dakikada bir eski dosyayı siler, yeni dosyaya dokunmaz", () => {
    jest.useFakeTimers();
    const stale = path.join(tmpDir, `test-stale-${process.pid}`);
    const fresh = path.join(tmpDir, `test-fresh-${process.pid}`);
    const timer = receipts.startReceiptTmpSweeper();
    fs.writeFileSync(stale, "x");
    fs.writeFileSync(fresh, "x");
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, old, old);
    try {
      jest.advanceTimersByTime(15 * 60 * 1000 - 1);
      expect(fs.existsSync(stale)).toBe(true);
      jest.advanceTimersByTime(1);
      expect(fs.existsSync(stale)).toBe(false);
      expect(fs.existsSync(fresh)).toBe(true);
    } finally {
      clearInterval(timer);
      fs.rmSync(stale, { force: true });
      fs.rmSync(fresh, { force: true });
    }
  });

  it("interval süreci ayakta tutmaz (unref)", () => {
    const timer = receipts.startReceiptTmpSweeper();
    expect(timer.hasRef()).toBe(false);
    clearInterval(timer);
  });
});
