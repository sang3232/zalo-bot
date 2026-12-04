import { moKho } from './kho.js';
import { chuanTenChat } from './camdoc.js';
import { removeVietnameseTones } from './filter.js';
import { chuanHoaVanBan } from './ngunghia.js';

/**
 * Bộ phân tích tín hiệu đùa giỡn / mỉa mai / giả định / vạch trần sau tin nhắn (0 token AI).
 * - Mục tiêu kép:
 *   1) Bắt các sự kiện bịa đặt, nói đùa, ngày vô lý (30/2), câu giả định hoặc bị nhóm bạn vạch trần phía sau ("đùa á").
 *   2) Bảo vệ SỰ KIỆN THẬT bị giấu trong câu đùa ("đùa tí thôi chứ mai 14h nộp bài thật đó 😂") bằng nhận diện cụm quay xe sang nghiêm túc.
 * - Lưu phản hồi học từ Chủ nhân (bảng meta trong kho.sqlite) theo từng đoạn chat và người gửi.
 */

const META_KEY = 'joke_feedback_stats';

const EMOJI_DUA_RE = /(?:[😂🤣🤡💀🙃🤪😜😛😝😹😆😅🤭😈😏🙄]|:\){2,}|=\)+|=D+|;\)+|xD+|XD+|:-?\)\)+)/gu;
const EMOJI_CUOI_THUAN_RE = /[😂🤣🤡💀🤪😜😛😝😹😆😅]+|:\){2,}|=\)+|xD+|XD+/u;

const TU_LONG_DUA_RE = /(?<![\p{L}\p{N}])(?:haha+|hihi+|kaka+|huhu+|lmao|lmfao|rofl|vcl|vl|vãi|vai|cười\s*(?:xỉu|xiu|bò|bo|ỉa|ia|chết|chet|vỡ\s*bụng)|ảo\s*ma|troll|cà\s*khịa|ca\s*khia|chém\s*gió|chem\s*gio|xạo|xao|bịp|bip|chọc\s*(?:đó|chơi)|đùa\s*(?:vui|tí|ti|xíu|xiu|chút)|giỡn\s*(?:chơi|tí|xíu)|nói\s*chơi)(?![\p{L}\p{N}])/iu;

const BAC_BO_TRUC_TIEP_RE = /\b(?:dua\s*(?:thoi|a|day|nhe|nha|ti|xiu|chut)?|noi\s*(?:dua|choi|xao)|gion\s*(?:thoi|a|day|choi|mat)|xao\s*(?:day|thoi|ke|lol)|bip\s*(?:thoi|a|day)|ca\s*thang\s*(?:tu|4)|tuong\s*that\s*a|tin\s*that\s*a|lam\s*gi\s*co\s*that|bi\s*lua\s*(?:chua|roi|a)|troll\s*(?:thoi|a|nhau|ti)|choc\s*(?:do|thoi|may)|nam\s*mo\s*di|trong\s*mo\s*(?:nhe|nha)?|lam\s*gi\s*cang|het\s*hon\s*chua)\b/;

const GIA_DINH_RE = /\b(?:neu\s+(?:ma\s+|nhu\s+|duoc\s+|troi\s+|co\s+|khong\s+|ko\s+|k\s+|ngay\s+|tuan\s+)?[\p{L}\p{N}\s,]{1,60}\s+thi|gia\s*su|gia\s*ma|uoc\s*gi|lo\s*ma|nho\s*ma|tuong\s*tuong|mai\s*mot\s*giau|neu\s+ranh\s+(?:thi|chac)|biet\s+dau\s+(?:mai|tuan\s+sau))\b/u;

const PHI_THUC_TE_RE = /\b(?:len\s+sao\s+hoa|len\s+cung\s+trang|ra\s+dao\s+o|nhay\s+lau|len\s+ban\s+tho|ban\s+tho\s+ngam\s+ga|bau\s+tong\s+thong|chia\s+gia\s+tai|trung\s+(?:vietlott|doc\s+dac|so\s+doc\s+dac)|dang\s+xuat\s+khoi\s+trai\s+dat|ve\s+que\s+nuoi\s+ca|cuoi\s+tong\s+tai|giai\s+cuu\s+the\s+gioi|an\s+cuoi\s+kiep\s+sau|kiep\s+sau\s+(?:gap|hen|tra|nop|hop)|nam\s+sau\s+cua\s+kiep\s+sau)\b/;

const CHOI_GAME_RE = /\b(?:leo\s*rank|cay\s*rank|keo\s*rank|gank\s*(?:mid|top|bot)?|combat|cong\s+thanh\s+chien|bang\s+chien|server\s+moi|di\s+phu\s+ban|sap\s+tru|pha\s+tru|danh\s+boss|giai\s+lien\s+quan|giai\s+valorant|vao\s+game|lap\s+team\s+(?:game|lien\s+quan|pubg|lol|valo))\b/;

// Cụm "quay xe sang việc thật": người nhắn đùa mở đầu hoặc chêm câu cợt nhả nhưng câu chốt là LỊCH THẬT
const QUAY_XE_CHU_RE = /\b(?:nhung\s+ma|co\s+ma|thoi\s+nghiem\s+tuc|nghiem\s+tuc\s+(?:nha|nhe|ne|day|di)|noi\s+that\s+(?:la|nha|nhe|day|do|thi)|that\s+ra\s+(?:la|thi)|khong\s+dua\s+(?:dau|nhe|nha)|ko\s+dua\s+(?:dau|nhe|nha)|k\s+dua\s+dau|dua\s+(?:ti|xiu|vay|day|do|a)?\s*(?:thoi\s+)?chu|gion\s+(?:ti|xiu|vay|day|do|a)?\s*(?:thoi\s+)?chu|noi\s+(?:dua|choi)\s+(?:vay\s+)?(?:thoi\s+)?chu|that\s+(?:do|day|nha|nhe|ma)|tin\s+that\s+di|chot\s+that|lich\s+that|dung\s+quen\s+that|nhac\s+that)\b/;
const HANH_DONG_THAT_RE = /\b(?:nop|hop|thi|kiem\s+tra|tap|truc|chot\s+danh\s+sach|dong\s+tien|dong\s+phi|thu\s+tien|mang\s+theo|dem\s+theo|gui\s+bai|lam\s+bai|dien\s+form|dang\s+ky|co\s+mat|tap\s+trung|phong\s*\d+|p\.\s*\d+|tang\s+\d+|hoi\s+truong|san\s+truong|deadline|han\s+(?:chot|nop)|bat\s+buoc|diem\s+danh)\b/;
const TU_KHOA_LE_RE = /\b(?:nghi\s+(?:le|tet|gio\s+to|30\/4|1\/5|2\/9|quoc\s*khanh)|lich\s+nghi\s+(?:le|tet)|tet\s+(?:nguyen\s*dan|duong\s*lich)|giai\s*phong\s*mien\s*nam|quoc\s*te\s*lao\s*dong|quoc\s*khanh)\b/i;

// Tin xác nhận chốt lịch nghiêm túc ở tin phía sau (giảm bớt nghi ngờ từ tiếng cười nhẹ)
const CHOT_NGHIEM_TUC_RE = /\b(?:da\s+ro|da\s+vang|da\s+co|da\s+thay|ok\s+(?:a|co|thay|anh|chi|sep)|da\s+nhan|chot\s+lich|ghi\s+nhan|da\s+chuyen|da\s+nop)\b/;

const QUY_TAC_NGAY_THANG = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const NAM_NHUAN = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export function ngayThangHopLe(day, month, year = null) {
    const d = Number(day);
    const m = Number(month);
    if (!Number.isInteger(d) || !Number.isInteger(m) || m < 1 || m > 12 || d < 1) return false;
    if (d > QUY_TAC_NGAY_THANG[m - 1]) return false;
    if (m === 2 && d === 29 && year) {
        const y = year < 100 ? 2000 + year : Number(year);
        if (!NAM_NHUAN(y)) return false;
    }
    return true;
}

/** Tìm các ngày vô lý trong văn bản (VD: 30/2, 31/4, 29/2/2026) — tránh nhận nhầm số thập phân trong tài liệu (VD: 31.2, 31.4). */
export function timNgayVoLy(text) {
    const s = String(text || '').normalize('NFC').toLowerCase();
    const out = [];
    const seen = new Set();
    const push = (raw, d, m, y) => {
        if (!ngayThangHopLe(d, m, y) && !seen.has(raw)) {
            seen.add(raw);
            out.push(raw);
        }
    };
    for (const m of s.matchAll(/(?<![\p{L}\p{N}])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\p{L}\p{N}])/gu)) {
        const d = +m[1], mo = +m[2], y = m[3] ? +m[3] : null;
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) push(m[0], d, mo, y);
    }
    for (const m of s.matchAll(/(?<![\p{L}\p{N}])(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?![\p{L}\p{N}])/gu)) {
        const d = +m[1], mo = +m[2], y = m[3] ? +m[3] : null;
        if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) continue;
        // Dấu chấm không có năm (vd 31.2, 31.4): chỉ coi là ngày khi đứng ngay sau từ khóa ngày tháng, không phải số thập phân/%/đo lường
        if (!m[3]) {
            const truoc = s.slice(Math.max(0, m.index - 16), m.index);
            const sau = s.slice(m.index + m[0].length, m.index + m[0].length + 8);
            if (!/(?:ngày|ngay|mùng|mung|hạn|han|lúc|luc|từ|tu|đến|den)\s*$/u.test(truoc)) continue;
            if (/^\s*(?:%|kg|km|cm|mm|m|g|mg|ml|l|đ|d|usd|vnd|trieu|ty)\b/u.test(sau)) continue;
        }
        push(m[0], d, mo, y);
    }
    for (const m of s.matchAll(/(?<![\p{L}\p{N}])(\d{1,2})-(\d{1,2})(?:-(\d{2,4}))?(?![\p{L}\p{N}/])/gu)) {
        const d = +m[1], mo = +m[2], y = m[3] ? +m[3] : null;
        if (!m[3]) {
            const truoc = s.slice(Math.max(0, m.index - 16), m.index);
            if (!/(?:ngày|ngay|mùng|mung|hạn|han|lúc|luc|từ|tu|đến|den)\s*$/u.test(truoc)) continue;
        }
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) push(m[0], d, mo, y);
    }
    for (const m of s.matchAll(/(?:ngày|ngay)\s+(\d{1,2})\s+(?:tháng|thang)\s+(\d{1,2})(?:\s+(?:năm|nam)\s+(\d{4}))?/giu)) {
        const d = +m[1], mo = +m[2], y = m[3] ? +m[3] : null;
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) push(m[0], d, mo, y);
    }
    return out;
}

export const coNgayVoLy = (text) => timNgayVoLy(text).length > 0;

const CHUC_DANH_RE = /\b(?:gvcn|giao\s*vien|giang\s*vien|co\s*chu\s*nhiem|thay\s*chu\s*nhiem|co\s*giao|thay\s*giao|hieu\s*truong|pho\s*hieu\s*truong|phong\s*dao\s*tao|truong\s*khoa|bo\s*mon|sep|giam\s*doc|truong\s*phong|quan\s*ly|lop\s*truong|lop\s*pho|bi\s*thu|ban\s*can\s*su|nhom\s*truong|to\s*truong|tro\s*giang)\b/;
const TEN_CO_THAY_RE = /^(?:co|thay|sep|gvcn|ad|admin|ban\s*can\s*su|phong\s*dao\s*tao)\s+\p{L}+/u;

/** Kiểm tra người gửi có thuộc nguồn thông báo chính thức (từ tên hiển thị hoặc vai trò trong ho_so) */
export function laNguonChinhThuc(nguoiGui, hoSoList = []) {
    const clean = chuanHoaVanBan(nguoiGui || '');
    if (!clean) return false;
    if (CHUC_DANH_RE.test(clean) || TEN_CO_THAY_RE.test(clean)) return true;
    const k = chuanTenChat(nguoiGui);
    for (const p of hoSoList || []) {
        if (p?.loai !== 'nguoi') continue;
        const names = [p.ten, ...(Array.isArray(p.biDanh) ? p.biDanh : [])].map(chuanTenChat).filter(Boolean);
        if (!names.some(n => n === k || n.includes(k) || k.includes(n))) continue;
        const roleNorm = chuanHoaVanBan(`${p.vaiTro || ''} ${p.noiDung || ''}`);
        if (CHUC_DANH_RE.test(roleNorm)) return true;
    }
    return false;
}

function laTinCuoiThuan(rawText) {
    const raw = String(rawText || '').trim();
    if (!raw) return false;
    const norm = chuanHoaVanBan(raw);
    if (CHOT_NGHIEM_TUC_RE.test(norm)) return false;
    if (EMOJI_CUOI_THUAN_RE.test(raw)) return true;
    const cleaned = norm.replace(/\b(?:haha+|hihi+|kaka+|kk+|lmao|vcl|vl|vãi|vai|cuoi\s*xiu|cuoi\s*bo)\b/g, '').trim();
    return cleaned.length <= 8 && norm.length > 0;
}

/**
 * Đọc thống kê tự học đùa/thật từ bảng meta trong kho.sqlite (an toàn nếu kho chưa mở).
 */
export function layThongKeDua() {
    try {
        const raw = moKho().prepare('SELECT gia_tri FROM meta WHERE khoa = ?').get(META_KEY)?.gia_tri;
        if (!raw) return { chats: {}, senders: {} };
        const parsed = JSON.parse(raw);
        return {
            chats: (parsed?.chats && typeof parsed.chats === 'object') ? parsed.chats : {},
            senders: (parsed?.senders && typeof parsed.senders === 'object') ? parsed.senders : {}
        };
    } catch {
        return { chats: {}, senders: {} };
    }
}

function capNhatMuc(bucket, key, laDua) {
    if (!key) return;
    const cur = bucket[key] || { dua: 0, that: 0, capNhatLuc: 0 };
    if (laDua) cur.dua = (Number(cur.dua) || 0) + 1;
    else cur.that = (Number(cur.that) || 0) + 1;
    cur.capNhatLuc = Date.now();
    bucket[key] = cur;
}

/** Ghi phản hồi của Chủ nhân (khi trả lời Trắc nghiệm thật hay đùa) để điều chỉnh độ nhạy từng nhóm / người gửi */
export function ghiPhanHoiDua({ chat = '', nguoiGui = '', laDua = true } = {}) {
    try {
        const d = moKho();
        const stats = layThongKeDua();
        const kChat = chuanTenChat(chat);
        const kSender = chuanTenChat(nguoiGui);
        if (kChat) capNhatMuc(stats.chats, kChat, laDua);
        if (kSender) capNhatMuc(stats.senders, kSender, laDua);
        d.prepare('INSERT INTO meta (khoa, gia_tri) VALUES (?, ?) ON CONFLICT(khoa) DO UPDATE SET gia_tri = excluded.gia_tri')
            .run(META_KEY, JSON.stringify(stats));
        return stats;
    } catch {
        return { chats: {}, senders: {} };
    }
}

/** Tính hệ số độ hay đùa đã học cho (đoạn chat, người gửi) trong khoảng [-2 .. +3] */
export function diemTinCayNguon(doanChat = '', nguoiGui = '') {
    const stats = layThongKeDua();
    const c = stats.chats[chuanTenChat(doanChat)];
    const s = stats.senders[chuanTenChat(nguoiGui)];
    let score = 0;
    if (c) {
        const diff = (Number(c.dua) || 0) - (Number(c.that) || 0);
        if (diff >= 3) score += 2;
        else if (diff >= 1) score += 1;
        else if (diff <= -3) score -= 1;
    }
    if (s) {
        const diff = (Number(s.dua) || 0) - (Number(s.that) || 0);
        if (diff >= 2) score += 1;
        else if (diff <= -2) score -= 1;
    }
    return Math.max(-2, Math.min(3, score));
}

/**
 * Phân tích tín hiệu đùa giỡn cho một tin nhắn hoặc một đoạn hội thoại.
 * @param {string} text Nội dung chính cần xét
 * @param {object} opts { sau?: Array<string|{content,sender}>, nguoiGui?, doanChat?, luc?, nguonChinhThuc?, hoSoList?, heSoDuaChat?, ghiNhoLuuY? }
 */
export function phanTichTinHieuDua(text, opts = {}) {
    const raw = String(text || '').normalize('NFC').trim();
    const norm = chuanHoaVanBan(raw);
    const sauList = Array.isArray(opts.sau) ? opts.sau : [];
    const nguonChinhThuc = opts.nguonChinhThuc ?? laNguonChinhThuc(opts.nguoiGui || '', opts.hoSoList || []);
    const heSoDuaChat = opts.heSoDuaChat ?? diemTinCayNguon(opts.doanChat || '', opts.nguoiGui || '');
    const ghiNhoNorm = chuanHoaVanBan(opts.ghiNhoLuuY || '');

    const dauHieu = [];
    let diemDua = 0;

    // 1. Ngày vô lý (30/2, 31/4...)
    const ngayVoLy = timNgayVoLy(raw);
    const coVoLy = ngayVoLy.length > 0;
    if (coVoLy) {
        diemDua += 6;
        dauHieu.push(`ngày vô lý (${ngayVoLy.join(', ')})`);
    }

    // 2. Cụm quay xe sang việc thật trong chính câu hoặc ở tin sau
    const sauTexts = sauList.map(x => (typeof x === 'string' ? x : String(x?.content || '')));
    const coPivotChinh = (QUAY_XE_CHU_RE.test(norm) && HANH_DONG_THAT_RE.test(norm))
        || /\b(?:khong\s+dua\s+dau|ko\s+dua\s+dau|nghiem\s+tuc\s+(?:nha|nhe|day)|that\s+do|lich\s+that|chot\s+that)\b/.test(norm);
    const coPivotSau = sauTexts.some(s => {
        const sn = chuanHoaVanBan(s);
        return (QUAY_XE_CHU_RE.test(sn) && (HANH_DONG_THAT_RE.test(sn) || /\d{1,2}\s*(?:h|:)/.test(sn)))
            || CHOT_NGHIEM_TUC_RE.test(sn);
    });
    // 3. Tự nhận / vạch trần nói đùa ngay trong nội dung
    const coDuaTrongCau = BAC_BO_TRUC_TIEP_RE.test(norm);
    if (coDuaTrongCau && !coPivotChinh) {
        diemDua += 5;
        dauHieu.push('có cụm xác nhận nói đùa / troll / cá tháng tư');
    } else if (coDuaTrongCau && coPivotChinh) {
        dauHieu.push('có câu đùa mở đầu nhưng quay xe sang lịch thật');
    }

    // 4. Tin nhắn phản hồi phía sau vạch trần đùa hoặc cười hùa hàng loạt
    let coBacBoSau = false;
    let soTinCuoiSau = 0;
    for (const s of sauTexts) {
        if (!String(s || '').trim()) continue;
        const sn = chuanHoaVanBan(s);
        if (sn && BAC_BO_TRUC_TIEP_RE.test(sn) && !QUAY_XE_CHU_RE.test(sn)) coBacBoSau = true;
        if (laTinCuoiThuan(s)) soTinCuoiSau++;
    }
    let coPivotingThat = coPivotChinh || (coPivotSau && !coBacBoSau);
    if (coBacBoSau) {
        diemDua += 5;
        dauHieu.push('tin phản hồi sau vạch trần là đùa');
    } else if (soTinCuoiSau >= 2 && !coPivotSau) {
        diemDua += 3;
        dauHieu.push(`${soTinCuoiSau} tin sau chỉ cười/trêu không chốt`);
    }

    // 5. Nội dung phi thực tế / phóng đại
    const coPhiThucTe = PHI_THUC_TE_RE.test(norm);
    if (coPhiThucTe && !coPivotChinh) {
        diemDua += 5;
        dauHieu.push('tình huống phóng đại / phi thực tế');
    }

    // 6. Giả định / ước / điều kiện
    const coGiaDinh = GIA_DINH_RE.test(norm) && !/\b(?:chot|da\s+dat|da\s+len\s+lich|thong\s+bao|bat\s+buoc)\b/.test(norm);
    if (coGiaDinh) {
        diemDua += 3;
        dauHieu.push('câu điều kiện / giả định chưa chốt');
    }

    // 7. Biểu cảm cười / từ lóng mạng xã hội
    const hasEmojiCuoi = EMOJI_DUA_RE.test(raw);
    EMOJI_DUA_RE.lastIndex = 0;
    const hasTuLongCuoi = TU_LONG_DUA_RE.test(raw);
    if ((hasEmojiCuoi || hasTuLongCuoi) && !coPivotChinh) {
        const w = nguonChinhThuc ? 1 : 2;
        diemDua += w;
        dauHieu.push(hasTuLongCuoi ? 'từ lóng cười cợt' : 'emoji cười/trêu');
    }

    // 8. Chơi game / hẹn game
    const coChoiGame = CHOI_GAME_RE.test(norm);
    if (coChoiGame) {
        diemDua += 2;
        dauHieu.push('ngữ cảnh chơi game / leo rank');
    }

    // 9. Giờ gửi khuya (00:00–04:59) không phải nguồn chính thức khi đã có tín hiệu nhẹ
    const gio = opts.luc ? new Date(opts.luc).getHours() : null;
    if (gio !== null && gio >= 0 && gio < 5 && !nguonChinhThuc && diemDua > 0) {
        diemDua += 1;
        dauHieu.push('nhắn lúc khuya trong chat không chính thức');
    }

    // 10. Ghi nhớ đoạn chat có lưu ý nhóm hay đùa + phản hồi học từ Chủ nhân
    if (ghiNhoNorm && /\b(?:hay\s+dua|hay\s+troll|hen\s+ao|nhom\s+ban|tan\s+gau)\b/.test(ghiNhoNorm) && !nguonChinhThuc) {
        diemDua += 1;
        dauHieu.push('ghi nhớ nhóm hay đùa');
    }
    if (heSoDuaChat > 0 && !nguonChinhThuc) {
        diemDua += heSoDuaChat;
        dauHieu.push(`đã học nhóm/người hay đùa (+${heSoDuaChat})`);
    } else if (heSoDuaChat < 0 && !coBacBoSau && !coVoLy) {
        diemDua = Math.max(0, diemDua + heSoDuaChat);
    }

    // Nếu đề cập trực tiếp đến dịp nghỉ lễ / Tết chính thức và không có ngày vô lý → giảm nghi đùa
    const coDipLe = TU_KHOA_LE_RE.test(norm);
    if (coDipLe && !coVoLy && !coBacBoSau) {
        coPivotingThat = true;
        diemDua = Math.max(0, diemDua - 2);
    }

    // Nếu câu tự quay xe sang lịch thật và không bị ngày vô lý / tin sau bác bỏ → hạ mức nghi đùa
    if (coPivotingThat && !coBacBoSau && !coVoLy) {
        diemDua = Math.min(diemDua, 1);
    }

    let mucDo = 'khong';
    if (coVoLy || coBacBoSau || (!coPivotingThat && coPhiThucTe) || diemDua >= 5) mucDo = 'chac_chan';
    else if (diemDua >= 3) mucDo = 'manh';
    else if (diemDua >= 2) mucDo = 'nhe';

    return {
        diemDua,
        mucDo,
        dauHieu,
        coNgayVoLy: coVoLy,
        ngayVoLy,
        coBacBoSau,
        coCuoiHuaSau: soTinCuoiSau >= 2 && !coPivotSau,
        coGiaDinh,
        coPhiThucTe,
        coChoiGame,
        coPivotingThat,
        nguonChinhThuc,
        heSoDuaChat,
        nenTranhTaoSom: diemDua >= 2 || coGiaDinh || coChoiGame || coVoLy || coBacBoSau,
        tomTat: dauHieu.length ? dauHieu.join('; ') : ''
    };
}

// Cụm từ nhận diện media meme / ảnh dìm / trêu chọc không quan trọng
const TEN_FILE_DUA_RE = /(?:gia_tai|chia_tai_san|10_ty|tram_ty|ban_tho|sao_hoa|troi_mua_nghi_hoc|ca_thang_tu|ca_thang_4|troll|meme|che_anh|tau_hai|hai_huoc|chao_buoi_sang_hoa_hong|thiep_chuc_mung_gia|anh_dim|mat_he|anh_che|dim_hang)/i;
const TU_KHOA_MEDIA_RAC_RE = /\b(?:anh\s+dim|dim\s+hang|mat\s+he|hai\s+vcl|hai\s+vl|cuoi\s+xiu|cuoi\s+ia|cuoi\s+bo|xem\s+hai|video\s+hai|meme|troll\s+nhau|che\s+anh|tau\s+hai|anh\s+bua|anh\s+che|chuc\s+buoi\s+sang\s+vui\s+ve)\b/i;

/**
 * Phân tích xem ảnh / video / file có phải là trò đùa, meme, ảnh chế, rác không quan trọng.
 * Giúp tiết kiệm token gọi AI Vision và tránh làm ô nhiễm danh sách tài liệu / lịch hẹn.
 */
export function phanTichFileDua({ tenFile = '', duong = '', textKem = '', textOcr = '', laAnh = false } = {}) {
    const ext = String(duong || tenFile || '').split('.').pop()?.toLowerCase() || '';
    const laTepAnh = !!laAnh || /^(png|jpe?g|webp|bmp|gif)$/i.test(ext);
    const tenNorm = removeVietnameseTones(String(tenFile || duong || '').toLowerCase()).replace(/[^a-z0-9]+/g, '_');
    const kemNorm = chuanHoaVanBan(textKem || '');
    const ocrNorm = chuanHoaVanBan(textOcr || '');

    // 1. Tên file khớp mẫu đùa / meme rõ ràng
    if (TEN_FILE_DUA_RE.test(tenNorm)) {
        return {
            laRac: true,
            lyDo: 'Tên file mang tính trêu chọc / meme / phóng đại',
            loai: 'meme',
            diemDua: 5
        };
    }

    // 2. Phân tích ngữ cảnh tin nhắn kèm theo
    if (textKem) {
        const kqKem = phanTichTinHieuDua(textKem);
        // Nếu có dấu hiệu quay xe nghiêm túc rõ ràng ("đùa tí thôi chứ mai nộp file bài tập này nha") -> không đánh rác!
        if (!kqKem.coPivotingThat) {
            if (kqKem.mucDo === 'chac_chan' || kqKem.coNgayVoLy || kqKem.coPhiThucTe) {
                return {
                    laRac: true,
                    lyDo: `Tin nhắn kèm đùa giỡn rõ ràng (${kqKem.tomTat || 'chắc chắn đùa'})`,
                    loai: 'meme',
                    diemDua: kqKem.diemDua
                };
            }
            if (TU_KHOA_MEDIA_RAC_RE.test(kemNorm) && (kqKem.diemDua >= 2 || laTepAnh)) {
                return {
                    laRac: true,
                    lyDo: 'Tin nhắn kèm chia sẻ ảnh dìm / meme / video hài hước',
                    loai: 'meme',
                    diemDua: Math.max(4, kqKem.diemDua)
                };
            }
        }
    }

    // 3. Chỉ xét nhanh chữ OCR trên ảnh hoặc đoạn chữ cực ngắn (không dùng regex đùa để tự loại tài liệu dài Word/PDF/Excel thật)
    if (textOcr && (laTepAnh || String(textOcr).trim().length <= 500)) {
        const kqOcr = phanTichTinHieuDua(textOcr);
        if (!kqOcr.coPivotingThat && (kqOcr.coNgayVoLy || kqOcr.coPhiThucTe || (kqOcr.diemDua >= 5 && TU_KHOA_MEDIA_RAC_RE.test(ocrNorm)))) {
            return {
                laRac: true,
                lyDo: `Chữ trong ảnh là nội dung chế / trêu chọc (${kqOcr.tomTat})`,
                loai: 'anh_che',
                diemDua: kqOcr.diemDua
            };
        }
    }

    return {
        laRac: false,
        lyDo: '',
        loai: 'tai_lieu',
        diemDua: 0
    };
}

/** Định dạng dòng tóm tắt ngắn gọn để kẹp vào ngữ cảnh gửi AI */
export function tomTatTinHieuChoAI(ketQua) {
    if (!ketQua) return '';
    const parts = [];
    if (ketQua.nguonChinhThuc) parts.push('Người gửi thuộc nguồn chính thức/quản lý');
    if (ketQua.dauHieu?.length) parts.push(`Tín hiệu cục bộ (${ketQua.mucDo}, điểm=${ketQua.diemDua}): ${ketQua.dauHieu.join('; ')}`);
    if (ketQua.coPivotingThat) parts.push('Chú ý: Có dấu hiệu "quay xe" sang lịch thật sau phần đùa — kiểm tra kỹ câu chốt');
    return parts.join(' | ');
}

export const _noiBo = {
    ngayThangHopLe,
    laTinCuoiThuan,
    timNgayVoLy,
    META_KEY
};
