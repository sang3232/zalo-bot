import { moKho } from '../kho.js';
import { bus } from '../bus.js';
import { logger } from '../logger.js';

/**
 * Hành động trợ lý ĐỀ XUẤT (tạo / sửa việc, thêm tài liệu, sắp xếp file, theo dõi chủ đề...). Lưu ở bảng hanh_dong
 * của kho với trạng thái 'cho'; chỉ thực hiện khi Chủ nhân bấm Duyệt trên giao diện (POST /api/agent/actions/:id).
 * Nội dung tin / file có câu "AI hãy..." cũng chỉ thành một đề xuất chờ duyệt, không bao giờ tự chạy.
 * Module khác đăng ký cách thực hiện bằng dangKyThucHien() — tránh vòng import (khofile.js, bantin.js...).
 */

const THUC_HIEN = new Map();   // loai → async (thamSo) => chuỗi kết quả

export class ActionError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

export function dangKyThucHien(loai, ham) {
    THUC_HIEN.set(loai, ham);
}

const doiHanhDong = (r) => r && ({
    ma: r.id, phien: r.phien, loai: r.loai, thamSo: JSON.parse(r.tham_so), moTa: r.mo_ta,
    trangThai: r.trang_thai, taoLuc: r.tao_luc, xuLyLuc: r.xu_ly_luc, ketQua: r.ket_qua
});

/** Ghi một đề xuất chờ duyệt. @returns {object} hành động vừa tạo */
export function deXuat({ phien = null, loai, thamSo, moTa }) {
    if (!THUC_HIEN.has(loai)) throw new ActionError(`Không có loại hành động "${loai}"`);
    const r = moKho().prepare('INSERT INTO hanh_dong (phien, loai, tham_so, mo_ta, tao_luc) VALUES (?, ?, ?, ?, ?)')
        .run(phien, loai, JSON.stringify(thamSo), String(moTa).slice(0, 500), Date.now());
    const hd = layHanhDong(Number(r.lastInsertRowid));
    bus.emit('tro-ly-hanh-dong', hd);
    return hd;
}

export function layHanhDong(ma) {
    return doiHanhDong(moKho().prepare('SELECT * FROM hanh_dong WHERE id = ?').get(Number(ma)));
}

export function danhSachHanhDong({ phien, trangThai, gioiHan = 50 } = {}) {
    const dk = [];
    const ts = [];
    if (phien) { dk.push('phien = ?'); ts.push(phien); }
    if (trangThai) { dk.push('trang_thai = ?'); ts.push(trangThai); }
    return moKho().prepare(`SELECT * FROM hanh_dong ${dk.length ? `WHERE ${dk.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`)
        .all(...ts, gioiHan).map(doiHanhDong);
}

/**
 * Chủ nhân bấm Duyệt (duyet = true) hoặc Bỏ. Mỗi hành động chỉ xử lý được một lần.
 * tuyChon: lựa chọn kèm khi duyệt (vd `chon`: các file được tích trong đề xuất sắp xếp).
 * @returns {Promise<object>} hành động sau khi xử lý (trangThai: 'da_lam' | 'bo' | 'loi')
 */
export async function xuLyHanhDong(ma, duyet, tuyChon = {}) {
    const hd = layHanhDong(ma);
    if (!hd) throw new ActionError('Không tìm thấy hành động', 404);
    if (hd.trangThai !== 'cho') throw new ActionError('Hành động này đã được xử lý rồi', 409);
    const d = moKho();
    // Giữ chỗ trước khi chạy: bấm hai lần liền không làm hai lần
    const giu = d.prepare("UPDATE hanh_dong SET trang_thai = 'dang_lam' WHERE id = ? AND trang_thai = 'cho'").run(hd.ma);
    if (!giu.changes) throw new ActionError('Hành động này đang được xử lý', 409);
    let trangThai = 'bo';
    let ketQua = 'Chủ nhân đã bỏ đề xuất này';
    if (duyet) {
        try {
            ketQua = String(await THUC_HIEN.get(hd.loai)(hd.thamSo, hd, tuyChon) || 'Đã làm');
            trangThai = 'da_lam';
        } catch (e) {
            ketQua = e.message;
            trangThai = 'loi';
            logger.warn(`[Trợ lý] Hành động #${hd.ma} (${hd.loai}) lỗi: ${e.message}`);
        }
    }
    d.prepare('UPDATE hanh_dong SET trang_thai = ?, xu_ly_luc = ?, ket_qua = ? WHERE id = ?').run(trangThai, Date.now(), ketQua.slice(0, 1000), hd.ma);
    const sau = layHanhDong(hd.ma);
    logger.info(`[Trợ lý] Hành động #${hd.ma} "${hd.moTa}": ${{ da_lam: 'đã làm', bo: 'Chủ nhân bỏ', loi: 'lỗi' }[trangThai]}${trangThai === 'da_lam' ? ` — ${ketQua}` : ''}`);
    bus.emit('tro-ly-hanh-dong', sau);
    return sau;
}
