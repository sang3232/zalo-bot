// Kiểm thử tính năng nhận biết & cảnh báo mất Internet (src/ketnoimang.js, canhphien.js, server.js, Web UI).
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import assert from 'assert';
import { createRequire } from 'module';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-net-test-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    enableSoundAlert: false,
    ai: { ...realConfig.ai, enabled: false },
    reminders: { enabled: false },
    anDaXem: { ...(realConfig.anDaXem || {}), enabled: true, tuMoChat: false, docBu: false }
}, null, 2));

const { taoBoTest } = await import('./helper.js');
const km = await import('../src/ketnoimang.js');
const cp = await import('../src/canhphien.js');
const { layBaoCaoDOMWatchdog, _noiBo: domNoiBo } = await import('../src/domwatchdog.js');
const { bus } = await import('../src/bus.js');
const { dongKho } = await import('../src/kho.js');
const { startServer } = await import('../src/server.js');
const { flushPending } = await import('../src/store.js');
const { chromium } = createRequire(import.meta.url)('playwright');

const { test, ketThuc } = taoBoTest('Giám sát mất Internet (ketnoimang.js, canhphien.js, server.js, UI)');
const section = (t) => console.log(`\n── ${t}`);
const nghi = (ms) => new Promise(r => setTimeout(r, ms));

const logEv = { keu: 0, thongBao: [], yuyuko: [] };
let mockProbe = { zaloOk: true, internetOk: true, ms: 38, loi: '' };
km._noiBo.datThamDo({
    zalo: async () => ({ ok: mockProbe.zaloOk, status: mockProbe.zaloOk ? 200 : 0, ms: mockProbe.ms, loi: mockProbe.loi }),
    internet: async () => ({ ok: mockProbe.internetOk, status: mockProbe.internetOk ? 204 : 0, ms: mockProbe.ms, loi: mockProbe.loi }),
    keu: () => { logEv.keu++; },
    thongBao: (n) => { logEv.thongBao.push(n); bus.emit('notice', { ...n, at: Date.now() }); },
    yuyuko: (t) => { logEv.yuyuko.push(t); }
});
const resetLogEv = () => { logEv.keu = 0; logEv.thongBao = []; logEv.yuyuko = []; };

// ═══════════════════════════════════════════════════
section('1. Máy trạng thái thuần xetKetNoi (debounce, offline vs zalo_down, nhắc lại, khôi phục)');
const T0 = Date.UTC(2026, 11, 1, 12, 0, 0);
let s;
let r = km.xetKetNoi(s, { zaloOk: true, internetOk: true, trinhDuyetOnline: true, doTreMs: 42 }, T0);
s = r.trangThai;
test('Ban đầu ổn định → online, không báo động', [s.trangThai, s.coInternet, s.ketNoiZalo, s.doTreMs, r.viec], ['online', true, true, 42, []]);

r = km.xetKetNoi(s, { zaloOk: false, internetOk: false, trinhDuyetOnline: true, loi: 'ETIMEDOUT' }, T0 + 5000);
s = r.trangThai;
test('Lỗi mạng thoáng qua 1 lần (trình duyệt vẫn online) → nghi_ngo, chưa chuyển offline',
    [s.trangThai, s.lanLoi, r.viec.map(v => v.loai)],
    ['online', 1, ['nghi_ngo']]);

r = km.xetKetNoi(s, { zaloOk: false, internetOk: false, trinhDuyetOnline: true, loi: 'ERR_INTERNET_DISCONNECTED' }, T0 + 8000);
s = r.trangThai;
test('Lỗi 2 lần liên tiếp → xác nhận offline & phát mat_mang',
    [s.trangThai, s.coInternet, s.ketNoiZalo, s.matTuLuc, r.viec.map(v => v.loai)],
    ['offline', false, false, T0 + 8000, ['mat_mang']]);

r = km.xetKetNoi(s, { zaloOk: false, internetOk: false, trinhDuyetOnline: false }, T0 + 10 * 60000);
s = r.trangThai;
test('Mất mạng 10 phút (< 30 phút) → chưa nhắc lặp lại', r.viec, []);

r = km.xetKetNoi(s, { zaloOk: false, internetOk: false, trinhDuyetOnline: false }, T0 + 31 * 60000);
s = r.trangThai;
test('Mất mạng > 30 phút → nhắc lại lần 2', [r.viec.map(v => v.loai), r.viec[0]?.lanNhac], [['nhac_mat_mang'], 2]);

r = km.xetKetNoi(s, { zaloOk: true, internetOk: true, trinhDuyetOnline: true, doTreMs: 25 }, T0 + 35 * 60000);
s = r.trangThai;
test('Có mạng trở lại → online & phát co_mang_lai kèm khoảng mất',
    [s.trangThai, s.matTuLuc, s.hoiPhucCuoi, r.viec.map(v => v.loai), r.viec[0]?.tu, r.viec[0]?.den],
    ['online', null, T0 + 35 * 60000, ['co_mang_lai'], T0 + 8000, T0 + 35 * 60000]);

// Browser offline cứng → xác nhận ngay không cần chờ 2 nhịp
r = km.xetKetNoi(s, { zaloOk: false, internetOk: false, trinhDuyetOnline: false, loi: 'offline' }, T0 + 40 * 60000);
s = r.trangThai;
test('Trình duyệt offline + probe lỗi → xác nhận offline tức thì', [s.trangThai, r.viec.map(v => v.loai)], ['offline', ['mat_mang']]);

// Máy có Internet nhưng Zalo lỗi riêng
let sZ = km.xetKetNoi(undefined, { zaloOk: true, internetOk: true, doTreMs: 30 }, T0).trangThai;
sZ = km.xetKetNoi(sZ, { zaloOk: false, internetOk: true, trinhDuyetOnline: true, loi: 'timeout' }, T0 + 1000).trangThai;
r = km.xetKetNoi(sZ, { zaloOk: false, internetOk: true, trinhDuyetOnline: true, loi: 'timeout' }, T0 + 4000);
test('Internet tổng quát OK nhưng Zalo lỗi 2 lần → trạng thái zalo_down (coInternet=true, ketNoiZalo=false)',
    [r.trangThai.trangThai, r.trangThai.coInternet, r.trangThai.ketNoiZalo, r.viec.map(v => v.loai)],
    ['zalo_down', true, false, ['mat_zalo']]);

// ═══════════════════════════════════════════════════
section('2. Lọc lỗi requestfailed (chống nhầm andaxem ERR_BLOCKED_BY_CLIENT)');
km._noiBo.datLai();
km._noiBo.datTrangThai({ trangThai: 'online', coInternet: true, ketNoiZalo: true });
test('seenv2 bị andaxem chặn (ERR_BLOCKED_BY_CLIENT) → bỏ qua, không coi là mất mạng',
    km.ghiNhanLoiRequestTrang({ url: 'https://tt-chat2-wpa.chat.zalo.me/api/message/seenv2', failure: 'net::ERR_BLOCKED_BY_CLIENT' }),
    false);
test('Request bên thứ ba bị ERR_ABORTED → bỏ qua',
    km.ghiNhanLoiRequestTrang({ url: 'https://example.com/a.js', failure: 'net::ERR_ABORTED' }),
    false);
test('Zalo Web gặp ERR_INTERNET_DISCONNECTED → nhận diện là lỗi mạng thật',
    km.ghiNhanLoiRequestTrang({ url: 'https://chat.zalo.me/api/login', failure: 'net::ERR_INTERNET_DISCONNECTED' }),
    true);

// ── 2b. Thời gian chờ động theo tốc độ mạng (tinhNhipMang, thoiGianChoDong, choDieuKien)
const nhipRatNhanh = km.tinhNhipMang({ trangThai: 'online', doTreMs: 35, doTreTbMs: 35 });
const nhipCham = km.tinhNhipMang({ trangThai: 'online', doTreMs: 650, doTreTbMs: 650 });
const nhip3G = km.tinhNhipMang({ trangThai: 'online', doTreMs: 40, doTreTbMs: 40, mangTrinhDuyet: { effectiveType: '3g', rtt: 350 } });
const nhipChuaDo = km.tinhNhipMang({ trangThai: 'checking', doTreMs: null, doTreTbMs: null });
test('tinhNhipMang phân loại & co giãn hệ số chính xác (rất nhanh / chậm / 3G / chưa đo)',
    [nhipRatNhanh.muc, nhipRatNhanh.heSo, nhipCham.muc, nhipCham.heSo, nhip3G.muc, nhip3G.heSo >= 1.1, nhipChuaDo.muc, nhipChuaDo.heSo],
    ['rat_nhanh', 0.45, 'cham', 1.55, 'cham', true, 'chua_ro', 1]);

test('thoiGianChoDong rút ngắn khi mạng nhanh, kéo dài khi mạng chậm & tôn trọng min/max/bat=false',
    [
        km.thoiGianChoDong(2500, { minMs: 800, maxMs: 6000, heSo: nhipRatNhanh.heSo, bat: true }),
        km.thoiGianChoDong(2500, { minMs: 800, maxMs: 6000, heSo: nhipCham.heSo, bat: true }),
        km.thoiGianChoDong(2500, { minMs: 800, maxMs: 6000, heSo: 0.2, bat: true }),
        km.thoiGianChoDong(2500, { minMs: 800, maxMs: 6000, heSo: 0.45, bat: false })
    ],
    [1125, 3875, 800, 2500]);

let lanDem = 0;
const tSom0 = Date.now();
const kqSom = await km.choDieuKien(() => (++lanDem >= 2 ? 'ok' : false), { coSoMs: 1500, minMs: 800, maxMs: 3000, buocMs: 30, heSo: 1 });
const kqTre = await km.choDieuKien(() => false, { coSoMs: 90, minMs: 60, maxMs: 200, buocMs: 25, heSo: 1 });
test('choDieuKien thoát sớm khi đạt điều kiện & trả false khi hết hạn',
    [kqSom, Date.now() - tSom0 < 500, kqTre],
    ['ok', true, false]);

km.dungGiamSatMang();

// ═══════════════════════════════════════════════════
section('3. Playwright: DOM Zalo (tin nhắn bạn bè vs banner mất mạng), offline/online & canhphien');
let browser = null;
for (const channel of [...new Set([process.env.BROWSER_CHANNEL, undefined, 'msedge'])]) {
    try {
        browser = await chromium.launch({ channel, headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
        break;
    } catch { /* thử kênh khác */ }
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
                try { json = JSON.parse(raw); } catch { /* bỏ */ }
                resolve({ status: res.statusCode, headers: res.headers, json, body: raw });
            });
        });
        req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}

if (browser) {
    let showBanner = false;
    const mockZaloSrv = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body>
          <div id="conversationListId"></div>
          <div id="messageViewScroll">
            <div class="chat-message"><span class="text-message">Nhà tao đang mất kết nối internet rồi mày ơi!</span></div>
          </div>
          <div id="offline-banner" class="banner" style="display:${showBanner ? 'block' : 'none'}">Không có kết nối Internet. Đang kết nối lại…</div>
        </body></html>`);
    });
    mockZaloSrv.requestTimeout = 5000;
    await new Promise(ok => mockZaloSrv.listen(0, '127.0.0.1', ok));
    const zaloPort = mockZaloSrv.address().port;

    try {
        km._noiBo.datLai();
        resetLogEv();
        mockProbe = { zaloOk: true, internetOk: true, ms: 35, loi: '' };

        const zaloCtx = await browser.newContext();
        const zaloPage = await zaloCtx.newPage();
        await zaloPage.goto(`http://127.0.0.1:${zaloPort}/`, { timeout: 10000 });

        const obs1 = await km.quanSatMangTrang(zaloPage);
        test('Tin nhắn của bạn nói "mất kết nối internet" trong khung chat KHÔNG gây báo giả banner mất mạng',
            obs1, { trinhDuyetOnline: true, zaloBaoMatMang: false });

        await zaloPage.evaluate(() => { document.getElementById('offline-banner').style.display = 'block'; });
        const obs2 = await km.quanSatMangTrang(zaloPage);
        test('Banner #offline-banner hiện lên → nhận diện zaloBaoMatMang=true',
            obs2, { trinhDuyetOnline: true, zaloBaoMatMang: true });
        await zaloPage.evaluate(() => { document.getElementById('offline-banner').style.display = 'none'; });

        let hoiPhucCalled = null;
        km.khoiDongGiamSatMang({
            chuKyMs: 60000,
            chuKyMatMs: 60000,
            onHoiPhucSauMatMang: (v) => { hoiPhucCalled = v; }
        });
        await km.ganTrangMang(zaloPage);
        await nghi(150);
        test('Trang Zalo Web bình thường → trạng thái online',
            [km.layTrangThaiMang().trangThai, km.dangMatInternet()],
            ['online', false]);

        // Giả lập mất Internet thật: browser offline + probe fails
        mockProbe = { zaloOk: false, internetOk: false, ms: 0, loi: 'ERR_INTERNET_DISCONNECTED' };
        await zaloCtx.setOffline(true);
        await km.kiemTraMangNgay({ buoc: true });
        await nghi(100);
        test('setOffline(true) + probe fail → phát hiện mất Internet tức thì, kêu + notice + Yuyuko',
            [
                km.layTrangThaiMang().trangThai,
                km.dangMatInternet(),
                logEv.keu >= 1,
                logEv.thongBao.some(n => n.kind === 'mat-mang'),
                logEv.yuyuko.length >= 1
            ],
            ['offline', true, true, true, true]);

        // Khi đang mất Internet, canhphien không được báo nhầm "dom_hong" dù DOM hỏng tạm
        const domEvents = [];
        cp._noiBo.datHanhDong({ keu: () => {}, thongBao: (n) => domEvents.push(n.kind), yuyuko: () => {} });
        cp._noiBo.datNguonDom(() => ({ trangThai: 'dom_changed', thieuTrongYeu: ['danhSachHoiThoai'], lucKiemTra: Date.now() }));
        cp.batDauCanhPhien(zaloPage, { chuKyMs: 80 });
        await nghi(280);
        cp.dungCanhPhien();
        test('canhphien bỏ qua dom_changed khi đang mất Internet (không báo giả đổi giao diện)', domEvents, []);

        // ═══════════════════════════════════════════════════
        section('4. API & Giao diện Web UI hiển thị mất Internet và khôi phục đọc bù');
        // Lùi matTuLuc về 2 phút trước để test trigger hồi phục ≥ 60s
        km._noiBo.datTrangThai({ ...km._noiBo.trangThaiNoiBo(), matTuLuc: Date.now() - 125000 });

        const { server, port } = await startServer({
            port: 0,
            getBotStatus: () => ({ state: 'running', detail: '', since: Date.now(), mang: km.layTrangThaiMang() }),
            onTestMessage: async () => ({ urgent: false, reason: 'ok', source: 'rule' })
        });
        try {
            const home = await httpJson({ port, path: '/' });
            const ck = { Cookie: String(home.headers['set-cookie']?.[0] || '').split(';')[0] };
            const apiNet = await httpJson({ port, path: '/api/network', headers: ck });
            test('API GET /api/network trả đúng trạng thái offline',
                [apiNet.status, apiNet.json?.mang?.trangThai, apiNet.json?.mang?.coInternet],
                [200, 'offline', false]);

            const uiCtx = await browser.newContext({ viewport: { width: 1300, height: 860 } });
            const uiPage = await uiCtx.newPage();
            const uiErrors = [];
            uiPage.on('pageerror', e => uiErrors.push(e.message));
            uiPage.on('console', m => { if (m.type() === 'error') uiErrors.push(m.text()); });

            await uiPage.goto(`http://127.0.0.1:${port}/`, { timeout: 10000 });
            await uiPage.waitForSelector('#netBanner:not([hidden])', { timeout: 5000 });

            const uiOffline = await uiPage.evaluate(() => ({
                netTone: document.querySelector('#netDot')?.dataset.tone,
                netText: document.querySelector('#netText')?.textContent,
                botTone: document.querySelector('#botDot')?.dataset.tone,
                botText: document.querySelector('#botText')?.textContent,
                bannerTitle: document.querySelector('#netBannerTitle')?.textContent
            }));
            test('Web UI hiển thị mất Internet (#netDot danger, #botText tạm ngưng, #netBanner hiện)',
                [
                    uiOffline.netTone,
                    uiOffline.netText?.includes('MẤT KẾT NỐI'),
                    uiOffline.botTone,
                    uiOffline.botText?.includes('Mất Internet'),
                    uiOffline.bannerTitle?.includes('Mất kết nối Internet')
                ],
                ['danger', true, 'danger', true, true]);

            // Khôi phục mạng và bấm nút "Kiểm tra mạng" ngay trên banner UI
            await zaloCtx.setOffline(false);
            mockProbe = { zaloOk: true, internetOk: true, ms: 29, loi: '' };
            await uiPage.click('#btnCheckNet', { timeout: 5000 });
            await uiPage.waitForFunction(() => {
                const b = document.querySelector('#netBanner');
                const t = document.querySelector('#netText')?.textContent || '';
                return !!b && b.hidden && t.includes('ổn định');
            }, null, { timeout: 5000 });

            const uiOnline = await uiPage.evaluate(() => ({
                netTone: document.querySelector('#netDot')?.dataset.tone,
                netText: document.querySelector('#netText')?.textContent,
                botTone: document.querySelector('#botDot')?.dataset.tone,
                chkChoDong: document.querySelector('input[name="thoiGianChoDong"]')?.checked
            }));
            test('Khôi phục mạng → ẩn banner, #netDot xanh, hiện hệ số chờ, callback đọc bù, 0 lỗi UI',
                [
                    uiOnline.netTone,
                    uiOnline.netText?.includes('ổn định'),
                    uiOnline.netText?.includes('chờ 0.45x'),
                    uiOnline.chkChoDong,
                    uiOnline.botTone,
                    !!hoiPhucCalled && hoiPhucCalled.sauMs >= 60000,
                    logEv.thongBao.some(n => n.kind === 'co-mang'),
                    uiErrors
                ],
                ['ok', true, true, true, 'ok', true, true, []]);

            // Mở tab Cài đặt và kiểm tra công tắc thời gian chờ động + lưu qua /api/config
            await uiPage.click('button[data-view="settings"]', { timeout: 5000 });
            const uiSwitch = await uiPage.locator('input[name="thoiGianChoDong"]').isChecked();
            await uiPage.locator('label.switch:has(input[name="thoiGianChoDong"])').click({ timeout: 5000 });
            const savedCfg = await httpJson({
                port,
                method: 'PUT',
                path: '/api/config',
                headers: { ...ck, 'Content-Type': 'application/json' },
                body: { anDaXem: { thoiGianChoDong: false } }
            });
            test('Tắt thoiGianChoDong qua Cài đặt / /api/config → thoiGianChoDong trả lại đúng coSoMs',
                [uiSwitch, savedCfg.status, savedCfg.json?.config?.anDaXem?.thoiGianChoDong, km.thoiGianChoDong(2500, { heSo: 0.45 })],
                [true, 200, false, 2500]);

            await uiCtx.close();
        } finally {
            server.close();
        }
        km.goTrangMang();
        km.dungGiamSatMang();
        await zaloCtx.close();
    } finally {
        mockZaloSrv.close();
        await browser.close();
    }
} else {
    console.log('  ⏭️  Không mở được Chromium/Edge — bỏ qua phần kiểm thử DOM/UI');
}

flushPending();
dongKho();
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* bỏ */ }
ketThuc();
