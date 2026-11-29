import { removeVietnameseTones } from './filter.js';
import { loadConfig } from './config.js';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { guiYuyuko } from './yuyuko.js';
import { danhDauLuaDao } from './kho.js';
import { danhDauTinLichSu, khoaDoanChat } from './history.js';

/**
 * Cảnh báo tin nghi lừa đảo / phá nhóm — theo lời khuyên cuối video "hack Zalo" (Hồ sơ mã máy #05):
 *  - đòi chuyển tiền / số tài khoản / thẻ chia tiền nhóm → gọi điện xác minh người thật trước khi chuyển
 *    (tài khoản Zalo của người quen có thể đã bị chiếm);
 *  - đòi mã OTP / mã xác nhận; link rút gọn, link kèm lời mời nhận quà / đăng nhập / xác minh;
 *  - tin tự huỷ (đồng hồ đếm ngược) có link / tiền → bot đã lưu chữ làm bằng chứng;
 *  - "Nhóm đã được giải tán" → có thể là thông báo GIẢ (lỗi Zalo bị lợi dụng): nhóm vẫn còn, trưởng nhóm gửi một
 *    tin bất kỳ là nhóm hiện lại.
 * Chỉ dùng quy tắc trên chữ (không gọi AI, không tốn tiền). Tin của chính mình / My Documents không xét.
 * Chỉ BÁO (giao diện + Yuyuko), không chặn, không gửi gì cho ai.
 */

const LAP_LAI_MS = 10 * 60000;   // cùng đoạn chat + cùng loại trong 10 phút → chỉ báo một lần
const daBao = new Map();

// So trên chữ đã bỏ dấu, chữ thường. tron(): khớp trọn từ.
const tron = (s) => new RegExp(`(?<![a-z0-9])(?:${s})(?![a-z0-9])`);
const DOI_TIEN = tron('chuyen (?:khoan|tien|gap|giup|ho|qua|vao|truoc|lai)|ck (?:giup|ho|gap|truoc|vao|qua|cho|lai)|muon (?:tien|gap|tam|it)|vay (?:tien|gap|tam|it)|nap (?:tien|the|gap)|ung (?:tien|truoc|gap)|gui (?:tien|gap)|tra (?:tien|truoc)|thanh toan (?:gap|ngay|truoc|giup)|dong (?:tien|quy|phi|hoc phi)|gop (?:tien|quy)|chia tien|banking');
// "mượn" và "muốn" bỏ dấu đều thành "muon" → xét "mượn / vay / ứng" trên chữ gốc; gõ không dấu thì cần chữ về tiền / số đi liền
const VAY_MUON = tron('muon (?:tien|gap|tam|it)|vay (?:tien|gap|tam|it)|ung (?:tien|truoc)|chuyen (?:giup|ho)|ck (?:giup|ho)');
const VAY_MUON_CO_DAU = /(?<![\p{L}])(?:mượn|vay|ứng trước|ứng tiền)(?![\p{L}])/iu;
const VAY_SO = /(?<![a-z])(?:muon|vay) (?:minh |em |to |tao |anh |chi )?\d/;
const CHIA_TIEN = tron('chia tien');
const THE_CHIA_TIEN = /\[chia tien\]|(?<![a-z])(?:yeu cau|the|tao) chia tien(?![a-z])/;
const SO_TIEN = /(?<![a-z0-9])\d+(?:[.,]\d+)?\s*(?:k|ka|nghin|ngan|tr|trieu|cu|d|vnd|dong|usd|\$)(?![a-z0-9])|(?<![\d.,])\d{1,3}(?:[.,]\d{3}){1,4}(?![\d.,])/;
// "gấp" và "gặp" bỏ dấu đều thành "gap" → xét "gấp" trên chữ gốc; gõ không dấu thì chỉ tính khi đi liền chữ về tiền
const GAP_CO_DAU = /(?<![\p{L}])(?:gấp|khẩn cấp|ngay bây giờ|nhanh lên|trong hôm nay)(?![\p{L}])/iu;
const GAP_KHONG_DAU = tron('chuyen gap|ck gap|can gap|gap lam|gap qua|dang can gap|can tien gap');
const NGAN_HANG = tron('stk|so (?:tai khoan|tk)|tai khoan ngan hang|vietcombank|vcb|techcombank|tcb|mb ?bank|mbbank|bidv|agribank|vietinbank|tp ?bank|tpbank|acb|vp ?bank|vpbank|sacombank|hdbank|ocb|shb|seabank|vib|msb|eximbank|lpbank|momo|zalopay|zalo pay|viettel ?money|vnpay|shopeepay');
const DAY_SO = /(?<!\d)\d(?:[ .-]?\d){7,18}(?!\d)/;   // 8–19 chữ số (số tài khoản / số điện thoại ví)
// "mã đề / mã lớp / mã môn / mã QR..." của học sinh không phải OTP
const OTP = /(?<![a-z0-9])otp(?![a-z0-9])|(?<![a-z])(?:ma|code) (?:xac nhan|xac minh|xac thuc|kich hoat|dang nhap|bao mat)|(?<![a-z])(?:gui|doc|chup|cho (?:minh|to|em|anh|chi|tao)|nhan (?:giup|ho)) (?:giup |ho |lai |cai |minh |em |anh |chi )*ma(?![a-z])(?! (?:de|lop|mon|hoc|sv|hs|bai|cau|nhom|phong|qr|so thue|sinh vien|hoc sinh|giam gia))|(?<![a-z])ma (?:gom )?(?:6|4) (?:so|chu so)(?![a-z])/;
const LINK = /https?:\/\/[^\s<>"]+|(?<![@\w])www\.[^\s<>"]+|(?<![@\w.])[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|org|vn|xyz|top|site|online|info|link|click|shop|live|club|icu|vip|cc|io|me|app|store|fun|biz)(?:\.[a-z]{2})?(?:\/[^\s<>"]*)?/;
// Link hay gặp, không tính là lạ: Zalo, Google Docs / Drive / Forms, YouTube, Facebook, Microsoft Teams / Forms
const LINK_QUEN = /^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:zalo\.me|zaloapp\.com|google\.com|forms\.gle|youtube\.com|youtu\.be|facebook\.com|fb\.com|microsoft\.com|office\.com|live\.com|sharepoint\.com|canva\.com|wikipedia\.org|edu\.vn|gov\.vn)(?:[/:?#]|$)/;
const RUT_GON = /(?<![a-z0-9.])(?:bit\.ly|tinyurl\.com|cutt\.ly|shorturl\.at|rb\.gy|is\.gd|t\.ly|tiny\.cc|s\.id|v\.gd|ow\.ly|shorte\.st|bom\.so|t\.co|goo\.su|link1s\.com|urlz\.fr)(?![a-z0-9])/;
const MOI_CHAO = tron('dang nhap|xac minh|xac thuc|cap nhat thong tin|khoa tai khoan|bi khoa|kich hoat|nhan thuong|trung thuong|qua tang|nhan qua|binh chon|vote|mien phi|hoan tien|uu dai|khuyen mai|viec nhe luong cao|kiem tien|dau tu|lai suat|hoa hong|cong tac vien|ctv|nap the|tang the|gift ?code');
const GIAI_TAN = tron('nhom da (?:duoc |bi )?giai tan|da giai tan nhom|nhom nay da (?:duoc |bi )?giai tan|group (?:has been |was )?(?:disbanded|dissolved)');

/**
 * Xét một tin. Trả null nếu không có gì đáng ngờ.
 * @returns {null | { loai: string, muc: 'cao'|'vua'|'tin', lyDo: string, loiKhuyen: string }}
 */
export function xetLuaDao(noiDung, { tuHuy = false, laNhom = false } = {}) {
    const goc = String(noiDung || '').normalize('NFC');
    const t = removeVietnameseTones(goc).replace(/\s+/g, ' ').trim();
    if (t.length < 4) return null;

    if (GIAI_TAN.test(t)) {
        return {
            loai: 'giai_tan', muc: 'tin',
            lyDo: 'Thông báo "nhóm đã được giải tán" — có thể là thông báo GIẢ (lỗi Zalo đang bị lợi dụng)',
            loiKhuyen: 'Nhóm có thể vẫn còn: đừng vội rời nhóm. Trưởng nhóm gửi một tin bất kỳ là nhóm hiện lại; nên bật duyệt thành viên mới.'
        };
    }
    const links = (goc.match(new RegExp(LINK.source, 'gi')) || []).map(s => s.toLowerCase());
    const linkLa = links.filter(l => !LINK_QUEN.test(l));
    // Khử ký tự phân cách ngụy trang giữa các chữ cái đơn ("s.t.k", "V.C.B", "O.T.P", "r.u.t", "o t p")
    const tLien = t
        .replace(/(?<![a-z0-9/])([a-z](?:\s*[._-]\s*[a-z]){1,6})(?=$|\s|[,;:!?()])/g, s => s.replace(/[\s._-]+/g, ''))
        .replace(/(?<![a-z0-9/])([a-z](?: [a-z]){2,5})(?=$|\s|[,;:!?()])/g, s => s.replace(/ /g, ''));
    const vayMuon = VAY_MUON.test(t) || VAY_MUON.test(tLien) || VAY_MUON_CO_DAU.test(goc) || VAY_SO.test(t);
    const coTien = DOI_TIEN.test(t) || DOI_TIEN.test(tLien) || vayMuon;
    const coSoTien = SO_TIEN.test(t);
    const coStk = (NGAN_HANG.test(t) || NGAN_HANG.test(tLien)) && DAY_SO.test(t.replace(/(\d)[ .-](?=\d)/g, '$1'));
    const xacMinh = 'Gọi điện (hoặc gặp trực tiếp) xác minh đúng người thật trước khi chuyển — tài khoản Zalo của người quen có thể đã bị chiếm.';

    if (tuHuy && (linkLa.length || coStk || coTien)) {
        return {
            loai: 'tu_huy', muc: 'cao',
            lyDo: `Tin tự huỷ có ${linkLa.length ? 'link' : coStk ? 'số tài khoản' : 'yêu cầu chuyển tiền'}`,
            loiKhuyen: 'Bot đã lưu chữ của tin làm bằng chứng (xem ở Tra cứu tin). Chụp màn hình nếu còn kịp; đừng bấm link, đừng chuyển tiền.'
        };
    }
    if (OTP.test(t) || OTP.test(tLien)) {
        return { loai: 'otp', muc: 'cao', lyDo: 'Đòi mã OTP / mã xác nhận', loiKhuyen: 'Không bao giờ đưa mã OTP / mã xác nhận cho ai, kể cả người quen hay "nhân viên".' };
    }
    if (coStk && (coTien || coSoTien)) {
        return { loai: 'chuyen_tien', muc: 'cao', lyDo: 'Đòi chuyển tiền vào số tài khoản / ví', loiKhuyen: xacMinh };
    }
    if (THE_CHIA_TIEN.test(t) || (laNhom && CHIA_TIEN.test(t) && coSoTien)) {
        return { loai: 'chia_tien', muc: 'vua', lyDo: 'Thẻ / yêu cầu chia tiền nhóm', loiKhuyen: `Kể cả khi nhóm đang khoá chat, thẻ chia tiền vẫn có thể là giả. ${xacMinh}` };
    }
    if (coTien && coSoTien && (vayMuon || GAP_CO_DAU.test(goc) || GAP_KHONG_DAU.test(t))) {
        return { loai: 'chuyen_tien', muc: 'vua', lyDo: 'Hỏi mượn / giục chuyển tiền', loiKhuyen: xacMinh };
    }
    const rutGon = links.some(l => RUT_GON.test(l)) || RUT_GON.test(t);
    if (linkLa.length && (MOI_CHAO.test(t) || MOI_CHAO.test(tLien) || coTien || coStk)) {
        return { loai: 'link', muc: 'cao', lyDo: 'Link lạ kèm lời mời nhận quà / đăng nhập / xác minh / tiền', loiKhuyen: 'Đừng bấm link, đừng đăng nhập hay nhập mật khẩu / OTP vào trang lạ.' };
    }
    if (rutGon) {
        return { loai: 'link', muc: 'vua', lyDo: 'Link rút gọn (không biết dẫn tới đâu)', loiKhuyen: 'Hỏi lại người gửi link dẫn tới đâu trước khi bấm; đừng đăng nhập hay nhập OTP vào trang lạ.' };
    }
    return null;
}

/**
 * Gọi cho mỗi tin mới (pipeline.js). Có dấu hiệu → ghi vào kho + lịch sử, báo giao diện (+ Yuyuko nếu mức cao).
 * @returns {object|null} kết quả xetLuaDao
 */
export function kiemTraLuaDao(msg, maKho = null, { now = Date.now() } = {}) {
    const cfg = loadConfig().canhBaoLuaDao || {};
    if (cfg.enabled === false || msg.isSelf || msg.kenhCuaToi) return null;
    const kq = xetLuaDao(msg.content, { tuHuy: !!msg.tuHuy, laNhom: !!msg.isGroup });
    if (!kq) return null;
    const chat = khoaDoanChat(msg);
    const nguoi = msg.nguoiGui && msg.nguoiGui !== chat ? msg.nguoiGui : (msg.isGroup ? '' : chat);
    try { if (maKho) danhDauLuaDao(maKho, kq.lyDo); } catch (e) { logger.warn(`[Lừa đảo] Không ghi được vào kho: ${e.message}`); }
    try { danhDauTinLichSu({ doanChat: chat, noiDung: msg.content, guiLuc: msg.guiLuc || null }, { luaDao: kq.lyDo }); } catch { /* chỉ để hiện */ }

    const khoa = `${chat}|${kq.loai}`;
    for (const [k, t] of daBao) if (now - t > LAP_LAI_MS) daBao.delete(k);
    if (daBao.has(khoa)) return kq;
    daBao.set(khoa, now);

    const trich = String(msg.content || '').replace(/\s+/g, ' ').trim();
    const ngan = trich.length > 140 ? `${trich.slice(0, 139)}…` : trich;
    logger.warn(`[Lừa đảo] ${kq.lyDo} — ${chat}${nguoi ? ` · ${nguoi}` : ''}: ${ngan}`);
    if (msg.isTest) return kq;
    bus.emit('notice', {
        kind: kq.loai === 'giai_tan' ? 'giai-tan' : 'lua-dao',
        title: kq.loai === 'giai_tan' ? `ℹ️ ${chat}: thông báo giải tán có thể là giả` : `⚠️ Nghi lừa đảo · ${chat}`,
        body: `${nguoi ? `${nguoi}: ` : ''}“${ngan}” — ${kq.lyDo}. ${kq.loiKhuyen}`,
        at: now
    });
    if (kq.muc === 'cao' && cfg.yuyuko !== false) {
        guiYuyuko('thong_bao', { noi_dung: `Chủ nhân ơi cẩn thận, ${chat} có tin ${kq.lyDo.toLowerCase()} đó. Xác minh trước đã nha.` });
    }
    return kq;
}
