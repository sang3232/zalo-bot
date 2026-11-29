import crypto from 'crypto';
import { moKho, timTin } from './kho.js';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { loadConfig } from './config.js';
import { createTask, listTasks } from './tasks.js';
import { listDocs, getDoc, tuKhoa } from './tailieu.js';
import { listHoSo } from './hoso.js';
import { layGhiNho } from './ghinho.js';
import { biCamDoc, chuanTenChat } from './camdoc.js';
import { chuanHoaVanBan } from './ngunghia.js';
import { removeVietnameseTones } from './filter.js';
import {
    monHocTrong, MON_TEN_CHUAN, MON_TU_CHON_KEYS,
    khoaTrung, moTaKhoangDue
} from './lich.js';
import {
    thongTinBanThan, laViecCuaToiTheoTo, suKienBiBoQua,
    extractLopCodesFromText, extractKhoisFromText, extractHeFromText,
    themCauHoiManhMoi, themCauHoiNghiDua, themMonVaoKhongHoc,
    dangKySauTraLoiBanThan
} from './tracnghiem.js';

/**
 * Hệ thống xử lý lịch làm 2 pha:
 *   Pha 1 — Nhận biết & lưu MANH MỐI (`manh_moi` trong kho.sqlite):
 *           giữ các tin/file có dấu hiệu lịch hoặc sự kiện còn mơ hồ / chưa khớp cơ cấu học tập,
 *           cộng dồn bằng chứng qua nhiều nguồn tin nhắn/file.
 *   Pha 2 — KIỂM CHỨNG & TẠO CÔNG VIỆC:
 *           chạy các tool tra cứu chuyên dụng (cơ cấu học tập Chủ nhân, TKB/tài liệu đã lưu,
 *           tin nhắn liên quan trong kho) hoặc tạo câu hỏi Trắc nghiệm xác nhận; chỉ khi ĐỦ CƠ SỞ
 *           và đúng đối tượng mới tạo công việc chính thức vào tasks.json.
 */

const cat = (s, n = 200) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const parseArr = (raw) => { try { const v = JSON.parse(raw || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const parseObj = (raw) => { try { const v = JSON.parse(raw || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch { return {}; } };

function taoIdManhMoi(khoa, monKey = '') {
    return crypto.createHash('md5').update(`mm:::${khoa}:::${monKey}`).digest('hex').slice(0, 14);
}

/**
 * Tool tra cứu #1: Kiểm tra toàn bộ cơ cấu học tập / đơn vị đã biết của Chủ nhân
 * (từ Trắc nghiệm `toi:*`, Hồ sơ `ho_so`, và gợi ý đọc từ TKB/chat).
 */
export function traCoCauHocTap() {
    const info = thongTinBanThan();
    let hoSoToi = [];
    try { hoSoToi = listHoSo({ loai: 'toi' }); } catch { /* kho chưa mở */ }

    let goiYMon = [];
    try {
        const qMon = moKho().prepare("SELECT ngu_canh_json FROM cau_hoi WHERE id = 'toi:mon_hoc'").get();
        const nc = parseObj(qMon?.ngu_canh_json);
        if (Array.isArray(nc.monGoiY)) goiYMon = nc.monGoiY;
    } catch { /* bỏ qua */ }

    const thieuThongTin = [];
    if (!info.lop && !info.truongHe) thieuThongTin.push('Chưa xác nhận Lớp / Khối (toi:lop)');
    if (!info.truongHe) thieuThongTin.push('Chưa xác nhận Trường & Chương trình / Hệ (toi:truong_he)');
    if (!info.monHoc.size && !info.monKhongHoc.size) thieuThongTin.push('Chưa xác nhận Môn học / Môn KHÔNG học (toi:mon_hoc)');

    return {
        daXacNhan: {
            truongHe: info.truongHe,
            khoi: info.khoi,
            lop: info.lop,
            lopCodes: [...info.lopCodes],
            excludedLops: [...info.excludedLops],
            to: info.to,
            nhom: info.nhom,
            he: info.he,
            monHoc: [...info.monHoc],
            monHocTen: info.monHocTen,
            monKhongHoc: [...info.monKhongHoc],
            monKhongHocTen: info.monKhongHocTen
        },
        goiYMonTuKho: goiYMon,
        hoSoToi: hoSoToi.map(p => ({ ten: p.ten, noiDung: p.noiDung })),
        thieuThongTin,
        coBanDuCoCau: Boolean((info.khoi || info.lopCodes.size) && (info.monHoc.size || info.monKhongHoc.size))
    };
}

/**
 * Tool tra cứu #2: Đối chiếu TKB / tài liệu đã lưu (`tailieu.js`) và Kho file (`khofile`)
 * cho môn học / khối / lớp cụ thể (vd phát hiện nhầm "Đại" = Đại số với "Địa lý", hoặc kiểm tra TKB có môn đó không).
 */
export function traTKBVaTaiLieu({ monKeys = [], khoi = '', lopCodes = [], tieuDe = '' } = {}) {
    const cfg = loadConfig();
    const monCanCheck = monKeys.length ? monKeys : [...monHocTrong(tieuDe)];
    const tkbDocs = [];
    const tkbMonsFound = new Set();
    let tkbTextAll = '';

    try {
        for (const meta of listDocs()) {
            const doc = getDoc(meta.id);
            const full = `${doc.ten}\n${doc.noiDung || ''}`;
            const laTkb = /\btkb\b|th[oờ]i\s*kh[oó]a\s*bi[eể]u|l[iị]ch\s*h[oọ]c|m[oô]n\s*h[oọ]c/iu.test(full);
            if (laTkb) {
                tkbDocs.push({ id: doc.id, ten: doc.ten, doan: cat(doc.noiDung, 300) });
                tkbTextAll += `\n${full}`;
                for (const m of monHocTrong(full)) tkbMonsFound.add(m);
            }
        }
    } catch { /* bỏ qua */ }

    const normTkb = chuanHoaVanBan(tkbTextAll);
    const normTitle = chuanHoaVanBan(tieuDe);
    const tkbCoDaiSo = /\b(?:dai|dai\s*so|toan|hinh\s*hoc)\b/.test(normTkb);
    const tkbCoDiaLy = /\b(?:dia\s*ly|dia)\b/.test(normTkb);
    const nghiNgoDaiSoVoiDia = monCanCheck.includes('dia')
        && (/\(?\s*ghi\s*['"“]?dai/i.test(normTitle) || (tkbDocs.length > 0 && tkbCoDaiSo && !tkbCoDiaLy));

    const tkbCoMon = monCanCheck.filter(m => tkbMonsFound.has(m));
    const tkbThieuMon = tkbDocs.length ? monCanCheck.filter(m => !tkbMonsFound.has(m)) : [];

    const fileLienQuan = [];
    try {
        const terms = [...monCanCheck.map(k => MON_TEN_CHUAN[k] || k), ...(khoi ? [`Khối ${khoi}`] : []), ...lopCodes].filter(Boolean);
        if (terms.length) {
            const rows = moKho().prepare(`SELECT id, ten, doan_chat, chu_de, chu FROM file
                WHERE trang_thai != 'rac' ORDER BY nhan_luc DESC LIMIT 40`).all();
            for (const r of rows) {
                if (r.doan_chat && biCamDoc(r.doan_chat, cfg)) continue;
                const hay = removeVietnameseTones(`${r.ten} ${r.chu_de || ''} ${String(r.chu || '').slice(0, 1200)}`).toLowerCase();
                const monKh = monHocTrong(`${r.ten} ${r.chu_de || ''}`);
                if (monCanCheck.some(m => monKh.has(m)) || (khoi && hay.includes(`khoi ${khoi}`))) {
                    fileLienQuan.push({ ma: r.id, ten: r.ten, doanChat: r.doan_chat || '' });
                    if (fileLienQuan.length >= 6) break;
                }
            }
        }
    } catch { /* bỏ qua */ }

    return {
        coTKB: tkbDocs.length > 0,
        tkbDocs,
        tkbCoMon,
        tkbThieuMon,
        nghiNgoDaiSoVoiDia,
        fileLienQuan
    };
}

/**
 * Tool tra cứu #3: Tìm tin nhắn liên quan trong kho để xem có nguồn thứ 2 xác nhận hoặc bác bỏ manh mối không.
 */
export function traTinLienQuan({ tieuDe = '', monKeys = [], doanChat = '' } = {}) {
    const cfg = loadConfig();
    const out = { tinKhongDau: [], soNguoiGuiKhacNhau: 0, coChotRoi: false, coPhuNhan: false };
    try {
        const kw = [...tuKhoa(tieuDe)].filter(w => w.length >= 2);
        const query = [
            ...monKeys.map(k => MON_TEN_CHUAN[k] || k),
            ...kw.slice(0, 4)
        ].filter(Boolean).join(' ');
        if (!query) return out;

        const now = Date.now();
        const found = timTin({
            tuKhoa: query,
            hoac: true,
            tu: now - 30 * 86400000,
            gioiHan: 12,
            boQuaChat: cfg.camDoc || []
        });
        const senders = new Set();
        const chotRe = /\b(?:chot|chinh\s*thuc|thong\s*bao|ca\s*lop|lich\s*thi|bat\s*buoc)\b/;
        const phuNhanRe = /\b(?:huy|khong\s*thi|khong\s*hoc|nham|dua\s*thoi|khoi\s*khac)\b/;
        for (const r of found.tin || []) {
            if (biCamDoc(r.doanChat, cfg)) continue;
            const norm = chuanHoaVanBan(r.noiDung || '');
            let matchedKw = 0;
            for (const w of kw) if (norm.includes(w)) matchedKw++;
            const sameMon = monKeys.length > 0 && monKeys.some(m => monHocTrong(r.noiDung).has(m));
            const sameChat = doanChat && chuanTenChat(r.doanChat) === chuanTenChat(doanChat);
            if (matchedKw >= 2 || (sameMon && sameChat)) {
                senders.add(chuanTenChat(r.nguoiGui || r.doanChat || String(r.ma)));
                if (chotRe.test(norm)) out.coChotRoi = true;
                if (phuNhanRe.test(norm)) out.coPhuNhan = true;
                out.tinKhongDau.push({ ma: r.ma, doanChat: r.doanChat, nguoiGui: r.nguoiGui, noiDung: cat(r.noiDung, 160), luc: r.luc });
                if (out.tinKhongDau.length >= 5) break;
            }
        }
        out.soNguoiGuiKhacNhau = senders.size;
    } catch { /* kho chưa mở */ }
    return out;
}

/**
 * Tool tra cứu tổng hợp chuyên dụng (dùng chung cho pha kiểm chứng manh mối và Trợ lý AI).
 */
export function traCuuChuyenDung({ tieuDe = '', noiDung = '', mon = '', khoi = '', lop = '', doanChat = '' } = {}) {
    const coCau = traCoCauHocTap();
    const monKeys = [...new Set([...monHocTrong(`${mon ? `mon ${mon} ` : ''}${tieuDe} ${noiDung}`)])];
    const tkb = traTKBVaTaiLieu({
        monKeys,
        khoi: khoi || coCau.daXacNhan.khoi,
        lopCodes: lop ? extractLopCodesFromText(lop) : coCau.daXacNhan.lopCodes,
        tieuDe: `${tieuDe} ${noiDung}`
    });
    const tin = traTinLienQuan({ tieuDe: `${tieuDe} ${noiDung}`, monKeys, doanChat });

    const textCheck = [tieuDe, noiDung, mon ? `mon ${mon}` : '', khoi ? `khoi ${khoi}` : '', lop].filter(Boolean).join(' ');
    const khopPhamVi = textCheck ? laViecCuaToiTheoTo(textCheck) : true;
    const lyDoLoai = !khopPhamVi ? phanTichLyDoLoai(textCheck) : '';

    const dong = [];
    const xn = coCau.daXacNhan;
    dong.push(`• Cơ cấu Chủ nhân: ${xn.truongHe || (xn.khoi ? `Khối ${xn.khoi}` : 'chưa rõ trường/khối')} | Lớp: ${xn.lop || 'chưa rõ'} | Môn học: ${xn.monHocTen.join(', ') || 'chưa chốt'} | Không học: ${xn.monKhongHocTen.join(', ') || 'chưa ghi'}`);
    if (coCau.thieuThongTin.length) dong.push(`• Thiếu cơ sở hồ sơ: ${coCau.thieuThongTin.join('; ')}`);
    if (!khopPhamVi && lyDoLoai) dong.push(`• Đối chiếu phạm vi: KHÔNG PHÙ HỢP (${lyDoLoai})`);
    else if (monKeys.length) dong.push(`• Môn nhận diện: ${monKeys.map(k => MON_TEN_CHUAN[k] || k).join(', ')}`);
    if (tkb.coTKB) {
        dong.push(`• Tra TKB (${tkb.tkbDocs.map(d => d.ten).join(', ')}): ${tkb.nghiNgoDaiSoVoiDia ? '⚠️ Nghi nhầm "Đại" (Đại số) với Địa lý!' : tkb.tkbCoMon.length ? `Có môn ${tkb.tkbCoMon.map(k => MON_TEN_CHUAN[k] || k).join(', ')}` : tkb.tkbThieuMon.length ? `Không thấy ${tkb.tkbThieuMon.map(k => MON_TEN_CHUAN[k] || k).join(', ')} trong TKB đã lưu` : 'Đã có TKB'}`);
    }
    if (tkb.fileLienQuan.length) dong.push(`• Tài liệu/File kho liên quan: ${tkb.fileLienQuan.slice(0, 3).map(f => `[F:${f.ma}] ${f.ten}`).join('; ')}`);
    if (tin.tinKhongDau.length) dong.push(`• Tin nhắn kho liên quan (${tin.tinKhongDau.length} tin từ ${tin.soNguoiGuiKhacNhau} nguồn${tin.coChotRoi ? ', có từ chốt' : ''}): ${tin.tinKhongDau.slice(0, 2).map(t => `[T:${t.ma}] ${t.nguoiGui}: "${cat(t.noiDung, 80)}"`).join(' | ')}`);

    return {
        coCau,
        tkb,
        tin,
        monKeys,
        khopPhamVi,
        lyDoLoai,
        banBaoCao: dong.join('\n')
    };
}

/** Giải thích ngắn gọn vì sao một manh mối bị loại bởi bộ lọc cơ cấu Chủ nhân. */
export function phanTichLyDoLoai(text) {
    const clean = cat(text, 800);
    const info = thongTinBanThan();
    const s = chuanHoaVanBan(clean);
    if (info.to) {
        const myTo = new Set([...chuanHoaVanBan(info.to).matchAll(/\b(?:to\s*)?(\d{1,2})\b/g)].map(m => m[1]));
        const msgTo = [...new Set([...s.matchAll(/\bto\s+(\d{1,2})\b/g)].map(m => m[1]))];
        if (myTo.size && msgTo.length && !msgTo.some(x => myTo.has(x))) {
            return `dành cho tổ/nhóm/lớp khác (Tổ ${msgTo.join(', ')}, bạn thuộc ${info.to})`;
        }
    }
    const msgLops = [...new Set(extractLopCodesFromText(clean))];
    if (msgLops.length) {
        if (info.excludedLops.size && msgLops.every(l => info.excludedLops.has(l))) {
            return `dành cho tổ/nhóm/lớp khác (lớp đã loại trừ: ${msgLops.join(', ').toUpperCase()})`;
        }
        if (info.lopCodes.size && !msgLops.some(l => info.lopCodes.has(l))) {
            return `dành cho tổ/nhóm/lớp khác (${msgLops.join(', ').toUpperCase()}, bạn ở ${info.lop})`;
        }
    }
    if (info.khoi) {
        const msgKhois = [...new Set(extractKhoisFromText(clean))];
        if (msgKhois.length && !msgKhois.includes(info.khoi)) {
            return `thuộc Khối ${msgKhois.join(', ')} (bạn học Khối ${info.khoi})`;
        }
    }
    if (info.he) {
        const h = extractHeFromText(clean);
        if (info.he === 'pho_thong' && h.tichHop && !h.phoThong) return 'chỉ dành cho Hệ Tích hợp (bạn học Hệ Phổ thông)';
        if (info.he === 'tich_hop' && h.phoThong && !h.tichHop) return 'chỉ dành cho Hệ Phổ thông (bạn học Hệ Tích hợp)';
    }
    const msgMons = [...monHocTrong(clean)];
    if (msgMons.length && info.monKhongHoc.size && msgMons.every(m => info.monKhongHoc.has(m))) {
        return `môn ${msgMons.map(k => MON_TEN_CHUAN[k] || k).join(', ')} nằm trong danh sách KHÔNG học của bạn`;
    }
    if (msgMons.length && info.monHoc.size >= 5 && msgMons.every(m => MON_TU_CHON_KEYS.has(m) && !info.monHoc.has(m))) {
        return `môn ${msgMons.map(k => MON_TEN_CHUAN[k] || k).join(', ')} không có trong các môn học của bạn`;
    }
    return 'dành cho tổ/nhóm/lớp/khối khác';
}

function rowToManhMoi(r) {
    if (!r) return null;
    return {
        id: r.id,
        khoaTrung: r.khoa_trung,
        tieuDe: r.tieu_de,
        noiDungGoc: r.noi_dung_goc || '',
        ngay: r.ngay || '',
        ngayKetThuc: r.ngay_ket_thuc || '',
        gio: r.gio || '',
        gioKetThuc: r.gio_ket_thuc || '',
        diaDiem: r.dia_diem || '',
        monHoc: r.mon_hoc || '',
        monTen: MON_TEN_CHUAN[r.mon_hoc] || r.mon_hoc || '',
        khoi: r.khoi || '',
        lop: r.lop || '',
        he: r.he || '',
        doChac: Number(r.do_chac) || 0,
        doanChat: r.doan_chat || '',
        nguoiGui: r.nguoi_gui || '',
        fileTen: r.file_ten || '',
        loaiNguon: r.loai_nguon || '',
        bangChung: parseArr(r.bang_chung_json),
        traCuu: parseObj(r.tra_cuu_json),
        trangThai: r.trang_thai,
        lyDo: r.ly_do || '',
        cauHoiId: r.cau_hoi_id || '',
        viecId: r.viec_id || '',
        taoLuc: r.tao_luc,
        capNhatLuc: r.cap_nhat_luc
    };
}

function coNguCanhTruongNhieuKhoi(nguon = {}, raw = {}, ev = {}) {
    const fileAndNote = `${nguon.file || ''} ${raw.ghi_chu || ''} ${raw.trich_dan || ''} ${ev.ghi_chu || ''} ${ev.trich_dan || ''}`;
    const khois = extractKhoisFromText(fileAndNote);
    if (khois.length >= 2) return true;
    return /\b(?:chia\s+l[aà]m\s+\d+\s+kh[oố]i|các\s+kh[oố]i|to[aà]n\s+tr[uư][oờ]ng|m[oô]n\s+(?:t[uự]\s+)?ch[oọ]n|theo\s+nh[oó]m\s+l[oớ]p)\b/i
        .test(chuanHoaVanBan(fileAndNote));
}

/**
 * Pha 1 + Kiểm chứng Pha 2 cho từng sự kiện/manh mối trích ra từ hội thoại hoặc file.
 * Trả về quyết định:
 *   - 'tao_viec'     : Đủ cơ sở & đúng phạm vi → caller tạo việc rồi gọi `danhDauDaTaoViec`
 *   - 'cho_xac_nhan' : Cần Chủ nhân bấm 1 chạm ở Trắc nghiệm (nghi đùa hoặc chưa rõ môn/phạm vi)
 *   - 'cho_co_so'    : Manh mối còn yếu, đã lưu lại chờ thêm tin/file bổ sung để tự nâng lên tạo việc
 *   - 'loai_bo'      : Sai khối/lớp/hệ/môn không học, tin đùa, hoặc sự kiện đã chọn bỏ qua
 */
export function xuLyManhMoi({ ev, raw = {}, nguon = {}, cfg = {}, th = null, jokeFilter = 'balanced', minConf = 0.6 }) {
    const textAll = [ev.tieu_de, ev.ghi_chu, ev.trich_dan, raw?.tieu_de, raw?.ghi_chu].filter(Boolean).join(' ');
    const monKeys = [...monHocTrong(textAll)];
    const monKey = monKeys[0] || '';
    const monDisplay = MON_TEN_CHUAN[monKey] || '';
    const khois = extractKhoisFromText(textAll);
    const lops = extractLopCodesFromText(textAll);
    const he = extractHeFromText(textAll);
    const heTag = he.tichHop && !he.phoThong ? 'tich_hop' : he.phoThong && !he.tichHop ? 'pho_thong' : '';

    const due = ev.due || (ev.ngay ? `${ev.ngay}${ev.gio ? `T${ev.gio}` : ''}` : '');
    const k = khoaTrung(ev.tieu_de || raw?.tieu_de || '', due);
    const id = taoIdManhMoi(k, monKey);
    const now = Date.now();
    const d = moKho();
    const cu = rowToManhMoi(d.prepare('SELECT * FROM manh_moi WHERE id = ?').get(id));

    const bangChungMoi = {
        doanChat: nguon.doan_chat || nguon.nhom || '',
        nguoiGui: nguon.nguoi_gui || '',
        fileTen: nguon.file || '',
        trichDan: cat(raw?.trich_dan || ev.trich_dan || '', 240),
        doChac: Number(raw?.do_chac ?? 0.6),
        luc: now
    };
    const bangChung = [...(cu?.bangChung || [])];
    const daCoBc = bangChung.some(b =>
        b.doanChat === bangChungMoi.doanChat && b.nguoiGui === bangChungMoi.nguoiGui
        && b.fileTen === bangChungMoi.fileTen && b.trichDan === bangChungMoi.trichDan
    );
    if (!daCoBc) bangChung.push(bangChungMoi);
    while (bangChung.length > 8) bangChung.shift();

    const nguonDocLap = new Set(bangChung.map(b => `${chuanTenChat(b.nguoiGui || '')}|${chuanTenChat(b.fileTen || '')}`)).size;
    const baseConf = Math.max(cu?.doChac || 0, Number(raw?.do_chac ?? 0.6));

    // Chạy bộ 3 tool tra cứu chuyên dụng
    const traCuu = traCuuChuyenDung({
        tieuDe: ev.tieu_de,
        noiDung: `${ev.ghi_chu || ''} ${ev.trich_dan || ''}`,
        mon: monDisplay,
        khoi: khois[0] || '',
        lop: lops[0] || '',
        doanChat: nguon.doan_chat || nguon.nhom || ''
    });

    const bonusKho = traCuu.tin.coChotRoi ? 0.12 : (traCuu.tin.soNguoiGuiKhacNhau >= 2 ? 0.08 : 0);
    const bonusEvidence = Math.max(0, nguonDocLap - 1) * 0.14;
    const effectiveConf = Math.min(1, Math.round((baseConf + bonusKho + bonusEvidence) * 100) / 100);

    const luuTrangThai = ({ trangThai, lyDo, cauHoiId = cu?.cauHoiId || '', viecId = cu?.viecId || '' }) => {
        const traCuuGon = {
            coCauDu: traCuu.coCau.coBanDuCoCau,
            monKeys,
            khois,
            lops,
            nghiNgoDaiSoVoiDia: traCuu.tkb.nghiNgoDaiSoVoiDia,
            tkbCoMon: traCuu.tkb.tkbCoMon,
            tkbThieuMon: traCuu.tkb.tkbThieuMon,
            soTinLienQuan: traCuu.tin.tinKhongDau.length,
            soNguon: nguonDocLap,
            coChotRoi: traCuu.tin.coChotRoi
        };
        const gioStart = ev.gio || (due.includes('T') ? due.slice(11, 16) : '');
        const ngayStart = ev.ngay || (due ? due.slice(0, 10) : '');
        d.prepare(`INSERT INTO manh_moi
            (id, khoa_trung, tieu_de, noi_dung_goc, ngay, ngay_ket_thuc, gio, gio_ket_thuc, dia_diem,
             mon_hoc, khoi, lop, he, do_chac, doan_chat, nguoi_gui, file_ten, loai_nguon,
             bang_chung_json, tra_cuu_json, trang_thai, ly_do, cau_hoi_id, viec_id, tao_luc, cap_nhat_luc)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                tieu_de = excluded.tieu_de,
                noi_dung_goc = COALESCE(NULLIF(excluded.noi_dung_goc, ''), noi_dung_goc),
                ngay = COALESCE(NULLIF(excluded.ngay, ''), ngay),
                ngay_ket_thuc = COALESCE(NULLIF(excluded.ngay_ket_thuc, ''), ngay_ket_thuc),
                gio = COALESCE(NULLIF(excluded.gio, ''), gio),
                gio_ket_thuc = COALESCE(NULLIF(excluded.gio_ket_thuc, ''), gio_ket_thuc),
                dia_diem = COALESCE(NULLIF(excluded.dia_diem, ''), dia_diem),
                do_chac = excluded.do_chac,
                bang_chung_json = excluded.bang_chung_json,
                tra_cuu_json = excluded.tra_cuu_json,
                trang_thai = excluded.trang_thai,
                ly_do = excluded.ly_do,
                cau_hoi_id = COALESCE(NULLIF(excluded.cau_hoi_id, ''), cau_hoi_id),
                viec_id = COALESCE(NULLIF(excluded.viec_id, ''), viec_id),
                cap_nhat_luc = excluded.cap_nhat_luc`)
            .run(
                id, k, cat(ev.tieu_de, 200), cat(raw?.trich_dan || ev.trich_dan || '', 400),
                ngayStart, ev.ngay_ket_thuc || '', gioStart, ev.gio_ket_thuc || '', cat(ev.dia_diem || '', 200),
                monKey, khois[0] || '', lops[0] || '', heTag, effectiveConf,
                cat(nguon.doan_chat || nguon.nhom || '', 200), cat(nguon.nguoi_gui || '', 200),
                cat(nguon.file || '', 200), cat(nguon.loai || '', 40),
                JSON.stringify(bangChung), JSON.stringify(traCuuGon),
                trangThai, cat(lyDo, 300), cauHoiId, viecId, now, now
            );
        return rowToManhMoi(d.prepare('SELECT * FROM manh_moi WHERE id = ?').get(id));
    };

    // 1. Đã xác nhận bỏ qua hoặc sai phạm vi (tổ/nhóm/lớp/khối/hệ/môn không học)
    if (suKienBiBoQua(ev.tieu_de)) {
        const mm = luuTrangThai({ trangThai: 'loai_bo', lyDo: 'Đã chọn không tham gia ở Trắc nghiệm' });
        return { action: 'loai_bo', lyDo: mm.lyDo, manhMoi: mm };
    }
    if (!traCuu.khopPhamVi) {
        const mm = luuTrangThai({ trangThai: 'loai_bo', lyDo: traCuu.lyDoLoai });
        logger.info(`[Manh mối] Bỏ qua "${ev.tieu_de}" — ${traCuu.lyDoLoai}`);
        return { action: 'loai_bo', lyDo: traCuu.lyDoLoai, manhMoi: mm };
    }

    // 2. Xét vùng xám nói đùa trước (giữ tương thích 100% với bộ lọc đùa & test/dua_gion.test.js)
    const loaiSk = raw?.loai_su_kien || 'viec_that';
    if (jokeFilter !== 'off' && th) {
        const vungXamAI = baseConf >= 0.38 && baseConf < minConf
            && (th.mucDo !== 'khong' || th.diemDua > 0 || /đùa|trêu/i.test(raw?.ly_do_nghiem_tuc || ''));
        const mauThuanManh = !th.coPivotingThat && loaiSk !== 'viec_that_noi_vui' && (
            th.mucDo === 'manh'
            || (jokeFilter === 'strict' && th.mucDo === 'nhe' && !th.nguonChinhThuc)
        );
        if (vungXamAI || mauThuanManh) {
            const lyDo = raw?.ly_do_nghiem_tuc || th.tomTat || `Độ chắc ${baseConf}`;
            const resQuiz = themCauHoiNghiDua({
                ev, raw, nguon, lyDo, trichDan: raw?.trich_dan || ev.trich_dan,
                diemDua: th.diemDua, mucDo: th.mucDo
            });
            if (resQuiz.action === 'already_joke' || resQuiz.action === 'already_skipped') {
                const mm = luuTrangThai({ trangThai: 'loai_bo', lyDo: 'Đã xác nhận là nói đùa', cauHoiId: resQuiz.id || '' });
                return { action: 'already_joke', lyDo: mm.lyDo, manhMoi: mm };
            }
            if (resQuiz.action !== 'already_real') {
                const mm = luuTrangThai({ trangThai: 'cho_xac_nhan', lyDo, cauHoiId: resQuiz.id || '' });
                return { action: 'nghi_dua', quizId: resQuiz.id, lyDo, manhMoi: mm };
            }
        }
    }

    // 3. Nếu Chủ nhân đã trả lời câu hỏi `manh_moi:<id>` trước đó thì tôn trọng ngay
    const existingMMQuiz = d.prepare('SELECT trang_thai, tra_loi FROM cau_hoi WHERE id = ?').get(`manh_moi:${id}`);
    if (existingMMQuiz?.trang_thai === 'da_tra_loi') {
        if (existingMMQuiz.tra_loi === 'tao_viec') {
            return { action: 'tao_viec', lyDo: 'Chủ nhân đã xác nhận từ trước', manhMoi: luuTrangThai({ trangThai: 'da_tao_viec', lyDo: 'Đã xác nhận', cauHoiId: `manh_moi:${id}` }) };
        }
        if (existingMMQuiz.tra_loi === 'khong_hoc' || existingMMQuiz.tra_loi === 'bo_qua') {
            const mm = luuTrangThai({ trangThai: 'loai_bo', lyDo: 'Chủ nhân đã từ chối ở Trắc nghiệm', cauHoiId: `manh_moi:${id}` });
            return { action: 'loai_bo', lyDo: mm.lyDo, manhMoi: mm };
        }
    }

    // 4. Nghi vấn cơ cấu / TKB / môn lựa chọn chưa xác nhận trong ngữ cảnh nhiều khối hoặc TKB mâu thuẫn → giữ manh mối & hỏi Chủ nhân
    const daXacNhan = traCuu.coCau.daXacNhan;
    const monChuaXacNhan = monKey && MON_TU_CHON_KEYS.has(monKey) && !daXacNhan.monHoc.length && !daXacNhan.monKhongHoc.includes(monKey);
    const nhieuKhoiOrTruong = coNguCanhTruongNhieuKhoi(nguon, raw, ev);
    const tkbKhongThay = traCuu.tkb.coTKB && monKey && traCuu.tkb.tkbThieuMon.includes(monKey) && !daXacNhan.monHoc.includes(monKey);
    const canHoiCoCau = Boolean(raw?.can_xac_nhan)
        || traCuu.tkb.nghiNgoDaiSoVoiDia
        || (monChuaXacNhan && (nhieuKhoiOrTruong || tkbKhongThay));

    if (canHoiCoCau && ev.due) {
        const lyDo = traCuu.tkb.nghiNgoDaiSoVoiDia
            ? 'Tra TKB thấy ghi tiết Đại / Toán, chưa chắc là Địa lý'
            : tkbKhongThay
                ? `Môn ${monDisplay} không thấy trong TKB đã lưu`
                : `Lịch nguồn trường/nhiều khối nhắc môn lựa chọn ${monDisplay || ''} nhưng bạn chưa xác nhận các môn học`;
        const tomTatTraCuu = [
            traCuu.tkb.fileLienQuan.length ? `File: ${traCuu.tkb.fileLienQuan[0].ten}` : '',
            traCuu.coCau.thieuThongTin.length ? traCuu.coCau.thieuThongTin[0] : ''
        ].filter(Boolean).join(' · ');
        const qRes = themCauHoiManhMoi({
            manhMoiId: id, ev, nguon, monKey, monDisplay,
            lyDo, tomTatTraCuu, trichDan: raw?.trich_dan || ev.trich_dan
        });
        if (qRes.action === 'already_rejected' || qRes.action === 'already_skipped') {
            const mm = luuTrangThai({ trangThai: 'loai_bo', lyDo: 'Đã từ chối ở Trắc nghiệm', cauHoiId: qRes.id || '' });
            return { action: 'loai_bo', lyDo: mm.lyDo, manhMoi: mm };
        }
        if (qRes.action !== 'already_real') {
            const mm = luuTrangThai({ trangThai: 'cho_xac_nhan', lyDo, cauHoiId: qRes.id || '' });
            logger.info(`[Manh mối] Giữ "${ev.tieu_de}" chờ xác nhận (${lyDo})`);
            return { action: 'cho_xac_nhan', quizId: qRes.id, lyDo, manhMoi: mm };
        }
    }

    // 5. Độ chắc chưa đủ ngưỡng (nhưng không có tín hiệu nói đùa):
    //    nếu đã gom đủ >= 2 nguồn độc lập đẩy effectiveConf đạt ngưỡng thì mới tạo việc, còn không giữ lại chờ cơ sở!
    const nguongDat = nguonDocLap >= 2 ? Math.max(0.5, minConf - 0.1) : minConf;
    if (effectiveConf < nguongDat) {
        const mm = luuTrangThai({
            trangThai: 'cho_co_so',
            lyDo: `Cơ sở còn yếu (${Math.round(effectiveConf * 100)}% < ${Math.round(nguongDat * 100)}%, ${nguonDocLap} nguồn) — đang giữ manh mối chờ xác nhận thêm`
        });
        logger.info(`[Manh mối] Lưu tạm "${ev.tieu_de}" (${mm.lyDo})`);
        return { action: 'cho_co_so', lyDo: mm.lyDo, manhMoi: mm };
    }

    // 6. ĐỦ CƠ SỞ & ĐÚNG PHẠM VI → cho phép Pha 2 tạo công việc!
    const mm = luuTrangThai({
        trangThai: 'cho_xac_nhan',
        lyDo: `Đủ cơ sở (${Math.round(effectiveConf * 100)}%, ${nguonDocLap} nguồn)`
    });
    return { action: 'tao_viec', lyDo: mm.lyDo, manhMoi: mm, traCuu };
}

/** Cập nhật trạng thái manh mối sau khi Pha 2 tạo công việc thành công (hoặc gộp vào việc đã có). */
export function danhDauDaTaoViec(manhMoiId, taskId, ghiChu = '') {
    if (!manhMoiId) return null;
    const d = moKho();
    const now = Date.now();
    d.prepare("UPDATE manh_moi SET trang_thai = 'da_tao_viec', viec_id = ?, ly_do = COALESCE(NULLIF(?, ''), ly_do), cap_nhat_luc = ? WHERE id = ?")
        .run(String(taskId || ''), cat(ghiChu, 300), now, manhMoiId);
    bus.emit('manh_moi', { id: manhMoiId, trangThai: 'da_tao_viec', viecId: taskId });
    return rowToManhMoi(d.prepare('SELECT * FROM manh_moi WHERE id = ?').get(manhMoiId));
}

/** Danh sách manh mối để hiển thị UI, tiêm vào context AI, hoặc Trợ lý tra cứu. */
export function dsManhMoi({ trangThai = '', doanChat = '', tuKhoa: kw = '', gioiHan = 30 } = {}) {
    const d = moKho();
    const where = [];
    const params = [];
    if (trangThai && trangThai !== 'tat_ca') {
        const ds = Array.isArray(trangThai) ? trangThai : [trangThai];
        where.push(`trang_thai IN (${ds.map(() => '?').join(', ')})`);
        params.push(...ds);
    }
    if (doanChat) {
        where.push('LOWER(doan_chat) LIKE ?');
        params.push(`%${cleanTen(doanChat)}%`);
    }
    const sql = `SELECT * FROM manh_moi ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY cap_nhat_luc DESC LIMIT ?`;
    let rows = d.prepare(sql).all(...params, Math.max(1, Math.min(100, Number(gioiHan) || 30))).map(rowToManhMoi);
    if (kw) {
        const k = removeVietnameseTones(kw).toLowerCase().trim();
        rows = rows.filter(m => removeVietnameseTones(`${m.tieuDe} ${m.noiDungGoc} ${m.monTen} ${m.lyDo}`).toLowerCase().includes(k));
    }
    return rows;
}
const cleanTen = (s) => String(s || '').trim().toLowerCase();

export function thongKeManhMoi() {
    try {
        const rows = moKho().prepare('SELECT trang_thai, COUNT(*) AS n FROM manh_moi GROUP BY trang_thai').all();
        const m = { cho_co_so: 0, cho_xac_nhan: 0, da_tao_viec: 0, loai_bo: 0 };
        for (const r of rows) m[r.trang_thai] = r.n;
        return m;
    } catch {
        return { cho_co_so: 0, cho_xac_nhan: 0, da_tao_viec: 0, loai_bo: 0 };
    }
}

/**
 * Thao tác thủ công (từ API hoặc Trợ lý sau khi Chủ nhân duyệt) để nâng cấp hoặc loại bỏ một manh mối.
 */
export function xuLyManhMoiThuCong(id, hanhDong, { ghiChu = '' } = {}) {
    const cleanId = String(id || '').trim();
    const d = moKho();
    const row = rowToManhMoi(d.prepare('SELECT * FROM manh_moi WHERE id = ?').get(cleanId));
    if (!row) return { ok: false, error: 'Không tìm thấy manh mối' };
    const now = Date.now();

    if (hanhDong === 'loai_bo') {
        d.prepare("UPDATE manh_moi SET trang_thai = 'loai_bo', ly_do = ?, cap_nhat_luc = ? WHERE id = ?")
            .run(ghiChu || 'Chủ nhân / Trợ lý đã loại bỏ', now, cleanId);
        if (row.cauHoiId) {
            d.prepare("UPDATE cau_hoi SET trang_thai = 'da_tra_loi', tra_loi = 'bo_qua', cap_nhat_luc = ? WHERE id = ? AND nhom = 'manh_moi'")
                .run(now, row.cauHoiId);
        }
        return { ok: true, manhMoi: rowToManhMoi(d.prepare('SELECT * FROM manh_moi WHERE id = ?').get(cleanId)) };
    }

    if (hanhDong === 'khong_hoc' && row.monHoc) {
        const monLbl = MON_TEN_CHUAN[row.monHoc] || row.monHoc;
        themMonVaoKhongHoc(d, monLbl, now);
        d.prepare("UPDATE manh_moi SET trang_thai = 'loai_bo', ly_do = ?, cap_nhat_luc = ? WHERE mon_hoc = ? AND trang_thai IN ('cho_co_so', 'cho_xac_nhan')")
            .run(`Không học môn ${monLbl}`, now, row.monHoc);
        danhGiaLaiManhMoiCho();
        return { ok: true, monLoaBo: monLbl };
    }

    if (hanhDong === 'tao_viec') {
        if (!row.ngay) return { ok: false, error: 'Manh mối chưa có ngày cụ thể nên chưa thể tạo công việc' };
        const due = row.gio ? `${row.ngay}T${row.gio}` : row.ngay;
        const dueEnd = row.ngayKetThuc ? (row.gioKetThuc ? `${row.ngayKetThuc}T${row.gioKetThuc}` : row.ngayKetThuc) : null;
        const k = khoaTrung(row.tieuDe, due);
        const dedupeKey = crypto.createHash('md5').update(`lich:::${k}`).digest('hex');
        const dup = listTasks().find(t => t.source?.dedupeKey === dedupeKey);
        const task = dup || createTask({
            title: row.tieuDe,
            due,
            dueEnd,
            note: [row.diaDiem ? `📍 ${row.diaDiem}` : '', row.noiDungGoc ? `“${row.noiDungGoc}”` : '', '✅ Tạo từ manh mối đã kiểm chứng'].filter(Boolean).join('\n'),
            priority: 'medium'
        }, {
            type: 'lich',
            sender: row.nguoiGui,
            chat: row.doanChat,
            file: row.fileTen,
            kind: row.loaiNguon || 'manh_moi',
            content: row.noiDungGoc,
            dedupeKey
        });
        const mm = danhDauDaTaoViec(row.id, task.id, 'Đã kiểm chứng & tạo công việc');
        if (row.cauHoiId) {
            d.prepare("UPDATE cau_hoi SET trang_thai = 'da_tra_loi', tra_loi = 'tao_viec', cap_nhat_luc = ? WHERE id = ? AND nhom = 'manh_moi'")
                .run(now, row.cauHoiId);
        }
        return { ok: true, task, manhMoi: mm };
    }

    return { ok: false, error: 'Hành động không hợp lệ' };
}

/**
 * Khi Chủ nhân cập nhật cơ cấu / môn học, tự động quét lại các manh mối đang chờ:
 *   - Sai phạm vi mới (vd mới khai báo "Không học: Địa lý" hoặc "Khối 10") → tự loại bỏ & đóng câu hỏi thừa.
 *   - Đúng môn học vừa xác nhận ở câu `cho_xac_nhan` → tự nâng cấp thành công việc (trừ câu nghi đùa).
 */
export function danhGiaLaiManhMoiCho() {
    const d = moKho();
    const info = thongTinBanThan();
    const now = Date.now();
    const pending = d.prepare("SELECT * FROM manh_moi WHERE trang_thai IN ('cho_co_so', 'cho_xac_nhan')").all().map(rowToManhMoi);
    const daLoai = [];
    const daTao = [];

    for (const m of pending) {
        const text = `${m.tieuDe} ${m.noiDungGoc} ${m.khoi ? `Khối ${m.khoi}` : ''} ${m.lop ? `Lớp ${m.lop}` : ''} ${m.monTen ? `môn ${m.monTen}` : ''}`;
        if (!laViecCuaToiTheoTo(text)) {
            const lyDo = phanTichLyDoLoai(text);
            d.prepare("UPDATE manh_moi SET trang_thai = 'loai_bo', ly_do = ?, cap_nhat_luc = ? WHERE id = ?").run(lyDo, now, m.id);
            if (m.cauHoiId) {
                d.prepare("UPDATE cau_hoi SET trang_thai = 'het_han', cap_nhat_luc = ? WHERE id = ? AND trang_thai = 'cho'").run(now, m.cauHoiId);
            }
            daLoai.push({ id: m.id, lyDo });
            continue;
        }
        if (m.trangThai === 'cho_xac_nhan' && m.cauHoiId?.startsWith('manh_moi:') && m.ngay && m.monHoc && info.monHoc.has(m.monHoc) && !m.traCuu?.nghiNgoDaiSoVoiDia) {
            const res = xuLyManhMoiThuCong(m.id, 'tao_viec');
            if (res.ok && res.task) daTao.push(res.task);
        }
    }
    return { daLoai, daTao };
}

// Tự động kết nối callback đánh giá lại mỗi khi Chủ nhân cập nhật câu trả lời `toi:*`
dangKySauTraLoiBanThan(() => {
    try { danhGiaLaiManhMoiCho(); } catch { /* bỏ qua nếu bảng chưa sẵn sàng */ }
});
