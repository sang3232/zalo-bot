// Kiểm thử tính năng xem hình ảnh trực tiếp trên ZaloBot UI và giữ ảnh khi người gửi thu hồi:
//  - Schema v12 (anh_ids), ganAnhChoTin, fallback ghép anh_zalo cũ (theo mã Zalo và cửa sổ thời gian), chống cướp ảnh
//  - Đối khớp thu hồi [Hình ảnh] ↔ Hình ảnh trong kho.sqlite và history.js
//  - Chụp lưu ảnh tức thì (0ms) qua luuAnhNhanh + handleMessage, giữ ảnh khi bị thu hồi < 300ms (kể cả khi autoSchedule tắt / isSelf / meme)
//  - Nâng cấp độ nét tại chỗ ở 2.5s (nangCapAnh) không làm đổi fileId, giữ nguyên ảnh nếu đã thu hồi
//  - Bảo vệ camDoc (từ chối lưu & HTTP 404), tôn trọng anDaXem.tuMoChat khi tắt
//  - API GET /api/files/:id/anh (inline, ?download=1, nosniff), /api/messages?anh=1&thuhoi=1, /api/files?loai=anh&thuhoi=1, /api/state
//  - Playwright UI thật: Tổng quan (lọc "Có ảnh", "Thu hồi", badge & tag thu hồi), Lightbox (zoom/nav/download/ask AI/Escape),
//    Tra cứu tin (chỉ có ảnh + thu hồi + Xem ngữ cảnh), Kho file (loại ảnh + thu hồi) & 0 lỗi JS/CSP.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import zlib from 'zlib';
import assert from 'assert';
import { createRequire } from 'module';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-img-test-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    camDoc: ['Nhóm Bí Mật'],
    ignoreOwnMessages: true,
    enableSoundAlert: false,
    ai: { enabled: false },
    autoSchedule: { enabled: false, ocrInlineImages: false, scheduleFromText: false },
    anDaXem: { ...realConfig.anDaXem, tuMoChat: false },
    reminders: { enabled: false }
}, null, 2));

const { moKho, dongKho, luuTin, layTin, timTin, quanhTin, ganAnhChoTin, danhDauThuHoi, boSungAnhLichSu } = await import('../src/kho.js');
const { ghiNhan, timFile, docAnhKho } = await import('../src/khofile.js');
const { addMessage, suaAnhTin, danhDauTinLichSu, getHistory } = await import('../src/history.js');
const { flushPending, saveConfig } = await import('../src/store.js');
const { handleMessage } = await import('../src/pipeline.js');
const { xuLyThuHoi } = await import('../src/thuhoi.js');
const { ganTrang, luuAnhNhanh, nangCapAnh, ghiNhanTin } = await import('../src/autoplan.js');
const { startServer } = await import('../src/server.js');
const { saveConfig: saveAppConfig } = await import('../src/config.js');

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
        console.log(`     Mong đợi:`, expected);
        console.log(`     Thực tế: `, actual);
        failed++;
    }
}

// Tạo PNG RGBA hợp lệ (mỗi dòng có màu khác nhau khi noisy=true để kiểm thử nâng cấp độ nét)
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
function taoPng(w, h, { r = 45, g = 136, b = 255, noisy = false } = {}) {
    const stride = 1 + w * 4;
    const raw = Buffer.alloc(stride * h);
    for (let y = 0; y < h; y++) {
        raw[y * stride] = 0;
        for (let x = 0; x < w; x++) {
            const p = y * stride + 1 + x * 4;
            raw[p] = noisy ? (r + x * 7 + y * 13) & 255 : r;
            raw[p + 1] = noisy ? (g + x * 11 + y * 5) & 255 : g;
            raw[p + 2] = noisy ? (b + x * 3 + y * 17) & 255 : b;
            raw[p + 3] = 255;
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0);
    ihdr.writeUInt32BE(h, 4);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA
    const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    return Buffer.concat([sig, chunkPng('IHDR', ihdr), chunkPng('IDAT', zlib.deflateSync(raw)), chunkPng('IEND', Buffer.alloc(0))]);
}

const PNG_NHO = taoPng(28, 28, { r: 20, g: 120, b: 220, noisy: true }); // > 300B, < 2000B
const PNG_NET = taoPng(64, 64, { r: 220, g: 70, b: 90, noisy: true });   // > 2500B (nâng cấp độ nét)
const PNG_XANH = taoPng(40, 40, { r: 30, g: 180, b: 90, noisy: true });

const filesDir = path.join(process.env.ZALOBOT_DATA_DIR, 'files', '2026-11');
fs.mkdirSync(filesDir, { recursive: true });

// ═══════════════════════════════════════════════════
section('🗄️ 1. Schema v12, liên kết anh_ids, fallback ảnh cũ & đối khớp [Hình ảnh] khi thu hồi');
const db = moKho();
const schemaVer = db.prepare('PRAGMA user_version').get().user_version;
const cols = db.prepare("PRAGMA table_info('tin')").all().map(c => c.name);
test('Schema DB đạt >= v12 và có cột anh_ids', [schemaVer >= 12, cols.includes('anh_ids')], [true, true]);

// Tin có anh_ids rõ ràng
const pLegacy = path.join(filesDir, `${Date.now() - 10000}_anh_bb_msg_id_1794500000000_1_1.png`);
fs.writeFileSync(pLegacy, PNG_XANH);
const legacyFileId = ghiNhan({ duong: pLegacy, nguon: 'anh_zalo', doanChat: 'Nhóm Học Tập', nguoiGui: 'An', luc: Date.now() - 10000, ten: 'Ảnh từ An.png' });

const pSide = path.join(filesDir, `${Date.now() - 5000}_anh_closed_1.png`);
fs.writeFileSync(pSide, PNG_NET);
const sideFileId = ghiNhan({ duong: pSide, nguon: 'anh_zalo', doanChat: 'Nhóm Học Tập', nguoiGui: 'Bình', luc: Date.now() - 5000, ten: 'Ảnh từ Bình.png' });

const maLegacyTin = luuTin({
    sender: 'Nhóm Học Tập', groupName: 'Nhóm Học Tập', isGroup: true,
    nguoiGui: 'An', content: '[Hình ảnh]', kind: 'chat', soAnh: 1,
    msgId: 'bb_msg_id_1794500000000_1', guiLuc: Date.now() - 10000
}, { nhanLuc: Date.now() - 10000 });

const maSideTin = luuTin({
    sender: 'Nhóm Học Tập', groupName: 'Nhóm Học Tập', isGroup: true,
    nguoiGui: 'Bình', content: 'Hình ảnh', kind: 'conv', soAnh: 0,
    guiLuc: Date.now() - 5000
}, { nhanLuc: Date.now() - 5000 });

const legacyTin = layTin(maLegacyTin);
const sideTin = layTin(maSideTin);
const quanhLegacy = quanhTin(maLegacyTin, 2, 2);
test('Fallback ghép anh_zalo cũ theo mã Zalo và theo cửa sổ thời gian (không cần anh_ids)', [
    legacyTin?.anh?.map(a => a.ma),
    sideTin?.anh?.map(a => a.ma),
    quanhLegacy?.goc?.anh?.map(a => a.ma),
    quanhLegacy?.sau?.find(x => x.ma === maSideTin)?.anh?.map(a => a.ma)
], [
    [legacyFileId],
    [sideFileId],
    [legacyFileId],
    [sideFileId]
]);

// Anti-stealing: tin chưa gắn anh_ids không được cướp file đã gắn anh_ids của tin khác
const pExplicit = path.join(filesDir, `${Date.now()}_anh_explicit_1.png`);
fs.writeFileSync(pExplicit, PNG_NHO);
const explicitFileId = ghiNhan({ duong: pExplicit, nguon: 'anh_zalo', doanChat: 'Nhóm Học Tập', nguoiGui: 'Châu', luc: Date.now(), ten: 'Ảnh Châu.png' });
const maExplicit = luuTin({ sender: 'Nhóm Học Tập', groupName: 'Nhóm Học Tập', isGroup: true, nguoiGui: 'Châu', content: '[Hình ảnh]', kind: 'chat', soAnh: 1, msgId: 'bb_msg_id_1794500001000', guiLuc: Date.now() });
ganAnhChoTin(maExplicit, [explicitFileId]);
const maUnclaimed = luuTin({ sender: 'Nhóm Học Tập', groupName: 'Nhóm Học Tập', isGroup: true, nguoiGui: 'Châu', content: 'Hình ảnh', kind: 'conv', soAnh: 0, guiLuc: Date.now() });
test('Tin không có anh_ids không cướp file đã thuộc về tin khác', [
    layTin(maExplicit)?.anh?.map(a => a.ma),
    layTin(maUnclaimed)?.anh || []
], [[explicitFileId], []]);

// Đối khớp [Hình ảnh] ↔ Hình ảnh khi thu hồi (kho + history)
const histItem = addMessage({ sender: 'Minh', isGroup: false, content: '[Hình ảnh]', soAnh: 1, guiLuc: Date.now() - 2000 });
const maMinh = luuTin({ sender: 'Minh', isGroup: false, nguoiGui: 'Minh', content: '[Hình ảnh]', kind: 'chat', soAnh: 1, guiLuc: Date.now() - 2000 });
const pMinh = path.join(filesDir, `${Date.now()}_anh_minh_1.png`);
fs.writeFileSync(pMinh, PNG_NET);
const fidMinh = ghiNhan({ duong: pMinh, nguon: 'anh_zalo', doanChat: 'Minh', nguoiGui: 'Minh', luc: Date.now() - 2000, ten: 'Ảnh Minh.png' });
ganAnhChoTin(maMinh, [fidMinh]);
suaAnhTin(histItem.id, { anh: layTin(maMinh).anh, maKho: maMinh, soAnh: 1 });

const recalled = danhDauThuHoi({ doanChat: 'Minh', nguoiGui: 'Minh', xemTruoc: 'Hình ảnh', luc: Date.now() });
const recalledHist = danhDauTinLichSu({ doanChat: 'Minh', noiDung: 'Hình ảnh' }, { thuHoi: Date.now() });
test('Thu hồi khớp giữa "[Hình ảnh]" và xem trước thanh bên "Hình ảnh", giữ nguyên ảnh', [
    recalled.length,
    !!recalled[0]?.thuHoiLuc,
    recalled[0]?.anh?.map(a => a.ma),
    !!recalledHist?.thuHoi,
    recalledHist?.anh?.map(a => a.ma)
], [1, true, [fidMinh], true, [fidMinh]]);

// ═══════════════════════════════════════════════════
section('⚡ 2. Chụp ảnh tức thì (0ms), giữ ảnh khi thu hồi <300ms, nâng cấp độ nét 2.5s & bảo vệ camDoc');
const { chromium } = createRequire(import.meta.url)('playwright');
let browser = null;
for (const channel of [...new Set([process.env.BROWSER_CHANNEL, undefined, 'msedge'])]) {
    try {
        browser = await chromium.launch({ channel, headless: true });
        break;
    } catch { /* thử kênh khác */ }
}

let fastFid = null;
let fastMaKho = null;
let memeFid = null;
let selfFid = null;

if (browser) {
    const zaloCtx = await browser.newContext();
    const zaloPage = await zaloCtx.newPage();
    await zaloPage.setContent('<!doctype html><html><body><div id="chat"></div></body></html>');
    ganTrang(zaloPage);

    const addDomImg = async (msgId, buf) => {
        await zaloPage.evaluate(({ msgId, b64 }) => {
            const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
            const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
            const wrap = document.createElement('div');
            wrap.id = msgId;
            const img = document.createElement('img');
            img.className = 'zimg-el';
            img.src = url;
            wrap.appendChild(img);
            document.getElementById('chat').appendChild(wrap);
        }, { msgId, b64: buf.toString('base64') });
    };

    // (a) Thu hồi cực nhanh < 300ms trong khi autoSchedule ĐANG TẮT (autoSchedule.enabled = false)
    const fastId = 'bb_msg_id_1794600001111_1';
    await addDomImg(fastId, PNG_NHO);
    const tGuiFast = Date.now();
    await handleMessage({
        sender: 'Cô Giáo', groupName: '', isGroup: false, nguoiGui: 'Cô Giáo',
        content: '[Hình ảnh]', kind: 'chat', soAnh: 1, msgId: fastId, guiLuc: tGuiFast
    });
    // Cho luuAnhNhanh chạy xong rồi thu hồi DOM ngay (< 200ms)
    await new Promise(r => setTimeout(r, 120));
    await zaloPage.evaluate((id) => document.getElementById(id)?.remove(), fastId);
    const thuHoiRes = xuLyThuHoi({ chat: 'Cô Giáo', msgId: fastId, nguoi: 'Cô Giáo', xemTruoc: '[Hình ảnh]', live: true }, { now: Date.now() });

    const fastRows = timTin({ doanChat: 'Cô Giáo', chiAnh: true, chiThuHoi: true }).tin;
    fastMaKho = fastRows[0]?.ma;
    fastFid = fastRows[0]?.anh?.[0]?.ma;
    const savedOnDisk = fastFid ? fs.readFileSync(path.join(process.env.ZALOBOT_DATA_DIR, db.prepare('SELECT duong FROM file WHERE id = ?').get(fastFid).duong)) : null;
    test('Chụp ảnh tức thì (0ms, dù autoSchedule tắt) & giữ nguyên sau thu hồi nhanh', [
        thuHoiRes.tin.length,
        fastRows.length,
        fastRows[0]?.anh?.length,
        !!savedOnDisk && savedOnDisk.equals(PNG_NHO)
    ], [1, 1, 1, true]);

    // (b) Nâng cấp độ nét tại chỗ khi CHƯA thu hồi (2.5s), giữ nguyên fileId; và KHÔNG mất ảnh nếu đã thu hồi
    const hiId = 'bb_msg_id_1794600002222_1';
    await addDomImg(hiId, PNG_NHO);
    const hiSaved = await luuAnhNhanh({
        sender: 'Bạn B', groupName: '', isGroup: false, nguoiGui: 'Bạn B',
        content: '[Hình ảnh]', kind: 'chat', soAnh: 1, msgId: hiId, guiLuc: Date.now()
    }, { skipRetry: true });
    const oldFileId = hiSaved?.fileIds?.[0];
    await zaloPage.evaluate(({ id, b64 }) => {
        const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
        const img = document.querySelector(`#${id} img.zimg-el`);
        if (img) img.src = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    }, { id: hiId, b64: PNG_NET.toString('base64') });
    await nangCapAnh({ sender: 'Bạn B', kind: 'chat', soAnh: 1, msgId: hiId }, hiSaved, { skipWait: true });
    const upgradedMeta = db.prepare('SELECT id, kich_thuoc, duong FROM file WHERE id = ?').get(oldFileId);
    const upgradedBytes = fs.readFileSync(path.join(process.env.ZALOBOT_DATA_DIR, upgradedMeta.duong));
    test('nangCapAnh ghi đè bản nét hơn giữ nguyên fileId & kích thước mới', [
        hiSaved?.fileIds?.[0] === oldFileId,
        upgradedMeta?.kich_thuoc === PNG_NET.length,
        upgradedBytes.equals(PNG_NET)
    ], [true, true, true]);

    // (c) Tin của chính mình (isSelf: true) và tin kèm chữ meme với autoSchedule + ocrInlineImages bật đều LƯU ảnh
    const truocCfg = JSON.parse(fs.readFileSync(process.env.ZALOBOT_CONFIG, 'utf-8'));
    saveAppConfig({ ...truocCfg, autoSchedule: { ...truocCfg.autoSchedule, enabled: true, ocrInlineImages: true } });

    const selfId = 'bb_msg_id_1794600003333_1';
    await addDomImg(selfId, PNG_XANH);
    await handleMessage({ sender: 'Nhóm Dự Án', groupName: 'Nhóm Dự Án', isGroup: true, isSelf: true, content: '[Hình ảnh]', kind: 'chat', soAnh: 1, msgId: selfId, guiLuc: Date.now() });

    const memeId = 'bb_msg_id_1794600004444_1';
    await addDomImg(memeId, PNG_XANH);
    await handleMessage({ sender: 'Nhóm Dự Án', groupName: 'Nhóm Dự Án', isGroup: true, nguoiGui: 'Long', content: 'ảnh chế meme haha', kind: 'chat', soAnh: 1, msgId: memeId, guiLuc: Date.now() });
    await new Promise(r => setTimeout(r, 120));

    const selfTin = timTin({ doanChat: 'Nhóm Dự Án', nguoiGui: 'Tôi', chiAnh: true }).tin;
    const memeTin = timTin({ doanChat: 'Nhóm Dự Án', nguoiGui: 'Long', chiAnh: true }).tin;
    selfFid = selfTin[0]?.anh?.[0]?.ma;
    memeFid = memeTin[0]?.anh?.[0]?.ma;
    test('Tin isSelf và tin meme vẫn lưu ảnh xem được trực tiếp (không tốn AI cho meme)', [
        !!selfFid,
        !!memeFid
    ], [true, true]);

    // (d) Đoạn chat cấm đọc (camDoc): KHÔNG bao giờ lưu vào kho/file/ổ đĩa
    const secretId = 'bb_msg_id_1794600005555_1';
    await addDomImg(secretId, PNG_NET);
    const blockedRes = await luuAnhNhanh({ sender: 'Nhóm Bí Mật', groupName: 'Nhóm Bí Mật', isGroup: true, content: '[Hình ảnh]', kind: 'chat', soAnh: 1, msgId: secretId }, { skipRetry: true });
    const countBlockedFile = db.prepare("SELECT COUNT(*) AS n FROM file WHERE doan_chat = 'Nhóm Bí Mật'").get().n;
    test('camDoc chặn tuyệt đối lưu ảnh từ đoạn chat cấm đọc', [blockedRes, countBlockedFile], [null, 0]);

    // (e) Chat đang đóng (kind = 'conv') tôn trọng anDaXem.tuMoChat = false
    const soFileTruoc = db.prepare('SELECT COUNT(*) AS n FROM file').get().n;
    ghiNhanTin({ sender: 'Bạn Kín', isGroup: false, content: 'Hình ảnh', kind: 'conv', guiLuc: Date.now() });
    await new Promise(r => setTimeout(r, 60));
    const soFileSau = db.prepare('SELECT COUNT(*) AS n FROM file').get().n;
    test('Đoạn chat đóng tôn trọng anDaXem.tuMoChat = false (không tự mở chat)', soFileSau, soFileTruoc);

    // Trả autoSchedule về cấu hình nhẹ trước khi test server/UI
    saveAppConfig(truocCfg);
    await zaloCtx.close();
} else {
    console.log('  ⏭️  Không mở được Chromium cho phần mock Zalo DOM');
}

// ═══════════════════════════════════════════════════
section('🌐 3. API ảnh (/api/files/:id/anh, lọc ảnh & thu hồi, /api/state) & bảo mật camDoc');
// Chèn 1 file thuộc camDoc trực tiếp vào DB để xác nhận endpoint vẫn chặn trả HTTP 404
const pSecretOnDisk = path.join(filesDir, `${Date.now()}_blocked_secret.png`);
fs.writeFileSync(pSecretOnDisk, PNG_NHO);
const blockedFileId = ghiNhan({ duong: pSecretOnDisk, nguon: 'anh_zalo', doanChat: 'Nhóm Bí Mật', nguoiGui: 'X', ten: 'bi_mat.png' });

// Tạo 1 tin lịch sử cũ chưa có trường .anh trong getHistory() để test /api/state tự bù từ kho
addMessage({ sender: 'Nhóm Học Tập', groupName: 'Nhóm Học Tập', isGroup: true, nguoiGui: 'An', content: '[Hình ảnh]', soAnh: 1, msgId: 'bb_msg_id_1794500000000_1', guiLuc: Date.now() - 10000 });

const { server, port } = await startServer({
    port: 0,
    getBotStatus: () => ({ state: 'running', connected: true }),
    onTestMessage: async () => ({ urgent: false, reason: 'ok', source: 'rule' })
});

const httpReq = (p, { headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
});

const homeRes = await httpReq('/');
const cookie = (homeRes.headers['set-cookie'] || [])[0]?.split(';')[0] || '';
const authHeaders = { Cookie: cookie };

const imgIdToServe = fastFid || fidMinh;
const imgRes = await httpReq(`/api/files/${imgIdToServe}/anh`, { headers: authHeaders });
const dlRes = await httpReq(`/api/files/${imgIdToServe}/anh?download=1`, { headers: authHeaders });
const blkImgRes = await httpReq(`/api/files/${blockedFileId}/anh`, { headers: authHeaders });
const apiMsgsAnh = JSON.parse((await httpReq('/api/messages?anh=1', { headers: authHeaders })).body.toString());
const apiMsgsAnhThuHoi = JSON.parse((await httpReq('/api/messages?anh=1&thuhoi=1', { headers: authHeaders })).body.toString());
const apiFilesAnh = JSON.parse((await httpReq('/api/files?loai=anh', { headers: authHeaders })).body.toString());
const apiFilesThuHoi = JSON.parse((await httpReq('/api/files?loai=anh&thuhoi=1', { headers: authHeaders })).body.toString());
const apiState = JSON.parse((await httpReq('/api/state', { headers: authHeaders })).body.toString());

const expectedBytes = fastFid ? PNG_NHO : PNG_NET;
const stateLegacyMsg = (apiState.messages || []).find(m => m.msgId === 'bb_msg_id_1794500000000_1');

test('GET /api/files/:id/anh trả ảnh PNG hợp lệ, nosniff, ?download=1 và chặn camDoc (404)', [
    imgRes.status,
    imgRes.headers['content-type'],
    imgRes.headers['x-content-type-options'],
    imgRes.headers['content-disposition']?.startsWith('inline;'),
    imgRes.body.equals(expectedBytes),
    dlRes.status,
    dlRes.headers['content-disposition']?.startsWith('attachment;'),
    blkImgRes.status
], [200, 'image/png', 'nosniff', true, true, 200, true, 404]);

test('API /api/messages?anh=1&thuhoi=1 và /api/files?loai=anh&thuhoi=1 lọc chính xác & /api/state tự bù ảnh', [
    apiMsgsAnh.tin.length >= 3 && apiMsgsAnh.tin.every(t => t.soAnh > 0 || (t.anh?.length > 0) || /hình ảnh/i.test(t.noiDung)),
    apiMsgsAnhThuHoi.tin.length >= 1 && apiMsgsAnhThuHoi.tin.every(t => !!t.thuHoiLuc),
    apiFilesAnh.file.length >= 3 && apiFilesAnh.file.every(f => /^(png|jpe?g|webp|gif|bmp)$/i.test(f.duoi)),
    apiFilesThuHoi.file.length >= 1 && apiFilesThuHoi.file.every(f => !!f.thuHoiLuc),
    stateLegacyMsg?.anh?.map(a => a.ma)
], [true, true, true, true, [legacyFileId]]);

// Kiểm tra boSungAnhLichSu độc lập không làm mất dữ liệu tin thường
const mixedHist = boSungAnhLichSu([{ id: 't1', content: 'Mai họp nhé' }]);
test('boSungAnhLichSu giữ nguyên tin không phải ảnh', mixedHist[0]?.content, 'Mai họp nhé');

// ═══════════════════════════════════════════════════
section('🖥️ 4. Kiểm tra UI thật (Playwright): xem thumbnail trực tiếp, Lightbox & lọc ảnh thu hồi');
if (browser) {
    try {
        const uiCtx = await browser.newContext();
        const page = await uiCtx.newPage();
        const uiErrors = [];
        page.on('pageerror', e => uiErrors.push(`pageerror: ${e.message}`));
        page.on('console', msg => {
            if (msg.type() === 'error') uiErrors.push(`console: ${msg.text()}`);
        });

        await page.goto(`http://127.0.0.1:${port}/`);
        await page.waitForSelector('#messageList .msg-img-btn img');

        // Đợi ảnh thật decode xong
        await page.waitForFunction(() => {
            const imgs = [...document.querySelectorAll('#messageList .msg-img-btn img')];
            return imgs.length > 0 && imgs.every(i => i.complete && i.naturalWidth > 0);
        });

        // Lọc Tổng quan -> "Có ảnh" và "Thu hồi"
        await page.click('#ovMsgMode button[data-ov-mode="image"]');
        const imgFilterOk = await page.evaluate(() => {
            const items = [...document.querySelectorAll('#messageList .feed-item')];
            return items.length >= 1 && items.every(li => !!li.querySelector('.msg-gallery, .msg-img-missing'));
        });
        await page.click('#ovMsgMode button[data-ov-mode="recalled"]');
        const recalledFilterOk = await page.evaluate(() => {
            const items = [...document.querySelectorAll('#messageList .feed-item')];
            return items.length >= 1 && items.some(li => !!li.querySelector('.msg-img-btn.is-recalled .msg-img-tag'));
        });

        // Bấm vào thumbnail đã thu hồi để mở Lightbox
        await page.click('#messageList .msg-img-btn.is-recalled');
        await page.waitForSelector('#imageModal:not([hidden])');
        await page.waitForFunction(() => {
            const img = document.querySelector('#imageModalImg');
            return img && img.complete && img.naturalWidth > 0;
        });
        const modalInfo = await page.evaluate(() => ({
            open: !document.getElementById('imageModal').hidden,
            recalledVisible: !document.getElementById('imageModalRecalled').hidden,
            dlHref: document.getElementById('imageModalDownload').getAttribute('href') || '',
            natW: document.getElementById('imageModalImg').naturalWidth
        }));
        await page.keyboard.press('Escape');
        await page.waitForFunction(() => document.getElementById('imageModal').hidden === true);

        // Chuyển sang Trợ lý -> Tra cứu tin -> tích "Chỉ có ảnh" + "Chỉ tin bị thu hồi" -> bấm Xem ngữ cảnh
        await page.click('.nav-item[data-view="agent"]');
        await page.click('#agentTabs button[data-tab="search"]');
        await page.check('#msgSearchForm input[name="anh"]');
        await page.check('#msgSearchForm input[name="thuhoi"]');
        await page.click('#msgSearchForm button[type="submit"]');
        await page.waitForSelector('#msgSearchList .msg-img-btn.is-recalled img');
        await page.click('#msgSearchList .feed-item button[data-source^="T:"]');
        await page.waitForSelector('#sourceDrawer:not([hidden]) .ctx-item .msg-img-btn img');
        const drawerHasImgAndRecall = await page.evaluate(() => ({
            hasImg: !!document.querySelector('#sourceBody .ctx-item .msg-img-btn img'),
            hasRecall: document.querySelector('#sourceBody')?.textContent?.includes('Đã thu hồi')
        }));
        await page.click('#sourceClose');

        // Chuyển sang Kho file -> chọn Loại "Chỉ hình ảnh" + tích "Chỉ ảnh từ tin thu hồi"
        await page.click('.nav-item[data-view="files"]');
        await page.selectOption('#fileSearch select[name="loai"]', 'anh');
        await page.check('#fileSearch input[name="thuhoi"]');
        await page.waitForSelector('#fileList .file-thumb.is-recalled img');
        await page.waitForFunction(() => {
            const imgs = [...document.querySelectorAll('#fileList .file-thumb img')];
            return imgs.length >= 1 && imgs.every(i => i.complete && i.naturalWidth > 0);
        });
        const filesUiText = await page.textContent('#fileList');

        test('UI Tổng quan + Lightbox (ảnh thật, badge thu hồi, Escape đóng)', [
            imgFilterOk,
            recalledFilterOk,
            modalInfo.open,
            modalInfo.recalledVisible,
            modalInfo.dlHref.includes('?download=1'),
            modalInfo.natW > 0
        ], [true, true, true, true, true, true]);

        test('UI Tra cứu tin + Ngăn ngữ cảnh + Kho file lọc ảnh thu hồi', [
            drawerHasImgAndRecall.hasImg,
            drawerHasImgAndRecall.hasRecall,
            filesUiText?.includes('Tin gốc đã thu hồi')
        ], [true, true, true]);

        // Kiểm tra chống thu hồi cho camDoc: cách ly hoàn toàn khỏi DB thường & /api/messages, chỉ hiện ở kho riêng
        const { xuLyThuHoi: xuLyThuHoiCamDoc, layThuHoiCamDoc, xoaThuHoiCamDoc } = await import('../src/thuhoi.js');
        xoaThuHoiCamDoc();
        const kqCamDoc = await xuLyThuHoiCamDoc({
            chat: 'Nhóm Bí Mật',
            msgId: 'bb_msg_id_1794699999999_1',
            nguoi: 'X',
            xemTruoc: 'Tin mật vừa thu hồi sau 0.2s',
            anhDataUrls: ['data:image/png;base64,' + PNG_NET.toString('base64')],
            live: true
        });
        const dsCamDoc = layThuHoiCamDoc();
        const apiCamDocRecalls = JSON.parse((await httpReq('/api/recalls/camdoc', { headers: authHeaders })).body.toString());
        const apiThuHoiThuong = JSON.parse((await httpReq('/api/messages?thuhoi=1', { headers: authHeaders })).body.toString());
        const thuongCoBiMat = timTin({ doanChat: 'Nhóm Bí Mật', boQuaChat: [] }).tin.length > 0
            || (apiThuHoiThuong.tin || []).some(t => /Nhóm Bí Mật/i.test(t.groupName || t.sender || ''));
        test('camDoc bật chống thu hồi: chỉ lưu riêng vào kho thu hồi, không lọt vào DB/API thường', [
            kqCamDoc.camDoc,
            kqCamDoc.tin.length,
            dsCamDoc.length,
            (apiCamDocRecalls.items || []).some(r => r.chat === 'Nhóm Bí Mật' && typeof r.anh?.[0] === 'string' && r.anh[0].startsWith('data:image/png;base64,')),
            thuongCoBiMat
        ], [true, 1, 1, true, false]);

        await page.click('.nav-item[data-view="agent"]');
        await page.click('#agentTabs button[data-tab="search"]');
        await page.evaluate(() => {
            const cbThuHoi = document.querySelector('#msgSearchForm input[name="thuhoi"]');
            const cbAnh = document.querySelector('#msgSearchForm input[name="anh"]');
            if (cbAnh && cbAnh.checked) cbAnh.click();
            if (cbThuHoi && !cbThuHoi.checked) cbThuHoi.click();
            if (cbThuHoi && cbThuHoi.checked) document.querySelector('#msgSearchForm button[type="submit"]')?.click();
        });
        await page.waitForSelector('#recalledCamDocBox:not([hidden]) #recalledCamDocList .msg-img-btn img');
        const camDocUiInfo = await page.evaluate(() => {
            const box = document.getElementById('recalledCamDocBox');
            const img = box?.querySelector('#recalledCamDocList .msg-img-btn img');
            return {
                text: box?.textContent || '',
                imgOk: !!img && img.complete && img.naturalWidth > 0
            };
        });
        page.once('dialog', d => d.accept().catch(() => {}));
        await page.click('#clearCamDocRecallsBtn');
        await page.waitForFunction(() => document.getElementById('recalledCamDocBox')?.hidden === true);

        const cfgGoc = fs.readFileSync(process.env.ZALOBOT_CONFIG, 'utf8');
        try {
            const cfgParsed = JSON.parse(cfgGoc);
            cfgParsed.anDaXem = { ...(cfgParsed.anDaXem || {}), chongThuHoiCamDoc: false };
            fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify(cfgParsed));
            const tTat = new Date(Date.now() + 300000);
            fs.utimesSync(process.env.ZALOBOT_CONFIG, tTat, tTat);
            const kqTat = await xuLyThuHoiCamDoc({
                chat: 'Nhóm Bí Mật',
                msgId: 'bb_msg_id_1794699999999_2',
                nguoi: 'X',
                xemTruoc: 'Tin này phải bị bỏ qua',
                live: true
            });
            test('UI kho thu hồi camDoc hiện ảnh/badge, xoá sạch sạch sẽ & tắt công tắc thì bỏ qua', [
                camDocUiInfo.text.includes('Nhóm Bí Mật') && camDocUiInfo.text.includes('Cấm đọc') && camDocUiInfo.text.includes('Tin mật vừa thu hồi sau 0.2s'),
                camDocUiInfo.imgOk,
                layThuHoiCamDoc().length,
                kqTat.tin.length
            ], [true, true, 0, 0]);
        } finally {
            fs.writeFileSync(process.env.ZALOBOT_CONFIG, cfgGoc);
            const tKhoiPhuc = new Date(Date.now() + 400000);
            fs.utimesSync(process.env.ZALOBOT_CONFIG, tKhoiPhuc, tKhoiPhuc);
        }

        test('Không có lỗi JS hoặc CSP trên trình duyệt', uiErrors, []);
        await uiCtx.close();
    } finally {
        await browser.close();
    }
}

server.close();
flushPending();
dongKho();
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n${'═'.repeat(50)}`);
console.log(`📊 KẾT QUẢ: ${passed} PASS / ${failed} FAIL / ${passed + failed} TOTAL`);
if (failed === 0) console.log('🎉 TẤT CẢ CÁC TEST ĐỀU PASS!');
else console.log(`⚠️  CÓ ${failed} TEST THẤT BẠI!`);
process.exit(failed === 0 ? 0 : 1);
