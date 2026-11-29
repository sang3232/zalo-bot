import { ngayThangHopLe, phanTichTinHieuDua } from './tinhieudua.js';

/**
 * Dò mốc ngày / giờ trong chữ tiếng Việt — có dấu, không dấu, hay chữ OCR đã mất dấu.
 * Chạy trên máy, không tốn tiền: chỉ để LỌC TRƯỚC xem có đáng gửi GLM đọc kỹ không.
 * Không quy ra ngày thật ở đây — việc đó để GLM làm vì nó hiểu "thứ 6 tuần sau".
 */

// Ranh giới từ theo Unicode: \b của JS chỉ hiểu chữ ASCII nên hỏng với "tư", "năm"...
const L = String.raw`(?<![\p{L}\p{N}])`;
const R = String.raw`(?![\p{L}\p{N}])`;
const w = (src) => new RegExp(L + src + R, 'gu');

const validDM = (d, m, y) => ngayThangHopLe(d, m, y);

const NGAY = '(?:ngày|ngay)';
const THANG = '(?:tháng|thang)';
const NAM = '(?:năm|nam)';

// kind: ngay = ngày rõ ràng; thu / tuong_doi = ngày mơ hồ; gio = giờ; han = hạn chót, lịch thi...
const PATTERNS = [
    { kind: 'ngay', re: w(String.raw`(20\d{2})-(\d{1,2})-(\d{1,2})`), ok: m => validDM(+m[3], +m[2], +m[1]) },
    { kind: 'ngay', re: w(String.raw`(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?`), ok: m => validDM(+m[1], +m[2], m[3] ? +m[3] : null) },
    { kind: 'ngay', re: w(String.raw`(\d{1,2})-(\d{1,2})(?:-(\d{4}|\d{2}))?(?!\/\d)`), ok: m => validDM(+m[1], +m[2], m[3] ? +m[3] : null) },
    { kind: 'ngay', re: w(String.raw`(\d{1,2})\.(\d{1,2})\.(\d{4})`), ok: m => validDM(+m[1], +m[2], +m[3]) },
    { kind: 'ngay', re: w(String.raw`(?:${NGAY}\s+)?(\d{1,2})\s+${THANG}\s+(\d{1,2})`), ok: m => validDM(+m[1], +m[2]) },
    { kind: 'ngay', re: new RegExp(L + String.raw`${NGAY}\s+(\d{1,2})(?!\s*(?:${THANG}\s+\d|[\/.-]\d))` + R, 'gu'), ok: m => +m[1] >= 1 && +m[1] <= 31 },
    { kind: 'ngay', re: w(String.raw`${THANG}\s+(\d{1,2})\s*(?:\/|${NAM})\s*(\d{4})`), ok: m => +m[1] >= 1 && +m[1] <= 12 },
    // "thứ tự" KHÔNG khớp vì "tự" không phải "tư"
    { kind: 'thu', re: w(String.raw`(?:thứ|thu)\s*(?:hai|ba|tư|tu|năm|nam|sáu|sau|bảy|bay|[2-7])|(?:chủ|chu)\s*(?:nhật|nhat)`) },
    { kind: 'tuong_doi', re: w(String.raw`(?:hôm|hom)\s+(?:nay|kia)|(?:ngày|ngay)\s+(?:mai|kia|mốt|mot)|(?:sáng|sang|trưa|trua|chiều|chieu|tối|toi|đêm|dem)\s+(?:nay|mai|mốt|mot)|(?:tuần|tuan|${THANG})\s+(?:này|nay|sau|tới|toi)|(?:cuối|cuoi|đầu|dau)\s+(?:tuần|tuan|${THANG})|(?<!(?:hoa|cây|cành|vườn)\s+)(?:mai|mốt|mot|kia)`) },
    { kind: 'gio', re: w(String.raw`(\d{1,2})\s*(?:h|g|giờ|gio)(?:\s*(\d{1,2})\s*(?:p|phút|phut)?)?`), ok: m => +m[1] <= 23 && (m[2] === undefined || +m[2] <= 59) },
    { kind: 'gio', re: w(String.raw`(\d{1,2}):(\d{2})`), ok: m => +m[1] <= 23 && +m[2] <= 59 },
    { kind: 'gio', re: w(String.raw`(?:đầu|dau|cuối|cuoi)\s*(?:giờ|gio)\s*(?:sáng|sang|trưa|trua|chiều|chieu|tối|toi)`) },
    { kind: 'han', re: w(String.raw`(?:hạn|han)\s+(?:chót|chot|nộp|nop)|(?:hết|het)\s+(?:hạn|han)|deadline|(?:lịch|lich)\s+(?:thi|họp|hop|học|hoc|trực|truc|công tác|cong tac|làm việc|lam viec)|thời khoá biểu|thời khóa biểu|thoi khoa bieu|(?:giấy|giay|thư|thu)\s+(?:mời|moi)`) },
];

// Dải ngày rút gọn như "14-17/11" hoặc "14–17/11/2026" → tách cả ngày bắt đầu lẫn mốc ngày/tháng kết thúc
const DAI_NGAY_RE = new RegExp(String.raw`(?<![\p{L}\p{N}/.-])(\d{1,2})\s*[-–]\s*((\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?)${R}`, 'gu');

// Dấu hiệu tán gẫu, hoài niệm chuyện cũ, đùa giỡn (không có lịch/hạn cụ thể) → tránh gọi nhầm GLM
const TAN_GAU_RE = /(?:(?<![\p{L}\p{N}])(?:(?:hồi|hoi)\s+(?:đó|do|xưa|xua|trước|truoc|tuần|tuan|tháng|thang|năm|nam)|(?:ôn|on)\s+lại|(?:kể|ke)\s+chuyện|(?:vui|hài|tếu|cười)\s*(?:vãi|vai|xỉu|xiu|chết|chet|bò|bo)|haha|hihi|kaka|lmao)(?![\p{L}\p{N}]))/iu;

// Chữ báo đây là việc cần có mặt / cần làm (dùng cho tin nhắn chữ, không dùng cho file)
const TU_LICH = w(String.raw`họp|hop|thi|nộp|nop|hẹn|hen|lịch|lich|nhắc|nhac|kiểm tra|kiem tra|báo cáo|bao cao|sự kiện|su kien|khai giảng|khai giang|đăng ký|dang ky|phỏng vấn|phong van|trực|truc|khám|kham|tiệc|tiec|cưới|đám|gặp|gap`);

/**
 * @returns {{ hits: {kind: string, index: number, text: string}[], ngayRo: boolean, ngayMo: boolean, gio: boolean, han: boolean, tuLich: boolean, tanGau: boolean }}
 */
export function timMocThoiGian(text) {
    const s = String(text || '').normalize('NFC').toLowerCase();
    const hits = [];
    const seen = new Set();
    const pushHit = (kind, index, txt) => {
        const key = `${kind}:${index}:${txt}`;
        if (seen.has(key)) return;
        seen.add(key);
        hits.push({ kind, index, text: txt });
    };
    for (const m of s.matchAll(DAI_NGAY_RE)) {
        const d1 = +m[1], d2 = +m[3], mo = +m[4], y = m[5] ? +m[5] : null;
        if (validDM(d1, mo, y) && validDM(d2, mo, y)) {
            pushHit('ngay', m.index, m[1]);
            pushHit('ngay', m.index + m[0].indexOf(m[2]), m[2]);
        }
    }
    for (const p of PATTERNS) {
        for (const m of s.matchAll(p.re)) {
            if (p.ok && !p.ok(m)) continue;
            pushHit(p.kind, m.index, m[0]);
        }
    }
    hits.sort((a, b) => a.index - b.index);
    const has = k => hits.some(h => h.kind === k);
    TU_LICH.lastIndex = 0;
    const tinHieuDua = phanTichTinHieuDua(text);
    return {
        hits,
        ngayRo: has('ngay'),
        ngayMo: has('thu') || has('tuong_doi'),
        gio: has('gio'),
        han: has('han'),
        tuLich: TU_LICH.test(s),
        tanGau: TAN_GAU_RE.test(s),
        ngayVoLy: tinHieuDua.coNgayVoLy,
        tinHieuDua
    };
}

/**
 * Có đáng tốn một lượt GLM không.
 * - File: phải có ngày rõ ràng hoặc chữ kiểu "hạn nộp", "lịch thi". Chỉ có "thứ Tư" thì để GLM
 *   xem tên file + tin nhắn kèm rồi mới quyết có đọc cả file không.
 * - Tin nhắn chữ: "hôm nay mệt quá" không đủ — cần ngày rõ, hoặc ngày mơ hồ / giờ đi kèm việc.
 * - Loại ngay ngày vô lý (30/2) hoặc câu đùa rõ ràng không có điểm quay xe sang lịch thật.
 */
export function nenGuiGLM(kq, laFile) {
    if (!kq) return false;
    if (laFile) return kq.ngayRo || kq.han;
    const d = kq.tinHieuDua;
    if (d) {
        if (d.coNgayVoLy && !kq.ngayRo) return false;
        if (!d.coPivotingThat && d.mucDo === 'chac_chan') return false;
    }
    if (kq.tanGau && !kq.ngayRo && !kq.han && !kq.tuLich) return false;
    // Tin chữ: "xem lịch thi nhé" (có chữ lịch mà không có ngày giờ) không đáng một lượt GLM
    return kq.ngayRo || ((kq.ngayMo || kq.gio) && (kq.ngayMo && kq.gio || kq.tuLich || kq.han));
}

/**
 * Cắt các đoạn quanh mốc thời gian (để GLM xem nhanh mà không gửi cả file)
 */
export function trichDoan(text, hits, banKinh = 150, toiDa = 8) {
    const s = String(text || '');
    const vung = [];
    for (const h of hits) {
        const a = Math.max(0, h.index - banKinh);
        const b = Math.min(s.length, h.index + h.text.length + banKinh);
        const cuoi = vung[vung.length - 1];
        if (cuoi && a <= cuoi[1]) cuoi[1] = Math.max(cuoi[1], b);
        else vung.push([a, b]);
        if (vung.length >= toiDa) break;
    }
    return vung.map(([a, b]) => s.slice(a, b).replace(/\s+/g, ' ').trim()).join(' … ');
}
