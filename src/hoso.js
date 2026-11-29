import { moKho } from './kho.js';
import { chuanTenChat } from './camdoc.js';
import { bus } from './bus.js';

/**
 * Hồ sơ "về bạn" và "ai là ai" (bảng ho_so trong data/kho.sqlite) — trợ lý / bản tin đọc để hiểu đúng ngữ cảnh.
 *   loai 'toi'  : một điều về Chủ nhân (lớp / trường, lịch cố định, cách muốn được nhắc...) — `noiDung`, `ten` = chủ đề
 *   loai 'nguoi': một người quen — `ten`, `biDanh` (tên khác trên Zalo), `vaiTro` (vd "cô chủ nhiệm 12A"), `noiDung`
 * Chủ nhân sửa tay trên trang Trợ lý → Hồ sơ; trợ lý chỉ ĐỀ XUẤT (Chủ nhân bấm Duyệt mới ghi).
 * Không lưu thông tin nhạy cảm (mật khẩu, OTP, số tài khoản / thẻ, CCCD) — dù ai đề xuất.
 *
 * Lời nhắc có hạn dùng: `het_han` (ms, NULL = không hết hạn). Quá hạn thì không còn gửi cho AI và bị dọn
 * (xoaHoSoHetHan). Mục do câu hỏi nhanh tạo (khoá 'quiz:<mã câu>') mặc định có hạn (src/tracnghiem.js);
 * Chủ nhân sửa chữ / hạn được — sửa tay vẫn giữ khoá để lần trả lời câu hỏi sau cập nhật đúng mục, không sinh mục trùng.
 */

export const MAX_HO_SO = 300;
const MAX_TEN = 100;
const MAX_VAI_TRO = 120;
const MAX_NOI_DUNG = 500;

export class HoSoError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

// Mật khẩu / OTP / số tài khoản, thẻ / CCCD — chữ và số dài liền nhau
const NHAY_CAM = [
    /m[aậ]t\s*kh[aẩ]u|pass(?:word)?|\bmk\b|\bpin\b|\botp\b|m[aã]\s*x[aá]c\s*(?:nh[aậ]n|th[uự]c)/i,
    /s[oố]\s*t[aà]i\s*kho[aả]n|\bstk\b|s[oố]\s*th[eẻ]|\bcvv\b|cccd|cmnd|c[aă]n\s*c[uư][oớ]c/i,
    /(?<!\d)\d(?:[\s.-]?\d){8,}(?!\d)/   // ≥ 9 chữ số liền (số tài khoản, thẻ, CCCD, điện thoại)
];
export function laNhayCam(s) {
    const t = String(s || '');
    return NHAY_CAM.some(re => re.test(t));
}

const doi = (r) => ({
    ma: r.id, loai: r.loai, ten: r.ten, biDanh: JSON.parse(r.bi_danh || '[]'), vaiTro: r.vai_tro, noiDung: r.noi_dung,
    nguon: r.nguon, taoLuc: r.tao_luc, capNhatLuc: r.cap_nhat_luc,
    hetHan: r.het_han ?? null, daSuaTay: !!r.da_sua_tay,
    cauHoi: String(r.khoa || '').startsWith('quiz:') ? r.khoa.slice(5) : null   // mã câu hỏi nhanh đã tạo mục này
});

/**
 * Hạn dùng của một lời nhắc: null / '' → không hết hạn; số ms; 'YYYY-MM-DD' → hết ngày đó (23:59:59 giờ máy).
 * @returns {number|null}
 */
export function docHetHan(v) {
    if (v === null || v === undefined || v === '' || v === false) return null;
    if (typeof v === 'number') {
        if (!Number.isFinite(v) || v <= 0) throw new HoSoError('Ngày hết hạn không hợp lệ');
        return Math.round(v);
    }
    const s = String(v).trim();
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) {
        const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
        const t = new Date(y, mo - 1, d, 23, 59, 59);
        if (t.getFullYear() !== y || t.getMonth() !== mo - 1 || t.getDate() !== d) throw new HoSoError('Ngày hết hạn không hợp lệ');
        return t.getTime();
    }
    const n = Number(s);
    if (Number.isFinite(n) && n > 0) return Math.round(n);
    throw new HoSoError('Ngày hết hạn không hợp lệ (dùng dạng YYYY-MM-DD)');
}

function chuan(input, { cu = null } = {}) {
    const loai = input.loai ?? cu?.loai;
    if (loai !== 'toi' && loai !== 'nguoi') throw new HoSoError('Loại hồ sơ phải là "toi" (về bạn) hoặc "nguoi" (người quen)');
    const ten = String(input.ten ?? cu?.ten ?? '').trim().slice(0, MAX_TEN);
    const vaiTro = String(input.vaiTro ?? cu?.vaiTro ?? '').trim().slice(0, MAX_VAI_TRO);
    const noiDung = String(input.noiDung ?? cu?.noiDung ?? '').trim().slice(0, MAX_NOI_DUNG);
    const biDanhGoc = input.biDanh ?? cu?.biDanh ?? [];
    const biDanh = (Array.isArray(biDanhGoc) ? biDanhGoc : String(biDanhGoc).split(/[,;]/))
        .map(x => String(x).trim().slice(0, MAX_TEN)).filter(Boolean).slice(0, 8);
    if (loai === 'nguoi' && !ten) throw new HoSoError('Thiếu tên người');
    if (loai === 'nguoi' && !vaiTro && !noiDung) throw new HoSoError('Ghi vai trò hoặc ghi chú về người này');
    if (loai === 'toi' && !noiDung) throw new HoSoError('Thiếu nội dung');
    if ([ten, vaiTro, noiDung, ...biDanh].some(laNhayCam)) {
        throw new HoSoError('Không lưu thông tin nhạy cảm (mật khẩu, mã OTP, số tài khoản / thẻ, CCCD, dãy số dài) vào hồ sơ');
    }
    return { loai, ten, vaiTro, noiDung, biDanh };
}

const phat = () => bus.emit('ho-so', { luc: Date.now() });

/** Mục còn hạn (mục quá hạn chưa kịp dọn cũng không hiện, không gửi AI) */
export function listHoSo({ loai } = {}) {
    const now = Date.now();
    const rows = loai
        ? moKho().prepare('SELECT * FROM ho_so WHERE loai = ? AND (het_han IS NULL OR het_han > ?) ORDER BY loai, cap_nhat_luc DESC').all(loai, now)
        : moKho().prepare("SELECT * FROM ho_so WHERE het_han IS NULL OR het_han > ? ORDER BY CASE loai WHEN 'toi' THEN 0 ELSE 1 END, cap_nhat_luc DESC").all(now);
    return rows.map(doi);
}

function layDong(ma) {
    const r = moKho().prepare('SELECT * FROM ho_so WHERE id = ?').get(Number(ma));
    if (!r) throw new HoSoError('Không có mục hồ sơ này', 404);
    return r;
}

export function layHoSo(ma) {
    return doi(layDong(ma));
}

/** Mục hồ sơ do một câu hỏi nhanh tạo (khoá 'quiz:<mã câu>'), không có thì null */
export function hoSoCuaCauHoi(maCauHoi, loai = 'toi') {
    const r = moKho().prepare('SELECT * FROM ho_so WHERE loai = ? AND khoa = ? AND (het_han IS NULL OR het_han > ?)')
        .get(loai, `quiz:${maCauHoi}`, Date.now());
    return r ? doi(r) : null;
}

/** Người quen có tên / bí danh khớp `ten` (bỏ dấu, chứa nhau) */
export function timNguoi(ten) {
    const k = chuanTenChat(ten);
    if (!k) return [];
    return listHoSo({ loai: 'nguoi' }).filter(p => [p.ten, ...p.biDanh].some(x => {
        const kx = chuanTenChat(x);
        return kx && (kx === k || kx.includes(k) || k.includes(kx));
    }));
}

/**
 * Thêm một mục; người quen trùng tên thì gộp vào mục cũ (thêm vai trò / ghi chú / bí danh mới).
 * @returns {{ muc: object, gop: boolean }}
 */
export function themHoSo(input, nguon = 'tay') {
    const v = chuan(input);
    const hetHan = docHetHan(input?.hetHan);
    const d = moKho();
    const now = Date.now();
    if (v.loai === 'nguoi') {
        const cu = d.prepare("SELECT * FROM ho_so WHERE loai = 'nguoi' AND khoa = ? AND (het_han IS NULL OR het_han > ?)").get(chuanTenChat(v.ten), now);
        if (cu) {
            const c = doi(cu);
            const noiDung = [c.noiDung, v.noiDung].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join('; ').slice(0, MAX_NOI_DUNG);
            return { muc: suaHoSo(c.ma, { vaiTro: v.vaiTro || c.vaiTro, noiDung, biDanh: [...new Set([...c.biDanh, ...v.biDanh])] }), gop: true };
        }
    }
    if (d.prepare('SELECT COUNT(*) AS n FROM ho_so').get().n >= MAX_HO_SO) throw new HoSoError(`Hồ sơ đã đủ ${MAX_HO_SO} mục — xoá bớt mục cũ`);
    const r = d.prepare('INSERT INTO ho_so (loai, ten, khoa, bi_danh, vai_tro, noi_dung, nguon, het_han, tao_luc, cap_nhat_luc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(v.loai, v.ten, chuanTenChat(v.ten), JSON.stringify(v.biDanh), v.vaiTro, v.noiDung, String(nguon).slice(0, 20), hetHan, now, now);
    phat();
    return { muc: layHoSo(Number(r.lastInsertRowid)), gop: false };
}

/**
 * Sửa một mục (chữ và / hoặc hạn dùng `hetHan`: null = không hết hạn, 'YYYY-MM-DD', ms).
 * Mục do câu hỏi nhanh tạo: giữ nguyên khoá 'quiz:…' (lần trả lời sau cập nhật đúng mục) và đánh dấu "đã sửa tay".
 */
export function suaHoSo(ma, patch = {}) {
    const dong = layDong(ma);
    const cu = doi(dong);
    const v = chuan({ ...patch, loai: cu.loai }, { cu });
    const hetHan = patch && 'hetHan' in patch ? docHetHan(patch.hetHan) : cu.hetHan;
    const khoa = cu.cauHoi ? dong.khoa : chuanTenChat(v.ten);
    const daSuaTay = cu.cauHoi || dong.da_sua_tay ? 1 : 0;
    moKho().prepare('UPDATE ho_so SET ten = ?, khoa = ?, bi_danh = ?, vai_tro = ?, noi_dung = ?, het_han = ?, da_sua_tay = ?, cap_nhat_luc = ? WHERE id = ?')
        .run(v.ten, khoa, JSON.stringify(v.biDanh), v.vaiTro, v.noiDung, hetHan, daSuaTay, Date.now(), cu.ma);
    phat();
    return layHoSo(cu.ma);
}

export function xoaHoSo(ma) {
    layHoSo(ma);
    moKho().prepare('DELETE FROM ho_so WHERE id = ?').run(Number(ma));
    phat();
}

/**
 * Đặt / cập nhật mục hồ sơ hệ thống gắn khoá ổn định (ví dụ trả lời trắc nghiệm "toi:lop", "toi:to").
 * Nếu `noiDung` rỗng → xoá mục mang khoá này. Tự kiểm tra thông tin nhạy cảm bằng `laNhayCam`.
 */
export function datHoSoHeThong(khoaHeThong, { loai = 'toi', ten = '', noiDung = '', vaiTro = '', hetHan = null } = {}) {
    const khoa = String(khoaHeThong || '').trim().slice(0, MAX_TEN);
    if (!khoa) throw new HoSoError('Thiếu khoá hồ sơ hệ thống');
    const nd = String(noiDung ?? '').trim().slice(0, MAX_NOI_DUNG);
    const han = docHetHan(hetHan);
    const d = moKho();
    const cu = d.prepare('SELECT * FROM ho_so WHERE loai = ? AND khoa = ?').get(loai, khoa);
    if (!nd) {
        if (cu) {
            d.prepare('DELETE FROM ho_so WHERE id = ?').run(cu.id);
            phat();
        }
        return null;
    }
    const v = chuan({ loai, ten, vaiTro, noiDung: nd, biDanh: [] });
    const now = Date.now();
    if (cu) {
        // Trả lời lại câu hỏi = Chủ nhân vừa nói rõ → ghi đè cả bản đã sửa tay, đặt lại hạn dùng
        d.prepare('UPDATE ho_so SET ten = ?, vai_tro = ?, noi_dung = ?, nguon = ?, het_han = ?, da_sua_tay = 0, cap_nhat_luc = ? WHERE id = ?')
            .run(v.ten, v.vaiTro, v.noiDung, 'trac_nghiem', han, now, cu.id);
        phat();
        return layHoSo(cu.id);
    }
    if (d.prepare('SELECT COUNT(*) AS n FROM ho_so').get().n >= MAX_HO_SO) throw new HoSoError(`Hồ sơ đã đủ ${MAX_HO_SO} mục — xoá bớt mục cũ`);
    const r = d.prepare('INSERT INTO ho_so (loai, ten, khoa, bi_danh, vai_tro, noi_dung, nguon, het_han, tao_luc, cap_nhat_luc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(v.loai, v.ten, khoa, '[]', v.vaiTro, v.noiDung, 'trac_nghiem', han, now, now);
    phat();
    return layHoSo(Number(r.lastInsertRowid));
}

/** Xoá các lời nhắc đã quá hạn; trả về [{ ma, khoa }] để nơi tạo ra chúng (câu hỏi nhanh) xử lý tiếp */
export function xoaHoSoHetHan(now = Date.now()) {
    const d = moKho();
    const rows = d.prepare('SELECT id, khoa FROM ho_so WHERE het_han IS NOT NULL AND het_han <= ?').all(now);
    if (!rows.length) return [];
    d.prepare('DELETE FROM ho_so WHERE het_han IS NOT NULL AND het_han <= ?').run(now);
    phat();
    return rows.map(r => ({ ma: r.id, khoa: r.khoa }));
}

/** Mục dài hạn đứng trước, lời nhắc ngắn hạn (sự kiện sắp tới…) xếp sau theo hạn — để phần dài hạn không bị cắt mất */
const DAI_HAN_MS = 45 * 86400000;

/** Phần "VỀ BẠN" + "NGƯỜI QUEN" cho lời dặn của trợ lý / bản tin (ngắn gọn) */
export function hoSoChoAI({ maxVeToi = 800, maxNguoi = 40 } = {}) {
    let ds;
    try { ds = listHoSo(); } catch { return ''; }
    const now = Date.now();
    const daiHan = (x) => x.hetHan === null || x.hetHan - now > DAI_HAN_MS;
    const toi = ds.filter(x => x.loai === 'toi')
        .map((x, i) => ({ x, i }))
        .sort((a, b) => (daiHan(b.x) - daiHan(a.x)) || (daiHan(a.x) ? a.i - b.i : a.x.hetHan - b.x.hetHan))
        .map(o => o.x);
    const nguoi = ds.filter(x => x.loai === 'nguoi').slice(0, maxNguoi);
    const phan = [];
    if (toi.length) {
        let s = toi.map(x => `- ${x.ten ? `${x.ten}: ` : ''}${x.noiDung}`).join('\n');
        if (s.length > maxVeToi) s = `${s.slice(0, maxVeToi)}…`;
        phan.push(`VỀ CHỦ NHÂN (hồ sơ Chủ nhân đã duyệt):\n${s}`);
    }
    if (nguoi.length) {
        phan.push(`NGƯỜI QUEN (tên — vai trò; ghi chú):\n${nguoi.map(p => `- ${p.ten}${p.biDanh.length ? ` (còn gọi: ${p.biDanh.join(', ')})` : ''} — ${p.vaiTro || '?'}${p.noiDung ? `; ${p.noiDung.slice(0, 120)}` : ''}`).join('\n')}`);
    }
    return phan.join('\n\n');
}
