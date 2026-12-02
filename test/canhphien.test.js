// Kiểm thử: canh phiên Zalo (src/canhphien.js) — đăng xuất giữa chừng / giao diện Zalo đổi → kêu + báo; lúc khởi động cần
// quét QR → báo tối đa 1 lần / giờ — và lịch khởi động lại trình duyệt để Edge thay bản vá (src/khoidonglai.js) + API.
// Còi, thông báo, Yuyuko đều thay bằng hàm ghi lại; trang Zalo là trang giả dựng bằng setContent trên Edge thật.
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-canhphien-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
process.env.ZALOBOT_EDGE_DIR = path.join(tmp, 'Edge', 'Application');
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({ ...realConfig, enableSoundAlert: false, ai: { ...realConfig.ai, enabled: false }, reminders: { enabled: false } }, null, 2));

const { taoBoTest } = await import('./helper.js');
const cp = await import('../src/canhphien.js');
const kdl = await import('../src/khoidonglai.js');
const { bus } = await import('../src/bus.js');
const { startServer } = await import('../src/server.js');
const { flushPending } = await import('../src/store.js');
const { chromium } = await import('playwright');

const { test, ketThuc } = taoBoTest('Canh phiên Zalo + khởi động lại trình duyệt');
const section = (t) => console.log(`\n── ${t}`);
const ngu = (ms) => new Promise(r => setTimeout(r, ms));

const daLam = { keu: 0, thongBao: [], yuyuko: [] };
cp._noiBo.datHanhDong({
    keu: () => { daLam.keu++; },
    thongBao: (n) => { daLam.thongBao.push(n.kind); },
    yuyuko: (t) => { daLam.yuyuko.push(t); }
});
const xoaDaLam = () => { daLam.keu = 0; daLam.thongBao = []; daLam.yuyuko = []; };
const loaiViec = (kq) => kq.viec.map(v => v.loai);

// ═══════════════════════════════════════════════════
section('xetLuot: đăng xuất giữa chừng');
const PHUT = 60000;
const T0 = Date.UTC(2026, 10, 29, 2, 0, 0);
const zalo = { url: 'https://chat.zalo.me/', dangNhap: true, maQr: false, dom: null };
const qr = { url: 'https://chat.zalo.me/', dangNhap: false, maQr: true, dom: null };
const idZalo = { url: 'https://id.zalo.me/account?continue=https%3A%2F%2Fchat.zalo.me%2F', dangNhap: false, maQr: false, dom: null };
const dangTai = { url: 'https://chat.zalo.me/', dangNhap: false, maQr: false, dom: null };

let s = undefined;
let kq = cp.xetLuot(s, zalo, T0);
test('Đang đăng nhập → không làm gì', loaiViec(kq), []);
kq = cp.xetLuot(kq.trangThai, qr, T0 + PHUT);
test('Thấy mã QR 1 lần → chưa báo (có thể trang đang tải lại)', loaiViec(kq), []);
kq = cp.xetLuot(kq.trangThai, qr, T0 + 2 * PHUT);
test('Thấy mã QR 2 lần liên tiếp → báo đăng xuất', loaiViec(kq), ['dang_xuat']);
kq = cp.xetLuot(kq.trangThai, qr, T0 + 30 * PHUT);
test('Chưa đủ 60 phút → không kêu lại', loaiViec(kq), []);
kq = cp.xetLuot(kq.trangThai, qr, T0 + 62 * PHUT);
test('60 phút sau vẫn đăng xuất → nhắc lần 2', [loaiViec(kq), kq.viec[0]?.lanKeu, kq.viec[0]?.phut], [['nhac_dang_xuat'], 2, 60]);
kq = cp.xetLuot(kq.trangThai, qr, T0 + 122 * PHUT);
test('120 phút → nhắc lần 3', kq.viec.map(v => v.lanKeu), [3]);
kq = cp.xetLuot(kq.trangThai, qr, T0 + 400 * PHUT);
test('Đã kêu 3 lần → thôi kêu (trạng thái vẫn là đăng xuất)', [loaiViec(kq), kq.trangThai.dangXuat.daBao], [[], true]);
kq = cp.xetLuot(kq.trangThai, zalo, T0 + 401 * PHUT);
test('Quét QR xong → báo đăng nhập lại + xoá trạng thái', [loaiViec(kq), kq.trangThai.dangXuat.daBao], [['dang_nhap_lai'], false]);

kq = cp.xetLuot(undefined, idZalo, T0);
kq = cp.xetLuot(kq.trangThai, idZalo, T0 + PHUT);
test('Bị chuyển sang id.zalo.me (không có dấu hiệu nào) 2 lần → báo đăng xuất', loaiViec(kq), ['dang_xuat']);
kq = cp.xetLuot(undefined, qr, T0);
kq = cp.xetLuot(kq.trangThai, dangTai, T0 + PHUT);
kq = cp.xetLuot(kq.trangThai, qr, T0 + 2 * PHUT);
test('QR → trang đang tải → QR: không liên tiếp nên chưa báo', loaiViec(kq), []);
test('laTrangDangNhapZalo: không nhầm tên miền giả', [cp.laTrangDangNhapZalo('https://id.zalo.me/account'), cp.laTrangDangNhapZalo('https://id.zalo.me.evil.example/'), cp.laTrangDangNhapZalo('https://chat.zalo.me/')], [true, false, false]);

// ═══════════════════════════════════════════════════
section('xetLuot: giao diện Zalo đổi (DOM watchdog)');
const hong = (luc) => ({ ...zalo, dom: { trangThai: 'dom_changed', lucKiemTra: luc, thieuTrongYeu: ['danhSachHoiThoai', 'tinNhan'] } });
const on = (luc) => ({ ...zalo, dom: { trangThai: 'ok', lucKiemTra: luc } });
kq = cp.xetLuot(undefined, hong(T0), T0);
test('Thiếu bộ chọn trọng yếu 1 lần → chưa báo', loaiViec(kq), []);
kq = cp.xetLuot(kq.trangThai, hong(T0 + PHUT), T0 + PHUT);
test('2 lần liên tiếp → báo giao diện đổi, kèm tên bộ chọn thiếu', [loaiViec(kq), kq.viec[0]?.thieu], [['dom_hong'], ['danhSachHoiThoai', 'tinNhan']]);
kq = cp.xetLuot(kq.trangThai, hong(T0 + 2 * PHUT), T0 + 2 * PHUT);
test('Vẫn hỏng → không báo lại ngay', loaiViec(kq), []);
kq = cp.xetLuot(kq.trangThai, hong(T0 + 13 * 60 * PHUT), T0 + 13 * 60 * PHUT);
test('Hơn 12 giờ vẫn hỏng → nhắc lại', loaiViec(kq), ['dom_hong']);
kq = cp.xetLuot(kq.trangThai, on(T0 + 13 * 60 * PHUT + PHUT), T0 + 13 * 60 * PHUT + PHUT);
test('Đọc lại bình thường → báo đã ổn', loaiViec(kq), ['dom_on']);
kq = cp.xetLuot(undefined, hong(T0 - 10 * PHUT), T0);
kq = cp.xetLuot(kq.trangThai, hong(T0 - 10 * PHUT), T0 + PHUT);
test('Báo cáo DOM cũ (watchdog đã dừng) → bỏ qua', loaiViec(kq), []);
kq = cp.xetLuot(undefined, { ...qr, dom: { trangThai: 'dom_changed', lucKiemTra: T0 } }, T0);
kq = cp.xetLuot(kq.trangThai, { ...qr, dom: { trangThai: 'dom_changed', lucKiemTra: T0 + PHUT } }, T0 + PHUT);
test('Trang QR thiếu bộ chọn chat là đương nhiên → chỉ báo đăng xuất', loaiViec(kq), ['dang_xuat']);
kq = cp.xetLuot(undefined, { ...dangTai, dom: { trangThai: 'dom_changed', lucKiemTra: T0, thieuTrongYeu: ['danhSachHoiThoai', 'hoiThoai'] } }, T0);
kq = cp.xetLuot(kq.trangThai, { ...dangTai, dom: { trangThai: 'dom_changed', lucKiemTra: T0 + PHUT, thieuTrongYeu: ['danhSachHoiThoai', 'hoiThoai'] } }, T0 + PHUT);
test('Zalo đổi giao diện tới mức mất cả dấu hiệu đăng nhập → vẫn báo giao diện đổi', loaiViec(kq), ['dom_hong']);
const chuaMoChat = (luc) => ({ ...zalo, dom: { trangThai: 'dom_changed', lucKiemTra: luc, thieuTrongYeu: ['tieuDe', 'khungTinNhan', 'tinNhan'] } });
kq = cp.xetLuot(undefined, chuaMoChat(T0), T0);
kq = cp.xetLuot(kq.trangThai, chuaMoChat(T0 + PHUT), T0 + PHUT);
kq = cp.xetLuot(kq.trangThai, chuaMoChat(T0 + 2 * PHUT), T0 + 2 * PHUT);
test('Mất CẢ 3 phần khung chat (đang không mở chat nào, vd sau khi tải lại trang) → KHÔNG báo nhầm', loaiViec(kq), []);
const khungHong = (luc) => ({ ...zalo, dom: { trangThai: 'dom_changed', lucKiemTra: luc, thieuTrongYeu: ['khungTinNhan'] } });
kq = cp.xetLuot(undefined, khungHong(T0), T0);
kq = cp.xetLuot(kq.trangThai, khungHong(T0 + PHUT), T0 + PHUT);
test('Khung chat mất MỘT PHẦN (Zalo đổi khung tin nhắn) 2 lần → báo', loaiViec(kq), ['dom_hong']);
test('laHongThat: danh sách mất → hỏng · đủ 3 phần khung chat mất → chưa mở chat · mất 1 phần → hỏng',
    [cp.laHongThat({ thieuTrongYeu: ['hoiThoai'] }), cp.laHongThat({ thieuTrongYeu: ['tieuDe', 'khungTinNhan', 'tinNhan'] }), cp.laHongThat({ thieuTrongYeu: ['tinNhan'] }), cp.laHongThat({ thieuTrongYeu: [] })],
    [true, false, true, false]);

// ═══════════════════════════════════════════════════
section('Lúc khởi động mà phiên Zalo đã hết (QR)');
xoaDaLam();
const N0 = Date.now();
test('Lần đầu → báo', cp.baoCanQuetQR({ now: N0 }), true);
test('…kêu còi + thông báo đỏ + Yuyuko', [daLam.keu, daLam.thongBao, daLam.yuyuko.length], [1, ['phien-zalo'], 1]);
test('Bot tự khởi động lại sau 25 phút vẫn chờ QR → không kêu lại', cp.baoCanQuetQR({ now: N0 + 25 * PHUT }), false);
test('Qua 60 phút → kêu lại', cp.baoCanQuetQR({ now: N0 + 61 * PHUT }), true);
xoaDaLam();
test('Đăng nhập được → báo đã ổn', cp.baoDaKetNoiLai(), true);
test('…thông báo xanh', daLam.thongBao, ['phien-zalo-on']);
test('Lần kết nối sau (không có QR) → không báo gì', cp.baoDaKetNoiLai(), false);

// ═══════════════════════════════════════════════════
section('Trang Zalo giả trên Edge thật: đăng xuất giữa chừng → kêu → đăng nhập lại');
let browser = null;
try {
    browser = await chromium.launch({ ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}), headless: true });
} catch (e) {
    console.log(`  (bỏ qua phần trình duyệt: ${e.message.split('\n')[0]})`);
}
if (browser) {
    const page = await browser.newPage();
    await page.setContent('<div id="conv-list"><div class="conv">Nhóm lớp</div></div><canvas></canvas>');
    test('quanSatTrang: trang chat (có canvas) không bị nhầm là trang QR', await cp.quanSatTrang(page).then(q => [q.dangNhap, q.maQr]), [true, false]);
    xoaDaLam();
    let soLanDangXuat = 0;
    let soLanDangNhapLai = 0;
    let lyDoDangXuat = '';
    cp._noiBo.datNguonDom(() => null);
    cp.batDauCanhPhien(page, {
        chuKyMs: 120,
        khiDangXuat: (lyDo) => { soLanDangXuat++; lyDoDangXuat = lyDo; },
        khiDangNhapLai: () => { soLanDangNhapLai++; }
    });
    await ngu(450);
    test('Đang đăng nhập → im lặng', [soLanDangXuat, daLam.keu], [0, 0]);
    await page.setContent('<div class="qr-container"><div class="qrcode">QR</div></div>');
    await ngu(600);
    test('Bị đăng xuất → gọi khiDangXuat đúng 1 lần (status "qr")', [soLanDangXuat, /quét mã QR/.test(lyDoDangXuat)], [1, true]);
    test('…kêu còi + thông báo đỏ + Yuyuko đúng 1 lần', [daLam.keu, daLam.thongBao, daLam.yuyuko.length], [1, ['phien-zalo'], 1]);
    await page.setContent('<div id="main-tab"></div><div id="conv-list"></div>');
    await ngu(450);
    test('Quét QR xong → gọi khiDangNhapLai (kết nối lại) + thông báo xanh', [soLanDangNhapLai, daLam.thongBao.at(-1)], [1, 'phien-zalo-on']);
    cp.dungCanhPhien();
    await page.close();
    test('quanSatTrang trên trang đã đóng → null (không ném lỗi)', await cp.quanSatTrang(page), null);
    await browser.close();
}

// ═══════════════════════════════════════════════════
section('Khởi động lại trình duyệt để Edge thay bản vá');
const EDGE = process.env.ZALOBOT_EDGE_DIR;
fs.mkdirSync(EDGE, { recursive: true });
fs.writeFileSync(path.join(EDGE, 'msedge.exe'), 'gia');
for (const v of ['9.0.0.0', '158.0.4370.33', '158.0.4370.45']) fs.mkdirSync(path.join(EDGE, v), { recursive: true });
fs.writeFileSync(path.join(EDGE, 'new_msedge.exe'), 'gia');
let edge = kdl.trangThaiEdge();
test('Có new_msedge.exe → Edge có bản chờ thay; bản mới nhất so theo số (không theo chữ)', [edge.coEdge, edge.choCapNhat, edge.banMoiNhat], [true, true, '158.0.4370.45']);

const luc = (gio) => new Date(2026, 10, 30, gio, 0, 0).getTime();
const tt = { dangChay: true, batDauLuc: luc(4) - 3600000, tinCuoiLuc: luc(4) - 30 * PHUT, choCapNhat: true, lanThuCuoi: 0 };
test('4 giờ sáng, có bản chờ, im 30 phút → khởi động lại', kdl.nenKhoiDongLai({ ...tt, now: luc(4) }).co, true);
test('3 giờ chiều → không', kdl.nenKhoiDongLai({ ...tt, now: luc(15) }).co, false);
test('Vừa có tin 2 phút trước → không', kdl.nenKhoiDongLai({ ...tt, now: luc(4), tinCuoiLuc: luc(4) - 2 * PHUT }).co, false);
test('Đã thử 3 giờ trước (cửa sổ Edge khác còn mở) → chờ 24 giờ', kdl.nenKhoiDongLai({ ...tt, now: luc(4), lanThuCuoi: luc(4) - 3 * 3600000 }).co, false);
test('Bot đang kết nối lại / chờ QR → không', kdl.nenKhoiDongLai({ ...tt, now: luc(4), dangChay: false }).co, false);
test('Không có bản chờ, trình duyệt chạy 8 ngày → khởi động lại định kỳ', kdl.nenKhoiDongLai({ ...tt, now: luc(4), choCapNhat: false, batDauLuc: luc(4) - 8 * 86400000 }), { co: true, lyDo: 'trình duyệt đã chạy liền 7 ngày' });
test('Không có bản chờ, mới chạy 2 ngày → không', kdl.nenKhoiDongLai({ ...tt, now: luc(4), choCapNhat: false, batDauLuc: luc(4) - 2 * 86400000 }).co, false);

const thongBaoBus = [];
bus.on('notice', (n) => thongBaoBus.push(n.kind));
let r = await kdl.thucHienKhoiDongLai(async () => { fs.rmSync(path.join(EDGE, 'new_msedge.exe')); return true; }, 'thử');
test('Edge thay bản được (hết new_msedge.exe) → daCapNhat + thông báo xanh', [r.daCapNhat, thongBaoBus.at(-1)], [true, 'trinh-duyet']);
fs.writeFileSync(path.join(EDGE, 'new_msedge.exe'), 'gia');
r = await kdl.thucHienKhoiDongLai(async () => true, 'thử');
test('Còn cửa sổ Edge khác (new_msedge.exe vẫn còn) → báo cam, dặn đóng hết Edge', [r.daCapNhat, thongBaoBus.at(-1)], [false, 'trinh-duyet-cho']);

let loi = null;
try { kdl.yeuCauKhoiDongLai(); } catch (e) { loi = e; }
test('Chưa có trình duyệt (--ui-only) → từ chối 409', [loi?.status, /chỉ giao diện/.test(loi?.message)], [409, true]);
let soLanGoi = 0;
let thaChay = null;
kdl.datHamKhoiDongLai(() => { soLanGoi++; return new Promise(res => { thaChay = res; }); });
test('Bấm nút → chạy nền, trả về ngay', kdl.yeuCauKhoiDongLai().batDau, true);
loi = null;
try { kdl.yeuCauKhoiDongLai(); } catch (e) { loi = e; }
test('Bấm lần 2 khi đang chạy → 409, không chạy chồng', [loi?.status, soLanGoi], [409, 1]);
thaChay(true);
await ngu(30);
test('Chạy xong → bấm lại được', kdl._noiBo.dangLam(), false);

section('API giao diện');
const { server, port } = await startServer({ port: 0, getBotStatus: () => ({ state: 'running' }), onTestMessage: async () => ({}) });
const goc = `http://127.0.0.1:${port}`;
const cookie = String((await fetch(`${goc}/`)).headers.get('set-cookie') || '').split(';')[0];
const goi = (method, p, body) => fetch(`${goc}${p}`, { method, headers: { cookie, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
let res = await goi('GET', '/api/trinh-duyet');
test('GET /api/trinh-duyet → trạng thái Edge', [res.status, (await res.json()).edge?.choCapNhat], [200, true]);
kdl.datHamKhoiDongLai(async () => true);
res = await goi('POST', '/api/trinh-duyet/khoi-dong-lai', {});
test('POST khởi động lại → 202', [res.status, (await res.json()).batDau], [202, true]);
await ngu(50);
kdl.datHamKhoiDongLai(null);
res = await goi('POST', '/api/trinh-duyet/khoi-dong-lai', {});
test('Chưa có trình duyệt → 409 kèm lý do', [res.status, /chỉ giao diện/.test((await res.json()).error)], [409, true]);
res = await fetch(`${goc}/api/trinh-duyet/khoi-dong-lai`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
test('Không có cookie phiên → 401', res.status, 401);

server.close();
flushPending();
await ngu(100);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows còn giữ file → để hệ thống dọn */ }
ketThuc();
process.exit(0);
