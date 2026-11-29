import { logger } from './logger.js';
import { loadConfig } from './config.js';
import { readJson, debouncedWriter } from './store.js';
import { bus } from './bus.js';
import { xepHang, lanChamCuoi, moChatCuaToi } from './autoplan.js';

/**
 * Tiết kiệm tài nguyên của trình duyệt bot (config.tietKiem):
 *  1. Đồng hồ dữ liệu: đếm byte trình duyệt bot nhận / gửi (CDP Network của tab Zalo) theo loại — ảnh, video, tải file,
 *     WebSocket (tin nhắn), mã trang... — lưu theo ngày ở data/du_lieu_mang.json (giữ 60 ngày). Là ƯỚC TÍNH: không gồm
 *     luồng của service worker / worker riêng, và chỉ tính từ lúc bot chạy.
 *  2. Tải lại trang Zalo Web khi trang đã chạy lâu / bộ nhớ JS phình to — Zalo Web giữ bộ nhớ tăng dần qua nhiều ngày.
 *     Chỉ tải lại vào giờ vắng (gioVang), lúc Chủ nhân không dùng cửa sổ bot và vài phút không có tin mới; trang phình quá
 *     nặng (gấp đôi ngưỡng) thì không chờ giờ vắng. listener.js tự gắn lại bộ lắng nghe sau khi trang tải lại.
 */

const FILE = 'du_lieu_mang.json';
const GIU_NGAY = 60;
const KIEM_MS = 10 * 60000;
const NGUOI_DUNG_MS = 10 * 60000;
const YEN_TIN_MS = 5 * 60000;

export const MAC_DINH_TIET_KIEM = { taiLaiTrang: true, taiLaiKhiMB: 500, taiLaiSauGio: 20, gioVang: [2, 5], tatGpu: true };
export const cauHinhTietKiem = (cfg = loadConfig()) => ({ ...MAC_DINH_TIET_KIEM, ...(cfg.tietKiem || {}) });

// ---------- Đồng hồ dữ liệu ----------

const LOAI = ['anh', 'video', 'tai_file', 'tin_nhan', 'ma_trang', 'khac'];
let soLieu = readJson(FILE, {});
if (!soLieu || typeof soLieu !== 'object' || Array.isArray(soLieu)) soLieu = {};
const ghi = debouncedWriter(FILE, () => soLieu, 5000);

const pad = n => String(n).padStart(2, '0');
const ngayCua = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** Cộng `byte` vào loại `loai` của hôm nay (nhan = chiều tải về, gui = chiều gửi đi) */
export function congDuLieu(loai, byte, chieu = 'nhan') {
    const n = Math.round(Number(byte) || 0);
    if (n <= 0) return;
    const k = ngayCua();
    const ngay = soLieu[k] || (soLieu[k] = { nhan: {}, gui: 0 });
    if (chieu === 'gui') ngay.gui += n;
    else ngay.nhan[LOAI.includes(loai) ? loai : 'khac'] = (ngay.nhan[loai] || 0) + n;
    if (!soLieu.__don || soLieu.__don !== k) {
        soLieu.__don = k;
        const giu = new Set([...Array(GIU_NGAY)].map((_, i) => ngayCua(new Date(Date.now() - i * 86400000))));
        for (const x of Object.keys(soLieu)) if (x !== '__don' && !giu.has(x)) delete soLieu[x];
    }
    ghi.schedule();
    phatCham();
}

let henPhat = null;
function phatCham() {
    if (henPhat) return;
    henPhat = setTimeout(() => { henPhat = null; bus.emit('du-lieu-mang', thongKeDuLieu()); }, 15000);
    henPhat.unref?.();
}

/** Số liệu `soNgay` ngày gần nhất (mới trước) + hôm nay */
export function thongKeDuLieu(soNgay = 14) {
    const ngay = [];
    for (let i = 0; i < soNgay; i++) {
        const k = ngayCua(new Date(Date.now() - i * 86400000));
        const x = soLieu[k] || { nhan: {}, gui: 0 };
        const nhan = Object.values(x.nhan || {}).reduce((a, b) => a + b, 0);
        ngay.push({ ngay: k, nhan, gui: x.gui || 0, theoLoai: { ...(x.nhan || {}) } });
    }
    return { homNay: ngay[0], ngay, trangZalo: { ...trangThaiTrang } };
}

// Loại tài nguyên CDP → nhóm hiển thị
function nhomLoai(type, mime) {
    if (type === 'Image' || /^image\//.test(mime || '')) return 'anh';
    if (type === 'Media' || /^(video|audio)\//.test(mime || '')) return 'video';
    if (type === 'Script' || type === 'Stylesheet' || type === 'Document' || type === 'Font') return 'ma_trang';
    if (type === 'XHR' || type === 'Fetch' || type === 'WebSocket' || type === 'EventSource') return 'tin_nhan';
    return 'khac';
}

let phienCdp = null;
async function ganDongHo(page) {
    try { await phienCdp?.detach(); } catch { /* phiên cũ đã đóng */ }
    phienCdp = null;
    const s = await page.context().newCDPSession(page);
    const loaiTheoMa = new Map();
    s.on('Network.responseReceived', (e) => {
        loaiTheoMa.set(e.requestId, nhomLoai(e.type, e.response?.mimeType));
        if (loaiTheoMa.size > 5000) loaiTheoMa.delete(loaiTheoMa.keys().next().value);
    });
    s.on('Network.loadingFinished', (e) => {
        congDuLieu(loaiTheoMa.get(e.requestId) || 'khac', e.encodedDataLength);
        loaiTheoMa.delete(e.requestId);
    });
    s.on('Network.loadingFailed', (e) => loaiTheoMa.delete(e.requestId));
    s.on('Network.requestWillBeSent', (e) => {
        const body = e.request?.postData;
        if (body) congDuLieu('', Buffer.byteLength(body), 'gui');
    });
    s.on('Network.webSocketFrameReceived', (e) => congDuLieu('tin_nhan', String(e.response?.payloadData || '').length));
    s.on('Network.webSocketFrameSent', (e) => congDuLieu('', String(e.response?.payloadData || '').length, 'gui'));
    await s.send('Network.enable', { maxTotalBufferSize: 0, maxResourceBufferSize: 0 });   // chỉ đếm, không giữ nội dung
    phienCdp = s;
}

// ---------- Tải lại trang Zalo khi phình to ----------

const trangThaiTrang = { taiLuc: Date.now(), heapMB: 0, lanTaiLai: 0, taiLaiCuoi: 0 };
let trang = null;
let kiemTimer = null;
let tinCuoiLuc = 0;
bus.on('chat', () => { tinCuoiLuc = Date.now(); });

async function boNhoTrangMB(page) {
    const b = await page.evaluate(() => (performance.memory ? performance.memory.usedJSHeapSize : 0)).catch(() => 0);
    return Math.round(Number(b) / 1048576);
}

/**
 * Có nên tải lại trang Zalo lúc này không (thuần, để test).
 * @returns {string} lý do tải lại, '' = chưa
 */
export function nenTaiLai({ heapMB, tuoiGio, gio, ranh, nguoiDungMs, yenTinMs }, cfg = cauHinhTietKiem()) {
    if (cfg.taiLaiTrang === false || !ranh) return '';
    if (nguoiDungMs < NGUOI_DUNG_MS || yenTinMs < YEN_TIN_MS) return '';
    const [tu, den] = Array.isArray(cfg.gioVang) ? cfg.gioVang : [2, 5];
    const vang = gio >= tu && gio < den;
    const nguong = Number(cfg.taiLaiKhiMB) || 500;
    if (heapMB >= nguong * 2) return `bộ nhớ trang ${heapMB} MB (gấp đôi ngưỡng ${nguong} MB)`;
    if (!vang) return '';
    if (heapMB >= nguong) return `bộ nhớ trang ${heapMB} MB ≥ ${nguong} MB, giờ vắng`;
    if (tuoiGio >= (Number(cfg.taiLaiSauGio) || 20)) return `trang đã chạy ${Math.round(tuoiGio)} giờ, giờ vắng`;
    return '';
}

async function kiemTaiLai() {
    const page = trang;
    if (!page || page.isClosed()) return;
    const heapMB = await boNhoTrangMB(page);
    trangThaiTrang.heapMB = heapMB;
    const lyDo = nenTaiLai({
        heapMB,
        tuoiGio: (Date.now() - trangThaiTrang.taiLuc) / 3600000,
        gio: new Date().getHours(),
        ranh: true,
        nguoiDungMs: Date.now() - await lanChamCuoi(),
        yenTinMs: Date.now() - tinCuoiLuc
    });
    if (!lyDo) return;
    // Chạy nối đuôi các việc chuyển chat khác (tự mở chat, đọc đủ...) để không giật trang giữa chừng
    await xepHang(async () => {
        if (page.isClosed()) return;
        logger.info(`[Tiết kiệm] Tải lại trang Zalo Web để giải phóng bộ nhớ (${lyDo})`);
        await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
        trangThaiTrang.taiLuc = Date.now();
        trangThaiTrang.lanTaiLai++;
        trangThaiTrang.taiLaiCuoi = Date.now();
        await new Promise(r => setTimeout(r, 15000));   // listener tự gắn lại sau 'load'
        await moChatCuaToi({ im: true }).catch(() => {});
        const sau = await boNhoTrangMB(page);
        trangThaiTrang.heapMB = sau;
        logger.info(`[Tiết kiệm] Đã tải lại trang Zalo — bộ nhớ JS ${heapMB} MB → ${sau} MB`);
    });
}

/** Gắn tab Zalo (gọi sau mỗi lần kết nối / kết nối lại) */
export async function ganTrangTietKiem(page) {
    trang = page;
    trangThaiTrang.taiLuc = Date.now();
    try {
        await ganDongHo(page);
    } catch (e) {
        logger.warn(`[Tiết kiệm] Không bật được đồng hồ dữ liệu: ${e.message}`);
    }
    if (!kiemTimer) {
        kiemTimer = setInterval(() => { kiemTaiLai().catch(e => logger.warn(`[Tiết kiệm] Lỗi kiểm bộ nhớ trang: ${e.message}`)); }, KIEM_MS);
        kiemTimer.unref?.();
    }
}

export function dungTietKiem() {
    clearInterval(kiemTimer);
    kiemTimer = null;
}

export const _noiBo = { datSoLieu(x) { soLieu = x; }, ngayCua };
