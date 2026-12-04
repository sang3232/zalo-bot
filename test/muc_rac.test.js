// Kiểm thử tính năng Mục rác (ảnh, file không quan trọng) trong Kho file, API server và Web UI Playwright.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import assert from 'assert';
import { createRequire } from 'module';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-rac-test-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');

// Mock AI endpoint cục bộ để test phân loại AI ("meme" / "rác" vs "đề cương") không gọi mạng ngoài
let aiNextPayload = { tom_tat: 'Đề cương ôn thi học kỳ 1', loai: 'đề cương', chu_de: 'Toán', nhan: ['đề cương', 'toán'], ten_goi_y: 'Đề cương Toán' };
const mockAiSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf-8');
        let out = aiNextPayload;
        if (body.includes('sticker_vui_dua.txt')) {
            out = { tom_tat: 'Chữ trong ảnh chỉ là sticker đùa vui nhóm lớp', loai: 'meme', chu_de: 'Giải trí', nhan: ['meme', 'vui'], ten_goi_y: 'Sticker đùa vui' };
        } else if (body.includes('uu_tien_quan_trong.txt')) {
            out = { tom_tat: 'Ghi chú có nhắc chữ meme nhưng là việc thả tay quan trọng', loai: 'rác', chu_de: 'Công việc', nhan: ['quan trọng'], ten_goi_y: 'Việc quan trọng' };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            choices: [{ message: { content: JSON.stringify(out) } }],
            usage: { prompt_tokens: 100, completion_tokens: 40 }
        }));
    });
});
mockAiSrv.requestTimeout = 5000;
await new Promise(ok => mockAiSrv.listen(0, '127.0.0.1', ok));
const aiPort = mockAiSrv.address().port;
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${aiPort}/v1`;
process.env.OPENROUTER_API_KEY = 'test-key-local-mock-only';

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    camDoc: ['Nhóm Bí Mật'],
    enableSoundAlert: false,
    ai: { ...realConfig.ai, enabled: true },
    localAi: { ...(realConfig.localAi || {}), enabled: false },
    khoFile: { ...(realConfig.khoFile || {}), enabled: true, maxPerHour: 30, maxMB: 20, docAnhBangGLM: false },
    reminders: { enabled: false }
}, null, 2));

const { taoBoTest } = await import('./helper.js');
const kho = await import('../src/kho.js');
const khofile = await import('../src/khofile.js');
const { startServer } = await import('../src/server.js');
const { flushPending } = await import('../src/store.js');
const { chromium } = createRequire(import.meta.url)('playwright');

const { test, ketThuc } = taoBoTest('Mục rác Kho file (tự phân loại, gom ảnh không chữ, khôi phục, xoá vĩnh viễn)');
const section = (t) => console.log(`\n── ${t}`);

function httpReq({ port, method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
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
                try { json = JSON.parse(raw); } catch { /* bỏ */ }
                resolve({ status: res.statusCode, headers: res.headers, json, raw });
            });
        });
        req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}

const DATA = process.env.ZALOBOT_DATA_DIR;
const dirNgay = path.join(DATA, 'files', '2026-12-02');
const dirDaDoc = path.join(DATA, 'files', 'da_doc');
const dirTaiLieu = path.join(DATA, 'tai_lieu');
fs.mkdirSync(dirNgay, { recursive: true });
fs.mkdirSync(dirDaDoc, { recursive: true });
fs.mkdirSync(dirTaiLieu, { recursive: true });

const viet = (dir, ten, body) => {
    const p = path.join(dir, ten);
    fs.writeFileSync(p, body, 'utf-8');
    return p;
};
const PNG_MIN = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const vietAnh = (dir, ten) => {
    const p = path.join(dir, ten);
    fs.writeFileSync(p, PNG_MIN);
    return p;
};

// ═══════════════════════════════════════════════════
section('1. Tự phân loại AI & đánh dấu / khôi phục Mục rác');
const pDeCuong = viet(dirNgay, 'de_cuong_toan.txt', 'Nội dung đề cương ôn thi môn Toán học kỳ 1 năm học 2026-2027 rất đầy đủ.');
const pMemeText = viet(dirNgay, 'sticker_vui_dua.txt', 'Đây là đoạn văn bản trêu đùa hài hước vui vẻ không chứa nội dung công việc gì.');
const pThaTay = viet(dirDaDoc, 'uu_tien_quan_trong.txt', 'Tài liệu thả tay quan trọng của chủ nhân dù AI đoán chữ rác vẫn phải giữ.');
const pBiMat = viet(dirNgay, 'bi_mat_cam_doc.txt', 'Tài liệu trong nhóm cấm đọc.');

const fDeCuong = khofile.ghiNhan({ duong: pDeCuong, nguon: 'zalo', doanChat: 'Lớp 12A', nguoiGui: 'Cô Lan' });
const fMeme = khofile.ghiNhan({ duong: pMemeText, nguon: 'zalo', doanChat: 'Nhóm Vui', nguoiGui: 'Nam' });
const fThaTay = khofile.ghiNhan({ duong: pThaTay, doanChat: 'Riêng', nguoiGui: 'Tôi' });
const fBiMat = khofile.ghiNhan({ duong: pBiMat, nguon: 'zalo', doanChat: 'Nhóm Bí Mật', nguoiGui: 'X' });
khofile.dungKhoFile();

await khofile.lapChiMuc({ toiDa: 10 });
const stDeCuong = khofile.layFile(fDeCuong);
const stMeme = khofile.layFile(fMeme);
const stThaTay = khofile.layFile(fThaTay);
test('AI phân loại loai="meme" tự đưa vào Mục rác; file thả tay & file đề cương vẫn ở trạng thái xong',
    [stDeCuong?.trangThai, stMeme?.trangThai, stThaTay?.trangThai],
    ['xong', 'rac', 'xong']);

// Khôi phục thông minh & chuyển rác thủ công
const restDeCuongToJunk = khofile.datRacFile(fDeCuong, true, 'Không dùng nữa');
const restDeCuongBack = khofile.datRacFile(fDeCuong, false);
test('Chuyển file đã đọc vào Mục rác rồi khôi phục lại → giữ nguyên trạng thái xong & nội dung tóm tắt',
    [restDeCuongToJunk?.trangThai, restDeCuongBack?.trangThai, restDeCuongBack?.tomTat === stDeCuong.tomTat],
    ['rac', 'xong', true]);

// ═══════════════════════════════════════════════════
section('2. Gom ảnh/file không chữ an toàn & bảo vệ xoá vĩnh viễn');
const pAnhThuong = vietAnh(dirNgay, 'anh_spam_khong_chu.png');
const pAnhThuHoi = vietAnh(dirNgay, 'anh_thu_hoi_giu.png');
const pAnhGhim = vietAnh(dirNgay, 'anh_ghim_uu_tien.png');
const pTaiLieu = viet(dirTaiLieu, 'tai_lieu_chuan.txt', 'Tài liệu lưu trữ ở trang Tài liệu.');

const fAnhThuong = khofile.ghiNhan({ duong: pAnhThuong, nguon: 'anh_zalo', doanChat: 'Nhóm Chat', nguoiGui: 'A' });
const fAnhThuHoi = khofile.ghiNhan({ duong: pAnhThuHoi, nguon: 'anh_zalo', doanChat: 'Nhóm Chat', nguoiGui: 'B' });
const fAnhGhim = khofile.ghiNhan({ duong: pAnhGhim, nguon: 'anh_zalo', doanChat: 'Nhóm Chat', nguoiGui: 'C' });
const fTaiLieu = khofile.ghiNhan({ duong: pTaiLieu, nguon: 'tai_lieu' });
khofile.dungKhoFile();
khofile.datUuTienFile(fAnhGhim, 2);

const d = kho.moKho();
d.prepare("UPDATE file SET trang_thai = 'khong_chu', doc_luc = ? WHERE id IN (?, ?, ?)").run(Date.now(), fAnhThuong, fAnhThuHoi, fAnhGhim);
// Gắn fAnhThuHoi vào 1 tin đã thu hồi để kiểm chứng hàm gom rác KHÔNG đụng vào ảnh thu hồi
const maTinTH = kho.luuTin({ sender: 'Nhóm Chat', groupName: 'Nhóm Chat', isGroup: true, nguoiGui: 'B', content: '[Hình ảnh]', kind: 'chat', soAnh: 1, guiLuc: Date.now() - 5000 });
kho.ganAnhChoTin(maTinTH, [fAnhThuHoi]);
d.prepare('UPDATE tin SET thu_hoi_luc = ? WHERE id = ?').run(Date.now(), maTinTH);

const gomKq = khofile.gomKhongQuanTrongVaoRac({ kieu: 'khong_chu' });
test('Gom ảnh không chữ: chỉ chuyển anh_spam_khong_chu vào Mục rác; giữ nguyên ảnh thu hồi & ảnh ghim ưu tiên',
    [
        gomKq.daChuyen,
        khofile.layFile(fAnhThuong)?.trangThai,
        khofile.layFile(fAnhThuHoi)?.trangThai,
        khofile.layFile(fAnhGhim)?.trangThai
    ],
    [1, 'rac', 'khong_chu', 'khong_chu']);

// Kiểm tra bảo vệ xoá vĩnh viễn
const nem = (fn) => { try { fn(); return 0; } catch (e) { return e.status || 1; } };
test('Từ chối xoá vĩnh viễn file chưa nằm trong Mục rác & file ở tai_lieu & camDoc trả null',
    [
        nem(() => khofile.xoaVinhVienFile(fDeCuong)),
        (() => { d.prepare("UPDATE file SET trang_thai = 'rac' WHERE id = ?").run(fTaiLieu); try { return nem(() => khofile.xoaVinhVienFile(fTaiLieu)); } finally { d.prepare("UPDATE file SET trang_thai = 'xong' WHERE id = ?").run(fTaiLieu); } })(),
        khofile.datRacFile(fBiMat, true),
        fs.existsSync(pDeCuong)
    ],
    [400, 400, null, true]);

// Chuyển fAnhThuong (vẫn đang ở 'rac') -> test xoá vĩnh viễn thật khỏi ổ đĩa & DB
const del1 = khofile.xoaVinhVienFile(fAnhThuong);
test('Xoá vĩnh viễn file đang ở Mục rác → xoá cả file trên đĩa & bản ghi DB',
    [del1?.ma === fAnhThuong, fs.existsSync(pAnhThuong), khofile.layFile(fAnhThuong)],
    [true, false, null]);

// ═══════════════════════════════════════════════════
section('3. HTTP API Mục rác (/api/files/mark-junk, trash/collect|restore-all|empty, DELETE /api/files/:id)');
const { server, port } = await startServer({
    port: 0,
    getBotStatus: () => ({ state: 'running', connected: true }),
    onTestMessage: async () => ({ urgent: false, reason: 'ok', source: 'rule' })
});

try {
    const home = await httpReq({ port, path: '/' });
    const ck = { Cookie: String(home.headers['set-cookie']?.[0] || '').split(';')[0] };
    const js = { ...ck, 'Content-Type': 'application/json' };

    // Chèn thêm 2 file để kiểm tra API + Playwright
    const pExtra1 = viet(dirNgay, 'extra_rac_1.txt', 'File phụ thứ nhất để test nút chuyển vào Mục rác và xoá vĩnh viễn.');
    const pExtra2 = viet(dirNgay, 'extra_rac_2.txt', 'File phụ thứ hai để test khôi phục và dọn sạch Mục rác.');
    const pAnhKhongChu2 = vietAnh(dirNgay, 'anh_khong_chu_ui.png');
    const fExtra1 = khofile.ghiNhan({ duong: pExtra1, nguon: 'zalo', doanChat: 'Nhóm UI', nguoiGui: 'Kiên' });
    const fExtra2 = khofile.ghiNhan({ duong: pExtra2, nguon: 'zalo', doanChat: 'Nhóm UI', nguoiGui: 'Hùng' });
    const fAnhKhongChu2 = khofile.ghiNhan({ duong: pAnhKhongChu2, nguon: 'anh_zalo', doanChat: 'Nhóm UI', nguoiGui: 'Vy' });
    khofile.dungKhoFile();
    d.prepare("UPDATE file SET trang_thai = 'khong_chu', doc_luc = ? WHERE id = ?").run(Date.now(), fAnhKhongChu2);

    const apiMark = await httpReq({ port, method: 'POST', path: '/api/files/mark-junk', headers: js, body: { ma: fExtra1, laRac: true } });
    const apiBlockedMark = await httpReq({ port, method: 'POST', path: '/api/files/mark-junk', headers: js, body: { ma: fBiMat, laRac: true } });
    const apiDelFail = await httpReq({ port, method: 'DELETE', path: `/api/files/${fExtra2}`, headers: js, body: {} });
    const apiListRac = await httpReq({ port, path: '/api/files?tt=rac', headers: ck });

    test('API mark-junk, chặn camDoc (404), chặn xoá file ngoài Mục rác (400), lọc ?tt=rac',
        [
            apiMark.status,
            apiMark.json?.trangThai,
            apiBlockedMark.status,
            apiDelFail.status,
            apiListRac.json?.file?.some(x => x.ma === fExtra1),
            (apiListRac.json?.thongKe?.racBytes || 0) > 0
        ],
        [200, 'rac', 404, 400, true, true]);

    const apiRestoreAll = await httpReq({ port, method: 'POST', path: '/api/files/trash/restore-all', headers: js, body: {} });
    test('API POST /api/files/trash/restore-all trả tất cả file rác về Kho file chính',
        [apiRestoreAll.status, apiRestoreAll.json?.daKhoiPhuc >= 2, apiRestoreAll.json?.thongKe?.rac],
        [200, true, 0]);

    // ═══════════════════════════════════════════════════
    section('4. Playwright Web UI: Tab Mục rác, toggle-junk, Gom ảnh không chữ, Khôi phục & Dọn sạch');
    let browser = null;
    for (const channel of [...new Set([process.env.BROWSER_CHANNEL, undefined, 'msedge'])]) {
        try {
            browser = await chromium.launch({ channel, headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
            break;
        } catch { /* thử kênh khác */ }
    }

    if (browser) {
        const uiCtx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
        const page = await uiCtx.newPage();
        const uiErrors = [];
        page.on('pageerror', e => uiErrors.push(e.message));
        page.on('console', m => { if (m.type() === 'error') uiErrors.push(m.text()); });
        page.on('dialog', dDlg => dDlg.accept());

        await page.goto(`http://127.0.0.1:${port}/`, { timeout: 10000 });
        await page.click('.nav-item[data-view="files"]', { timeout: 5000 });
        await page.waitForSelector('#fileList .file-item', { timeout: 5000 });

        // 1) Bấm nút thùng rác (toggle-junk) trên extra_rac_2.txt để chuyển vào Mục rác
        const rowExtra2 = page.locator('#fileList .file-item', { hasText: 'extra_rac_2.txt' });
        await rowExtra2.locator('button[data-file-act="toggle-junk"]').click({ timeout: 5000 });
        await page.waitForFunction(() => !document.querySelector('#fileList')?.textContent?.includes('extra_rac_2.txt'), null, { timeout: 5000 });

        // 2) Bấm nút "Gom ... ảnh/file không chữ vào rác"
        await page.waitForSelector('#collectNoTextBtn:not([hidden])', { timeout: 5000 });
        await page.click('#collectNoTextBtn', { timeout: 5000 });
        await page.waitForFunction(() => Number(document.querySelector('#fileTrashCount')?.textContent || '0') >= 2, null, { timeout: 5000 });

        // 3) Chuyển sang tab "Mục rác"
        await page.click('#fileTabTrash', { timeout: 5000 });
        await page.waitForSelector('#fileTrashBar:not([hidden])', { timeout: 5000 });
        const trashText = await page.textContent('#fileList');
        const trashBarInfo = await page.textContent('#fileTrashInfo');

        // 4) Khôi phục extra_rac_2.txt ngay trong Mục rác
        await page.locator('#fileList .file-item', { hasText: 'extra_rac_2.txt' }).locator('button[data-file-act="toggle-junk"]').click({ timeout: 5000 });
        await page.waitForFunction(() => !document.querySelector('#fileList')?.textContent?.includes('extra_rac_2.txt'), null, { timeout: 5000 });

        // 5) Xoá vĩnh viễn hết bằng nút "Dọn sạch mục rác"
        await page.click('#trashEmptyBtn', { timeout: 5000 });
        await page.waitForFunction(() => {
            const listTxt = document.querySelector('#fileList')?.textContent || '';
            const cnt = Number(document.querySelector('#fileTrashCount')?.textContent || '0');
            return listTxt.includes('Mục rác đang trống') && cnt === 0;
        }, null, { timeout: 5000 });

        // 6) Quay lại Kho file chính & bấm "Đọc lại kèm ngữ cảnh" → POST /api/files/reread-all hoạt động
        await page.click('#fileTabMain', { timeout: 5000 });
        await page.waitForSelector('#filesRereadContext', { timeout: 5000 });
        const [rereadResp] = await Promise.all([
            page.waitForResponse(r => r.url().endsWith('/api/files/reread-all') && r.request().method() === 'POST', { timeout: 5000 }),
            page.click('#filesRereadContext', { timeout: 5000 })
        ]);
        const rereadJson = await rereadResp.json().catch(() => ({}));

        test('Playwright Web UI: toggle-junk hoạt động, gom ảnh không chữ, tab Mục rác, khôi phục, dọn sạch & nút đọc lại kèm ngữ cảnh',
            [
                trashText?.includes('extra_rac_2.txt') && trashText?.includes('anh_khong_chu_ui.png'),
                trashBarInfo?.includes('mục không quan trọng'),
                khofile.layFile(fExtra2)?.trangThai !== 'rac',
                fs.existsSync(pAnhKhongChu2),
                khofile.layFile(fAnhKhongChu2),
                rereadResp.status(),
                !!rereadJson?.ok,
                uiErrors
            ],
            [true, true, true, false, null, 200, true, []]);

        await uiCtx.close();
        await browser.close();
    } else {
        console.log('  ⏭️  Không mở được Chromium/Edge — bỏ qua phần kiểm thử UI');
    }
} finally {
    server.close();
    mockAiSrv.close();
}

flushPending();
khofile.dungKhoFile();
kho.dongKho();
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* bỏ */ }
ketThuc();
