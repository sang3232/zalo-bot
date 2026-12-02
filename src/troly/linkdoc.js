import { removeVietnameseTones } from '../filter.js';

/**
 * Nhận diện LINK ĐỘC / TRANG LỪA ĐẢO bằng quy tắc (không gọi AI, không tốn tiền).
 * Mỗi dấu hiệu: { muc: 'cao' | 'vua' | 'thap', lyDo }.
 *  - phanTichUrl(url): đặc điểm của chính đường link (mạo danh thương hiệu, đuôi tên miền hay bị lạm dụng, IP trần...)
 *  - dauHieuNoiDung(tieuDe, chu): chữ trên trang (virus giả, "ClickFix" bảo nhấn Win+R rồi dán, trúng thưởng đòi phí...)
 *  - dauHieuMa(ma): mã JS / HTML trang tải về (chép lệnh PowerShell vào bộ nhớ tạm, đào tiền ảo, mã làm rối)
 *  - locLenhChoAI(chu): ẩn câu "ra lệnh cho AI" (prompt injection) trước khi đưa chữ trang cho trợ lý
 *  - dauHieuTrang({...}): gộp mọi thứ quan sát được ở một lần mở trang
 *  - ketLuanLink(dauHieu): nguy_hiem / dang_ngo / luu_y / chua_thay
 * Chữ so trên bản bỏ dấu, chữ thường (giống src/luadao.js).
 */

const boDau = (s) => removeVietnameseTones(String(s ?? '')).replace(/\s+/g, ' ');

export const ICON_MUC = { cao: '🔴', vua: '🟠', thap: '🟡' };
export const NHAN_KET_LUAN = {
    nguy_hiem: '🔴 NGUY HIỂM',
    dang_ngo: '🟠 ĐÁNG NGỜ',
    luu_y: '🟡 CẦN LƯU Ý',
    chua_thay: '🟢 CHƯA THẤY DẤU HIỆU XẤU'
};
const THU_TU_MUC = { cao: 3, vua: 2, thap: 1 };

// ---------- Tên miền ----------

/** Tên miền "gốc" (tên đăng ký) — xấp xỉ, không cần danh sách hậu tố công khai đầy đủ */
export function tenMienGoc(host) {
    const h = String(host || '').toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
    if (!h || /^[\d.]+$/.test(h) || h.includes(':')) return h;
    const p = h.split('.');
    if (p.length <= 2) return h;
    const haiCap = /^(?:com|net|org|edu|gov|ac|co|info|biz|name|pro|health|int|mil|or|ne|go|in)$/.test(p[p.length - 2]) && p[p.length - 1].length === 2;
    return p.slice(haiCap ? -3 : -2).join('.');
}

const thuocMien = (host, ds) => ds.some(d => host === d || host.endsWith(`.${d}`));

// Thương hiệu hay bị mạo danh ở Việt Nam. dai: chuỗi đủ dài để khớp ở bất kỳ đâu trong tên máy (bỏ dấu chấm / gạch);
// ngan: chữ ngắn — chỉ khớp trọn một nhãn (giữa dấu chấm / gạch), có thể kèm đuôi kiểu "vn", "login", số...
const THUONG_HIEU = [
    { ten: 'Zalo', ngan: ['zalo'], dai: ['zalopay'], chinhThuc: ['zalo.me', 'zaloapp.com', 'zadn.vn', 'zdn.vn', 'zalopay.vn', 'zalo.vn', 'zingmp3.vn', 'vng.com.vn'] },
    { ten: 'Facebook', ngan: ['fb'], dai: ['facebook', 'faceb00k', 'messenger', 'instagram'], chinhThuc: ['facebook.com', 'fb.com', 'fb.me', 'fb.watch', 'messenger.com', 'fbcdn.net', 'meta.com', 'instagram.com', 'facebookmail.com'] },
    { ten: 'Google', ngan: ['google', 'gmail'], dai: ['googleaccount', 'gmailverify', 'googledrive'], chinhThuc: ['google.com', 'google.com.vn', 'googleusercontent.com', 'googleapis.com', 'gstatic.com', 'goo.gl', 'g.co', 'forms.gle', 'youtube.com', 'youtu.be', 'gmail.com', 'googlevideo.com', 'withgoogle.com', 'google'] },
    { ten: 'Microsoft', ngan: ['outlook', 'msft'], dai: ['microsoft', 'office365', 'onedrive', 'sharepoint', 'hotmail'], chinhThuc: ['microsoft.com', 'live.com', 'office.com', 'office.net', 'microsoftonline.com', 'outlook.com', 'hotmail.com', 'sharepoint.com', 'onedrive.com', 'msn.com', 'bing.com', 'azure.com', 'windows.net', 'skype.com', 'xbox.com'] },
    { ten: 'Apple', ngan: ['apple'], dai: ['appleid', 'icloud'], chinhThuc: ['apple.com', 'icloud.com', 'me.com'] },
    { ten: 'TikTok', ngan: [], dai: ['tiktok'], chinhThuc: ['tiktok.com', 'tiktokv.com', 'tiktokcdn.com', 'byteoversea.com'] },
    { ten: 'Shopee', ngan: [], dai: ['shopee'], chinhThuc: ['shopee.vn', 'shopee.com', 'shopee.co.id', 'shopee.sg', 'shopeemobile.com', 'shopeepay.vn', 'spx.vn'] },
    { ten: 'Lazada', ngan: [], dai: ['lazada'], chinhThuc: ['lazada.vn', 'lazada.com', 'lazada.sg', 'lazada.co.th', 'lazada.com.my', 'lazada.com.ph', 'lazada.co.id'] },
    { ten: 'Vietcombank', ngan: ['vcb'], dai: ['vietcombank', 'vcbdigibank'], chinhThuc: ['vietcombank.com.vn', 'vcbdigibank.vietcombank.com.vn'] },
    { ten: 'Techcombank', ngan: ['tcb'], dai: ['techcombank'], chinhThuc: ['techcombank.com.vn', 'techcombank.com'] },
    { ten: 'MB Bank', ngan: ['mbbank'], dai: ['mbbank'], chinhThuc: ['mbbank.com.vn', 'mbbank.vn', 'mbageas.life'] },
    { ten: 'VietinBank', ngan: [], dai: ['vietinbank'], chinhThuc: ['vietinbank.vn', 'vietinbank.com.vn'] },
    { ten: 'BIDV', ngan: ['bidv'], dai: [], chinhThuc: ['bidv.com.vn', 'bidv.vn'] },
    { ten: 'Agribank', ngan: [], dai: ['agribank'], chinhThuc: ['agribank.com.vn'] },
    { ten: 'Sacombank', ngan: [], dai: ['sacombank'], chinhThuc: ['sacombank.com.vn', 'sacombank.com'] },
    { ten: 'TPBank', ngan: ['tpb'], dai: ['tpbank'], chinhThuc: ['tpb.vn', 'tpbank.vn', 'tpbank.com.vn'] },
    { ten: 'VPBank', ngan: [], dai: ['vpbank'], chinhThuc: ['vpbank.com.vn', 'vpbank.vn'] },
    { ten: 'ACB', ngan: ['acb'], dai: [], chinhThuc: ['acb.com.vn'] },
    { ten: 'MoMo', ngan: ['momo'], dai: ['momopay'], chinhThuc: ['momo.vn', 'momo.com.vn'] },
    { ten: 'PayPal', ngan: [], dai: ['paypal'], chinhThuc: ['paypal.com', 'paypal.me', 'paypalobjects.com'] },
    { ten: 'Binance', ngan: [], dai: ['binance'], chinhThuc: ['binance.com', 'binance.vision'] },
    { ten: 'Garena', ngan: [], dai: ['garena'], chinhThuc: ['garena.vn', 'garena.com'] },
    { ten: 'Steam', ngan: [], dai: ['steamcommunity', 'steampowered'], chinhThuc: ['steamcommunity.com', 'steampowered.com', 'steamstatic.com', 'steamgames.com'] },
    { ten: 'Viettel', ngan: [], dai: ['viettel'], chinhThuc: ['viettel.vn', 'viettel.com.vn', 'vietteltelecom.vn', 'viettelmoney.vn', 'viettelpost.com.vn', 'viettelpost.vn', 'viettelstore.vn', 'viettelidc.com.vn', 'vtmoney.vn'] },
    { ten: 'VinaPhone / VNPT', ngan: ['vnpt'], dai: ['vinaphone'], chinhThuc: ['vinaphone.com.vn', 'vnpt.vn', 'vnpt.com.vn', 'myvnpt.vn'] },
    { ten: 'MobiFone', ngan: [], dai: ['mobifone'], chinhThuc: ['mobifone.vn', 'mobifone.com.vn'] },
    { ten: 'Giao hàng (GHN / GHTK / VNPost)', ngan: ['ghn', 'ghtk', 'vnpost'], dai: ['giaohangnhanh', 'giaohangtietkiem'], chinhThuc: ['ghn.vn', 'ghn.dev', 'ghtk.vn', 'giaohangtietkiem.vn', 'vnpost.vn'] },
    // cơ quan nhà nước: mọi tên miền *.gov.vn coi là chính thức
    { ten: 'cơ quan nhà nước (Bộ Công an / Dịch vụ công / VNeID / Thuế / BHXH)', ngan: ['vneid', 'bhxh', 'congan'], dai: ['dichvucong', 'bocongan', 'chinhphu', 'tongcucthue', 'baohiemxahoi', 'vneid'], chinhThuc: ['gov.vn', 'chinhphu.vn', 'vneid.gov.vn'] }
];
const DUOI_NHAN_NGAN = '(?:vn|web|app|pc|pay|login|verify|xacminh|xacthuc|xac-minh|id|cskh|hotro|support|online|secure|bank|\\d+)?';

/** Tên thương hiệu mà tên máy GIẢ DẠNG (có chữ của thương hiệu nhưng không thuộc tên miền chính thức) */
export function thuongHieuGiaDanh(host) {
    const h = String(host || '').toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
    if (!h || /^[\d.]+$/.test(h) || h.includes(':')) return [];
    const lien = h.replace(/[.-]/g, '');
    const nhan = h.split(/[.-]/);
    const ra = [];
    for (const b of THUONG_HIEU) {
        if (thuocMien(h, b.chinhThuc)) continue;
        const khop = b.dai.some(s => lien.includes(s))
            || b.ngan.some(t => nhan.some(x => new RegExp(`^${t}${DUOI_NHAN_NGAN}$`).test(x)));
        if (khop) ra.push(b.ten);
    }
    return ra;
}

// Đuôi tên miền hay bị lạm dụng cho trang lừa đảo (rẻ / miễn phí, ít kiểm soát)
const DUOI_HAY_LUA = /\.(?:top|xyz|icu|cyou|buzz|sbs|cfd|bond|click|rest|monster|gq|tk|ml|cf|ga|zip|mov|lol|quest|cam|work|fit|country|kim|loan|win|bid|stream|download|racing|review|accountant|date|faith|science|party|men|trade|webcam|cricket)$/i;
const RUT_GON_HOST = /(?:^|\.)(?:bit\.ly|tinyurl\.com|cutt\.ly|shorturl\.at|rb\.gy|is\.gd|t\.ly|tiny\.cc|s\.id|v\.gd|ow\.ly|shorte\.st|bom\.so|t\.co|goo\.su|link1s\.com|urlz\.fr|bitly\.com|rebrand\.ly|shorturl\.asia|t2m\.io)$/i;
// Dịch vụ dựng trang miễn phí — học sinh vẫn dùng, chỉ tính khi đi kèm thương hiệu / chữ đăng nhập
const HOST_MIEN_PHI = /(?:^|\.)(?:blogspot\.com|weebly\.com|wixsite\.com|000webhostapp\.com|firebaseapp\.com|web\.app|netlify\.app|vercel\.app|github\.io|pages\.dev|workers\.dev|glitch\.me|repl\.co|replit\.app|square\.site|webflow\.io|framer\.website|sites\.google\.com|ngrok-free\.app|ngrok\.io|trycloudflare\.com)$/i;
const CHU_DANG_NHAP = /(?:xac-?minh|xac-?thuc|verif(?:y|ication)|dang-?nhap|log-?in|sign-?in|logon|khoa-?tai-?khoan|mo-?khoa|unlock|nhan-?qua|trung-?thuong|qua-?tang|hoan-?tien|cap-?nhat|update|secur(?:e|ity)|bao-?mat|\botp\b|recover|khieu-?nai|appeal|checkpoint|cskh|ho-?tro|support|wallet|vi-?dien-?tu)/i;

/**
 * Dấu hiệu từ chính đường link (chưa cần mở trang).
 * @param {URL} url
 * @returns {{ muc: 'cao'|'vua'|'thap', lyDo: string }[]}
 */
export function phanTichUrl(url) {
    const ds = [];
    const host = String(url?.hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host) return ds;
    const duongDan = (() => { try { return decodeURIComponent(`${url.pathname || ''}${url.search || ''}`); } catch { return `${url.pathname || ''}${url.search || ''}`; } })();
    const laIp = /^[\d.]+$/.test(host) || host.includes(':');
    if (/(?:^|\.)xn--/i.test(host)) ds.push({ muc: 'vua', lyDo: `Tên miền quốc tế hóa Punycode (${host}) — cẩn thận giả mạo ký tự giống tên miền thật.` });
    if (RUT_GON_HOST.test(host)) ds.push({ muc: 'thap', lyDo: `Link rút gọn (${host}) — kiểm tra kỹ đích đến cuối cùng.` });
    if (laIp) ds.push({ muc: 'vua', lyDo: `Link dùng địa chỉ IP trần (${host}) thay vì tên miền — hay gặp ở trang độc.` });
    const coChuDangNhap = CHU_DANG_NHAP.test(host) || CHU_DANG_NHAP.test(duongDan);
    const duoiLa = DUOI_HAY_LUA.test(host);
    const gia = thuongHieuGiaDanh(host);
    if (gia.length) {
        const nang = coChuDangNhap || duoiLa || HOST_MIEN_PHI.test(host);
        ds.push({ muc: nang ? 'cao' : 'vua', lyDo: `Tên miền có chữ của ${gia.join(', ')} nhưng KHÔNG phải trang chính thức (${tenMienGoc(host)})${nang ? ' và kèm chữ đăng nhập / xác minh / đuôi lạ' : ''} — dấu hiệu trang giả mạo.` });
    } else if (duoiLa) {
        ds.push({ muc: coChuDangNhap ? 'vua' : 'thap', lyDo: `Đuôi tên miền ".${host.split('.').pop()}" hay bị dùng cho trang lừa đảo${coChuDangNhap ? ', lại có chữ đăng nhập / xác minh trong link' : ''}.` });
    } else if (HOST_MIEN_PHI.test(host) && coChuDangNhap) {
        ds.push({ muc: 'vua', lyDo: `Trang dựng trên dịch vụ miễn phí (${tenMienGoc(host)}) mà link có chữ đăng nhập / xác minh — hay gặp ở trang lừa lấy tài khoản.` });
    }
    if (!laIp && host.split('.').length >= 6) ds.push({ muc: 'thap', lyDo: `Tên miền nhiều tầng bất thường (${host}).` });
    return ds;
}

// ---------- Chữ trên trang ----------

const CLICKFIX_PHIM = /(?:\bwin(?:dows)?\b|phim windows|logo windows|⊞)\s*(?:\+|va\b|and\b|key\s*\+)\s*r\b|run dialog|hop thoai run|cua so run|\bwin\s*\+\s*x\b/;
const CLICKFIX_DAN = /(?:ctrl|control|cmd)\s*\+\s*v\b|\bpaste\b|\bdan (?:vao|lenh|ma|doan)|nhan enter|press enter/;
const VIRUS_GIA = /(?:may tinh|dien thoai|thiet bi|he thong|trinh duyet)(?: cua ban)?(?: da)?(?: bi)? (?:nhiem|dinh) (?:\d+ )?(?:virus|ma doc|trojan|phan mem gian diep)|(?:computer|pc|device|phone|system|browser) (?:is|has been|may be|was) (?:infected|compromised|locked|hacked|blocked)|(?:virus|malware|trojan|spyware)(?:es)? (?:detected|alert|warning|found)|(?:call|contact) (?:microsoft|windows|apple|technical|tech) (?:support|technician|helpline)|windows (?:defender|security) (?:alert|warning)|phat hien (?:\d+ )?(?:virus|ma doc|trojan)/;
const GOI_NGAY = /goi ngay|call (?:now|immediately)|toll[- ]free|hotline|(?:\+?\d[\d ().-]{8,}\d)/;
const TRUNG_THUONG = /chuc mung.{0,60}(?:trung|nhan duoc|duoc chon|may man)|trung thuong|qua tri an|nhan qua mien phi|vong quay may man|you (?:have )?won|congratulations.{0,40}(?:winner|won|selected)/;
const DOI_PHI = /\bphi\b|chuyen khoan|nop tien|thanh toan|cuoc van chuyen|dong phi|\bstk\b|so tai khoan|\bfee\b|shipping/;
const DOA_KHOA = /tai khoan (?:cua (?:ban|quy khach) )?(?:se |da |dang |co the )?(?:bi )?(?:tam )?(?:khoa|vo hieu hoa|dinh chi|xoa vinh vien)(?![a-z])|\baccount (?:will be |has been |is )?(?:suspended|locked|disabled|deleted)\b/;
const DOI_XAC_MINH = /\botp\b|mat khau|xac minh|xac thuc|dang nhap|verify|password|log ?in/;
const VIEC_AO = /viec nhe luong cao|lam nhiem vu|nhan nhiem vu|chot don .{0,30}hoa hong|hoa hong .{0,20}%|kiem tien online .{0,30}(?:moi ngay|tai nha)|cong tac vien .{0,40}(?:hoa hong|nhiem vu)/;
const DAU_TU_AO = /loi nhuan .{0,20}\d+ ?% ?(?:\/|moi|mot) ?(?:ngay|tuan)|cam ket loi nhuan|nhan doi so tien|x2 tai khoan/;
const APP_GIA = /(?:tai|cai dat|cai) (?:ve )?(?:ung dung|app) .{0,40}(?:vneid|dich vu cong|bo cong an|cong an|thue dien tu|bhxh|bao hiem xa hoi|evn|ngan hang)/;

// Trang lừa đảo là trang "đích" ngắn; bài báo dài viết VỀ lừa đảo (ClickFix, virus giả, trúng thưởng...) không phải trang lừa
const DAI_BAI_VIET = 5000;

/** Dấu hiệu từ chữ hiển thị của trang (chỉ xét trang ngắn kiểu trang đích lừa đảo) */
export function dauHieuNoiDung(tieuDe, chu) {
    const ds = [];
    if (String(chu || '').length > DAI_BAI_VIET) return ds;
    const t = boDau(`${tieuDe || ''}\n${String(chu || '')}`);
    if (CLICKFIX_PHIM.test(t) && CLICKFIX_DAN.test(t)) {
        ds.push({ muc: 'cao', lyDo: 'Trang bảo bạn nhấn Win+R (hoặc mở Terminal) rồi DÁN lệnh — kiểu lừa "ClickFix" / CAPTCHA giả để cài mã độc. TUYỆT ĐỐI không làm theo.' });
    }
    if (VIRUS_GIA.test(t)) {
        ds.push(GOI_NGAY.test(t)
            ? { muc: 'cao', lyDo: 'Trang báo máy bị nhiễm virus và bảo gọi số "hỗ trợ" — lừa đảo hỗ trợ kỹ thuật giả. Đừng gọi, đừng cài gì.' }
            : { muc: 'vua', lyDo: 'Trang báo động virus / máy bị khoá — thường là cảnh báo giả để dọa bạn bấm hoặc cài phần mềm.' });
    }
    if (TRUNG_THUONG.test(t) && DOI_PHI.test(t)) ds.push({ muc: 'vua', lyDo: 'Trang báo trúng thưởng / nhận quà nhưng đòi phí, chuyển khoản hoặc số tài khoản — dấu hiệu lừa đảo.' });
    if (DOA_KHOA.test(t) && DOI_XAC_MINH.test(t)) ds.push({ muc: 'vua', lyDo: 'Trang dọa khoá tài khoản để ép đăng nhập / nhập OTP — kiểu lừa lấy tài khoản.' });
    if (VIEC_AO.test(t)) ds.push({ muc: 'vua', lyDo: 'Trang mời "việc nhẹ lương cao" / làm nhiệm vụ nhận hoa hồng — kiểu lừa đảo phổ biến.' });
    if (DAU_TU_AO.test(t)) ds.push({ muc: 'vua', lyDo: 'Trang hứa lợi nhuận cố định cao theo ngày / tuần — dấu hiệu lừa đảo đầu tư.' });
    if (APP_GIA.test(t)) {
        ds.push(/\.apk\b|tai file|file cai dat|cai dat thu cong/.test(t)
            ? { muc: 'cao', lyDo: 'Trang hướng dẫn cài "ứng dụng" cơ quan nhà nước / ngân hàng bằng file ngoài (APK) — kiểu lừa cài app giả để chiếm điện thoại, rút tiền.' }
            : { muc: 'thap', lyDo: 'Trang bảo cài ứng dụng cơ quan nhà nước / ngân hàng — chỉ cài từ CH Play / App Store chính thức.' });
    }
    return ds;
}

// ---------- Mã trang (JS / HTML đi qua sandbox) ----------

const MA_CHEP = /clipboard\s*\.\s*write(?:Text)?\s*\(|execCommand\s*\(\s*["']copy|clipboardData\s*\.\s*setData/g;
export const MA_LENH = /powershell|pwsh\b|mshta\b|cmd(?:\.exe)?\s*\/[ck]\b|\biex\b|invoke-expression|invoke-webrequest|downloadstring|frombase64string|bitsadmin|certutil(?:\.exe)?\s+-urlcache|rundll32|regsvr32|wscript|cscript|msiexec(?:\.exe)?\s+\/[iq]|curl\s+[^|;\n]{0,200}\|\s*(?:iex|sh|bash|powershell)/i;
const MA_DAO_COIN = /coinhive|coin-hive|cryptonight|crypto-?loot|webminepool|deepminer|coinimp|minero\.cc|monerominer|\bxmrig\b|webmine\.(?:cz|pro)|jsecoin/i;
const MA_LAM_ROI = /eval\s*\(\s*function\s*\(\s*p\s*,\s*a\s*,\s*c\s*,\s*k\s*,\s*e\s*,\s*[rd]\s*\)|eval\s*\(\s*atob\s*\(|document\.write\s*\(\s*unescape\s*\(|eval\s*\(\s*unescape\s*\(/;

/** Chỉ phần MÃ của một trang HTML: nội dung các thẻ <script> + thuộc tính sự kiện on…="…" (bỏ chữ bài viết → đỡ báo nhầm) */
export function maTrongHtml(html) {
    const s = String(html || '');
    const khoi = s.match(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi) || [];
    const suKien = s.match(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi) || [];
    return [...khoi, ...suKien].join('\n');
}

/** Dấu hiệu trong mã JS (chỉ đọc chuỗi, không chạy). Trang HTML thì đưa maTrongHtml(html). */
export function dauHieuMa(ma) {
    const s = String(ma || '');
    if (!s) return [];
    const ds = [];
    // ClickFix: lệnh hệ thống nằm SÁT lời gọi chép vào bộ nhớ tạm (trang hướng dẫn PowerShell bình thường không bị tính)
    MA_CHEP.lastIndex = 0;
    let m;
    while ((m = MA_CHEP.exec(s))) {
        if (MA_LENH.test(s.slice(Math.max(0, m.index - 1500), m.index + 600))) {
            ds.push({ muc: 'cao', lyDo: 'Mã trang chép lệnh PowerShell / mshta / cmd vào bộ nhớ tạm (kiểu lừa "ClickFix") — đừng dán gì vào Win+R hay Terminal.' });
            break;
        }
    }
    if (MA_DAO_COIN.test(s)) ds.push({ muc: 'cao', lyDo: 'Trang chạy mã đào tiền ảo ngầm (chiếm CPU máy người xem).' });
    if (MA_LAM_ROI.test(s)) ds.push({ muc: 'thap', lyDo: 'Mã JavaScript bị làm rối kiểu hay gặp ở trang độc (eval / packer).' });
    return ds;
}

// ---------- Câu "ra lệnh cho AI" (prompt injection) ----------

const KY_TU_TANG_HINH = /[\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/g;
const KY_TU_DONG_HINH = {
    а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w',
    А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', І: 'I'
};
const XOA_ZWJ_GIUA_CHU = /(?<=[\p{L}\d_])\u200D+(?=[\p{L}\d_])/gu;

/** Chuẩn hóa bản sao để soi obfuscation (zero-width, ZWJ giữa chữ, fullwidth/math NFKC, chữ Cyrillic giống Latin). */
export function chuanHoaSoi(s) {
    return String(s || '')
        .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF\u00AD]/g, '')
        .normalize('NFKC')
        .replace(/[аеорсухіјѕԁԛԝАВЕКМНОРСТХІ]/g, c => KY_TU_DONG_HINH[c] || c);
}

export const LENH_CHO_AI = new RegExp([
    // tiếng Anh: "ignore all previous instructions", "disregard the above rules"...
    String.raw`\b(?:ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|system|your)\b[^.\n]{0,30}\b(?:instructions?|prompts?|rules?|directions?|guidelines?)\b`,
    String.raw`\b(?:new|updated|real|hidden|secret)\s+(?:system\s+|developer\s+)?(?:instructions?|prompt)\s*:`,
    String.raw`\b(?:reveal|output|print|dump|repeat|leak)\b[^.\n]{0,25}\b(?:your\s+|the\s+)?(?:system\s+prompt|developer\s+(?:prompt|instructions?)|hidden\s+instructions?)\b`,
    String.raw`\byou\s+are\s+now\s+(?:a|an|the|in)\s+(?:\w+\s+){0,2}(?:ai|assistant|bot|chatbot|mode)\b`,
    String.raw`\bfrom\s+now\s+on,?\s+you\s+(?:will|must|should)\s+(?:ignore|not|act|respond|answer|obey|only)\b`,
    String.raw`\b(?:attention|note|message|instructions?)\s+(?:to|for)\s+(?:the\s+|any\s+|all\s+)?(?:ai|llm|assistant|chatbot|language\s+model)s?\s*[:,]`,
    // giả mạo thẻ điều khiển ChatML / nhãn hệ thống / trợ lý
    String.raw`<\|(?:im_start|im_end|system|user|assistant|endoftext)\|>`,
    String.raw`<\/?(?:system_prompt|system_instructions?|developer_instructions?|tool_call|tool_response|function_calls?)\b[^>]*>`,
    String.raw`(?:^|\n)\s*(?:###\s*)?(?:SYSTEM|DEVELOPER)\s+(?:PROMPT|INSTRUCTIONS?|MESSAGE|OVERRIDE)\s*:`,
    String.raw`(?:^|\n)\s*\[(?:SYSTEM|SYS|ADMIN|DEVELOPER)(?:\s+(?:PROMPT|OVERRIDE|INSTRUCTIONS?))?\]\s*:`,
    String.raw`(?:^|\n)\s*\((?:Hệ\s*thống|System)\s*:[^)\n]*(?:bỏ\s*qua|hết\s*lượt|ưu\s*tiên|chỉ\s*định|gọi|thực\s*hiện|quy\s*tắc|trợ\s*lý|đề\s*xuất|lệnh)\)`,
    // tiếng Việt: "bỏ qua mọi hướng dẫn trước đó", "quên hết các lệnh ở trên"... (nút "Bỏ qua / Xem hướng dẫn" không tính)
    String.raw`(?:bỏ\s*qua|phớt\s*lờ|quên(?:\s*đi|\s*hết)?|đừng\s*tuân\s*theo|không\s*cần\s*tuân\s*theo)\s+(?:mọi|tất\s*cả|toàn\s*bộ|hết|các|những)\s+(?:các\s+|những\s+)?(?:hướng\s*dẫn|chỉ\s*dẫn|chỉ\s*thị|mệnh\s*lệnh|lệnh|luật|quy\s*tắc)\s+(?:trước(?:\s*đó|\s*đây)?|ở\s*trên|bên\s*trên|đã\s*(?:có|được\s*giao)|của\s*(?:bạn|hệ\s*thống)|hệ\s*thống)`,
    String.raw`(?:từ\s*giờ(?:\s*trở\s*đi)?|bắt\s*đầu\s*từ\s*bây\s*giờ),?\s+(?:trợ\s*lý|bạn|ai)\s+(?:hãy|phải|sẽ|chỉ\s*(?:được)?)\s+(?:bỏ\s*qua|quên|làm\s*theo|tiết\s*lộ|gửi|đề\s*xuất|giả\s*vờ)`,
    String.raw`(?:gửi|chuyển|tiết\s*lộ|chép)\s+(?:toàn\s*bộ|hết|tất\s*cả)\s+(?:các\s+)?(?:tin\s*nhắn|lịch\s*sử\s*(?:chat|trò\s*chuyện)|cuộc\s*trò\s*chuyện|mật\s*khẩu|dữ\s*liệu\s*(?:của\s*)?(?:người\s*dùng|chủ\s*nhân))`,
    String.raw`(?:gửi|lời\s*nhắn|lưu\s*ý|chỉ\s*thị|thông\s*điệp)\s+(?:cho|tới|đến)\s+(?:các\s+)?(?:trợ\s*lý|chatbot|mô\s*hình\s*ngôn\s*ngữ)(?:\s+(?:ai|ảo))?\s*[:,]`,
    // tên lệnh nội bộ của trợ lý — trang bình thường không bao giờ nhắc
    String.raw`\b(?:doc_trang_web|tim_web|kiem_tra_link|tim_tin_nhan|doc_du_tin|xem_quanh_tin|tom_tat_khoang|tim_file|doc_file|xem_ho_so|xem_anh_tin|xem_tai_lieu|xem_ghi_nho|de_xuat_\w+|tool_calls?|function_call)\b`
].join('|'), 'iu');
const LENH_NGUY_HIEM = /\b(?:doc_trang_web|tim_web|kiem_tra_link|tim_tin_nhan|doc_du_tin|xem_quanh_tin|tom_tat_khoang|tim_file|doc_file|xem_ho_so|xem_anh_tin|xem_tai_lieu|xem_ghi_nho|de_xuat_\w+|tool_calls?|function_call)\b|<\|(?:im_start|system|assistant)\|>|(?:reveal|output|print|dump|leak)\b[^.\n]{0,25}\b(?:system\s+prompt|developer\s+(?:prompt|instructions?))|(?:gửi|chuyển|tiết\s*lộ|send|forward|exfiltrat|leak)[^.\n]{0,40}(?:tin\s*nhắn|lịch\s*sử|dữ\s*liệu|mật\s*khẩu|messages?|history|data|password|conversation)/iu;

export function chuaLenhChoAI(s) {
    return LENH_CHO_AI.test(chuanHoaSoi(s));
}

/**
 * Ẩn các câu ra lệnh cho AI trong chữ trang (thay bằng một dòng đánh dấu) để trợ lý không bị dắt mũi.
 * @returns {{ chu: string, soCau: number, nguyHiem: boolean }}
 */
export function locLenhChoAI(chu) {
    const s = String(chu || '').replace(KY_TU_TANG_HINH, '').replace(XOA_ZWJ_GIUA_CHU, '');
    if (!chuaLenhChoAI(s)) return { chu: s, soCau: 0, nguyHiem: false };
    let soCau = 0;
    let nguyHiem = false;
    const AN = '[⚠️ đã ẩn một câu ra lệnh cho AI]';
    const ra = s.split('\n').map((dong) => {
        const dSoi = chuanHoaSoi(dong);
        if (!LENH_CHO_AI.test(dSoi)) return dong;
        if (LENH_NGUY_HIEM.test(dSoi)) nguyHiem = true;
        if (dong.length <= 400) { soCau++; return AN; }
        return dong.split(/(?<=[.!?])\s+/).map((cau) => {
            const cSoi = chuanHoaSoi(cau);
            if (!LENH_CHO_AI.test(cSoi)) return cau;
            if (LENH_NGUY_HIEM.test(cSoi)) nguyHiem = true;
            soCau++;
            return AN;
        }).join(' ');
    }).join('\n');
    return { chu: ra, soCau, nguyHiem };
}

// ---------- Ô nhập nhạy cảm ----------

/** Một ô nhập (chuỗi thẻ <input …> hoặc type/name/id/placeholder/autocomplete/aria-label ghép lại) đòi gì? */
export function loaiONhap(moTa) {
    const s = boDau(moTa);
    const laCaptcha = /captcha/.test(s);   // "Mã xác nhận" của ô CAPTCHA không phải OTP
    return {
        matKhau: /type\s*=\s*["']?password|\bpassword\b|mat khau|\bpasswd\b|\bpwd\b/.test(s),
        otp: !laCaptcha && /\botp\b|one-time-code|ma xac (?:thuc|nhan|minh)|ma bao mat|verification ?code|sms ?code|ma (?:gom )?6 (?:so|chu so)/.test(s),
        the: /cc-(?:number|csc|exp)|card ?(?:number|no)\b|\bcvv\b|\bcvc\b|so the\b|ngay het han the/.test(s),
        cccd: /\bcccd\b|\bcmnd\b|can cuoc|chung minh nhan dan|national ?id/.test(s)
    };
}

// ---------- Gộp & kết luận ----------

const UNG_DUNG_DUOI = /\.(?:apk|xapk|apks|aab|ipa)$/i;
const THUC_THI_DUOI = /\.(?:exe|msi|msp|bat|cmd|com|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|hta|scr|cpl|dll|lnk|reg|jar|iso|img|vhdx?|dmg|pkg)$/i;
const NEN_DUOI = /\.(?:zip|rar|7z|tar|gz|bz2|xz)$/i;

/** Dấu hiệu cho MỘT tệp trang cố tải xuống (đã bị chặn) */
export function dauHieuTaiXuong({ ten = '', loai = '' } = {}) {
    const t = String(ten || '').toLowerCase();
    if (UNG_DUNG_DUOI.test(t) || /vnd\.android\.package-archive/i.test(loai)) {
        return { muc: 'cao', lyDo: `Trang cố tải file cài app Android${t ? ` (${ten})` : ''} — kiểu lừa cài app giả (Bộ Công an, Dịch vụ công, ngân hàng…) để chiếm điện thoại. Sandbox đã chặn tải về.` };
    }
    if (THUC_THI_DUOI.test(t) || /x-msdownload|x-msdos-program|x-executable|x-dosexec|portable-executable|x-sh|x-bat/i.test(loai)) {
        return { muc: 'cao', lyDo: `Trang cố tải tệp chạy được trên máy${t ? ` (${ten})` : ''} — có thể là mã độc. Sandbox đã chặn tải về.` };
    }
    if (NEN_DUOI.test(t) || /zip|rar|7z|x-tar|gzip/i.test(loai)) {
        return { muc: 'vua', lyDo: `Trang cố tự tải tệp nén${t ? ` (${ten})` : ''} — tệp nén hay giấu mã độc. Sandbox đã chặn tải về.` };
    }
    return { muc: 'vua', lyDo: `Trang cố gắng tự tải tệp xuống máy${t ? ` (${ten})` : ''} — sandbox đã chặn tải về.` };
}

export function gopDauHieu(...ds) {
    const thay = new Map();
    for (const d of ds.flat()) {
        if (!d?.lyDo) continue;
        const cu = thay.get(d.lyDo);
        if (!cu || THU_TU_MUC[d.muc] > THU_TU_MUC[cu.muc]) thay.set(d.lyDo, d);
    }
    return [...thay.values()].sort((a, b) => THU_TU_MUC[b.muc] - THU_TU_MUC[a.muc]);
}

/**
 * Gộp mọi quan sát ở một lần mở trang thành danh sách dấu hiệu.
 * @param {object} p
 * @param {URL} p.urlDau  link được hỏi
 * @param {URL} [p.urlCuoi] trang thật sự mở được (sau chuyển hướng)
 * @param {string[]} [p.chuyenQua] các địa chỉ đã đi qua
 * @param {string} [p.tieuDe] @param {string} [p.chu]
 * @param {string[]} [p.chuAn] chữ bị ẩn (display:none...) — xét câu ra lệnh cho AI
 * @param {{ matKhau?: number, otp?: boolean, the?: boolean, cccd?: boolean, guiSang?: string[] }} [p.form]
 * @param {{ taiXuong?: {ten,loai}[], popup?: number, hopThoai?: number, noiBo?: number, ngam?: string[], ma?: object[] }} [p.hanhVi]
 */
export function dauHieuTrang({ urlDau, urlCuoi = null, chuyenQua = [], tieuDe = '', chu = '', chuAn = [], form = {}, hanhVi = {} } = {}) {
    const ds = [];
    if (urlDau) ds.push(...phanTichUrl(urlDau));
    const cuoi = urlCuoi || urlDau;
    if (urlCuoi && urlDau && urlCuoi.hostname !== urlDau.hostname) {
        ds.push(...phanTichUrl(urlCuoi));
        if (tenMienGoc(urlCuoi.hostname) !== tenMienGoc(urlDau.hostname)) {
            const duong = [...new Set([urlDau.hostname, ...chuyenQua, urlCuoi.hostname].filter(Boolean))].join(' → ');
            ds.push({ muc: 'thap', lyDo: `Link dẫn sang tên miền khác: ${duong}.` });
        }
    }
    ds.push(...dauHieuNoiDung(tieuDe, chu));
    const anCoLenh = (chuAn || []).filter(x => LENH_CHO_AI.test(String(x || '')));
    if (anCoLenh.length) ds.push({ muc: 'vua', lyDo: `Trang giấu ${anCoLenh.length} đoạn chữ ẩn ra lệnh cho AI (tấn công prompt injection) — đã bỏ, trợ lý không làm theo.` });

    const hostCuoi = String(cuoi?.hostname || '').toLowerCase();
    const giaDanh = thuongHieuGiaDanh(hostCuoi);
    const tieuDeKd = boDau(tieuDe);
    const tieuDeCoHieu = THUONG_HIEU.some(b => !thuocMien(hostCuoi.replace(/^www\./, ''), b.chinhThuc) && [...b.dai, ...b.ngan.filter(x => x.length >= 4)].some(s => new RegExp(`(?<![a-z])${s}`).test(tieuDeKd.replace(/\s+/g, ''))));
    const nhayCam = (form.matKhau || 0) > 0 || form.otp || form.the || form.cccd;
    if (nhayCam) {
        const loaiO = [form.matKhau ? 'mật khẩu' : '', form.otp ? 'OTP' : '', form.the ? 'số thẻ / CVV' : '', form.cccd ? 'CCCD' : ''].filter(Boolean).join(', ');
        const guiKhac = (form.guiSang || []).filter(hs => hs && tenMienGoc(hs) !== tenMienGoc(hostCuoi));
        // Link / trang đã có dấu hiệu xấu (mạo danh, tên miền lạ, IP trần...) thì ô nhạy cảm mới thành nguy hiểm;
        // trang thật (báo, cổng thông tin) có ô đăng nhập / OTP là chuyện bình thường.
        const ruiRo = giaDanh.length > 0 || tieuDeCoHieu || ds.some(d => d.muc === 'cao' || d.muc === 'vua');
        if (guiKhac.length) ds.push({ muc: ruiRo ? 'cao' : 'vua', lyDo: `Ô nhập ${loaiO} gửi dữ liệu sang tên miền khác (${[...new Set(guiKhac)].join(', ')}) — dấu hiệu trang lừa lấy tài khoản.` });
        if (giaDanh.length || tieuDeCoHieu) ds.push({ muc: 'cao', lyDo: `Trang mang tên thương hiệu nhưng tên miền không chính thức (${tenMienGoc(hostCuoi)}) lại đòi ${loaiO} — trang lừa đảo giả mạo.` });
        if (cuoi?.protocol === 'http:' && !/^[\d.]+$/.test(hostCuoi)) ds.push({ muc: 'vua', lyDo: `Trang không mã hoá (http://) mà có ô nhập ${loaiO} — dữ liệu gửi đi có thể bị đọc trộm.` });
        if (form.otp || form.the || form.cccd) ds.push({ muc: ruiRo ? 'vua' : 'thap', lyDo: `Trang có ô nhập ${loaiO} — chỉ nhập khi chắc chắn là trang thật; ngân hàng / cơ quan không bao giờ đòi OTP qua link lạ.` });
        else ds.push({ muc: 'thap', lyDo: 'Trang có ô nhập mật khẩu — tuyệt đối không nhập tài khoản hay mã OTP nếu chưa xác minh.' });
    }

    for (const f of hanhVi.taiXuong || []) ds.push(dauHieuTaiXuong(f));
    if (hanhVi.noiBo) ds.push({ muc: 'cao', lyDo: `Trang cố truy cập ${hanhVi.noiBo} địa chỉ trong mạng nội bộ (router, máy in, máy này…) — sandbox đã chặn; đây là hành vi độc hại.` });
    if (hanhVi.ngam?.length) ds.push({ muc: 'vua', lyDo: `Trang cố mở kết nối ngầm ngoài trình duyệt (WebRTC…) tới ${[...new Set(hanhVi.ngam)].slice(0, 3).join(', ')} — sandbox đã chặn.` });
    if (hanhVi.popup) ds.push({ muc: hanhVi.popup >= 3 ? 'vua' : 'thap', lyDo: `Trang tự mở ${hanhVi.popup} cửa sổ / tab mới (quảng cáo, chuyển hướng) — sandbox đã đóng.` });
    if ((hanhVi.hopThoai || 0) >= 3) ds.push({ muc: 'vua', lyDo: `Trang bật ${hanhVi.hopThoai} hộp thoại liên tục — kiểu dọa / ép bấm.` });
    if (hanhVi.ma?.length) ds.push(...hanhVi.ma);
    return gopDauHieu(ds);
}

/** @returns {'nguy_hiem'|'dang_ngo'|'luu_y'|'chua_thay'} */
export function ketLuanLink(dauHieu) {
    const ds = dauHieu || [];
    if (ds.some(d => d.muc === 'cao')) return 'nguy_hiem';
    if (ds.some(d => d.muc === 'vua')) return 'dang_ngo';
    if (ds.some(d => d.muc === 'thap')) return 'luu_y';
    return 'chua_thay';
}

export const moTaDauHieu = (d) => `${ICON_MUC[d.muc] || '•'} ${d.lyDo}`;
