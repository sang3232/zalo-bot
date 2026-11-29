import { removeVietnameseTones } from './filter.js';
import { chuanHoaVietTat, moRongTruyVan, chuanHoaVanBan } from './ngunghia.js';

/**
 * Hàm thuần về ngày giờ cho lịch tự động: chuẩn hoá việc GLM trả về thành hạn chót của công việc
 * ('YYYY-MM-DDTHH:mm' hoặc 'YYYY-MM-DD' — cùng dạng tasks.js dùng), mô tả mốc bằng tiếng Việt.
 */

const MAX_AHEAD_MS = 400 * 86400 * 1000;
const THU = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const pad = n => String(n).padStart(2, '0');
const cat = (s, n) => String(s || '').trim().slice(0, n);

// GLM hay trả "16/10/2026" dù khuôn đã dặn YYYY-MM-DD (đo 30/09: 2/3 lượt) — nhận cả hai dạng
export function parseNgay(s) {
    const t = String(s || '').trim();
    let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    if (m) return [+m[1], +m[2], +m[3]];
    m = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
    if (m) return [+m[3], +m[2], +m[1]];
    return null;
}

export function parseGio(s) {
    const m = String(s || '').trim().match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
    return m ? { h: +m[1], p: +m[2], text: `${pad(+m[1])}:${m[2]}` } : null;
}

/** Hạn chót ('YYYY-MM-DD' | 'YYYY-MM-DDTHH:mm') → { date, coGio } theo giờ máy; sai dạng → null */
export function docDue(due) {
    const m = String(due || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?$/);
    if (!m) return null;
    const coGio = m[4] !== undefined;
    return { date: new Date(+m[1], +m[2] - 1, +m[3], coGio ? +m[4] : 0, coGio ? +m[5] : 0), coGio };
}

/** "08:30 Chủ nhật 11/10/2026", "08:30–10:30 ...", hoặc khoảng nhiều ngày */
export function moTaDue(due, gioKetThuc = '', dueEnd = '') {
    const d = docDue(due);
    if (!d) return 'chưa có hạn';
    const t = d.date;
    const ngay = `${THU[t.getDay()]} ${pad(t.getDate())}/${pad(t.getMonth() + 1)}/${t.getFullYear()}`;
    const dEnd = dueEnd ? docDue(dueEnd) : null;
    if (dEnd && dueEnd.slice(0, 10) > String(due).slice(0, 10)) {
        const te = dEnd.date;
        const ngayEnd = `${THU[te.getDay()]} ${pad(te.getDate())}/${pad(te.getMonth() + 1)}/${te.getFullYear()}`;
        const bd = d.coGio ? `${pad(t.getHours())}:${pad(t.getMinutes())} ` : '';
        const kt = dEnd.coGio ? `${pad(te.getHours())}:${pad(te.getMinutes())} ` : '';
        return `${bd}${ngay} → ${kt}${ngayEnd}`;
    }
    if (!d.coGio) return `cả ngày ${ngay}`;
    const gk = gioKetThuc || (dEnd?.coGio ? `${pad(dEnd.date.getHours())}:${pad(dEnd.date.getMinutes())}` : '');
    return `${pad(t.getHours())}:${pad(t.getMinutes())}${gk ? `–${gk}` : ''} ${ngay}`;
}

/**
 * Suy ra khoảng thời gian [startMs, endMs] của công việc (từ task.due, task.dueEnd, hoặc suy từ ghi chú/tiêu đề).
 * Trả null nếu công việc chưa có `due` hợp lệ.
 */
export function khoangThoiGianViec(task) {
    const dStart = docDue(task?.due);
    if (!dStart) return null;
    const startDay = String(task.due).slice(0, 10);
    const startMs = dStart.date.getTime();
    let endRaw = task?.dueEnd ? String(task.dueEnd).trim() : '';

    if (!endRaw) {
        const rawNote = String(task?.note || '');
        const cleanNote = rawNote.split(/\r?\n/).filter(l => !/^\s*(?:⚠️|🔁|❌)/.test(l)).join('\n');
        const title = String(task?.title || '');
        const text = `${cleanNote}\n${title}`;
        let m = text.match(/(?:từ|tu)?\s*(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?\s*(?:đến|den|tới|toi|->|→|–|-)\s*(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/i);
        if (m && m[1] === startDay && docDue(m[3]) && m[3] >= startDay) {
            endRaw = m[4] && parseGio(m[4]) ? `${m[3]}T${parseGio(m[4]).text}` : m[3];
        } else if ((m = text.match(/(\d{1,2}\/\d{1,2}\/\d{4})(?:\s+(\d{1,2}:\d{2}))?\s*(?:→|->|đến|den|tới|toi|–|-)\s*(\d{1,2}\/\d{1,2}\/\d{4})(?:\s+(\d{1,2}:\d{2}))?/i))) {
            const pStart = parseNgay(m[1]);
            const pEnd = parseNgay(m[3]);
            if (pStart && pEnd) {
                const parsedStartIso = `${pStart[0]}-${pad(pStart[1])}-${pad(pStart[2])}`;
                const endIso = `${pEnd[0]}-${pad(pEnd[1])}-${pad(pEnd[2])}`;
                if (parsedStartIso === startDay && docDue(endIso) && endIso >= startDay) {
                    const gEnd = m[4] ? parseGio(m[4]) : null;
                    endRaw = gEnd ? `${endIso}T${gEnd.text}` : endIso;
                }
            }
        } else if (dStart.coGio && (m = cleanNote.match(/(?:^|\n)\s*Đến\s+([01]?\d|2[0-3]):([0-5]\d)\b/i))) {
            const gEnd = `${pad(+m[1])}:${m[2]}`;
            if (gEnd > String(task.due).slice(11, 16)) endRaw = `${startDay}T${gEnd}`;
        }
    }

    const dEnd = endRaw ? docDue(endRaw) : null;
    if (dEnd && endRaw.slice(0, 10) >= startDay) {
        const dueDayEnd = endRaw.slice(0, 10);
        const endMs = dEnd.coGio
            ? dEnd.date.getTime()
            : new Date(dEnd.date.getFullYear(), dEnd.date.getMonth(), dEnd.date.getDate(), 23, 59, 59, 999).getTime();
        if (endMs >= startMs) {
            return {
                due: task.due,
                dueEnd: endRaw,
                startMs,
                endMs,
                dueDayStart: startDay,
                dueDayEnd,
                coGio: dStart.coGio,
                coKhoang: endMs > startMs,
                nhieuNgay: dueDayEnd > startDay,
                gioKetThuc: dEnd.coGio ? `${pad(dEnd.date.getHours())}:${pad(dEnd.date.getMinutes())}` : ''
            };
        }
    }

    const endMs = dStart.coGio
        ? startMs
        : new Date(dStart.date.getFullYear(), dStart.date.getMonth(), dStart.date.getDate(), 23, 59, 59, 999).getTime();
    return {
        due: task.due,
        dueEnd: '',
        startMs,
        endMs,
        dueDayStart: startDay,
        dueDayEnd: startDay,
        coGio: dStart.coGio,
        coKhoang: false,
        nhieuNgay: false,
        gioKetThuc: ''
    };
}

export function moTaKhoangDue(task) {
    const k = khoangThoiGianViec(task);
    if (!k) return 'chưa có hạn';
    return moTaDue(k.due, k.gioKetThuc, k.nhieuNgay ? k.dueEnd : '');
}

/**
 * Bảng các ngày tới cho model, mỗi dòng "Thứ 5 = Thứ Năm 22/10/2026 (hôm nay)". Đo thật 22/10: GLM tự đếm
 * thì hiểu "Thứ 5" là thứ Sáu; đưa sẵn bảng để model tra, không phải đếm.
 */
export function bangNgay(now = new Date(), soNgay = 14) {
    return Array.from({ length: soNgay }, (_, i) => {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
        const so = d.getDay() === 0 ? 'CN' : `Thứ ${d.getDay() + 1}`;
        return `${so} = ${THU[d.getDay()]} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}${[' (hôm nay)', ' (mai)'][i] || ''}`;
    }).join('\n');
}

/** Khoá chống trùng: tiêu đề bỏ dấu + hạn chót */
export function khoaTrung(tieuDe, due) {
    return `${removeVietnameseTones(tieuDe).replace(/[^a-z0-9]+/g, ' ').trim()}|${due || ''}`;
}

const tuCuaTen = s => new Set(chuanHoaVietTat(chuanHoaVanBan(s)).split(/[^a-z0-9]+/).filter(Boolean));

const NHAN_CON_PATTERNS = [
    ['to', /\bto\s+(\d{1,2})\b/g],
    ['nhom', /\bnhom\s+(\d{1,2})\b/g],
    ['tuan', /\btuan\s+(\d{1,2})\b/g],
    ['tiet', /\btiet\s+(\d{1,2})\b/g],
    ['dot', /\bdot\s+(\d{1,2})\b/g],
    ['buoi', /\bbuoi\s+(\d{1,2}|sang|trua|chieu|toi)\b/g],
    ['ca', /\bca\s+(\d{1,2}|sang|trua|chieu|toi)\b/g],
    ['lop', /\blop\s+(\d{1,2}[a-z]\d{0,3})\b/g],
    ['thang', /\bthang\s+(\d{1,2})\b/g]
];

/**
 * Hai việc có mang nhãn con (Tổ 1 vs Tổ 2, Tuần 1 vs Tuần 2, Ca sáng vs Ca chiều, Đợt 1 vs Đợt 2...) khác nhau không.
 * Chỉ tính xung đột khi CẢ HAI đều nêu cùng loại nhãn mà giá trị không giao nhau.
 */
export function coNhanConKhacNhau(aTitle, bTitle) {
    const a = chuanHoaVanBan(aTitle);
    const b = chuanHoaVanBan(bTitle);
    if (!a || !b) return false;
    for (const [, re] of NHAN_CON_PATTERNS) {
        const sa = new Set([...a.matchAll(re)].map(m => m[1]));
        const sb = new Set([...b.matchAll(re)].map(m => m[1]));
        if (sa.size && sb.size && ![...sa].some(v => sb.has(v))) return true;
    }
    return false;
}

const MON_DAI = [
    ['toan hoc', 'toan'], ['dai so', 'toan'], ['hinh hoc', 'toan'], ['giai tich', 'toan'],
    ['vat ly', 'ly'], ['vat li', 'ly'],
    ['hoa hoc', 'hoa'],
    ['ngu van', 'van'],
    ['tieng anh', 'anh'], ['anh van', 'anh'], ['ta ccqt', 'anh'],
    ['lich su', 'su'],
    ['dia ly', 'dia'], ['dia li', 'dia'],
    ['sinh hoc', 'sinh'],
    ['tin hoc', 'tin'],
    ['cong nghe', 'cong_nghe'],
    ['kinh te va phap luat', 'ktpl'], ['kinh te phap luat', 'ktpl'], ['gdktpl', 'ktpl'], ['gdkt va pl', 'ktpl'], ['ktpl', 'ktpl'],
    ['giao duc cong dan', 'gdcd'], ['gdcd', 'gdcd'],
    ['giao duc quoc phong an ninh', 'gdqp'], ['giao duc quoc phong', 'gdqp'], ['quoc phong an ninh', 'gdqp'], ['quoc phong', 'gdqp'], ['gdqp', 'gdqp'], ['qpan', 'gdqp'],
    ['giao duc the chat', 'the_duc'], ['the duc', 'the_duc'], ['gdtc', 'the_duc'],
    ['am nhac', 'am_nhac'],
    ['my thuat', 'my_thuat'], ['mi thuat', 'my_thuat'],
    ['tieng phap', 'tieng_phap'], ['tieng nhat', 'tieng_nhat'], ['tieng trung', 'tieng_trung'], ['tieng han', 'tieng_han']
];
const MON_SAU_TU_RE = /\b(?:mon|thi|kiem tra|kt|1t|15p|de cuong|on tap|bai tap|hoc bu|tiet|thuyet trinh|thuc hanh|thi nghiem|phu dao|luyen thi|chuyen|doi tuyen|hsg|trong gio(?:\s+hoc)?)(?:\s+\d+\s*(?:tiet|phut))?(?:\s+mon)?\s+(toan(?!\s+(?:bo|lop|truong|khoi|the|dien)\b)|van(?!\s+(?:de|ban|nghe|hoa|phong|chuyen|dong|toc)\b)|ly(?!\s+(?:do|thuyet)\b)|hoa(?!\s+(?:don|trang|hop)\b)|sinh(?!\s+(?:hoat|vien|nhat|thai)\b)|su(?!\s+(?:kien|dung|ly)\b)|dia(?!\s+(?:diem|chi|ban|phuong)\b)|anh(?!\s+(?:em|chi|ban|chup|cua|sang|mau)\b)|tin(?!\s+(?:nhan|tuc|hieu|moi|cu)\b))\b/g;
const MON_KEM_KHOI_RE = /\b(toan|van|ly|hoa|sinh|su|dia|tin|cong\s+nghe|ktpl|gdcd|gdqp)\s+(?:khoi\s*)?(?:6|7|8|9|10|11|12)(?![a-z0-9/])(?!\s*(?:h|gio|phut|p|diem|d|tiet|bai|cau|trang|ngay|thang)\b)/g;

export const MON_TEN_CHUAN = {
    toan: 'Toán',
    van: 'Ngữ văn',
    anh: 'Tiếng Anh',
    ly: 'Vật lý',
    hoa: 'Hoá học',
    sinh: 'Sinh học',
    su: 'Lịch sử',
    dia: 'Địa lý',
    tin: 'Tin học',
    ktpl: 'KTPL',
    gdcd: 'GDCD',
    cong_nghe: 'Công nghệ',
    gdqp: 'GDQP',
    the_duc: 'Thể dục',
    am_nhac: 'Âm nhạc',
    my_thuat: 'Mỹ thuật',
    tieng_phap: 'Tiếng Pháp',
    tieng_nhat: 'Tiếng Nhật',
    tieng_trung: 'Tiếng Trung',
    tieng_han: 'Tiếng Hàn'
};

export const MON_TU_CHON_KEYS = new Set([
    'ly', 'hoa', 'sinh', 'dia', 'tin', 'ktpl', 'gdcd', 'cong_nghe',
    'am_nhac', 'my_thuat', 'tieng_phap', 'tieng_nhat', 'tieng_trung', 'tieng_han'
]);

/** Nhận diện tập mã môn học chuẩn xuất hiện trong văn bản (vd: 'van', 'ly', 'dia', 'ktpl'). */
export function monHocTrong(s) {
    const norm = chuanHoaVanBan(String(s || '').replace(/[_./-]+/g, ' '));
    const out = new Set();
    if (!norm) return out;
    let rest = ` ${norm} `;
    for (const [k, v] of MON_DAI) {
        const needle = ` ${k} `;
        if (rest.includes(needle)) {
            out.add(v);
            // Xoá cụm tên đầy đủ đã khớp để chữ cuối ("lý" trong "Địa lý") không khớp nhầm với quy tắc tên ngắn
            rest = rest.split(needle).join(' ');
        }
    }
    if (!out.has('tieng_phap') && !out.has('tieng_nhat') && !out.has('tieng_trung') && !out.has('tieng_han')) {
        if (/\bngoai\s+ngu(?:\s+1)?\b/.test(norm)) out.add('anh');
    }
    const cleanRest = rest.replace(/\s+/g, ' ').trim();
    for (const m of cleanRest.matchAll(MON_SAU_TU_RE)) out.add(m[1]);
    for (const m of cleanRest.matchAll(MON_KEM_KHOI_RE)) {
        const key = m[1].replace(/\s+/g, '_');
        out.add(key);
    }
    return out;
}

export function khacMonHoc(aTitle, bTitle) {
    const ma = monHocTrong(aTitle);
    const mb = monHocTrong(bTitle);
    return ma.size > 0 && mb.size > 0 && ![...ma].some(v => mb.has(v));
}

const TU_CHUNG_KHONG_NEO = new Set([
    'dong', 'nop', 'thu', 'chuyen', 'khoan', 'ck', 'tien', 'phi', 'le', 'quy', 'han', 'cuoi', 'chot',
    'truoc', 'khi', 'cho', 'cua', 'va', 'cac', 'nhung', 'nay', 'moi', 'cu', 'lai', 'nhac', 'bao',
    'lop', 'ban', 'can', 'su', 'toan', 'hoc', 'sinh', 'nam', 'nhom', 'to', 'tai', 'phong', 'tu', 'den',
    'di', 've', 'theo', 'voi', 'trong', 'ngay', 'tuan', 'thang', 'buoi', 'sang', 'trua', 'chieu', 'toi',
    'mon', 'tap', 'de', 'kiem', 'tra', 'thi', 'tap', 'trung', '150k', '100k', '200k'
]);

/**
 * Hai việc có phải một không:
 *  - Cùng ngày (hoặc cả hai không có due), giờ giống nhau hoặc lệch <= 30 phút, hoặc 1 bên cả ngày còn 1 bên có giờ.
 *  - Không xung đột nhãn con ("Tổ 1" vs "Tổ 2") hay môn học ("Thi Toán" vs "Thi Văn").
 *  - Khớp từ khoá (đã mở rộng viết tắt như PH ↔ phụ huynh) HOẶC trùng cụm ngữ nghĩa + từ neo đặc trưng (vd BHYT ↔ bảo hiểm y tế).
 */
export function giongViec(a, b) {
    const dueA = a.due || '';
    const dueB = b.due || '';
    if (dueA !== dueB) {
        if (!dueA || !dueB) return false;
        const da = docDue(dueA);
        const db = docDue(dueB);
        if (!da || !db) return false;
        if (dueA.slice(0, 10) !== dueB.slice(0, 10)) return false;
        if (da.coGio && db.coGio && Math.abs(da.date.getTime() - db.date.getTime()) > 30 * 60000) return false;
    }
    if (coNhanConKhacNhau(a.title, b.title) || khacMonHoc(a.title, b.title)) return false;

    const x = tuCuaTen(a.title), y = tuCuaTen(b.title);
    if (!x.size || !y.size) return false;
    let chung = 0;
    for (const t of x) if (y.has(t)) chung++;
    if (chung === Math.min(x.size, y.size) || chung / (x.size + y.size - chung) >= 0.5) return true;

    const ea = moRongTruyVan(a.title);
    const eb = moRongTruyVan(b.title);
    const sharedClusters = ea.clusters.filter(c => eb.clusters.includes(c));
    if (!sharedClusters.length) return false;
    const neoA = new Set([...x].filter(t => t.length >= 2 && !TU_CHUNG_KHONG_NEO.has(t)));
    const neoB = new Set([...y].filter(t => t.length >= 2 && !TU_CHUNG_KHONG_NEO.has(t)));
    let chungNeo = 0;
    for (const t of neoA) if (neoB.has(t)) chungNeo++;
    return chungNeo >= 2 || (sharedClusters.length >= 2 && chungNeo >= 1);
}

const THU_CHI_RE = /\b(?:tien|phi|le phi|quy|chuyen khoan|ck|dong gop|dong tien|nop tien|nop phi|thu quy|\d+k)\b/;
const NOP_HO_SO_RE = /\b(?:nop danh sach|chot danh sach|nop ho so|dang ky|nop bai|nop phieu)\b/;
const NGAY_DD_MM_RE = /\b(\d{1,2}\/\d{1,2})\b/g;

/**
 * Hai lời nhắc đóng tiền hoặc chốt nộp hồ sơ của cùng một sự kiện trong phạm vi 2 ngày (vd "Đóng tiền quỹ trại 20/11" vs
 * "Hạn cuối nộp phí trại 20/11" khác nhóm/giờ/ngày): coi là cùng khâu để cập nhật hạn chót thay vì đẻ nhiều việc trùng.
 */
export function cungHanDongTienHoacNop(a, b) {
    const da = docDue(a?.due);
    const db = docDue(b?.due);
    if (!da || !db) return false;
    const dayA = new Date(da.date.getFullYear(), da.date.getMonth(), da.date.getDate()).getTime();
    const dayB = new Date(db.date.getFullYear(), db.date.getMonth(), db.date.getDate()).getTime();
    if (Math.abs(dayA - dayB) > 2 * 86400000) return false;
    if (coNhanConKhacNhau(a.title, b.title) || khacMonHoc(a.title, b.title)) return false;

    const sa = chuanHoaVietTat(chuanHoaVanBan(a.title));
    const sb = chuanHoaVietTat(chuanHoaVanBan(b.title));
    const cungThuChi = THU_CHI_RE.test(sa) && THU_CHI_RE.test(sb);
    const cungNop = NOP_HO_SO_RE.test(sa) && NOP_HO_SO_RE.test(sb);
    if (!cungThuChi && !cungNop) return false;

    const ta = new Set(sa.split(' ').filter(w => w.length >= 2 && !TU_CHUNG_KHONG_NEO.has(w) && !/^\d+$/.test(w)));
    const tb = new Set(sb.split(' ').filter(w => w.length >= 2 && !TU_CHUNG_KHONG_NEO.has(w) && !/^\d+$/.test(w)));
    let chungNeo = 0;
    for (const w of ta) if (tb.has(w)) chungNeo++;

    const datesA = new Set([...String(a.title || '').matchAll(NGAY_DD_MM_RE)].map(m => m[1]));
    const datesB = new Set([...String(b.title || '').matchAll(NGAY_DD_MM_RE)].map(m => m[1]));
    const chungNgay = [...datesA].some(d => datesB.has(d));

    return (chungNgay && chungNeo >= 1) || chungNeo >= 2;
}

/**
 * Kiểm một việc GLM trả về: ngày có thật, chưa qua, không xa quá 400 ngày; hỗ trợ sự kiện kéo dài nhiều ngày (ngay_ket_thuc).
 * @returns {{ ev?: { tieu_de, due, dueEnd, ngay_ket_thuc, gio_ket_thuc, dia_diem, ghi_chu, trich_dan, do_chac }, loi?: string }}
 */
export function chuanHoa(ev, now = new Date()) {
    const ngay = parseNgay(ev?.ngay);
    if (!ngay) return { loi: `ngày "${ev?.ngay}" sai định dạng` };
    const [y, mo, d] = ngay;
    const day = new Date(y, mo - 1, d);
    if (day.getFullYear() !== y || day.getMonth() !== mo - 1 || day.getDate() !== d) {
        return { loi: `ngày ${ev.ngay} không có thật` };
    }
    const tieuDe = cat(ev.tieu_de, 200);
    if (!tieuDe) return { loi: 'thiếu tiêu đề' };

    const g = parseGio(ev.gio);
    let gk = parseGio(ev.gio_ket_thuc);
    const ngayStr = `${y}-${pad(mo)}-${pad(d)}`;

    let ngayKetThuc = '';
    let ey = y, emo = mo, ed = d;
    if (ev?.ngay_ket_thuc) {
        const nk = parseNgay(ev.ngay_ket_thuc);
        if (!nk) return { loi: `ngày kết thúc "${ev.ngay_ket_thuc}" sai định dạng` };
        [ey, emo, ed] = nk;
        const endDay = new Date(ey, emo - 1, ed);
        if (endDay.getFullYear() !== ey || endDay.getMonth() !== emo - 1 || endDay.getDate() !== ed) {
            return { loi: `ngày kết thúc ${ev.ngay_ket_thuc} không có thật` };
        }
        const ktStr = `${ey}-${pad(emo)}-${pad(ed)}`;
        if (ktStr < ngayStr) return { loi: `ngày kết thúc ${ktStr} trước ngày bắt đầu ${ngayStr}` };
        if (ktStr > ngayStr) ngayKetThuc = ktStr;
    }

    if (!ngayKetThuc) {
        if (!g) gk = null;
        else if (gk && gk.text <= g.text) gk = null;
    }
    const gioKetThuc = gk ? gk.text : '';
    const due = g ? `${ngayStr}T${g.text}` : ngayStr;
    const dueEnd = ngayKetThuc
        ? (gioKetThuc ? `${ngayKetThuc}T${gioKetThuc}` : ngayKetThuc)
        : (g && gioKetThuc ? `${ngayStr}T${gioKetThuc}` : '');

    const out = {
        tieu_de: tieuDe,
        due,
        dueEnd,
        ngay_ket_thuc: ngayKetThuc,
        gio_ket_thuc: gioKetThuc,
        dia_diem: cat(ev.dia_diem, 200),
        ghi_chu: cat(ev.ghi_chu, 500),
        trich_dan: cat(ev.trich_dan, 300),
        do_chac: typeof ev.do_chac === 'number' ? ev.do_chac : 0.5
    };
    const batDau = new Date(y, mo - 1, d, g ? g.h : 0, g ? g.p : 0).getTime();
    const hetLuc = ngayKetThuc
        ? new Date(ey, emo - 1, ed, gk ? gk.h : 23, gk ? gk.p : 59).getTime()
        : (g ? batDau : new Date(y, mo - 1, d, 23, 59).getTime());
    if (hetLuc < now.getTime() - 5 * 60000) return { loi: `${ngayKetThuc || ngayStr} ${gioKetThuc || (g ? g.text : '')} đã qua`.trim() };
    if (batDau - now.getTime() > MAX_AHEAD_MS) return { loi: `${ngayStr} xa quá 400 ngày` };
    if (ngayKetThuc && new Date(ey, emo - 1, ed).getTime() - now.getTime() > MAX_AHEAD_MS) {
        return { loi: `${ngayKetThuc} xa quá 400 ngày` };
    }
    return { ev: out };
}
