import { listTasks, createTask, updateTask } from './tasks.js';
import { listHoSo } from './hoso.js';
import { loadConfig } from './config.js';
import { removeVietnameseTones } from './filter.js';
import { logger } from './logger.js';

/**
 * Quản lý ngày lễ, kỳ nghỉ và chuyển đổi Âm lịch / Dương lịch.
 * Tự động thêm ngày lễ vào lịch theo vị trí của người dùng (mặc định Việt Nam).
 * Cung cấp ngữ cảnh ngày lễ / kỳ nghỉ làm gợi ý cho AI lập kế hoạch, nhắc việc, bản tin và lọc đùa giỡn.
 */

const PI = Math.PI;
const pad = n => String(n).padStart(2, '0');

// ================= 1. Thuật toán Âm lịch Việt Nam (Múi giờ UTC+7) =================

function jdFromDate(dd, mm, yy) {
    const a = Math.floor((14 - mm) / 12);
    const y = yy + 4800 - a;
    const m = mm + 12 * a - 3;
    let jd = dd + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - Math.floor(y / 100) + Math.floor(y / 400) - 32045;
    if (jd < 2299161) jd = dd + Math.floor((153 * m + 2) / 5) + 365 * y + Math.floor(y / 4) - 32083;
    return jd;
}

function jdToDate(jd) {
    let a, b, c, d, e, m;
    if (jd > 2299160) {
        a = jd + 32044;
        b = Math.floor((4 * a + 3) / 146097);
        c = a - Math.floor((146097 * b) / 4);
    } else {
        b = 0;
        c = jd + 32082;
    }
    d = Math.floor((4 * c + 3) / 1461);
    e = c - Math.floor((1461 * d) / 4);
    m = Math.floor((5 * e + 2) / 153);
    const day = e - Math.floor((153 * m + 2) / 5) + 1;
    const month = m + 3 - 12 * Math.floor(m / 10);
    const year = 100 * b + d - 4800 + Math.floor(m / 10);
    return [day, month, year];
}

function getNewMoonDay(k, timeZone = 7) {
    const T = k / 1236.85;
    const T2 = T * T;
    const T3 = T2 * T;
    const dr = PI / 180;
    let Jd1 = 2415020.75933 + 29.53058868 * k + 0.0001178 * T2 - 0.000000155 * T3;
    Jd1 += 0.00033 * Math.sin((166.56 + 132.87 * T - 0.009173 * T2) * dr);
    const M = 359.2242 + 29.10535608 * k - 0.0000333 * T2 - 0.00000347 * T3;
    const Mpr = 306.0253 + 385.81691806 * k + 0.0107306 * T2 + 0.00001236 * T3;
    const F = 21.2964 + 390.67050646 * k - 0.0016528 * T2 - 0.00000239 * T3;
    let C1 = (0.1734 - 0.000393 * T) * Math.sin(M * dr) + 0.0021 * Math.sin(2 * dr * M);
    C1 -= 0.4068 * Math.sin(Mpr * dr) + 0.0161 * Math.sin(2 * dr * Mpr);
    C1 -= 0.0004 * Math.sin(3 * dr * Mpr);
    C1 += 0.0104 * Math.sin(2 * dr * F) - 0.0051 * Math.sin((M + Mpr) * dr);
    C1 -= 0.0074 * Math.sin((M - Mpr) * dr) + 0.0004 * Math.sin((2 * F + M) * dr);
    C1 -= 0.0004 * Math.sin((2 * F - M) * dr) - 0.0006 * Math.sin((2 * F + Mpr) * dr);
    C1 += 0.0010 * Math.sin((2 * F - Mpr) * dr) + 0.0005 * Math.sin((2 * Mpr + M) * dr);
    const deltat = (T < -11) ? 0.001 + 0.000839 * T + 0.0002261 * T2 - 0.00000845 * T3 - 0.000000081 * T * T3 : -0.000078 + 0.000192 * T + 0.000523 * T2;
    return Math.floor(Jd1 + C1 - deltat + 0.5 + timeZone / 24);
}

function getSunLongitude(dayNumber, timeZone = 7) {
    const T = (dayNumber - 2451545.5 - timeZone / 24) / 36525;
    const dr = PI / 180;
    const M = 357.52910 + 35999.05030 * T - 0.0001559 * T * T;
    const L0 = 280.46645 + 36000.76983 * T;
    let DL = (1.914600 - 0.004817 * T) * Math.sin(dr * M);
    DL += (0.019993 - 0.000101 * T) * Math.sin(dr * 2 * M) + 0.000290 * Math.sin(dr * 3 * M);
    let L = (L0 + DL) * dr;
    L = L - PI * 2 * Math.floor(L / (PI * 2));
    return Math.floor(L / (PI / 6));
}

function getLunarMonth11(yy, timeZone = 7) {
    let off = jdFromDate(31, 12, yy) - 2415021;
    let k = Math.floor(off / 29.530588853);
    let nm = getNewMoonDay(k, timeZone);
    let sunLong = getSunLongitude(nm, timeZone);
    if (sunLong >= 9) nm = getNewMoonDay(k - 1, timeZone);
    return nm;
}

function getLeapMonthOffset(a11, timeZone = 7) {
    let k = Math.floor((a11 - 2415021.076998695) / 29.530588853 + 0.5);
    let last = 0, i = 1;
    let arc = getSunLongitude(getNewMoonDay(k + i, timeZone), timeZone);
    do {
        last = arc;
        i++;
        arc = getSunLongitude(getNewMoonDay(k + i, timeZone), timeZone);
    } while (arc !== last && i < 14);
    return i - 1;
}

export function convertSolar2Lunar(dd, mm, yy, timeZone = 7) {
    const dayNumber = jdFromDate(dd, mm, yy);
    const k = Math.floor((dayNumber - 2415021.076998695) / 29.530588853);
    let monthStart = getNewMoonDay(k + 1, timeZone);
    if (monthStart > dayNumber) monthStart = getNewMoonDay(k, timeZone);
    let a11 = getLunarMonth11(yy, timeZone);
    let b11 = a11;
    let lunarYear;
    if (a11 >= monthStart) {
        lunarYear = yy;
        a11 = getLunarMonth11(yy - 1, timeZone);
    } else {
        lunarYear = yy + 1;
        b11 = getLunarMonth11(yy + 1, timeZone);
    }
    const lunarDay = dayNumber - monthStart + 1;
    const diff = Math.floor((monthStart - a11) / 29);
    let lunarLeap = 0, lunarMonth = diff + 11;
    if (b11 - a11 > 365) {
        const leapMonthDiff = getLeapMonthOffset(a11, timeZone);
        if (diff >= leapMonthDiff) {
            lunarMonth = diff + 10;
            if (diff === leapMonthDiff) lunarLeap = 1;
        }
    }
    if (lunarMonth > 12) lunarMonth = lunarMonth - 12;
    if (lunarMonth >= 11 && diff < 4) lunarYear -= 1;
    return [lunarDay, lunarMonth, lunarYear, lunarLeap];
}

export function convertLunar2Solar(lunarDay, lunarMonth, lunarYear, lunarLeap = 0, timeZone = 7) {
    let a11;
    if (lunarMonth < 11) a11 = getLunarMonth11(lunarYear - 1, timeZone);
    else a11 = getLunarMonth11(lunarYear, timeZone);
    let b11 = getLunarMonth11(lunarYear, timeZone);
    let k = Math.floor((a11 - 2415021.076998695) / 29.530588853 + 0.5);
    let off = lunarMonth - 11;
    if (off < 0) off += 12;
    if (b11 - a11 > 365) {
        const leapOff = getLeapMonthOffset(a11, timeZone);
        let leapMonth = leapOff - 2;
        if (leapMonth < 0) leapMonth += 12;
        if (lunarLeap !== 0 && lunarMonth !== leapMonth) return [0, 0, 0];
        if (lunarLeap !== 0 || off >= leapOff) off += 1;
    }
    const monthStart = getNewMoonDay(k + off, timeZone);
    return jdToDate(monthStart + lunarDay - 1);
}

const CAN = ['Giáp', 'Ất', 'Bính', 'Đinh', 'Mậu', 'Kỷ', 'Canh', 'Tân', 'Nhâm', 'Quý'];
const CHI = ['Tý', 'Sửu', 'Dần', 'Mão', 'Thìn', 'Tỵ', 'Ngọ', 'Mùi', 'Thân', 'Dậu', 'Tuất', 'Hợi'];

export function tinhCanChi(nam) {
    const y = Number(nam);
    if (!y) return '';
    return `${CAN[(y + 6) % 10]} ${CHI[(y + 8) % 12]}`;
}

const toIso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

// ================= 2. Xác định vị trí người dùng =================

const TINH_THANH_VN = [
    { ten: 'Hà Nội', regex: /\b(?:ha\s*noi|hn|thu\s*do)\b/i },
    { ten: 'TP. Hồ Chí Minh', regex: /\b(?:ho\s*chi\s*minh|tphcm|hcm|sai\s*gon|sg)\b/i },
    { ten: 'Đà Nẵng', regex: /\b(?:da\s*nang|danang)\b/i },
    { ten: 'Hải Phòng', regex: /\b(?:hai\s*phong)\b/i },
    { ten: 'Cần Thơ', regex: /\b(?:can\s*tho)\b/i },
    { ten: 'Huế', regex: /\b(?:hue|thua\s*thien\s*hue)\b/i },
    { ten: 'Nha Trang', regex: /\b(?:nha\s*trang|khanh\s*hoa)\b/i },
    { ten: 'Quảng Ninh', regex: /\b(?:quang\s*ninh|ha\s*long)\b/i },
    { ten: 'Bình Dương', regex: /\b(?:binh\s*duong)\b/i },
    { ten: 'Đồng Nai', regex: /\b(?:dong\s*nai|bien\s*hoa)\b/i }
];

export function layViTriNguoiDung() {
    // 1. Hồ sơ Chủ nhân (ưu tiên cao nhất nếu đã được Chủ nhân duyệt)
    try {
        const hoSoToi = listHoSo({ loai: 'toi' });
        for (const item of hoSoToi) {
            const raw = `${item.ten || ''} ${item.noiDung || ''}`;
            const clean = removeVietnameseTones(raw).toLowerCase();
            if (/\b(?:viet\s*nam|vn|vietnam)\b/.test(clean)) {
                let tinh = '';
                for (const t of TINH_THANH_VN) {
                    if (t.regex.test(clean)) { tinh = t.ten; break; }
                }
                return { quocGia: 'VN', tenQuocGia: 'Việt Nam', tinhThanh: tinh, nguon: 'hoso' };
            }
            if (/\b(?:nhat\s*ban|japan|tokyo|jp)\b/.test(clean)) return { quocGia: 'JP', tenQuocGia: 'Nhật Bản', tinhThanh: '', nguon: 'hoso' };
            if (/\b(?:hoa\s*ky|my|usa|us|america)\b/.test(clean)) return { quocGia: 'US', tenQuocGia: 'Hoa Kỳ', tinhThanh: '', nguon: 'hoso' };
            if (/\b(?:anh|uk|england|london|gb)\b/.test(clean)) return { quocGia: 'GB', tenQuocGia: 'Vương quốc Anh', tinhThanh: '', nguon: 'hoso' };
        }
    } catch {
        // Kho / hồ sơ chưa khởi tạo
    }

    // 2. Cấu hình bot
    const cfg = loadConfig()?.ngayLe || {};
    if (cfg.quocGia) {
        return {
            quocGia: String(cfg.quocGia).toUpperCase(),
            tenQuocGia: cfg.quocGia.toUpperCase() === 'VN' ? 'Việt Nam' : cfg.quocGia,
            tinhThanh: cfg.tinhThanh || '',
            nguon: 'config'
        };
    }

    // 3. Múi giờ hệ thống
    try {
        const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
        if (/Ho_Chi_Minh|Saigon/i.test(tz)) return { quocGia: 'VN', tenQuocGia: 'Việt Nam', tinhThanh: '', nguon: 'he_thong' };
        if (/Tokyo/i.test(tz)) return { quocGia: 'JP', tenQuocGia: 'Nhật Bản', tinhThanh: '', nguon: 'he_thong' };
        if (/New_York|Los_Angeles|Chicago|America/i.test(tz)) return { quocGia: 'US', tenQuocGia: 'Hoa Kỳ', tinhThanh: '', nguon: 'he_thong' };
        if (/London/i.test(tz)) return { quocGia: 'GB', tenQuocGia: 'Vương quốc Anh', tinhThanh: '', nguon: 'he_thong' };
    } catch {}

    return { quocGia: 'VN', tenQuocGia: 'Việt Nam', tinhThanh: '', nguon: 'mac_dinh' };
}

// ================= 3. Danh mục & tính toán ngày lễ =================

/**
 * Tính tất cả ngày lễ trong năm theo vị trí quốc gia và tỉnh thành.
 */
export function tinhNgayLeTrongNam(nam, { quocGia = 'VN', tinhThanh = '', baoGomTruyenThong = true } = {}) {
    const y = Number(nam) || new Date().getFullYear();
    const qg = String(quocGia || 'VN').toUpperCase();
    const danhSach = [];

    if (qg === 'VN') {
        const canChi = tinhCanChi(y);

        // --- A. Nghỉ lễ chính thức (Điều 112 Bộ luật Lao động 2019) ---
        // 1. Tết Dương lịch (1 ngày)
        danhSach.push({
            maLe: 'tet_duong_lich',
            title: `🎉 Tết Dương lịch ${y}`,
            due: toIso(y, 1, 1),
            laNgayNghi: true,
            loai: 'chinh_thuc',
            quocGia: 'VN',
            nam: y,
            note: 'Nghỉ Tết Dương lịch 1 ngày (theo Điều 112 Bộ luật Lao động).'
        });

        // 2. Tết Nguyên Đán (thường 5 ngày nghỉ chính thức)
        const [dM1, mM1, yM1] = convertLunar2Solar(1, 1, y);
        const dateM1 = new Date(yM1, mM1 - 1, dM1);
        const dateGiaoThua = new Date(dateM1.getTime() - 86400000); // 29 hoặc 30 tháng Chạp năm trước
        const dateM4 = new Date(dateM1.getTime() + 3 * 86400000);   // Mùng 4 Tết (5 ngày: Giao thừa, M1, M2, M3, M4)
        
        danhSach.push({
            maLe: 'tet_nguyen_dan',
            title: `🎉 Tết Nguyên Đán ${canChi} ${y}`,
            due: toIso(dateGiaoThua.getFullYear(), dateGiaoThua.getMonth() + 1, dateGiaoThua.getDate()),
            dueEnd: toIso(dateM4.getFullYear(), dateM4.getMonth() + 1, dateM4.getDate()),
            laNgayNghi: true,
            loai: 'chinh_thuc',
            quocGia: 'VN',
            nam: y,
            amLich: `29/12 ÂL (năm cũ) – 04/01 ÂL (${canChi})`,
            note: `Kỳ nghỉ Tết Nguyên Đán cổ truyền (${canChi}). Nghỉ 5 ngày chính thức theo Bộ luật Lao động.`
        });

        // 3. Giỗ Tổ Hùng Vương (10/03 Âm lịch)
        const [dGioTo, mGioTo, yGioTo] = convertLunar2Solar(10, 3, y);
        danhSach.push({
            maLe: 'gio_to_hung_vuong',
            title: `🎉 Giỗ Tổ Hùng Vương (10/3 ÂL)`,
            due: toIso(yGioTo, mGioTo, dGioTo),
            laNgayNghi: true,
            loai: 'chinh_thuc',
            quocGia: 'VN',
            nam: y,
            amLich: '10/03 ÂL',
            note: 'Giỗ Tổ Hùng Vương (10/3 Âm lịch). Nghỉ 1 ngày chính thức theo Bộ luật Lao động.'
        });

        // 4. Ngày Chiến thắng / Giải phóng miền Nam (30/04)
        danhSach.push({
            maLe: 'giai_phong_mien_nam',
            title: '🎉 Ngày Giải phóng miền Nam (30/4)',
            due: toIso(y, 4, 30),
            laNgayNghi: true,
            loai: 'chinh_thuc',
            quocGia: 'VN',
            nam: y,
            note: 'Kỷ niệm Ngày Giải phóng miền Nam, Thống nhất đất nước (30/4). Nghỉ chính thức.'
        });

        // 5. Ngày Quốc tế Lao động (01/05)
        danhSach.push({
            maLe: 'quoc_te_lao_dong',
            title: '🎉 Ngày Quốc tế Lao động (1/5)',
            due: toIso(y, 5, 1),
            laNgayNghi: true,
            loai: 'chinh_thuc',
            quocGia: 'VN',
            nam: y,
            note: 'Kỷ niệm Ngày Quốc tế Lao động (1/5). Nghỉ chính thức.'
        });

        // 6. Quốc khánh nước CHXHCN Việt Nam (02/09)
        danhSach.push({
            maLe: 'quoc_khanh',
            title: '🎉 Quốc khánh Việt Nam (2/9)',
            due: toIso(y, 9, 1),
            dueEnd: toIso(y, 9, 2),
            laNgayNghi: true,
            loai: 'chinh_thuc',
            quocGia: 'VN',
            nam: y,
            note: 'Kỷ niệm Ngày Quốc khánh Việt Nam (2/9). Nghỉ 2 ngày chính thức theo Bộ luật Lao động 2019.'
        });

        // --- B. Ngày lễ văn hóa & truyền thống kỷ niệm ---
        if (baoGomTruyenThong) {
            // Tết Nguyên Tiêu / Rằm tháng Giêng (15/01 ÂL)
            const [dNT, mNT, yNT] = convertLunar2Solar(15, 1, y);
            danhSach.push({
                maLe: 'ram_thang_gieng',
                title: '🏮 Rằm tháng Giêng (Tết Nguyên Tiêu)',
                due: toIso(yNT, mNT, dNT),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                amLich: '15/01 ÂL',
                note: 'Tết Nguyên Tiêu (Rằm tháng Giêng âm lịch).'
            });

            // Ngày Thầy thuốc Việt Nam (27/02)
            danhSach.push({
                maLe: 'thay_thuoc_vn',
                title: '🩺 Ngày Thầy thuốc Việt Nam (27/2)',
                due: toIso(y, 2, 27),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Thầy thuốc Việt Nam.'
            });

            // Quốc tế Phụ nữ (08/03)
            danhSach.push({
                maLe: 'quoc_te_phu_nu',
                title: '💐 Ngày Quốc tế Phụ nữ (8/3)',
                due: toIso(y, 3, 8),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Quốc tế Phụ nữ (8/3).'
            });

            // Ngày Thành lập Đoàn TNCS Hồ Chí Minh (26/03)
            danhSach.push({
                maLe: 'thanh_lap_doan',
                title: '⭐ Ngày Thành lập Đoàn TNCS Hồ Chí Minh (26/3)',
                due: toIso(y, 3, 26),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Thành lập Đoàn TNCS Hồ Chí Minh (26/3).'
            });

            // Tết Đoan Ngọ (05/05 ÂL)
            const [dDN, mDN, yDN] = convertLunar2Solar(5, 5, y);
            danhSach.push({
                maLe: 'tet_doan_ngo',
                title: '🍃 Tết Đoan Ngọ (5/5 ÂL)',
                due: toIso(yDN, mDN, dDN),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                amLich: '05/05 ÂL',
                note: 'Tết Đoan Ngọ (mùng 5 tháng 5 Âm lịch, ngày giết sâu bọ).'
            });

            // Quốc tế Thiếu nhi (01/06)
            danhSach.push({
                maLe: 'quoc_te_thieu_nhi',
                title: '🎈 Ngày Quốc tế Thiếu nhi (1/6)',
                due: toIso(y, 6, 1),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Quốc tế Thiếu nhi (1/6).'
            });

            // Ngày Gia đình Việt Nam (28/06)
            danhSach.push({
                maLe: 'gia_dinh_vn',
                title: '🏡 Ngày Gia đình Việt Nam (28/6)',
                due: toIso(y, 6, 28),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Gia đình Việt Nam (28/6).'
            });

            // Ngày Thương binh Liệt sĩ (27/07)
            danhSach.push({
                maLe: 'thuong_binh_liet_si',
                title: '🎗️ Ngày Thương binh Liệt sĩ (27/7)',
                due: toIso(y, 7, 27),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Thương binh Liệt sĩ (27/7).'
            });

            // Lễ Vu Lan (15/07 ÂL)
            const [dVL, mVL, yVL] = convertLunar2Solar(15, 7, y);
            danhSach.push({
                maLe: 'vu_lan',
                title: '🪷 Lễ Vu Lan Báo hiếu (15/7 ÂL)',
                due: toIso(yVL, mVL, dVL),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                amLich: '15/07 ÂL',
                note: 'Lễ Vu Lan (Rằm tháng 7 Âm lịch).'
            });

            // Tết Trung thu (15/08 ÂL)
            const [dTT, mTT, yTT] = convertLunar2Solar(15, 8, y);
            danhSach.push({
                maLe: 'tet_trung_thu',
                title: '🏮 Tết Trung thu (15/8 ÂL)',
                due: toIso(yTT, mTT, dTT),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                amLich: '15/08 ÂL',
                note: 'Tết Trung thu (Rằm tháng 8 Âm lịch).'
            });

            // Ngày Doanh nhân Việt Nam (13/10)
            danhSach.push({
                maLe: 'doanh_nhan_vn',
                title: '💼 Ngày Doanh nhân Việt Nam (13/10)',
                due: toIso(y, 10, 13),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Doanh nhân Việt Nam (13/10).'
            });

            // Ngày Phụ nữ Việt Nam (20/10)
            danhSach.push({
                maLe: 'phu_nu_vn',
                title: '🌹 Ngày Phụ nữ Việt Nam (20/10)',
                due: toIso(y, 10, 20),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Phụ nữ Việt Nam (20/10).'
            });

            // Ngày Nhà giáo Việt Nam (20/11)
            danhSach.push({
                maLe: 'nha_giao_vn',
                title: '📖 Ngày Nhà giáo Việt Nam (20/11)',
                due: toIso(y, 11, 20),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày Nhà giáo Việt Nam (20/11).'
            });

            // Ngày Quân đội Nhân dân Việt Nam (22/12)
            danhSach.push({
                maLe: 'quan_doi_vn',
                title: '⭐ Ngày Quân đội Nhân dân Việt Nam (22/12)',
                due: toIso(y, 12, 22),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Ngày thành lập Quân đội Nhân dân Việt Nam (22/12).'
            });

            // Lễ Giáng sinh (Noel, 24-25/12)
            danhSach.push({
                maLe: 'giang_sinh',
                title: '🎄 Lễ Giáng sinh (Noel)',
                due: toIso(y, 12, 24),
                dueEnd: toIso(y, 12, 25),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                note: 'Lễ Giáng sinh (Noel 24-25/12).'
            });

            // Ông Công Ông Táo (23/12 ÂL)
            const [dTao, mTao, yTao] = convertLunar2Solar(23, 12, y);
            danhSach.push({
                maLe: 'ong_cong_ong_tao',
                title: '🐟 Lễ cúng Ông Công Ông Táo (23 Chạp)',
                due: toIso(yTao, mTao, dTao),
                laNgayNghi: false,
                loai: 'truyen_thong',
                quocGia: 'VN',
                nam: y,
                amLich: '23/12 ÂL',
                note: 'Ngày Tết ông Công ông Táo chầu trời (23 tháng Chạp).'
            });
        }

        // --- C. Ngày lễ địa phương (theo tỉnh/thành) ---
        const tinhClean = removeVietnameseTones(tinhThanh || '').toLowerCase();
        if (/\b(?:ha\s*noi|hn)\b/.test(tinhClean)) {
            danhSach.push({
                maLe: 'giai_phong_thu_do',
                title: '🏛️ Ngày Giải phóng Thủ đô (10/10)',
                due: toIso(y, 10, 10),
                laNgayNghi: false,
                loai: 'dia_phuong',
                quocGia: 'VN',
                tinhThanh: 'Hà Nội',
                nam: y,
                note: 'Kỷ niệm Ngày Giải phóng Thủ đô Hà Nội (10/10/1954).'
            });
        } else if (/\b(?:ho\s*chi\s*minh|hcm|sai\s*gon)\b/.test(tinhClean)) {
            danhSach.push({
                maLe: 'nam_bo_khang_chien',
                title: '🌟 Ngày Nam Bộ kháng chiến (23/9)',
                due: toIso(y, 9, 23),
                laNgayNghi: false,
                loai: 'dia_phuong',
                quocGia: 'VN',
                tinhThanh: 'TP. Hồ Chí Minh',
                nam: y,
                note: 'Kỷ niệm Ngày Nam Bộ kháng chiến (23/9/1945).'
            });
        }
    } else if (qg === 'US') {
        // Hoa Kỳ
        danhSach.push(
            { maLe: 'us_new_year', title: `🎉 New Year's Day ${y}`, due: toIso(y, 1, 1), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'US', nam: y },
            { maLe: 'us_independence', title: `🎆 Independence Day (4th of July)`, due: toIso(y, 7, 4), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'US', nam: y },
            { maLe: 'us_veterans', title: `🎖️ Veterans Day`, due: toIso(y, 11, 11), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'US', nam: y },
            { maLe: 'us_christmas', title: `🎄 Christmas Day`, due: toIso(y, 12, 25), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'US', nam: y }
        );
    } else if (qg === 'JP') {
        // Nhật Bản
        danhSach.push(
            { maLe: 'jp_shogatsu', title: `🎍 Shogatsu (New Year) ${y}`, due: toIso(y, 1, 1), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_kenkoku', title: `🇯🇵 Kenkoku Kinen no Hi`, due: toIso(y, 2, 11), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_tenno', title: `👑 Tenno Tanjobi`, due: toIso(y, 2, 23), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_showa', title: `🌸 Showa no Hi`, due: toIso(y, 4, 29), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_kenpo', title: `📜 Kenpo Kinenbi`, due: toIso(y, 5, 3), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_midori', title: `🌿 Midori no Hi`, due: toIso(y, 5, 4), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_kodomo', title: `🎏 Kodomo no Hi`, due: toIso(y, 5, 5), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_bunka', title: `🎨 Bunka no Hi`, due: toIso(y, 11, 3), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y },
            { maLe: 'jp_kinro', title: `🌾 Kinro Kansha no Hi`, due: toIso(y, 11, 23), laNgayNghi: true, loai: 'chinh_thuc', quocGia: 'JP', nam: y }
        );
    } else {
        // Quốc tế chung
        danhSach.push(
            { maLe: 'intl_new_year', title: `🎉 New Year ${y}`, due: toIso(y, 1, 1), laNgayNghi: true, loai: 'chinh_thuc', quocGia: qg, nam: y },
            { maLe: 'intl_labor_day', title: `🔨 International Labour Day`, due: toIso(y, 5, 1), laNgayNghi: true, loai: 'chinh_thuc', quocGia: qg, nam: y },
            { maLe: 'intl_christmas', title: `🎄 Christmas Day`, due: toIso(y, 12, 25), laNgayNghi: true, loai: 'chinh_thuc', quocGia: qg, nam: y }
        );
    }

    // Sắp xếp theo ngày tăng dần
    danhSach.sort((a, b) => a.due.localeCompare(b.due));
    return danhSach;
}

// ================= 4. Đồng bộ ngày lễ vào lịch công việc (Tasks) =================

export function khoaDedupeNgayLe(quocGia, nam, maLe) {
    return `holiday:${quocGia}:${nam}:${maLe}`;
}

/**
 * Đồng bộ danh sách ngày lễ trong năm thành công việc trong `tasks.js`.
 * @param {{ nam?: number, quocGia?: string, tinhThanh?: string, ghiDe?: boolean, silent?: boolean }} opts
 */
export function dongBoNgayLeVaoLich({ nam = null, quocGia = null, tinhThanh = null, ghiDe = false, silent = false } = {}) {
    const vt = layViTriNguoiDung();
    const qg = (quocGia || vt.quocGia || 'VN').toUpperCase();
    const tinh = tinhThanh ?? vt.tinhThanh ?? '';
    const y = Number(nam) || new Date().getFullYear();

    const danhSach = tinhNgayLeTrongNam(y, { quocGia: qg, tinhThanh: tinh });
    const dsTasks = listTasks();
    const todayStr = toIso(new Date().getFullYear(), new Date().getMonth() + 1, new Date().getDate());

    let themMoi = 0;
    let capNhat = 0;
    let boQua = 0;

    for (const le of danhSach) {
        const dedupeKey = khoaDedupeNgayLe(qg, y, le.maLe);
        const taskCu = dsTasks.find(t => t.source?.dedupeKey === dedupeKey
            || (Array.isArray(t.source?.dedupeKeys) && t.source.dedupeKeys.includes(dedupeKey)));

        const endDay = le.dueEnd || le.due;
        const daQua = endDay < todayStr;
        const priority = le.laNgayNghi ? 'medium' : 'low';

        if (taskCu) {
            if (ghiDe) {
                updateTask(taskCu.id, {
                    title: le.title,
                    due: le.due,
                    dueEnd: le.dueEnd || null,
                    note: le.note || '',
                    priority
                }, { boiNguoiDung: false });
                capNhat++;
            } else {
                boQua++;
            }
            continue;
        }

        const source = {
            type: 'holiday',
            maLe: le.maLe,
            quocGia: qg,
            tinhThanh: tinh,
            nam: y,
            laNgayNghi: le.laNgayNghi,
            loai: le.loai,
            dedupeKey
        };

        const tao = createTask({
            title: le.title,
            due: le.due,
            dueEnd: le.dueEnd || null,
            note: le.note || '',
            priority,
            status: daQua ? 'done' : 'todo'
        }, source, { boQuaSoanViec: true });

        if (tao) themMoi++;
        else boQua++;
    }

    if (!silent) {
        logger.info(`[Ngày lễ] Đồng bộ ngày lễ ${qg} năm ${y}: +${themMoi} mới, ${capNhat} cập nhật, ${boQua} giữ nguyên (${tinh ? `tỉnh/thành: ${tinh}` : 'toàn quốc'})`);
    }

    return {
        tongSo: danhSach.length,
        themMoi,
        capNhat,
        boQua,
        quocGia: qg,
        tinhThanh: tinh,
        nam: y
    };
}

/**
 * Xoá các ngày lễ đã đồng bộ trong một năm hoặc theo quốc gia.
 */
export function xoaNgayLeTrongLich({ nam = null, quocGia = null } = {}) {
    const ds = listTasks();
    let daXoa = 0;
    const canXoa = ds.filter(t => {
        if (t.source?.type !== 'holiday') return false;
        if (nam && t.source?.nam !== nam) return false;
        if (quocGia && t.source?.quocGia !== quocGia.toUpperCase()) return false;
        return true;
    });

    for (const t of canXoa) {
        try {
            updateTask(t.id, { status: 'done' }); // hoặc đánh dấu xong
            daXoa++;
        } catch {}
    }
    return daXoa;
}

// ================= 5. Tra cứu ngày lễ & Gợi ý cho AI =================

/**
 * Tìm các ngày lễ rơi vào trong một khoảng ngày [tuMs, denMs].
 */
export function layNgayLeTrongKhoang(tuMs, denMs, { quocGia = null, tinhThanh = null } = {}) {
    const vt = layViTriNguoiDung();
    const qg = (quocGia || vt.quocGia || 'VN').toUpperCase();
    const tinh = tinhThanh ?? vt.tinhThanh ?? '';

    const d1 = new Date(tuMs);
    const d2 = new Date(denMs);
    const y1 = d1.getFullYear();
    const y2 = d2.getFullYear();

    const tap = [];
    for (let y = y1; y <= y2; y++) {
        tap.push(...tinhNgayLeTrongNam(y, { quocGia: qg, tinhThanh: tinh }));
    }

    return tap.filter(le => {
        const [sy, sm, sd] = le.due.split('-').map(Number);
        const sMs = new Date(sy, sm - 1, sd, 0, 0, 0).getTime();
        let eMs = sMs;
        if (le.dueEnd) {
            const [ey, em, ed] = le.dueEnd.split('-').map(Number);
            eMs = new Date(ey, em - 1, ed, 23, 59, 59).getTime();
        }
        return sMs <= denMs && eMs >= tuMs;
    });
}

/**
 * Tra cứu xem một ngày (YYYY-MM-DD hoặc Date) có phải ngày lễ không.
 */
export function traNgayLeTheoNgay(dateInput, { quocGia = null, tinhThanh = null } = {}) {
    let dateStr = '';
    if (typeof dateInput === 'string') {
        const m = dateInput.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
        if (m) dateStr = `${m[1]}-${pad(+m[2])}-${pad(+m[3])}`;
        else {
            const m2 = dateInput.trim().match(/^(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}))?/);
            if (m2) {
                const y = m2[3] ? +m2[3] : new Date().getFullYear();
                dateStr = `${y}-${pad(+m2[2])}-${pad(+m2[1])}`;
            }
        }
    } else if (dateInput instanceof Date && !isNaN(dateInput.getTime())) {
        dateStr = toIso(dateInput.getFullYear(), dateInput.getMonth() + 1, dateInput.getDate());
    }
    if (!dateStr) return null;

    const y = Number(dateStr.slice(0, 4));
    const ds = tinhNgayLeTrongNam(y, { quocGia, tinhThanh });
    return ds.find(le => {
        if (le.due === dateStr) return true;
        if (le.dueEnd && le.due <= dateStr && dateStr <= le.dueEnd) return true;
        return false;
    }) || null;
}

/**
 * Lấy các ngày lễ sắp tới trong vòng `soNgay` ngày tính từ `now`.
 */
export function layNgayLeSapToi(soNgay = 60, now = new Date()) {
    const tuMs = now.getTime();
    const denMs = tuMs + soNgay * 86400000;
    return layNgayLeTrongKhoang(tuMs, denMs);
}

/**
 * Kiểm tra xem tin nhắn hoặc mốc ngày có thuộc dịp nghỉ lễ chính thức hay không.
 * Giúp bộ phân tích đùa giỡn `tinhieudua.js` không nhận nhầm các thông báo nghỉ lễ thành tin trêu chọc.
 */
export function laDipNghiLe(text, dateStr = null) {
    if (dateStr) {
        const le = traNgayLeTheoNgay(dateStr);
        if (le && le.laNgayNghi) return { laDipLe: true, le, ten: le.title };
    }
    const clean = removeVietnameseTones(String(text || '')).toLowerCase();
    const TU_LE = /\b(?:nghi\s+(?:le|tet|gio\s+to|30\/4|1\/5|2\/9|quoc\s*khanh)|lich\s+nghi\s+(?:le|tet)|tet\s+(?:nguyen\s*dan|duong\s*lich)|giai\s*phong\s*mien\s*nam|quoc\s*te\s*lao\s*dong|quoc\s*khanh)\b/i;
    if (TU_LE.test(clean)) {
        return { laDipLe: true, ten: 'Kỳ nghỉ lễ / Tết chính thức' };
    }
    return { laDipLe: false };
}

/**
 * Sinh khối ngữ cảnh ngày lễ ngắn gọn, hiệu quả để đưa vào prompt cho AI (Trợ lý, AutoPlan, Soạn việc).
 */
export function ngayLeChoAI({ now = new Date(), maxNgay = 60 } = {}) {
    const vt = layViTriNguoiDung();
    const sapToi = layNgayLeSapToi(maxNgay, now);
    const namHienTai = now.getFullYear();

    const phan = [
        `VỊ TRÍ CHỦ NHÂN & NGÀY LỄ (${vt.tenQuocGia}${vt.tinhThanh ? ` · ${vt.tinhThanh}` : ''}):`
    ];

    if (sapToi.length) {
        phan.push(`- Các ngày lễ / kỳ nghỉ sắp tới trong ${maxNgay} ngày tới:`);
        for (const le of sapToi) {
            const range = le.dueEnd ? `${le.due} → ${le.dueEnd}` : le.due;
            const loaiStr = le.laNgayNghi ? 'Nghỉ chính thức' : 'Kỷ niệm truyền thống';
            phan.push(`  * ${range}: ${le.title} (${loaiStr}${le.amLich ? ` · ${le.amLich}` : ''})`);
        }
    } else {
        phan.push(`- Không có ngày lễ lớn nào trong ${maxNgay} ngày tới.`);
    }

    phan.push(`- Lưu ý khi lập lịch & tư vấn cho Chủ nhân: Căn cứ vào các ngày lễ trên để nhắc nhở, chuẩn bị kế hoạch hoặc tránh đặt hạn công việc vào ngày nghỉ lễ chính thức trừ khi được yêu cầu.`);

    return phan.join('\n');
}

/**
 * Khởi động hệ thống ngày lễ khi bot chạy. Tự động đồng bộ lịch nếu bật cấu hình.
 */
export function khoiDongNgayLe() {
    const cfg = loadConfig()?.ngayLe || {};
    if (cfg.enabled === false || cfg.tuDongThem === false) return;

    try {
        const now = new Date();
        const nam = now.getFullYear();
        dongBoNgayLeVaoLich({ nam, silent: false });

        // Nếu đang ở Quý 4 (tháng 10 trở đi), đồng bộ luôn năm tới để chuẩn bị sẵn Tết Dương lịch & Tết Nguyên Đán
        if (now.getMonth() >= 9) {
            dongBoNgayLeVaoLich({ nam: nam + 1, silent: true });
        }
    } catch (e) {
        logger.warn(`[Ngày lễ] Không tự đồng bộ được ngày lễ: ${e.message}`);
    }
}
