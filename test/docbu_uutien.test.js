// Kiểm thử đọc bù nhận diện & lưu ảnh (docbu.js, autoplan.js, kho.js, listener.js)
// và hệ thống Danh sách ưu tiên cho Kho file (config.js, kho.js v13, khofile.js, server.js, Web UI).
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import zlib from 'zlib';
import assert from 'assert';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-docbu-ut-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
const ghiConfig = (o = {}) => {
    const cfg = {
        ...realConfig,
        ignoreOwnMessages: true,
        enableSoundAlert: false,
        ai: { enabled: false },
        localAi: { ...(realConfig.localAi || {}), enabled: false },
        autoSchedule: { ...(realConfig.autoSchedule || {}), enabled: false, ocrInlineImages: false, scheduleFromText: false, visionFallback: false },
        anDaXem: { ...(realConfig.anDaXem || {}), enabled: true, tuMoChat: true, docBu: true, ...o.anDaXem },
        khoFile: { ...(realConfig.khoFile || {}), enabled: true, maxPerHour: 30, maxMB: 20, docAnhBangGLM: false, ...o.khoFile },
        vipSenders: o.vipSenders ?? ['Sếp VIP'],
        reminders: { enabled: false },
        ...o
    };
    fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify(cfg, null, 2));
    const t = new Date(Date.now() + Math.floor(Math.random() * 100000));
    fs.utimesSync(process.env.ZALOBOT_CONFIG, t, t);
};
ghiConfig();

const kho = await import('../src/kho.js');
const khofile = await import('../src/khofile.js');
const { saveConfig, loadConfig } = await import('../src/config.js');
const { addMessage, getHistory } = await import('../src/history.js');
const { flushPending } = await import('../src/store.js');
const { ganTrang, docAnhChatDangMo, _noiBo: autoNoiBo } = await import('../src/autoplan.js');
const { startMessageListener } = await import('../src/listener.js');
const { ganAnDaXem } = await import('../src/andaxem.js');
const { docBuKhoangVang, trangThaiDocBu } = await import('../src/docbu.js');
const { startServer } = await import('../src/server.js');
const { chromium } = createRequire(import.meta.url)('playwright');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nghi = (ms) => new Promise(r => setTimeout(r, ms));

let passed = 0;
let failed = 0;
function section(name) { console.log(`\n${name}`); }
function test(name, actual, expected) {
    try {
        assert.deepStrictEqual(actual, expected);
        console.log(`  ✅ ${name}`);
        passed++;
    } catch (e) {
        console.log(`  ❌ ${name}`);
        console.log('     Mong đợi:', expected);
        console.log('     Thực tế: ', actual);
        failed++;
    }
}

// Tạo PNG RGBA hợp lệ tối giản để dùng cho ảnh lazy & ảnh CORS
const crcTable = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        t[n] = c >>> 0;
    }
    return t;
})();
function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
function chunkPng(type, data) {
    const out = Buffer.alloc(12 + data.length);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 4, 'ascii');
    data.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
    return out;
}
function taoPng(w, h, { r = 40, g = 140, b = 255, noisy = false } = {}) {
    const stride = 1 + w * 4;
    const raw = Buffer.alloc(stride * h);
    for (let y = 0; y < h; y++) {
        raw[y * stride] = 0;
        for (let x = 0; x < w; x++) {
            const p = y * stride + 1 + x * 4;
            raw[p] = noisy ? (r + x * 9 + y * 13) & 255 : r;
            raw[p + 1] = noisy ? (g + x * 5 + y * 11) & 255 : g;
            raw[p + 2] = noisy ? (b + x * 7 + y * 3) & 255 : b;
            raw[p + 3] = 255;
        }
    }
    return Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunkPng('IHDR', (() => { const d = Buffer.alloc(13); d.writeUInt32BE(w, 0); d.writeUInt32BE(h, 4); d[8] = 8; d[9] = 6; return d; })()),
        chunkPng('IDAT', zlib.deflateSync(raw)),
        chunkPng('IEND', Buffer.alloc(0))
    ]);
}

function httpJson({ port, method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: '127.0.0.1', port, method, path: urlPath, timeout: 5000,
            headers: { Host: `127.0.0.1:${port}`, ...headers }
        }, (res) => {
            const chunks = [];
            res.on('data', c => chunks.push(c));
            res.on('end', () => {
                const raw = Buffer.concat(chunks).toString('utf-8');
                let json = null;
                try { json = JSON.parse(raw); } catch { /* bỏ qua */ }
                resolve({ status: res.statusCode, headers: res.headers, body: raw, json });
            });
        });
        req.on('timeout', () => { req.destroy(new Error('HTTP timeout')); });
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}

// ═══════════════════════════════════════════════════
section('🗄️ 1. Schema v13 (file.uu_tien) & boSungThongTinTin');
const db = kho.moKho();
const fileCols = db.prepare('PRAGMA table_info(file)').all().map(c => c.name);
const hasIdx = !!db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='file_uu_tien'").get();
test('v13 thêm cột file.uu_tien & index file_uu_tien', [fileCols.includes('uu_tien'), hasIdx], [true, true]);

const tsBackfill = Date.now() - 40000;
const maBackfill = kho.luuTin({
    sender: 'Nhóm Học Tập', groupName: 'Nhóm Học Tập', isGroup: true,
    nguoiGui: 'An', content: '[Hình ảnh]', kind: 'conv', guiLuc: tsBackfill, msgId: '', soAnh: 0
});
kho.boSungThongTinTin(maBackfill, { msgId: 'bb_backfill_999', soAnh: 2 });
const tinBackfilled = db.prepare('SELECT ma_zalo, so_anh, noi_dung FROM tin WHERE id = ?').get(maBackfill);
kho.boSungThongTinTin(9999999, { msgId: 'x', soAnh: 1 });
test('boSungThongTinTin bổ sung ma_zalo & so_anh mà không mất nội dung',
    [tinBackfilled?.ma_zalo, tinBackfilled?.so_anh, tinBackfilled?.noi_dung],
    ['bb_backfill_999', 2, '[Hình ảnh]']);

// ═══════════════════════════════════════════════════
section('🖼️ 2. Đọc bù ảnh trong DOM Zalo (lazy offscreen, Fiber ts, isSelf, CORS screenshot, docBuKhoangVang)');
let browser = null;
for (const channel of [...new Set([process.env.BROWSER_CHANNEL, undefined, 'msedge'])]) {
    try {
        browser = await chromium.launch({ channel, headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
        break;
    } catch { /* thử kênh khác */ }
}

if (browser) {
    const PNG_LAZY = taoPng(160, 110, { r: 24, g: 160, b: 95, noisy: true });
    const PNG_SELF = taoPng(140, 100, { r: 220, g: 90, b: 40, noisy: true });
    const PNG_CDN = taoPng(180, 120, { r: 45, g: 110, b: 235, noisy: true });
    const PNG_TINY = taoPng(16, 16, { r: 200, g: 200, b: 200, noisy: false });

    // Server CDN riêng port khác, KHÔNG trả Access-Control-Allow-Origin để ép canvas SecurityError → screenshot fallback
    const cdnServer = http.createServer((req, res) => {
        if (req.url === '/cdn-photo.png') {
            res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
            res.end(PNG_CDN);
            return;
        }
        res.writeHead(404);
        res.end();
    });
    cdnServer.requestTimeout = 5000;
    await new Promise(ok => cdnServer.listen(0, '127.0.0.1', ok));
    const cdnPort = cdnServer.address().port;

    const tsLazy = Date.now() - 180000;
    const tsSelf = Date.now() - 120000;
    const tsCdn = Date.now() - 60000;
    const htmlMock = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><style>
      #messageViewContainer { height: 340px; overflow-y: auto; border: 1px solid #ccc; }
      .spacer { height: 950px; }
      .chat-item { padding: 12px; }
      .photo-item, .zalo-photo, .zimg-el { display: block; width: 160px; height: 110px; background: #eee; }
      .zavatar img { width: 24px; height: 24px; }
    </style></head><body>
      <header id="header"><div class="header-title">Nhóm Đọc Bù</div></header>
      <div id="messageViewContainer"><div id="messageViewScroll">
        <div class="chat-item">
          <div class="message-sender-name-content">Cô Lan</div>
          <div id="bb_lazy_non_ts" class="chat-message wrap-message">
            <div class="photo-message"><img class="photo-item" data-lazy-src="data:image/png;base64,${PNG_LAZY.toString('base64')}" alt="lazy"></div>
          </div>
        </div>
        <div class="spacer"></div>
        <div class="chat-item me">
          <div id="bb_msg_id_${tsSelf}_1" class="chat-message me wrap-message">
            <div class="photo-message"><img class="zimg-el" src="data:image/png;base64,${PNG_SELF.toString('base64')}" alt="self"></div>
            <div class="file-message__container"><img class="zimg-el" src="data:image/png;base64,${PNG_TINY.toString('base64')}" alt="file-icon"></div>
          </div>
        </div>
        <div class="chat-item">
          <div class="message-sender-name-content">Minh</div>
          <div class="zavatar"><img src="data:image/png;base64,${PNG_TINY.toString('base64')}" alt="ava"></div>
          <div id="bb_msg_id_${tsCdn}_1" class="chat-message wrap-message">
            <div class="message-quote-fragment"><img src="data:image/png;base64,${PNG_TINY.toString('base64')}" alt="quote"></div>
            <div class="photo-message"><img class="zalo-photo" src="http://127.0.0.1:${cdnPort}/cdn-photo.png" alt="cdn"></div>
          </div>
        </div>
      </div></div>
      <script>
        document.getElementById('bb_lazy_non_ts').__reactFiber$mock = {
          memoizedProps: { data: { serverTime: '${tsLazy}', cliMsgId: 'lazy_cli_1', dName: 'Cô Lan' } }
        };
        const sc = document.getElementById('messageViewContainer');
        const io = new IntersectionObserver((entries) => {
          for (const e of entries) {
            if (e.isIntersecting && !e.target.getAttribute('src') && e.target.dataset.lazySrc) {
              e.target.src = e.target.dataset.lazySrc;
            }
          }
        }, { root: sc, threshold: 0.01 });
        document.querySelectorAll('img[data-lazy-src]').forEach(img => io.observe(img));
        sc.scrollTop = sc.scrollHeight;
        window.__ready = true;
      </script>
    </body></html>`;

    const zaloMockServer = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(htmlMock);
    });
    zaloMockServer.requestTimeout = 5000;
    await new Promise(ok => zaloMockServer.listen(0, '127.0.0.1', ok));
    const zaloMockPort = zaloMockServer.address().port;

    try {
        const ctxImg = await browser.newContext();
        const pageImg = await ctxImg.newPage();
        await pageImg.goto(`http://127.0.0.1:${zaloMockPort}/zalo`, { timeout: 10000 });
        await pageImg.waitForFunction(() => window.__ready === true, null, { timeout: 5000 });

        // Tắt autoSchedule, ocrInlineImages & khoFile nền trong Phần 2 để không có worker ngầm chen ngang sang Phần 3
        ghiConfig({ autoSchedule: { enabled: false, ocrInlineImages: false }, khoFile: { enabled: false, maxPerHour: 30, maxMB: 20, docAnhBangGLM: false } });
        ganTrang(pageImg);

        const maLazy = kho.luuTin({ sender: 'Nhóm Đọc Bù', groupName: 'Nhóm Đọc Bù', isGroup: true, nguoiGui: 'Cô Lan', content: '[Hình ảnh]', kind: 'chat', guiLuc: tsLazy, msgId: 'bb_lazy_non_ts', soAnh: 1 });
        const maSelf = kho.luuTin({ sender: 'Tôi (ở Nhóm Đọc Bù)', groupName: 'Nhóm Đọc Bù', isGroup: true, nguoiGui: 'Tôi', isSelf: true, content: '[Hình ảnh]', kind: 'chat', guiLuc: tsSelf, msgId: `bb_msg_id_${tsSelf}_1`, soAnh: 1 });
        const maCdn = kho.luuTin({ sender: 'Nhóm Đọc Bù', groupName: 'Nhóm Đọc Bù', isGroup: true, nguoiGui: 'Minh', content: '[Hình ảnh]', kind: 'chat', guiLuc: tsCdn, msgId: `bb_msg_id_${tsCdn}_1`, soAnh: 1 });
        for (const [id, msg] of [
            [maLazy, { maTin: maLazy, sender: 'Nhóm Đọc Bù', groupName: 'Nhóm Đọc Bù', isGroup: true, nguoiGui: 'Cô Lan', content: '[Hình ảnh]', guiLuc: tsLazy, msgId: 'bb_lazy_non_ts', soAnh: 1 }],
            [maSelf, { maTin: maSelf, sender: 'Tôi (ở Nhóm Đọc Bù)', groupName: 'Nhóm Đọc Bù', isGroup: true, nguoiGui: 'Tôi', isSelf: true, content: '[Hình ảnh]', guiLuc: tsSelf, msgId: `bb_msg_id_${tsSelf}_1`, soAnh: 1 }],
            [maCdn, { maTin: maCdn, sender: 'Nhóm Đọc Bù', groupName: 'Nhóm Đọc Bù', isGroup: true, nguoiGui: 'Minh', content: '[Hình ảnh]', guiLuc: tsCdn, msgId: `bb_msg_id_${tsCdn}_1`, soAnh: 1 }]
        ]) addMessage(msg);

        const dsHint = [
            { maTin: maLazy, msgId: 'bb_lazy_non_ts', guiLuc: tsLazy, nguoiGui: 'Cô Lan', isSelf: false },
            { maTin: maSelf, msgId: `bb_msg_id_${tsSelf}_1`, guiLuc: tsSelf, nguoiGui: 'Tôi', isSelf: true },
            { maTin: maCdn, msgId: `bb_msg_id_${tsCdn}_1`, guiLuc: tsCdn, nguoiGui: 'Minh', isSelf: false }
        ];
        const savedCount = await docAnhChatDangMo('Nhóm Đọc Bù', {
            tuLuc: tsLazy - 5000,
            denLuc: Date.now() + 5000,
            toiDa: 10,
            laNhom: true,
            tinAnh: dsHint,
            gomCuaToi: true,
            skipWait: true
        });
        await nghi(120);

        const recLazy = kho.layTin(maLazy);
        const recSelf = kho.layTin(maSelf);
        const recCdn = kho.layTin(maCdn);
        const rowAnhCount = (id) => JSON.parse(db.prepare('SELECT anh_ids FROM tin WHERE id = ?').get(id)?.anh_ids || '[]').length;
        const savedAnhFiles = khofile.timFile({ nguon: 'anh_zalo', loai: 'anh', limit: 20 }).file.filter(f => f.doanChat === 'Nhóm Đọc Bù');
        const allFilesOnDisk = savedAnhFiles.every(f => fs.existsSync(path.join(process.env.ZALOBOT_DATA_DIR, f.duong)));
        const histItems = getHistory().messages.filter(m => [tsLazy, tsSelf, tsCdn].includes(m.guiLuc));

        test('docAnhChatDangMo vẫn chụp & gắn cả 3 ảnh (lazy Fiber ts, tự gửi, CDN CORS screenshot) dù tắt autoSchedule',
            [
                savedCount,
                [recLazy?.anh?.length, rowAnhCount(maLazy)],
                [recSelf?.anh?.length, rowAnhCount(maSelf)],
                [recCdn?.anh?.length, rowAnhCount(maCdn)],
                [savedAnhFiles.length, allFilesOnDisk],
                histItems.every(m => Array.isArray(m.anh) && m.anh.length === 1)
            ],
            [3, [1, 1], [1, 1], [1, 1], [3, true], true]);
        await ctxImg.close();

        // Kịch bản 2b: docBuKhoangVang() end-to-end với test/zalo_mau.html + ưu tiên đoạn chat khi soChat = 1
        const ctxDocBu = await browser.newContext();
        const pageDocBu = await ctxDocBu.newPage();
        await ganAnDaXem(pageDocBu);
        await pageDocBu.goto(pathToFileURL(path.join(__dirname, 'zalo_mau.html')).href, { timeout: 10000 });
        await pageDocBu.waitForFunction(() => window.__sanSang === true, null, { timeout: 5000 });
        await startMessageListener(pageDocBu, () => {});
        ganTrang(pageDocBu);

        // Giả lập đã chặn được "đã xem" ít nhất 1 lần (để coTheTuMo().ok === true)
        await pageDocBu.evaluate(() => fetch('https://chat.zalo.me/api/message/seenv2', { method: 'POST' }).catch(() => {}));
        await nghi(120);

        const nowTs = Date.now();
        const VANG_TU = nowTs - 2 * 3600000;
        const VANG_DEN = nowTs - 60000;
        ghiConfig({
            khoFile: { enabled: false, maxPerHour: 30, maxMB: 20, docAnhBangGLM: false, uuTien: { doanChat: ['Nhóm Dự án'], nguoiGui: [], tuKhoa: [], uuTienVip: true } },
            anDaXem: {
                enabled: true, tuMoChat: true, docBu: true,
                docBuGioiHan: { soNgay: 1, soChat: 1, soTinMoiChat: 50, anhMoiChat: 5, fileMoiChat: 0 }
            }
        });

        await pageDocBu.evaluate((tsImg) => {
            window.__zbLanChamCuoi = 0;
            // Mẹ có tin MỚI HƠN (2 phút trước) nhưng KHÔNG nằm trong danh sách ưu tiên
            doiXemTruoc('Mẹ', { chu: 'Tin mới của mẹ', khoaGio: 'STR_MINS', soGio: '2' });
            // Nhóm Dự án cũ hơn (15 phút trước) nhưng nằm trong khoFile.uuTien.doanChat & có ảnh mới
            doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Hình ảnh', khoaGio: 'STR_MINS', soGio: '15' });
            lichSuCu['Nhóm Dự án'] = [
                { ten: 'Hùng', anh: 1, guiLuc: tsImg },
                { ten: 'Hùng', chu: 'Tin đệm 1 trong nhóm dự án', guiLuc: tsImg + 1000 },
                { ten: 'Hùng', chu: 'Tin đệm 2 trong nhóm dự án', guiLuc: tsImg + 2000 },
                { ten: 'Hùng', chu: 'Tin đệm 3 trong nhóm dự án', guiLuc: tsImg + 3000 },
                { ten: 'Hùng', chu: 'Tin đệm 4 trong nhóm dự án', guiLuc: tsImg + 4000 }
            ];
            tinCho['Nhóm Dự án'] = [];
        }, nowTs - 15 * 60000);

        const kqDocBu = await docBuKhoangVang({ tu: VANG_TU, den: VANG_DEN, lyDo: 'test', toiThieuMs: 60000 });
        const imgsDuAn = kho.timTin({ doanChat: 'Nhóm Dự án', chiAnh: true }).tin;
        const imgFileMeta = imgsDuAn[0]?.anh?.[0]?.ma ? khofile.layFile(imgsDuAn[0].anh[0].ma) : null;
        const stDocBu = trangThaiDocBu();

        test('docBuKhoangVang ưu tiên mở "Nhóm Dự án" khi giới hạn soChat=1, đọc & lưu được ảnh',
            [
                kqDocBu?.soChat,
                kqDocBu?.soAnh >= 1,
                imgsDuAn.length >= 1,
                !!imgFileMeta?.duong && fs.existsSync(path.join(process.env.ZALOBOT_DATA_DIR, imgFileMeta.duong)),
                (stDocBu?.ketQuaCuoi?.soAnh || 0) >= 1
            ],
            [1, true, true, true, true]);
        await ctxDocBu.close();
    } finally {
        cdnServer.close();
        zaloMockServer.close();
    }
} else {
    console.log('  ⏭️  Không mở được Chromium — bỏ qua phần kiểm thử DOM Playwright');
}

// ═══════════════════════════════════════════════════
section('⭐ 3. Danh sách ưu tiên Kho file (config, danhGiaUuTienFile, lapChiMuc 500-limit, timFile, API)');
// Dọn timer nền / đánh dấu ảnh Phần 2 không tham gia đếm ưu tiên Phần 3 để hàng chờ Phần 3 hoàn toàn độc lập
khofile.dungKhoFile();
db.prepare("UPDATE file SET trang_thai = 'rac' WHERE nguon = 'anh_zalo'").run();

const savedCfg = saveConfig({
    ...loadConfig(),
    vipSenders: ['Sếp VIP'],
    khoFile: {
        enabled: true, maxPerHour: 30, maxMB: 20, docAnhBangGLM: false,
        uuTien: { doanChat: ['Nhóm Dự Án'], nguoiGui: ['Cô Lan'], tuKhoa: ['hoa don', 'hop dong'], uuTienVip: true }
    }
});
test('saveConfig lưu & chuẩn hóa khoFile.uuTien',
    [savedCfg.khoFile.uuTien.doanChat, savedCfg.khoFile.uuTien.nguoiGui, savedCfg.khoFile.uuTien.tuKhoa, savedCfg.khoFile.uuTien.uuTienVip],
    [['Nhóm Dự Án'], ['Cô Lan'], ['hoa don', 'hop dong'], true]);

const dirFiles = path.join(process.env.ZALOBOT_DATA_DIR, 'files', '2026-12-01');
const dirDaDoc = path.join(process.env.ZALOBOT_DATA_DIR, 'files', 'da_doc');
fs.mkdirSync(dirFiles, { recursive: true });
fs.mkdirSync(dirDaDoc, { recursive: true });

const baseTs = Date.now() - 500000;
const makeTxt = (dir, name, body) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, body, 'utf-8');
    return p;
};
const fGhimCu = khofile.ghiNhan({ duong: makeTxt(dirFiles, 'ghim_cu_nhat.txt', 'File cũ nhất nhưng được ghim ưu tiên để đọc trước mọi file khác trong kho.'), nguon: 'zalo', doanChat: 'Nhóm Chung', nguoiGui: 'Nam', luc: baseTs });
const fDocSau = khofile.ghiNhan({ duong: makeTxt(dirFiles, 'doc_sau_nhat.txt', 'File đánh dấu đọc sau để kiểm tra thứ tự ưu tiên cuối hàng chờ.'), nguon: 'zalo', doanChat: 'Nhóm Chung', nguoiGui: 'Nam', luc: baseTs + 10000 });
const fDoanChat = khofile.ghiNhan({ duong: makeTxt(dirFiles, 'du_an_tai_lieu.txt', 'Tài liệu dự án quan trọng thuộc nhóm dự án cần ưu tiên xử lý sớm.'), nguon: 'zalo', doanChat: 'Nhóm Dự Án', nguoiGui: 'An', luc: baseTs + 20000 });
const fVip = khofile.ghiNhan({ duong: makeTxt(dirFiles, 'chi_dao_sep.txt', 'Chỉ đạo mới từ sếp VIP gửi qua Zalo về kế hoạch tuần tới của nhóm.'), nguon: 'zalo', doanChat: 'Riêng', nguoiGui: 'Sếp VIP', luc: baseTs + 30000 });
const fTuKhoa = khofile.ghiNhan({ duong: makeTxt(dirFiles, 'hoa_don_dien_t11.txt', 'Hóa đơn điện tháng 11 cần thanh toán đúng hạn trước ngày cuối tuần.'), nguon: 'zalo', doanChat: 'Gia đình', nguoiGui: 'Mẹ', luc: baseTs + 40000 });
const fThaTay = khofile.ghiNhan({ duong: makeTxt(dirDaDoc, 'tha_tay_ghi_chu.txt', 'File Chủ nhân tự thả tay vào thư mục hộp file để ưu tiên lập chỉ mục.'), luc: baseTs + 50000 });
const fBinhThuong = khofile.ghiNhan({ duong: makeTxt(dirFiles, 'binh_thuong_moi_nhat.txt', 'Ghi chú bình thường mới nhất không thuộc quy tắc ưu tiên nào.'), nguon: 'zalo', doanChat: 'Lớp', nguoiGui: 'Bạn', luc: baseTs + 400000 });

// Huỷ timer hẹn 2s vừa sinh ra bởi ghiNhan để test chủ động gọi lapChiMuc({ toiDa: 5 })
khofile.dungKhoFile();
khofile.datUuTienFile(fGhimCu, 2);
khofile.datUuTienFile(fDocSau, -1);

// Chèn thêm 490 file ảo trạng thái 'cho' (nhan_luc mới hơn các file ưu tiên) — tổng < 500 để mọi file vào cùng cửa sổ đánh giá ưu tiên
const bulkPath = path.join(process.env.ZALOBOT_DATA_DIR, 'files', '2026-12-01', 'bulk_dummy.txt');
fs.writeFileSync(bulkPath, 'dummy text content for queue order test', 'utf-8');
const relBulk = 'files/2026-12-01/bulk_dummy.txt';
const stBulk = db.prepare(`INSERT INTO file (duong, ten, duoi, kich_thuoc, sua_luc, nguon, nhan_luc, trang_thai, uu_tien) VALUES (?, ?, '.txt', 36, ?, 'zalo', ?, 'cho', 0)`);
db.exec('BEGIN');
try {
    for (let i = 0; i < 490; i++) stBulk.run(`${relBulk}?n=${i}`, `bulk_${i}.txt`, 1000, baseTs + 100000 + i * 10);
    db.exec('COMMIT');
} catch (err) {
    db.exec('ROLLBACK');
    throw err;
}

const tkTruoc = khofile.thongKeFile();
test('thongKeFile().uuTienCho đếm đúng các file ưu tiên đang chờ', tkTruoc.uuTienCho, 5);

// Chờ tối đa 3s nếu lapChiMuc nền từ Phần 2 vẫn còn đang giải phóng cờ dangLap
let daChayLap = 0;
for (let i = 0; i < 30; i++) {
    daChayLap = await khofile.lapChiMuc({ toiDa: 5 });
    if (daChayLap > 0) break;
    await nghi(100);
}

const daTrich = (id) => {
    const f = khofile.layFile(id);
    return !!f && f.trangThai !== 'cho' && f.soKyTu > 20;
};
test('lapChiMuc({ toiDa: 5 }) chỉ xử lý đúng 5 file ưu tiên trước 490 file thường mới hơn, giữ fBinhThuong & fDocSau vẫn chờ',
    [
        daChayLap,
        !!fThaTay,
        daTrich(fGhimCu),
        daTrich(fDoanChat),
        daTrich(fVip),
        daTrich(fTuKhoa),
        daTrich(fThaTay),
        khofile.layFile(fBinhThuong)?.trangThai,
        khofile.layFile(fDocSau)?.trangThai,
        khofile.layFile(fDocSau)?.soKyTu
    ],
    [5, true, true, true, true, true, true, 'cho', 'cho', 0]);

// Xóa 490 dòng synthetic trước khi kiểm tra timFile() Phần 3
db.prepare("DELETE FROM file WHERE duong LIKE 'files/2026-12-01/bulk_dummy.txt?%'").run();
fs.unlinkSync(bulkPath);

const timSapXep = khofile.timFile({ sapXep: 'uu_tien', limit: 20 });
const timChiUt = khofile.timFile({ chiUuTien: true, limit: 20 });
test('timFile({ sapXep: "uu_tien" }) đưa file ghim lên đầu, file đọc sau xuống cuối',
    [timSapXep.file[0]?.ma, timSapXep.file.at(-1)?.ma, timSapXep.file[0]?.uuTien, timSapXep.file.at(-1)?.uuTien],
    [fGhimCu, fDocSau, 2, -1]);
test('timFile({ chiUuTien: true }) chỉ trả file có uuTien > 0 và gắn lyDoUuTien',
    [timChiUt.file.every(f => f.uuTien > 0), timChiUt.file.length, !!(timChiUt.file.find(f => f.ma === fDoanChat)?.lyDoUuTien)],
    [true, 5, true]);

test('datUuTienFile từ chối mức không hợp lệ (status 400) & trả null khi mã không tồn tại',
    [(() => { try { khofile.datUuTienFile(fBinhThuong, 99); return 0; } catch (e) { return e.status; } })(), khofile.datUuTienFile(999999, 2)],
    [400, null]);

// ═══════════════════════════════════════════════════
section('🌐 4. Server API & Giao diện Web UI (Playwright)');
let docBuBannerState = {
    dangChay: false,
    khoangChuaDocBu: null,
    ketQuaCuoi: { luc: Date.now() - 5000, soTin: 12, soChat: 3, soAnh: 4, soFile: 1 }
};
const { server, port } = await startServer({
    port: 0,
    getBotStatus: () => ({ state: 'running', connected: true, docBu: docBuBannerState }),
    onTestMessage: async () => ({ urgent: false, reason: 'ok', source: 'rule' })
});

try {
    const home = await httpJson({ port, path: '/' });
    const ck = { Cookie: String(home.headers['set-cookie']?.[0] || '').split(';')[0] };
    const js = { ...ck, 'Content-Type': 'application/json' };

    const apiSorted = await httpJson({ port, path: '/api/files?sort=uu_tien', headers: ck });
    const apiUtOnly = await httpJson({ port, path: '/api/files?uutien=1', headers: ck });
    const apiBadPin = await httpJson({ port, method: 'POST', path: `/api/files/${fBinhThuong}/priority`, headers: js, body: { muc: 99 } });
    const apiPin = await httpJson({ port, method: 'POST', path: `/api/files/${fBinhThuong}/priority`, headers: js, body: { muc: 2 } });
    const apiUnpin = await httpJson({ port, method: 'POST', path: `/api/files/${fBinhThuong}/priority`, headers: js, body: { muc: 0 } });

    test('API GET /api/files?sort=uu_tien & ?uutien=1 & POST /api/files/:id/priority hoạt động đúng',
        [
            apiSorted.status,
            apiSorted.json?.file?.[0]?.ma,
            apiUtOnly.json?.file?.every(f => f.uuTien > 0),
            apiBadPin.status,
            apiPin.json?.file?.uuTienThuCong,
            apiUnpin.json?.file?.uuTienThuCong
        ],
        [200, fGhimCu, true, 400, 2, 0]);

    if (browser) {
        // Đặt 1 file ưu tiên sang trạng thái chờ và huỷ hẹn nền để #fileStats hiển thị "(1 ưu tiên)" khi mở Kho file
        khofile.docLai(fTuKhoa);
        khofile.dungKhoFile();
        const uiCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
        const page = await uiCtx.newPage();
        const uiErrors = [];
        page.on('pageerror', err => uiErrors.push(`pageerror: ${err.message}`));
        page.on('console', msg => { if (msg.type() === 'error') uiErrors.push(`console.error: ${msg.text()}`); });

        await page.goto(`http://127.0.0.1:${port}/`, { timeout: 10000 });
        await page.click('.nav-item[data-view="files"]', { timeout: 5000 });
        await page.waitForSelector('#fileList .file-item.is-priority .badge.tone-priority', { timeout: 5000 });

        const statsBefore = await page.textContent('#fileStats');
        // Bấm nút ghim ★ trên file bình thường mới nhất (đang ở đầu danh sách sort=moi)
        await page.locator('#fileList .file-item').first().locator('button[data-file-act="priority"][data-next="2"]').click({ timeout: 5000 });
        await page.waitForFunction(() => {
            const first = document.querySelector('#fileList .file-item');
            return !!first && first.textContent.includes('Ưu tiên (ghim)');
        }, null, { timeout: 5000 });

        // Bật bộ lọc "Chỉ file ưu tiên" + "Ưu tiên trước"
        await page.selectOption('#fileSearch select[name="sort"]', 'uu_tien');
        await page.check('#fileSearch input[name="uutien"]');
        await page.waitForFunction(() => {
            const items = [...document.querySelectorAll('#fileList .file-item')];
            return items.length >= 2 && items.every(el => el.classList.contains('is-priority'));
        }, null, { timeout: 5000 });

        // Mở hộp danh sách ưu tiên ngay trong Kho file, thêm 'Nhóm Kiểm Thử' và lưu
        await page.click('#filePriorityBox > summary', { timeout: 5000 });
        const curChats = await page.inputValue('#filePriorityChats');
        await page.fill('#filePriorityChats', `${curChats}\nNhóm Kiểm Thử`.trim());
        await page.click('#saveFilePriorityBtn', { timeout: 5000 });
        await page.waitForFunction(() => document.querySelector('#filePrioritySummary')?.textContent?.includes('2 đoạn chat'), null, { timeout: 5000 });

        // Chuyển sang Cài đặt kiểm tra đồng bộ hai chiều & renderDocBu() hiển thị số ảnh/file
        await page.click('.nav-item[data-view="settings"]', { timeout: 5000 });
        await page.waitForSelector('#settingsForm textarea[name="khoFilePriorityChats"]', { timeout: 5000 });
        const settingsChats = await page.inputValue('#settingsForm textarea[name="khoFilePriorityChats"]');
        const docBuUiText = await page.textContent('#docBuState');

        const curKw = await page.inputValue('#settingsForm textarea[name="khoFilePriorityKeywords"]');
        await page.fill('#settingsForm textarea[name="khoFilePriorityKeywords"]', `${curKw}\ntai lieu mat`.trim());
        await page.click('#settingsForm button[type="submit"]', { timeout: 5000 });
        await page.waitForFunction(() => document.querySelector('#saveState')?.textContent === '' || document.querySelector('.toast-wrap')?.textContent?.includes('Đã lưu'), null, { timeout: 5000 });

        await page.click('.nav-item[data-view="files"]', { timeout: 5000 });
        await page.waitForFunction(() => document.querySelector('#filePriorityKeywords')?.value?.includes('tai lieu mat'), null, { timeout: 5000 });
        const syncedBackKw = await page.inputValue('#filePriorityKeywords');

        test('Playwright Web UI: ghim ưu tiên ★, lọc chỉ ưu tiên, đồng bộ Kho file ↔ Cài đặt, tóm tắt đọc bù ảnh',
            [
                statsBefore?.includes('ưu tiên'),
                settingsChats.includes('Nhóm Kiểm Thử'),
                syncedBackKw.includes('tai lieu mat'),
                docBuUiText?.includes('5 tin') && docBuUiText?.includes('1 ảnh')
            ],
            [true, true, true, true]);
        test('Web UI không phát sinh lỗi JS / console.error / CSP', uiErrors, []);
        await uiCtx.close();
    }
} finally {
    server.close();
}

if (browser) await browser.close();
flushPending();
kho.dongKho();
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${'═'.repeat(50)}`);
console.log(`📊 KẾT QUẢ: ${passed} PASS / ${failed} FAIL / ${passed + failed} TOTAL`);
if (failed === 0) console.log('🎉 TẤT CẢ CÁC TEST ĐỀU PASS!');
else console.log(`⚠️  CÓ ${failed} TEST THẤT BẠI!`);
process.exit(failed === 0 ? 0 : 1);
