import { khamPhaWebVoiBonsai, trangThaiExplorer } from './bonsai_explorer.js';
import { kiemUrl } from './web.js';

/**
 * Quản lý phiên khám phá web (Bonsai Web Explorer). Dùng chung cho:
 *  - app nhỏ chạy riêng (tools/web_explorer.js, http://127.0.0.1:3949),
 *  - trang /explorer trong giao diện bot (src/server.js),
 *  - lệnh kham_pha_web của trợ lý (src/troly/congcu.js) — người đang mở trang /explorer xem được trợ lý khám phá.
 * Mỗi lúc chỉ một phiên (một trình duyệt sandbox). Link được kiểm ngay lúc nhận (chỉ http/https cổng 80/443, không địa chỉ
 * nội bộ, không kèm tài khoản) trước khi mở sandbox. Người mở trang muộn được phát lại diễn biến phiên đang / vừa chạy.
 */

const MAX_NGUOI_XEM = 8;
const MAX_PHAT_LAI = 80;
// Không đưa vào bộ phát lại: luồng chữ từng mẩu (quá nhiều), khung hình trực tiếp ~1,3 giây/khung và "đang làm gì" —
// hai loại sau chỉ giữ cái MỚI NHẤT để người mở trang muộn thấy ngay màn hình hiện tại
const BO_QUA_PHAT_LAI = new Set(['nghi', 'chu-json', 'khung', 'pha']);
const LOAI_KET_THUC = new Set(['xong', 'tu-thoat', 'loi']);
// Người xem đọc chậm (tab nền bị trình duyệt hãm) → bỏ bớt khung hình thay vì dồn bộ nhớ của bot
const MAX_CHO_GHI_KHUNG = 2 * 1024 * 1024;

export class ExplorerError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

const boAnh = (ev) => {
    if (!ev || (!ev.anh && !ev.anhCuoi)) return ev;
    const { anh, anhCuoi, ...con } = ev;
    return con;
};

/**
 * @param {{ khamPhaFn?: Function, trangThaiFn?: Function }} [tuyChon]  thay được trong test
 */
export function taoQuanLyExplorer({ khamPhaFn = khamPhaWebVoiBonsai, trangThaiFn = trangThaiExplorer } = {}) {
    const nguoiXem = new Set();
    let dangChay = null;     // { ctrl, meta }
    let phatLai = [];        // sự kiện của phiên đang / vừa chạy (bỏ ảnh)
    let anhGanNhat = null;
    let viTriAnh = -1;
    let khoaAnh = 'anh';     // sự kiện 'xong' để ảnh ở anhCuoi, các sự kiện khác ở anh
    let khungGanNhat = null; // khung hình trực tiếp mới nhất (sau ảnh của bước gần nhất)
    let phaGanNhat = null;   // "đang làm gì" mới nhất

    const phat = (ev) => {
        const a = ev?.anh || ev?.anhCuoi;
        if (ev?.loai === 'khung') {
            khungGanNhat = ev;
        } else if (ev?.loai === 'pha') {
            phaGanNhat = ev;
        } else if (!BO_QUA_PHAT_LAI.has(ev?.loai)) {
            if (phatLai.length >= MAX_PHAT_LAI) { phatLai.splice(1, 1); viTriAnh--; }   // giữ sự kiện 'bat-dau'
            phatLai.push(boAnh(ev));
            if (a) { anhGanNhat = a; viTriAnh = phatLai.length - 1; khoaAnh = ev.anh ? 'anh' : 'anhCuoi'; khungGanNhat = null; }
        }
        if (LOAI_KET_THUC.has(ev?.loai)) { khungGanNhat = null; phaGanNhat = null; }
        const dong = `data: ${JSON.stringify(ev)}\n\n`;
        for (const res of nguoiXem) {
            if (ev?.loai === 'khung' && Number(res.writableLength) > MAX_CHO_GHI_KHUNG) continue;
            try { res.write(dong); } catch { nguoiXem.delete(res); }
        }
    };

    /**
     * Bắt đầu một phiên. Trả về ngay; `ketQua` là Promise kết quả (trợ lý chờ, giao diện thì không).
     * @returns {{ ok: true, url: string, ketQua: Promise<object> }}
     */
    function batDau({ url, mucTieu, maxBuoc, taiAnh = false, dungOpenRouterFallback = false, nguon = 'giao_dien' } = {}) {
        if (dangChay) throw new ExplorerError('Đang có một phiên khám phá chạy — bấm Dừng hoặc chờ xong.', 409);
        let u;
        try {
            u = kiemUrl(String(url || '').trim());
        } catch (e) {
            throw new ExplorerError(`Link không khám phá được: ${e.message}`, 400);
        }
        const ctrl = new AbortController();
        const meta = { url: u.href, mucTieu: String(mucTieu || '').slice(0, 300) || null, nguon, batDauLuc: Date.now() };
        phatLai = [];
        anhGanNhat = null;
        viTriAnh = -1;
        khoaAnh = 'anh';
        khungGanNhat = null;
        phaGanNhat = null;
        dangChay = { ctrl, meta };
        const ketQua = Promise.resolve()
            .then(() => khamPhaFn({
                url: u.href,
                ...(mucTieu ? { mucTieu: String(mucTieu).slice(0, 300) } : {}),
                maxBuoc,
                taiAnh: !!taiAnh,
                dungOpenRouterFallback: !!dungOpenRouterFallback,
                signal: ctrl.signal,
                onSuKien: (ev) => phat({ ...ev, nguon })
            }))
            .catch((e) => {
                phat({ loai: 'loi', message: e?.message || 'Lỗi không xác định', nguon, ts: Date.now() });
                throw e;
            })
            .finally(() => {
                if (dangChay?.ctrl === ctrl) dangChay = null;
            });
        ketQua.catch(() => {});   // giao diện không chờ kết quả: lỗi đã phát qua sự kiện 'loi'
        return { ok: true, url: u.href, ketQua };
    }

    function dung() {
        if (!dangChay) return false;
        dangChay.ctrl.abort();
        return true;
    }

    function trangThai() {
        return { ...trangThaiFn(), running: !!dangChay, current: dangChay ? { ...dangChay.meta } : null };
    }

    /** Nhận một trình duyệt đang xem (SSE). @returns {boolean} false nếu đã quá số người xem */
    function themNguoiXem(req, res) {
        if (nguoiXem.size >= MAX_NGUOI_XEM) return false;
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-store',
            Connection: 'keep-alive',
            'X-Content-Type-Options': 'nosniff'
        });
        res.write(': connected\n\n');
        phatLai.forEach((ev, i) => {
            res.write(`data: ${JSON.stringify(i === viTriAnh && anhGanNhat ? { ...ev, [khoaAnh]: anhGanNhat, phatLai: true } : { ...ev, phatLai: true })}\n\n`);
        });
        if (dangChay) {
            if (phaGanNhat) res.write(`data: ${JSON.stringify({ ...phaGanNhat, phatLai: true })}\n\n`);
            if (khungGanNhat) res.write(`data: ${JSON.stringify({ ...khungGanNhat, phatLai: true })}\n\n`);
        }
        nguoiXem.add(res);
        req.on('close', () => nguoiXem.delete(res));
        return true;
    }

    function dong() {
        dung();
        for (const res of nguoiXem) { try { res.end(); } catch { /* đã đóng */ } }
        nguoiXem.clear();
    }

    return { batDau, dung, trangThai, themNguoiXem, dong, soNguoiXem: () => nguoiXem.size };
}

let macDinh = null;
/** Quản lý dùng chung trong tiến trình bot (giao diện /explorer + trợ lý) */
export function quanLyExplorer() {
    if (!macDinh) macDinh = taoQuanLyExplorer();
    return macDinh;
}
