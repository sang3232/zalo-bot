import fs from 'fs';
import path from 'path';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { readJson, writeJson } from './store.js';

/**
 * Edge chỉ thay bản cập nhật đã tải về (còn file new_msedge.exe) khi MỌI tiến trình Edge đã thoát. Trình duyệt của bot
 * mở liền nhiều ngày nên giữ Edge ở bản cũ: ngày 29/11/2026 bot còn chạy 158.0.4370.33 trong khi .45 đã tải về,
 * mà cả Zalo Web lẫn hộp cát đọc link đều dùng Edge này.
 *
 * Mỗi 15 phút xét: trong khung 3:00–5:00 sáng, bot đang giám sát bình thường, 10 phút qua không có tin mới, và
 * (Edge có bản cập nhật đang chờ, hoặc trình duyệt của bot đã chạy liền ≥ 7 ngày) → đóng êm trình duyệt rồi mở lại.
 * Edge chỉ thay được bản nếu lúc đó không còn cửa sổ Edge nào khác đang mở; nếu chưa thay được thì 24 giờ sau mới thử
 * lại. Giao diện có nút khởi động lại trình duyệt ngay (Cài đặt → Chạy cùng Windows).
 */

const FILE = 'khoi_dong_lai.json';
const CHU_KY_MS = 15 * 60000;
const GIO_TU = 3;
const GIO_DEN = 5;
const IM_LANG_MS = 10 * 60000;
const DINH_KY_MS = 7 * 86400000;
const THU_LAI_MS = 24 * 3600000;

const laPhienBan = (s) => /^\d+\.\d+\.\d+\.\d+$/.test(s);
export function soSanhPhienBan(a, b) {
    const x = String(a).split('.').map(Number);
    const y = String(b).split('.').map(Number);
    for (let i = 0; i < 4; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
}

/** Các thư mục cài Edge có thể có (ZALOBOT_EDGE_DIR: chỉ test) */
export function thuMucEdge() {
    if (process.env.ZALOBOT_EDGE_DIR) return [process.env.ZALOBOT_EDGE_DIR];
    const ds = [];
    for (const goc of [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
        if (goc) ds.push(path.join(goc, 'Microsoft', 'Edge', 'Application'));
    }
    return ds;
}

/**
 * @returns {{ coEdge: boolean, choCapNhat: boolean, banMoiNhat: string|null, cacBan: string[] }}
 *   choCapNhat = Edge đã tải bản mới nhưng chưa thay được (có new_msedge.exe)
 */
export function trangThaiEdge() {
    for (const dir of thuMucEdge()) {
        try {
            if (!fs.existsSync(path.join(dir, 'msedge.exe')) && !fs.existsSync(path.join(dir, 'new_msedge.exe'))) continue;
            const cacBan = fs.readdirSync(dir).filter(laPhienBan).sort(soSanhPhienBan);
            return { coEdge: true, choCapNhat: fs.existsSync(path.join(dir, 'new_msedge.exe')), banMoiNhat: cacBan.at(-1) || null, cacBan };
        } catch { /* thư mục không đọc được → thử chỗ khác */ }
    }
    return { coEdge: false, choCapNhat: false, banMoiNhat: null, cacBan: [] };
}

/**
 * Có nên khởi động lại trình duyệt của bot lúc này không (hàm thuần, để test).
 * @param {{ now: number, dangChay: boolean, batDauLuc: number, tinCuoiLuc: number, choCapNhat: boolean, lanThuCuoi: number }} t
 * @returns {{ co: boolean, lyDo: string }}
 */
export function nenKhoiDongLai({ now = Date.now(), dangChay, batDauLuc, tinCuoiLuc = 0, choCapNhat, lanThuCuoi = 0 }) {
    const gio = new Date(now).getHours();
    if (!dangChay) return { co: false, lyDo: 'bot chưa giám sát bình thường' };
    if (gio < GIO_TU || gio >= GIO_DEN) return { co: false, lyDo: 'ngoài khung 3–5 giờ sáng' };
    if (now - (Number(tinCuoiLuc) || 0) < IM_LANG_MS) return { co: false, lyDo: 'vừa có tin nhắn' };
    if (now - (Number(lanThuCuoi) || 0) < THU_LAI_MS) return { co: false, lyDo: 'đã thử trong 24 giờ qua' };
    if (choCapNhat) return { co: true, lyDo: 'Edge có bản cập nhật đang chờ' };
    if (batDauLuc && now - batDauLuc >= DINH_KY_MS) return { co: true, lyDo: 'trình duyệt đã chạy liền 7 ngày' };
    return { co: false, lyDo: 'chưa cần' };
}

let henGio = null;
let dangLam = false;
let hamKhoiDongLai = null;   // index.js đăng ký: đóng êm trình duyệt của bot rồi mở lại (--ui-only thì không có)

/** index.js gọi sau khi có trình duyệt: fn(lyDo) → Promise<boolean> */
export function datHamKhoiDongLai(fn) {
    hamKhoiDongLai = typeof fn === 'function' ? fn : null;
}

/**
 * @param {{ layTrangThai: () => { dangChay: boolean, batDauLuc: number, tinCuoiLuc: number }, chuKyMs?: number }} tuyChon
 */
export function batDauLichKhoiDongLai({ layTrangThai, chuKyMs = CHU_KY_MS }) {
    dungLichKhoiDongLai();
    const luot = async () => {
        if (dangLam || !hamKhoiDongLai) return;
        const edge = trangThaiEdge();
        const d = readJson(FILE, {});
        const xet = nenKhoiDongLai({ ...layTrangThai(), choCapNhat: edge.choCapNhat, lanThuCuoi: d.lanThuCuoi });
        if (!xet.co) return;
        dangLam = true;
        try {
            writeJson(FILE, { lanThuCuoi: Date.now(), lyDo: xet.lyDo });
            await thucHienKhoiDongLai(hamKhoiDongLai, xet.lyDo);
        } finally {
            dangLam = false;
        }
    };
    henGio = setInterval(() => { luot().catch(e => logger.warn(`[Khởi động lại] ${e.message}`)); }, chuKyMs);
    henGio.unref?.();
}

export function dungLichKhoiDongLai() {
    if (henGio) clearInterval(henGio);
    henGio = null;
}

/** Nút trong giao diện: khởi động lại ngay (chạy nền, kết quả báo qua thông báo). */
export function yeuCauKhoiDongLai(lyDo = 'bạn bấm trong giao diện') {
    if (!hamKhoiDongLai) throw Object.assign(new Error('Bot chưa mở Zalo Web (đang chạy chỉ giao diện) — không có trình duyệt để khởi động lại'), { status: 409 });
    if (dangLam) throw Object.assign(new Error('Đang khởi động lại trình duyệt, chờ chút'), { status: 409 });
    dangLam = true;
    thucHienKhoiDongLai(hamKhoiDongLai, lyDo)
        .catch(e => logger.warn(`[Khởi động lại] ${e.message}`))
        .finally(() => { dangLam = false; });
    return { batDau: true, edge: trangThaiEdge() };
}

/** Khởi động lại rồi xem Edge đã thay bản chưa. @returns {Promise<{ ok: boolean, edge: object, daCapNhat: boolean }>} */
export async function thucHienKhoiDongLai(khoiDongLai, lyDo) {
    const truoc = trangThaiEdge();
    const ok = await khoiDongLai(lyDo);
    const sau = trangThaiEdge();
    const daCapNhat = truoc.choCapNhat && !sau.choCapNhat;
    let tb;
    if (truoc.choCapNhat && !daCapNhat) {
        logger.warn('[Khởi động lại] Edge vẫn chưa thay bản cập nhật — còn cửa sổ Edge khác đang mở (kể cả Edge chạy nền).');
        tb = { kind: 'trinh-duyet-cho', title: '🟠 Edge chưa thay được bản vá', body: 'Còn cửa sổ Edge khác đang mở (kể cả Edge chạy nền). Đóng hết Edge rồi bấm "Khởi động lại trình duyệt của bot" trong Cài đặt.' };
    } else if (daCapNhat) {
        logger.info(`[Khởi động lại] ✅ Edge đã lên bản ${sau.banMoiNhat}`);
        tb = { kind: 'trinh-duyet', title: `✅ Edge của bot đã lên bản ${sau.banMoiNhat}`, body: `Khởi động lại vì ${lyDo}.` };
    } else {
        tb = { kind: 'trinh-duyet', title: ok ? '✅ Đã khởi động lại trình duyệt của bot' : '🟠 Khởi động lại trình duyệt chưa xong', body: ok ? `Lý do: ${lyDo}.` : 'Bot đang tự kết nối lại.' };
    }
    bus.emit('notice', { ...tb, at: Date.now() });
    return { ok, edge: sau, daCapNhat };
}

export const _noiBo = {
    hangSo: { GIO_TU, GIO_DEN, IM_LANG_MS, DINH_KY_MS, THU_LAI_MS },
    dangLam: () => dangLam
};
