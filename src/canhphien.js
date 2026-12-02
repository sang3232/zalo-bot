import { exec } from 'child_process';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { loadConfig } from './config.js';
import { readJson, writeJson } from './store.js';
import { guiYuyuko } from './yuyuko.js';
import { SEL_DA_DANG_NHAP, SEL_MA_QR } from './auth.js';
import { layBaoCaoDOMWatchdog } from './domwatchdog.js';
import { dangMatInternet } from './ketnoimang.js';

/**
 * Canh phiên Zalo Web trong lúc bot chạy. Trước 29/11/2026 có lỗ "bot im lặng khi bị đăng xuất": phiên hết hạn hoặc
 * Chủ nhân đăng nhập Zalo Web ở trình duyệt khác thì trang vẫn sống, nhịp tim (document.title) vẫn trả lời, bot vẫn báo
 * "đang giám sát" mà không nhận được tin nào; DOM watchdog có thấy nhưng chỉ ghi báo cáo, không ai nghe.
 *
 * - Mỗi phút xem trang đang là gì: đang ở id.zalo.me hoặc có mã QR mà không còn dấu hiệu đăng nhập
 *   → 2 lần liên tiếp mới coi là bị đăng xuất (tránh lúc trang đang tải lại)
 *   → kêu còi máy tính + thông báo đỏ trên giao diện + nhờ Yuyuko nhắc; nhắc lại sau 60 phút, tối đa 3 lần kêu.
 *   Bot giữ nguyên cửa sổ để Chủ nhân quét QR ngay trong đó; thấy đăng nhập lại → khiDangNhapLai() (kết nối lại sạch).
 * - DOM watchdog báo thiếu bộ chọn trọng yếu (Zalo đổi giao diện) 2 lần liên tiếp → kêu + báo; 12 giờ mới nhắc lại.
 * - Lúc khởi động mà phiên đã hết (bot hiện QR) → baoCanQuetQR(): cũng kêu + báo, tối đa 1 lần / 60 phút. Mốc lưu ở
 *   data/canh_phien.json vì start-zalobot.bat khởi động lại bot sau mỗi lượt chờ QR thất bại (~25 phút).
 */

const FILE = 'canh_phien.json';
const CHU_KY_MS = 60000;
const NHAC_LAI_MS = 60 * 60000;
const TOI_DA_LAN_KEU = 3;
const DOM_NHAC_LAI_MS = 12 * 3600000;
const DOM_CON_MOI_MS = 3 * 60000;   // báo cáo DOM watchdog cũ hơn thế thì bỏ qua
const QR_NHAC_LAI_MS = 60 * 60000;
const HAN_QUAN_SAT_MS = 10000;

const trangThaiMoi = () => ({ dangXuat: { lanThay: 0, daBao: false, tuLuc: 0, lanKeu: 0, keuCuoi: 0 }, dom: { lanThay: 0, daBao: false, baoCuoi: 0 } });

// Bộ chọn trọng yếu của DOM watchdog: khung chat chỉ có khi đang MỞ một đoạn chat; danh sách hội thoại thì lúc nào cũng có.
const KHUNG_CHAT = ['tieuDe', 'khungTinNhan', 'tinNhan'];
const DANH_SACH = ['danhSachHoiThoai', 'hoiThoai'];
/**
 * "dom_changed" có phải hỏng thật không: mất danh sách hội thoại, hoặc khung chat mất MỘT PHẦN. Mất cả 3 phần khung chat
 * = đang không mở đoạn chat nào (màn hình chào sau khi tải lại trang...) — không phải Zalo đổi giao diện (29/11: lúc khởi
 * động watchdog từng báo đúng 3 phần này).
 */
export function laHongThat(dom) {
    const thieu = Array.isArray(dom?.thieuTrongYeu) ? dom.thieuTrongYeu : [];
    if (thieu.some(t => DANH_SACH.includes(t))) return true;
    const thieuKhung = KHUNG_CHAT.filter(t => thieu.includes(t));
    if (thieuKhung.length === KHUNG_CHAT.length) return false;
    return thieuKhung.length > 0 || thieu.length > 0;
}

export const laTrangDangNhapZalo = (url) => /^https?:\/\/id\.zalo\.me(?:[/?#:]|$)/i.test(String(url || ''));

/**
 * Xét một lượt quan sát (hàm thuần, để test). Trả về trạng thái mới + các việc cần làm.
 * @param {ReturnType<typeof trangThaiMoi>} truoc
 * @param {{ url: string, dangNhap: boolean, maQr: boolean, dom?: { trangThai: string, lucKiemTra: number } | null }} qs
 * @returns {{ trangThai: object, viec: { loai: 'dang_xuat'|'nhac_dang_xuat'|'dang_nhap_lai'|'dom_hong'|'dom_on', lanKeu?: number, phut?: number, thieu?: string[] }[] }}
 */
export function xetLuot(truoc, qs, now = Date.now()) {
    const s = structuredClone(truoc || trangThaiMoi());
    const viec = [];
    const oTrangDangNhap = laTrangDangNhapZalo(qs.url) || (!qs.dangNhap && !!qs.maQr);

    if (oTrangDangNhap) {
        s.dom.lanThay = 0;   // trang đăng nhập thì thiếu bộ chọn chat là đương nhiên
        s.dangXuat.lanThay += 1;
        if (s.dangXuat.lanThay >= 2) {
            if (!s.dangXuat.daBao) {
                Object.assign(s.dangXuat, { daBao: true, tuLuc: now, lanKeu: 1, keuCuoi: now });
                viec.push({ loai: 'dang_xuat', lanKeu: 1 });
            } else if (s.dangXuat.lanKeu < TOI_DA_LAN_KEU && now - s.dangXuat.keuCuoi >= NHAC_LAI_MS) {
                s.dangXuat.lanKeu += 1;
                s.dangXuat.keuCuoi = now;
                viec.push({ loai: 'nhac_dang_xuat', lanKeu: s.dangXuat.lanKeu, phut: Math.round((now - s.dangXuat.tuLuc) / 60000) });
            }
        }
        return { trangThai: s, viec };
    }

    if (qs.dangNhap) {
        if (s.dangXuat.daBao) viec.push({ loai: 'dang_nhap_lai', phut: Math.round((now - s.dangXuat.tuLuc) / 60000) });
        s.dangXuat = trangThaiMoi().dangXuat;
    } else {
        s.dangXuat.lanThay = 0;   // trang đang tải / chưa rõ: không cộng dồn "đăng xuất"
    }

    const dom = qs.dom;
    if (dom && now - (Number(dom.lucKiemTra) || 0) <= DOM_CON_MOI_MS) {
        if (dom.trangThai === 'dom_changed' && laHongThat(dom)) {
            s.dom.lanThay += 1;
            if (s.dom.lanThay >= 2 && (!s.dom.daBao || now - s.dom.baoCuoi >= DOM_NHAC_LAI_MS)) {
                s.dom.daBao = true;
                s.dom.baoCuoi = now;
                viec.push({ loai: 'dom_hong', thieu: Array.isArray(dom.thieuTrongYeu) ? dom.thieuTrongYeu.slice(0, 6) : [] });
            }
        } else if (dom.trangThai === 'ok' || dom.trangThai === 'degraded') {
            if (s.dom.daBao) viec.push({ loai: 'dom_on' });
            s.dom = trangThaiMoi().dom;
        } else if (dom.trangThai === 'dom_changed') {
            s.dom.lanThay = 0;   // chỉ là chưa mở đoạn chat nào: không tính, không báo
        }
    }
    return { trangThai: s, viec };
}

// ---------- Tác động ra ngoài (thay được trong test) ----------

function keuMayTinh() {
    if (loadConfig().enableSoundAlert === false) return;
    try {
        exec('powershell -NoProfile -c "[console]::beep(880,500); Start-Sleep -Milliseconds 150; [console]::beep(660,500); Start-Sleep -Milliseconds 150; [console]::beep(880,700)"');
    } catch { /* máy không có loa / PowerShell */ }
}

let hanhDong = {
    keu: keuMayTinh,
    thongBao: (n) => bus.emit('notice', { ...n, at: Date.now() }),
    yuyuko: (noiDung) => guiYuyuko('nhac', { noi_dung: noiDung })
};
let nguonDom = () => layBaoCaoDOMWatchdog();

const HUONG_DAN_QR = 'Mở cửa sổ Edge của bot, dùng app Zalo trên điện thoại quét mã QR (mã hết hạn thì bấm lấy mã mới ngay trong cửa sổ đó).';

function thucHien(v, { khiDangXuat, khiDangNhapLai }) {
    if (v.loai === 'dang_xuat' || v.loai === 'nhac_dang_xuat') {
        const nhac = v.loai === 'nhac_dang_xuat';
        const tieuDe = nhac ? `🔴 Zalo vẫn bị đăng xuất (${v.phut} phút) — bot không nhận được tin` : '🔴 Zalo bị đăng xuất — bot đang KHÔNG nhận được tin';
        logger.error(`[Canh phiên] ${tieuDe}. ${HUONG_DAN_QR}`);
        hanhDong.keu();
        hanhDong.thongBao({ kind: 'phien-zalo', title: tieuDe, body: HUONG_DAN_QR });
        hanhDong.yuyuko('Zalo bot bị đăng xuất rồi! Mở cửa sổ Edge của bot quét lại mã QR nhé.');
        if (!nhac) khiDangXuat?.('Zalo bị đăng xuất — mở cửa sổ Edge của bot và quét mã QR bằng app Zalo');
    } else if (v.loai === 'dang_nhap_lai') {
        logger.info(`[Canh phiên] ✅ Zalo đã đăng nhập lại sau ${v.phut} phút — kết nối lại bot`);
        hanhDong.thongBao({ kind: 'phien-zalo-on', title: '✅ Zalo đã đăng nhập lại', body: 'Bot đang kết nối lại để giám sát tiếp.' });
        khiDangNhapLai?.();
    } else if (v.loai === 'dom_hong') {
        const thieu = v.thieu?.length ? ` (thiếu: ${v.thieu.join(', ')})` : '';
        logger.error(`[Canh phiên] Giao diện Zalo Web đã đổi${thieu} — bot có thể đọc thiếu / sai tin`);
        hanhDong.keu();
        hanhDong.thongBao({ kind: 'phien-zalo', title: '🟠 Giao diện Zalo Web đã đổi — bot có thể đọc thiếu tin', body: `Bot vẫn chạy nhưng không chắc đọc đủ tin${thieu}. Cần cập nhật bộ chọn (npm run soi-zalo).` });
        hanhDong.yuyuko('Giao diện Zalo vừa đổi, bot có thể đọc thiếu tin đó!');
    } else if (v.loai === 'dom_on') {
        logger.info('[Canh phiên] Giao diện Zalo Web đọc lại bình thường');
        hanhDong.thongBao({ kind: 'phien-zalo-on', title: '✅ Giao diện Zalo Web đọc lại bình thường', body: '' });
    }
}

/** Đọc nhanh trang Zalo: URL + có dấu hiệu đăng nhập / mã QR không. Lỗi (trang đang chuyển, đã đóng) → null */
export async function quanSatTrang(page) {
    try {
        const url = page.url();
        const kq = await Promise.race([
            page.evaluate(({ dn, qr }) => {
                const co = (ds) => ds.some(s => { try { return !!document.querySelector(s); } catch { return false; } });
                return { dangNhap: co(dn), maQr: co(qr) };
            }, { dn: SEL_DA_DANG_NHAP, qr: SEL_MA_QR }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('quá giờ')), HAN_QUAN_SAT_MS))
        ]);
        return { url, ...kq };
    } catch {
        return null;
    }
}

let henGio = null;
let trangThai = trangThaiMoi();
let dangXet = false;

/**
 * Bắt đầu canh một trang Zalo Web (gọi lại mỗi lần kết nối; tự dừng phiên canh cũ).
 * @param {import('playwright').Page} page
 * @param {{ khiDangXuat?: (lyDo: string) => void, khiDangNhapLai?: () => void, chuKyMs?: number }} [tuyChon]
 */
export function batDauCanhPhien(page, { khiDangXuat = null, khiDangNhapLai = null, chuKyMs = CHU_KY_MS } = {}) {
    dungCanhPhien();
    if (!page) return;
    trangThai = trangThaiMoi();
    const luot = async () => {
        if (dangXet) return;
        dangXet = true;
        try {
            const qs = await quanSatTrang(page);
            if (!qs) return;
            const kq = xetLuot(trangThai, { ...qs, dom: dangMatInternet() ? null : nguonDom() });
            trangThai = kq.trangThai;
            for (const v of kq.viec) {
                try { thucHien(v, { khiDangXuat, khiDangNhapLai }); } catch (e) { logger.warn(`[Canh phiên] ${e.message}`); }
            }
        } finally {
            dangXet = false;
        }
    };
    henGio = setInterval(() => { luot().catch(() => {}); }, chuKyMs);
    henGio.unref?.();
}

export function dungCanhPhien() {
    if (henGio) clearInterval(henGio);
    henGio = null;
}

/**
 * Lúc kết nối mà Zalo đòi quét QR (phiên đã hết). Tối đa 1 lần kêu / 60 phút, kể cả qua các lần bot tự khởi động lại.
 * @returns {boolean} đã báo lần này
 */
export function baoCanQuetQR({ headless = false, now = Date.now() } = {}) {
    const d = readJson(FILE, {});
    d.qrCanQuetTu = d.qrCanQuetTu || now;
    if (now - (Number(d.qrBaoLuc) || 0) < QR_NHAC_LAI_MS) {
        writeJson(FILE, d);
        return false;
    }
    d.qrBaoLuc = now;
    writeJson(FILE, d);
    const cach = headless ? 'Bot đang chạy ẩn nên không quét được — tắt bot rồi mở quet-qr.bat.' : HUONG_DAN_QR;
    logger.error(`[Canh phiên] 🔴 Phiên Zalo Web đã hết — bot chưa nhận được tin. ${cach}`);
    hanhDong.keu();
    hanhDong.thongBao({ kind: 'phien-zalo', title: '🔴 Zalo cần quét lại mã QR — bot chưa nhận được tin', body: cach });
    hanhDong.yuyuko('Zalo bot cần quét lại mã QR mới đọc được tin đó!');
    return true;
}

/** Kết nối xong (đã đăng nhập): nếu trước đó từng báo "cần quét QR" thì báo đã ổn và xoá mốc */
export function baoDaKetNoiLai() {
    const d = readJson(FILE, {});
    if (!d.qrCanQuetTu) return false;
    const phut = Math.max(0, Math.round((Date.now() - d.qrCanQuetTu) / 60000));
    writeJson(FILE, {});
    logger.info(`[Canh phiên] ✅ Đã đăng nhập Zalo lại (sau ${phut} phút chờ quét QR)`);
    hanhDong.thongBao({ kind: 'phien-zalo-on', title: '✅ Đã đăng nhập Zalo lại', body: `Bot giám sát bình thường (đã chờ quét QR ${phut} phút).` });
    return true;
}

export const _noiBo = {
    datHanhDong(h) { hanhDong = { ...hanhDong, ...h }; },
    datNguonDom(fn) { nguonDom = fn; },
    trangThai: () => structuredClone(trangThai),
    hangSo: { NHAC_LAI_MS, TOI_DA_LAN_KEU, DOM_NHAC_LAI_MS, QR_NHAC_LAI_MS }
};
