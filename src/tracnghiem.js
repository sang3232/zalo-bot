import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { DATA_DIR } from './store.js';
import { moKho } from './kho.js';
import { bus } from './bus.js';
import { loadConfig, saveConfig } from './config.js';
import { laNhayCam, datHoSoHeThong, listHoSo, xoaHoSoHetHan } from './hoso.js';
import { listTasks, createTask, updateTask } from './tasks.js';
import { listDocs, getDoc, tuKhoa } from './tailieu.js';
import { listGhiNho } from './ghinho.js';
import { biCamDoc, chuanTenChat } from './camdoc.js';
import { removeVietnameseTones } from './filter.js';
import { chuanHoaVanBan } from './ngunghia.js';
import { ghiPhanHoiDua } from './tinhieudua.js';
import { khoaTrung, monHocTrong, MON_TEN_CHUAN, MON_TU_CHON_KEYS } from './lich.js';
import { logger } from './logger.js';

/**
 * Câu hỏi trắc nghiệm nhanh giúp Chủ nhân xác nhận thông tin bản thân ("tôi là ai", lớp, tổ, nhóm/CLB,
 * cơ cấu trường/khối/chương trình, môn học/không học) và mức độ tham gia các sự kiện / manh mối từ Zalo.
 * Quét ứng viên 100% cục bộ (0 tốn token AI), tôn trọng camDoc, kiểm tra laNhayCam và đồng bộ 2 chiều.
 */

const QUIZ_SCHEMA_VERSION = '3';

/*
 * Lời nhắc cho AI mà câu trả lời tạo ra (mục hồ sơ khoá 'quiz:<mã câu>') KHÔNG vĩnh viễn:
 *   - thông tin bản thân (tên, lớp, tổ, nhóm): dùng hết năm học (31/08) → hết hạn thì xoá khỏi hồ sơ
 *     và hỏi lại (giữ câu trả lời cũ để bấm Lưu một lần nếu vẫn đúng);
 *   - tham gia / không tham gia sự kiện: dùng tới hết ngày hôm sau sự kiện → xoá, câu hỏi chuyển 'het_han' (ẩn).
 * Chủ nhân sửa chữ / ngày hết hạn của từng lời nhắc được (hoso.suaHoSo); trả lời lại câu hỏi thì đặt lại như mới.
 */
const NGAY_MS = 86400000;
const KHONG_NGAY_MS = 30 * NGAY_MS;   // sự kiện không rõ ngày: giữ 30 ngày

/** Hết năm học hiện tại (31/08 23:59:59); từ tháng 8 trở đi tính cho năm học sắp tới */
export function hetNamHoc(now = Date.now()) {
    const d = new Date(now);
    const y = d.getMonth() >= 7 ? d.getFullYear() + 1 : d.getFullYear();
    return new Date(y, 7, 31, 23, 59, 59).getTime();
}

function ngayCuaDue(due) {
    const m = String(due || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** dd/mm của một hạn 'YYYY-MM-DD[THH:MM]' */
function ngayNgan(due) {
    const d = ngayCuaDue(due);
    return d ? `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}` : '';
}

/** Ngày cuối của sự kiện mà câu hỏi nói tới: hạn muộn nhất trong các việc gộp vào câu, rồi tới ngày ghi trên câu */
function ngayCuoiSuKien(row) {
    const nc = parseJsonObj(row.ngu_canh_json, {});
    const ids = new Set(Array.isArray(nc.taskIds) ? nc.taskIds : []);
    let cuoi = '';
    if (ids.size) {
        for (const t of listTasks()) {
            if (!ids.has(t.id)) continue;
            for (const x of [t.dueEnd, t.due]) if (x && String(x) > cuoi) cuoi = String(x);
        }
    }
    for (const x of [nc.suKien?.dueEnd, nc.suKien?.due, row.ngay]) if (!cuoi && x) cuoi = String(x);
    return cuoi;
}

/** Hạn dùng lời nhắc của một câu sự kiện: hết ngày hôm sau sự kiện (không rõ ngày → 30 ngày kể từ bây giờ) */
export function hanSuKien(row, now = Date.now()) {
    const d = ngayCuaDue(ngayCuoiSuKien(row));
    if (!d) return now + KHONG_NGAY_MS;
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 23, 59, 59).getTime();
}

const CORE_QUESTIONS = [
    {
        id: 'toi:ten',
        tieuDe: 'Tên hoặc biệt danh của bạn trên Zalo là gì?',
        moTa: 'Gõ các tên mọi người hay gọi hoặc @nhắc bạn (cách nhau dấu phẩy). Các gợi ý bên dưới chỉ là tên hay xuất hiện trong nhóm — chỉ bấm nếu đúng là tên bạn.',
        kieu: 'ban_than'
    },
    {
        id: 'toi:lop',
        tieuDe: 'Bạn thuộc lớp hoặc đơn vị nào?',
        moTa: 'Chọn hoặc gõ lớp / đơn vị hiện tại của bạn (VD: Lớp 10A1, Lớp 12A). Bot ưu tiên lịch của lớp này và tự ẩn thông báo chỉ dành cho lớp khác.',
        kieu: 'ban_than'
    },
    {
        id: 'toi:to',
        tieuDe: 'Trong lớp hoặc nhóm có chia Tổ, bạn thuộc Tổ mấy?',
        moTa: 'Giúp bot giữ lịch trực nhật / làm bài đúng tổ bạn và ẩn việc của tổ khác. Nếu mỗi nhóm chia tổ khác nhau, hãy gõ rõ (VD: "Tổ 1 (lớp), Tổ 4 (nhóm Văn)").',
        kieu: 'ban_than'
    },
    {
        id: 'toi:nhom',
        tieuDe: 'Bạn đang tham gia Nhóm / Ban / CLB nào?',
        moTa: 'Chọn các nhóm / CLB bạn thực sự tham gia (có thể gõ nhiều tên, cách nhau dấu phẩy). Bot dựa vào đây để nhận diện phân công đúng nhóm.',
        kieu: 'ban_than'
    },
    {
        id: 'toi:truong_he',
        tieuDe: 'Bạn đang học ở trường nào, khối & chương trình nào?',
        moTa: 'Giúp bot hiểu cơ cấu trường / khối / hệ (VD: THPT Chuyên ABC · Khối 10 · Chuyên Toán · Hệ Phổ thông hoặc Hệ Tích hợp) để khoanh vùng đúng lịch.',
        kieu: 'ban_than'
    },
    {
        id: 'toi:mon_hoc',
        tieuDe: 'Bạn đang học những môn nào (và môn nào KHÔNG học)?',
        moTa: 'Theo chương trình mới, mỗi lớp/tổ hợp học môn khác nhau. Chọn từng môn Học / Không học bên dưới hoặc gõ (VD: "Học: Toán, Văn, Anh, Tin, Lý, Hóa, Sinh, Sử | Không học: Địa lý, KTPL").',
        kieu: 'ban_than'
    }
];

const CORE_RANK = new Map(CORE_QUESTIONS.map((q, i) => [q.id, i]));

export const SU_KIEN_OPTIONS = [
    { giaTri: 'co', nhan: '✅ Có tham gia' },
    { giaTri: 'mot_phan', nhan: '🟡 Một phần' },
    { giaTri: 'khong', nhan: '🚫 Không tham gia' },
    { giaTri: 'chua_ro', nhan: '❓ Chưa rõ' }
];

const CONG_VIEC_OPTIONS = [
    { giaTri: 'co', nhan: '✅ Có, việc của tôi' },
    { giaTri: 'mot_phan', nhan: '🟡 Làm một phần' },
    { giaTri: 'khong', nhan: '🚫 Không phải việc tôi' },
    { giaTri: 'chua_ro', nhan: '❓ Chưa rõ' }
];

const SU_KIEN_VALID = new Set(SU_KIEN_OPTIONS.map(o => o.giaTri));

export const NGHI_DUA_OPTIONS = [
    { giaTri: 'that', nhan: '✅ Việc thật (thêm lịch)' },
    { giaTri: 'dua', nhan: '🤡 Nói đùa (bỏ qua)' },
    { giaTri: 'chua_ro', nhan: '❓ Chưa rõ' }
];
const NGHI_DUA_VALID = new Set(NGHI_DUA_OPTIONS.map(o => o.giaTri));

const MANH_MOI_VALID = new Set(['tao_viec', 'khong_hoc', 'bo_qua']);

const LOP_CODE_WITH_PREFIX_RE = /\b(?:lop|chi\s+doi)\s+(\d{1,2}(?:\/[0-9]{1,2}|[a-z]{1,6}\d{0,3}))\b/g;
const LOP_CODE_STANDALONE_RE = /(?:^|[^a-z0-9/])((?:6|7|8|9|10|11|12)(?:c[a-z]{1,4}\d{0,2}|[a-z]\d{1,2}))(?![a-z0-9/])/g;
const NON_CLASS_PREFIX_RE = /\b(?:phong|p|bai|cau|muc|phan|tiet|so|nhom|to|trang|hinh|don\s+vi|de|ngay|thang)\s*$/;
const KHOI_LIST_RE = /\bkhoi\s*((?:6|7|8|9|10|11|12)(?:\s*(?:,|va|&|-|–|->|den|toi)\s*(?:6|7|8|9|10|11|12))*)\b/g;
const MON_KHOI_SUBJECT_RE = /\b(?:toan|ngu\s+van|van|tieng\s+anh|anh\s+van|ngoai\s+ngu(?:\s*1)?|vat\s+ly|ly|hoa\s+hoc|hoa|sinh\s+hoc|sinh|lich\s+su|su|dia\s+ly|dia|tin\s+hoc|tin|ktpl|kinh\s+te(?:\s+va)?\s+phap\s+luat|gdcd|cong\s+nghe|gdqp|quoc\s+phong)\s+(?:khoi\s*)?(6|7|8|9|10|11|12)(?![a-z0-9/])(?!\s*(?:h|gio|phut|p|diem|d|tiet|bai|cau|trang|ngay|thang)\b)/g;

export function extractLopCodesFromText(text, { allowExplicitOnly = false } = {}) {
    const s = removeVietnameseTones(cleanSpace(text)).replace(/[,.;:!?()[\]{}"'“”’…]+/g, ' ');
    const found = new Set();
    if (!s) return [];
    for (const m of s.matchAll(LOP_CODE_WITH_PREFIX_RE)) {
        found.add(m[1]);
    }
    if (!allowExplicitOnly) {
        for (const m of s.matchAll(LOP_CODE_STANDALONE_RE)) {
            const idx = (m.index || 0) + (m[0].length - m[1].length);
            const before = s.slice(Math.max(0, idx - 24), idx);
            if (!NON_CLASS_PREFIX_RE.test(before)) found.add(m[1]);
        }
    }
    return [...found];
}

export function extractKhoisFromText(text) {
    const s = chuanHoaVanBan(cleanSpace(text));
    const out = new Set();
    if (!s) return [];
    for (const m of s.matchAll(KHOI_LIST_RE)) {
        for (const d of m[1].matchAll(/\b(6|7|8|9|10|11|12)\b/g)) out.add(d[1]);
    }
    for (const code of extractLopCodesFromText(s)) {
        const km = code.match(/^(\d{1,2})/);
        if (km && Number(km[1]) >= 6 && Number(km[1]) <= 12) out.add(km[1]);
    }
    for (const m of s.matchAll(MON_KHOI_SUBJECT_RE)) {
        out.add(m[1]);
    }
    return [...out];
}

export function extractHeFromText(text) {
    const s = chuanHoaVanBan(cleanSpace(text));
    const tichHop = /\b(?:he|chuong\s+trinh|mon|tieng\s+anh|toan|khoa\s+hoc)\s+tich\s+hop\b|\(\s*tich\s+hop\s*\)/.test(s);
    const phoThong = /\b(?:he|chuong\s+trinh|tieng\s+anh)\s+pho\s+thong\b|\b(?:dai\s+tra|ta\.?\s*de\s+an)\b/.test(s);
    return { tichHop, phoThong };
}

export function tachLopVaLoaiTru(raw) {
    const clean = cleanSpace(raw);
    const norm = removeVietnameseTones(clean);
    const excludedChunks = [];
    for (const m of norm.matchAll(/(?:^|[,.;|\s])(?:tru|ngoai\s+tru|khong\s+phai|khong\s+thuoc)\b([^,.;|]*)/g)) {
        excludedChunks.push(m[1]);
    }
    for (const m of norm.matchAll(/([^,.;|]*\blop\s+\d{1,2}(?:\/[0-9]{1,2}|[a-z]{1,6}\d{0,3})?\s*(?:la\s+)?lop\s+cu[^,.;|]*)/g)) {
        excludedChunks.push(m[1]);
    }
    const excludedText = excludedChunks.join(' ');
    let positiveText = norm;
    for (const ch of excludedChunks) positiveText = positiveText.replace(ch, ' ');
    positiveText = positiveText.replace(/\b(?:tru|ngoai\s+tru|khong\s+phai|khong\s+thuoc)\b/g, ' ');
    const excludedLops = new Set(extractLopCodesFromText(excludedText));
    const positiveLops = new Set(
        extractLopCodesFromText(positiveText).filter(c => !excludedLops.has(c))
    );
    return { positiveText, excludedText, positiveLops, excludedLops };
}

export function parseMonHocBanThan(raw) {
    const monHoc = new Set();
    const monKhongHoc = new Set();
    const clean = cleanSpace(raw);
    if (!clean) return { monHoc, monKhongHoc, monHocTen: [], monKhongHocTen: [] };

    const addItems = (str, targetSet) => {
        for (const item of String(str || '').split(/[,;+&/]+/)) {
            const c = cleanSpace(item);
            if (!c) continue;
            for (const key of monHocTrong(`mon ${c}`)) targetSet.add(key);
        }
    };

    const parts = clean.split(/[|\n]+/).map(s => cleanSpace(s)).filter(Boolean);
    let inExcludedBlock = false;
    for (const part of parts) {
        const np = chuanHoaVanBan(part);
        const exclMatch = np.match(/^(?:khong\s+hoc|khong\s+tham\s+gia|bo\s+mon|bo|tru|ngoai\s+tru|mien)\s*:?\s*(.+)$/);
        if (exclMatch) {
            inExcludedBlock = true;
            addItems(exclMatch[1], monKhongHoc);
            continue;
        }
        const inclMatch = np.match(/^(?:hoc|dang\s+hoc|cac\s+mon|to\s+hop|mon\s+chon|mon)\s*:?\s*(.+)$/);
        if (inclMatch) {
            inExcludedBlock = false;
            addItems(inclMatch[1], monHoc);
            continue;
        }
        // Xử lý cụm "... trừ Địa lý" ngay trong một đoạn không dấu gạch đứng
        const inlineExcl = np.match(/^(.*?)\b(?:tru|khong\s+hoc|khong\s+tham\s+gia|ngoai\s+tru)\s*:?\s*(.+)$/);
        if (inlineExcl) {
            addItems(inlineExcl[1], monHoc);
            addItems(inlineExcl[2], monKhongHoc);
            continue;
        }
        addItems(np, inExcludedBlock ? monKhongHoc : monHoc);
    }
    for (const k of monKhongHoc) monHoc.delete(k);
    return {
        monHoc,
        monKhongHoc,
        monHocTen: [...monHoc].map(k => MON_TEN_CHUAN[k] || k),
        monKhongHocTen: [...monKhongHoc].map(k => MON_TEN_CHUAN[k] || k)
    };
}

export class TracNghiemError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

const khoExists = () => fs.existsSync(path.join(DATA_DIR, 'kho.sqlite'));

const cleanSpace = (s) => String(s || '')
    .replace(/[\u00a0\u200b\u200c\u200d\ufeff\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const normNoTone = (s) => removeVietnameseTones(cleanSpace(s));
const slugify = (s) => normNoTone(s).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);

function rutGonTu(raw, maxLen = 100) {
    const s = cleanSpace(raw);
    if (!s || s.length <= maxLen) return s;
    let cut = s.slice(0, Math.max(20, maxLen - 1));
    const sp = cut.lastIndexOf(' ');
    if (sp >= Math.floor(maxLen * 0.6)) cut = cut.slice(0, sp);
    cut = cut.replace(/[\s,.;:–—\-('"]+$/u, '').trim();
    const mo = (cut.match(/\(/g) || []).length;
    const dong = (cut.match(/\)/g) || []).length;
    if (mo > dong) {
        const lastOpen = cut.lastIndexOf('(');
        if (lastOpen >= 16) cut = cut.slice(0, lastOpen).replace(/[\s,.;:–—\-]+$/u, '').trim();
        else cut += ')';
    }
    if ((cut.match(/'/g) || []).length % 2 === 1) cut += "'";
    if ((cut.match(/"/g) || []).length % 2 === 1) cut += '"';
    return `${cut}…`;
}

function parseJsonArr(raw, fallback = []) {
    try {
        const v = JSON.parse(raw || '[]');
        return Array.isArray(v) ? v : fallback;
    } catch {
        return fallback;
    }
}

function parseJsonObj(raw, fallback = {}) {
    try {
        const v = JSON.parse(raw || '{}');
        return (v && typeof v === 'object' && !Array.isArray(v)) ? v : fallback;
    } catch {
        return fallback;
    }
}

function rowToQuestion(r) {
    return {
        id: r.id,
        nhom: r.nhom,
        tieuDe: cleanSpace(r.tieu_de),
        moTa: cleanSpace(r.mo_ta || ''),
        ngay: r.ngay || '',
        goiY: parseJsonArr(r.goi_y_json, []),
        nguon: parseJsonArr(r.nguon_json, []).map(cleanSpace).filter(Boolean),
        nguCanh: parseJsonObj(r.ngu_canh_json, {}),
        traLoi: cleanSpace(r.tra_loi || ''),
        trangThai: r.trang_thai || 'cho',
        taoLuc: r.tao_luc,
        capNhatLuc: r.cap_nhat_luc
    };
}

const SYNTHETIC_CHAT_RE = /^(?:đoạn chat hiện tại|doan chat hien tai|không rõ đoạn chat|khong ro doan chat|zalo|my documents|tôi \(ở .*\)|toi \(o .*\))$/i;
const MENTION_STOP_RE = /^(?:all|moi|moi nguoi|mng|mn|ae|ace|anh em|ca nha|ca lop|tat ca|everyone|here|bot|ad|admin|mod|ban|em|anh|chi)$/i;
const NHOM_NOISE_RE = /^nh[oó]m\s+(?:trao(?:\s+đ[oổ]i)?|chat|n[aà]y|kia|đ[oó]|m[iì]nh|b[aạ]n|l[oớ]p|tr[uư][oở]ng|c[uũ]|ri[eê]ng|chung|k[ií]n|m[oớ]i|nh[oỏ]|l[oớ]n|kh[aá]c)\b/iu;

// Bỏ tiền tố hành động chung khi gom khâu cùng sự kiện lớn
const STRIP_PREFIX_RE = /^(?:n[oộ]p\s+ti[eề]n|đ[oó]ng\s+ti[eề]n|đ[oó]ng\s+ph[ií]|thu\s+ti[eề]n|thu\s+ph[ií]|chuy[eể]n\s+kho[aả]n|ch[oố]t\s+danh\s+s[aá]ch|đ[aă]ng\s+k[yý]\s+tham\s+gia|đ[aă]ng\s+k[yý]|nh[aắ]c\s+l[aạ]i|nh[aắ]c|chu[aẩ]n\s+b[iị]|tham\s+gia|l[iị]ch|t[oổ]\s+ch[uứ]c)\s+/iu;
const TRIVIAL_TASK_RE = /^(?:mua\s+đ[oồ]\s+l[aặ]t\s+v[aặ]t|vi[eệ]c\s+v[aặ]t|nh[aắ]c\s+vi[eệ]c)/i;
const SERIES_LICH_TAP_RE = /^t[aậ]p\s+theo\s+l[iị]ch\b/iu;

function rutTenSuKien(title) {
    let s = cleanSpace(title);
    if (!s) return '';
    // Bỏ khoảng ngày trong ngoặc như "(14/11 → 17/11)" hoặc nhãn chỉnh sửa
    s = s.replace(/\s*\(\s*\d{1,2}\/\d{1,2}(?:\/\d{2,4})?(?:\s*[→\-–đến]+\s*\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)?\s*\)\s*/g, ' ');
    s = s.replace(/\s*\(đã sửa\)\s*$/iu, '');
    s = cleanSpace(s);

    const lower = normNoTone(s);
    if (/\bhoi trai 20\/11\b/.test(lower)) return 'Hội trại 20/11';
    if (/\ble tong ket\b/.test(lower)) return 'Lễ tổng kết';
    if (/\bhop phu huynh\b/.test(lower)) return 'Họp phụ huynh';
    if (/\bky yeu\b/.test(lower)) return 'Chụp kỷ yếu';

    // Bỏ tiền tố hành động chung nếu phần còn lại vẫn đủ rõ (>= 2 từ và >= 6 ký tự)
    for (let i = 0; i < 2; i++) {
        const next = s.replace(STRIP_PREFIX_RE, '').trim();
        if (next !== s && next.length >= 6 && next.split(/\s+/).length >= 2) s = next;
        else break;
    }

    // Dọn phần râu ria do autoplan ghép sẵn ("- chuẩn bị và ôn tập", "(Quân nhắn nhóm)", "do X gửi trong nhóm Y")
    // nhưng KHÔNG bao giờ cắt ngang sau "khi / lớp / của" giữa câu!
    s = s.replace(/\s*[-–]\s*(?:chu[aẩ]n\s+b[iị]\s+v[aà]\s+[oô]n\s+t[aậ]p|c[aầ]n\s+x[aá]c\s+nh[aậ]n.*)$/iu, '');
    s = s.replace(/\s+do\s+[\p{L}\s]{2,28}\s+g[uử]i(?:\s+(?:trong|ở)\s+nh[oó]m\s+[\p{L}\p{N}\s._()-]{2,32})?$/iu, '');
    s = s.replace(/\s*\((?:theo\s+[^)]+nh[aắ]n[^)]*|[\p{L}\s]{2,24}\s+nh[aắ]n(?:\s+nh[oó]m)?)\)\s*$/iu, '');
    s = s.replace(/,\s*nh[oó]m\s+[^\s)][^)]*\)$/iu, ')');
    s = s.replace(/\(\s*\)/g, '').trim();

    return rutGonTu(s, 105);
}

function trichTenTuTieuDe(tieuDe) {
    return cleanSpace(tieuDe)
        .replace(/^Bạn có (?:tham gia|cần làm việc|cần thực hiện)\s*"?/i, '')
        .replace(/^Việc\s*"?/i, '')
        .replace(/"?\s*(?:không|chứ)\??$/i, '')
        .replace(/^["']|["']$/g, '')
        .trim();
}

const KEY_CONG_VIEC_RE = /^(?:h[aạ]n\s+)?(?:n[oộ]p|in\b|l[aà]m\b|t[aả]i\s+v[eề]|h[oọ]c\s+t[aà]i\s+li[eệ]u|so[aạ]n|vi[eế]t|up\s+l[eê]n|g[uử]i\s+file|g[uử]i\s+b[aà]i|chu[aẩ]n\s+b[iị]\s+slide|ho[aà]n\s+th[aà]nh)/iu;
const KEY_SU_KIEN_RE = /\b(?:h[oộ]i\s+tr[aạ]i|l[eễ]|k[yỷ]\s+y[eế]u|h[oọ]p|t[aậ]p\s+theo\s+l[iị]ch|v[aă]n\s+ngh[eệ]|nh[aả]y|c[oổ]\s+v[uũ]|d[aã]\s+ngo[aạ]i|ngo[aạ]i\s+kh[oó]a|h[oộ]i\s+kh[oỏ]e|thuy[eế]t\s+tr[iì]nh|v[oò]ng\s+s[oơ]\s+lo[aạ]i|cu[oộ]c\s+thi|thi\s+(?:v[aà]o|h[oọ]c|gi[uữ]a|cu[oố]i)|khai\s+gi[aả]ng|t[oổ]ng\s+k[eế]t)\b/iu;

function phanLoaiCauHoi(title, eventName) {
    const joined = `${cleanSpace(title)} ${cleanSpace(eventName)}`;
    if (KEY_CONG_VIEC_RE.test(cleanSpace(title)) && !/\b(?:h[oộ]i\s+tr[aạ]i|k[yỷ]\s+y[eế]u|l[eễ]|h[oộ]p)\b/iu.test(joined)) {
        return 'cong_viec';
    }
    if (KEY_SU_KIEN_RE.test(joined)) return 'su_kien';
    if (KEY_CONG_VIEC_RE.test(cleanSpace(eventName))) return 'cong_viec';
    return 'su_kien';
}

function taoTieuDeCauHoi(eventName, kieu) {
    let ten = cleanSpace(eventName);
    if (kieu === 'cong_viec') {
        ten = ten.replace(/^h[aạ]n\s+(?=n[oộ]p\b|g[uử]i\b|đ[oó]ng\b)/iu, '');
        if (ten) ten = ten[0].toUpperCase() + ten.slice(1);
        return `Bạn có cần làm việc "${ten}" không?`;
    }
    return `Bạn có tham gia "${ten}" không?`;
}

function nenBoQuaTaskTrongQuiz(t, cleanChat, cleanTitle, cleanContent, myNamesNorm) {
    if (!cleanTitle || cleanTitle.length < 4) return true;
    if (t.status === 'done' || cleanTitle.startsWith('❌') || TRIVIAL_TASK_RE.test(cleanTitle)) return true;
    if (SERIES_LICH_TAP_RE.test(cleanTitle)) return false;

    const quoteLow = normNoTone(cleanContent);
    const titleLow = normNoTone(cleanTitle);

    // Việc quá mơ hồ do AI tạo từ tin ngắn kiểu "@Hoài Nam lmm đi"
    if (/^(?:lam viec duoc giao|xu ly viec|giai quyet viec|xem lai tin|nhac viec)\b/.test(titleLow)) {
        if (!cleanContent || cleanContent.length < 40) return true;
    }

    // Tin đùa / trêu chọc không có lịch hạn → không phải sự kiện hay công việc cần hỏi
    if (/\b(?:dua|gion|hua khong cuoi|hua ko cuoi)\b/.test(titleLow) && !t.due) {
        return true;
    }

    // Câu hỏi nhỏ kiểu "Trả lời <ai>..." / "Gửi file X cho 1 bạn" không phải sự kiện hay bài tập chung
    if (/^tra loi\s+/.test(titleLow) && !/\b(?:tham gia|dang ky|nop|chot danh sach|hoi trai|hop|thi)\b/.test(titleLow)) {
        return true;
    }
    if (/^gui\s+(?:file|anh|clip)\b/.test(titleLow) && /\bcho\b/.test(titleLow) && !t.due && !/\b(?:du thi|san pham|vong|bai tap|nop)\b/.test(titleLow)) {
        return true;
    }

    // Tin chỉ @gọi riêng tên một người khác (không @All/cả nhóm và không trùng tên Chủ nhân)
    if (cleanContent && !/@(?:all|everyone|moi nguoi|ca lop|ca nhom)/i.test(quoteLow) && myNamesNorm.size > 0) {
        const mentions = [...cleanContent.matchAll(/@([\p{L}][\p{L}0-9_ ]{1,28})/gu)]
            .map(m => normNoTone(m[1].split(/\s+/).slice(0, 3).join(' ')))
            .filter(m => m && !MENTION_STOP_RE.test(m));
        if (mentions.length) {
            const hitsMe = mentions.some(m => [...myNamesNorm].some(me => m.includes(me) || me.includes(m)));
            if (!hitsMe && cleanContent.length < 70 && !KEY_SU_KIEN_RE.test(cleanTitle)) return true;
        }
    }

    return false;
}

const TOPIC_STOP = new Set([
    'lop', 'nhom', 'tuan', 'nay', 'mai', 'hom', 'ngay', 'thang', 'nam', 'thu', 'cn', 'chu', 'nhat',
    'sang', 'chieu', 'toi', 'luc', 'buoi', 'tiet', 'viec', 'mon', 'han', 'can', 'xac', 'nhan',
    'nhac', 'lai', 'chuan', 'bi', 'on', 'tap', 'trong', 'ngoai', 'cung', 'het', 'khi', 'neu',
    '1', '2', '3', '4', '5', '6', '7'
]);

function chuanHoaTuKhoaNhom(text, chatName = '') {
    let raw = normNoTone(text);
    const compounds = [];
    if (/\b(?:to in|ban in)\b/.test(raw)) compounds.push('to_in', 'in');
    if (/\bbai tap\b/.test(raw)) compounds.push('bai_tap');
    if (/\bvan nghe\b/.test(raw)) compounds.push('van_nghe');
    raw = raw.replace(/\bthu\s*[2-7]\b/g, ' ');
    const chatTokens = chatName ? tuKhoa(chatName) : new Set();
    const out = new Set(compounds);
    for (const w of tuKhoa(raw)) {
        if (!TOPIC_STOP.has(w) && !chatTokens.has(w)) out.add(w);
    }
    return out;
}

function dinhDangNgayNgan(due, dueEnd) {
    if (!due) return '';
    const [dPart, tPart] = String(due).split('T');
    const [, m, day] = dPart.split('-');
    if (!m || !day) return '';
    let out = `${day}/${m}`;
    if (tPart) out += ` ${tPart}`;
    if (dueEnd && dueEnd.startsWith(dPart) && dueEnd.includes('T')) {
        out += `–${dueEnd.slice(11, 16)}`;
    }
    return out;
}

function timTinGocVaNguCanh(d, task, cleanChat, cleanContent) {
    const res = { maTin: null, trichDan: '' };
    const sender = cleanSpace(task.source?.nguoiGui || task.source?.sender || '');
    const khoaChat = cleanChat ? chuanTenChat(cleanChat) : '';

    let tinGoc = null;
    if (khoaChat) {
        try {
            if (task.source?.luc) {
                tinGoc = d.prepare('SELECT id, nguoi_gui, doan_chat, noi_dung, luc FROM tin WHERE khoa_chat = ? AND luc = ? LIMIT 1')
                    .get(khoaChat, Number(task.source.luc));
            }
            if (!tinGoc && cleanContent && cleanContent.length >= 6) {
                const probe = cleanContent.slice(0, 56).replace(/[\\%_]/g, '\\$&');
                tinGoc = d.prepare("SELECT id, nguoi_gui, doan_chat, noi_dung, luc FROM tin WHERE khoa_chat = ? AND noi_dung LIKE ? ESCAPE '\\' ORDER BY luc DESC LIMIT 1")
                    .get(khoaChat, `%${probe}%`);
            }
        } catch { /* bỏ qua lỗi truy vấn ngữ cảnh */ }
    }

    if (tinGoc) {
        res.maTin = tinGoc.id;
        let quote = cleanSpace(tinGoc.noi_dung);
        const realSender = cleanSpace(tinGoc.nguoi_gui) || sender;
        // Nếu tin gốc quá ngắn hoặc bị cắt '…', ghép thêm 1-2 tin kế bên cùng người gửi trong ±90s cho đủ ý
        if ((quote.length < 48 || quote.endsWith('…')) && realSender) {
            try {
                const around = d.prepare(`SELECT id, nguoi_gui, noi_dung, luc FROM tin
                    WHERE khoa_chat = ? AND ABS(luc - ?) <= 90000 AND id != ?
                    ORDER BY luc ASC LIMIT 6`).all(khoaChat, tinGoc.luc, tinGoc.id);
                const same = around
                    .filter(x => chuanTenChat(x.nguoi_gui) === chuanTenChat(realSender) && cleanSpace(x.noi_dung).length >= 4)
                    .map(x => cleanSpace(x.noi_dung));
                if (same.length) {
                    const combined = [...new Set([quote, ...same])].join(' — ');
                    quote = rutGonTu(combined, 160);
                }
            } catch { /* bỏ qua */ }
        } else {
            quote = rutGonTu(quote, 160);
        }
        if (quote) res.trichDan = realSender && realSender !== cleanChat ? `${realSender}: "${quote}"` : `"${quote}"`;
    } else if (cleanContent) {
        const quote = rutGonTu(cleanContent, 160);
        res.trichDan = sender && sender !== cleanChat ? `${sender}: "${quote}"` : `"${quote}"`;
    }

    return res;
}

function layGhiChuSach(taskNote, cleanChat, trichDan) {
    if (!taskNote) return '';
    const lines = String(taskNote)
        .split(/\r?\n/)
        .map(cleanSpace)
        .filter(l => l
            && !/^ngu[oồ]n:/i.test(l)
            && !/^🔁\s*(?:Gộp việc trùng|Đổi lịch)/i.test(l)
            && !/^📋\s*Nội dung từ \d+ việc cũ/i.test(l)
            && !/^\s*[“"]/.test(l)
            && (!cleanChat || l !== cleanChat));
    const joined = rutGonTu(lines.join(' · '), 140);
    if (!joined || (trichDan && normNoTone(trichDan).includes(normNoTone(joined.slice(0, 30))))) return '';
    return joined;
}

const CHUYEN_MA_MAP = {
    ctin: 'Chuyên Tin',
    ct: 'Chuyên Toán',
    cl: 'Chuyên Lý',
    ch: 'Chuyên Hóa',
    cs: 'Chuyên Sinh',
    ca: 'Chuyên Anh',
    cv: 'Chuyên Văn',
    csu: 'Chuyên Sử',
    cdia: 'Chuyên Địa'
};

function scanCandidates(d) {
    const cfg = loadConfig();
    const camDoc = cfg.camDoc || [];
    // Tên trường viết tắt / không dấu (VD "abc" → "THPT Chuyên ABC") đọc từ config.json riêng của máy (khoá "vietTatTruong"),
    // không ghi cứng tên trường thật trong code.
    const vietTatTruong = Object.entries(cfg.vietTatTruong && typeof cfg.vietTatTruong === 'object' && !Array.isArray(cfg.vietTatTruong) ? cfg.vietTatTruong : {})
        .map(([vt, ten]) => [normNoTone(vt), cleanSpace(String(ten ?? ''))])
        .filter(([vt, ten]) => vt.length >= 2 && ten.length >= 4)
        .map(([vt, ten]) => [new RegExp(`\\b${vt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`), ten]);
    const tenCandidates = new Map();
    const lopCandidates = new Map();
    const toCandidates = new Map();
    const nhomCandidates = new Map();
    const schoolCandidates = new Map();
    const khoiCandidates = new Map();
    const chuyenCandidates = new Map();
    const heCandidates = new Map();
    const monClassScores = new Map();
    const monSchoolScores = new Map();

    const addCand = (map, rawVal, label, source, weight = 1) => {
        const val = cleanSpace(rawVal);
        const k = normNoTone(val);
        if (!k || k.length < 2 || laNhayCam(val)) return;
        const cur = map.get(k) || { giaTri: val, nhan: cleanSpace(label || val), score: 0, nguon: new Set() };
        cur.score += weight;
        if (source) cur.nguon.add(cleanSpace(source));
        map.set(k, cur);
    };
    const addMonScore = (map, text, weight = 1) => {
        for (const m of monHocTrong(text)) {
            map.set(m, (map.get(m) || 0) + weight);
        }
    };
    const scanCoCauText = (text, source, baseWeight = 2, isHomeroom = false) => {
        if (!text) return;
        const clean = cleanSpace(text);
        const norm = normNoTone(clean);
        for (const m of clean.matchAll(/\b(?:trường\s+)?(THPT(?:\s+Chuyên)?\s+[\p{L}0-9 .-]{3,42}|THCS\s+[\p{L}0-9 .-]{3,42})/gu)) {
            const name = cleanSpace(m[1]).replace(/\s+(?:năm\s+học|khối|lớp|tp\.?hcm|tphcm).*$/iu, '').trim();
            if (name.length >= 6 && name.length <= 50) addCand(schoolCandidates, name, name, source, baseWeight * 2);
        }
        for (const [re, tenDu] of vietTatTruong) {
            if (re.test(norm)) addCand(schoolCandidates, tenDu, tenDu, source, baseWeight * 2.5);
        }
        const khois = extractKhoisFromText(clean);
        // Nếu 1 văn bản trường liệt kê cả 3-4 khối (VD lịch thi toàn trường), không dồn hết điểm thành khối của Chủ nhân
        const khoiWeight = khois.length >= 3 ? 0.5 : (isHomeroom ? baseWeight * 3 : baseWeight);
        for (const kh of khois) addCand(khoiCandidates, `Khối ${kh}`, `Khối ${kh}`, source, khoiWeight);

        for (const code of extractLopCodesFromText(clean)) {
            const suffix = code.replace(/^\d{1,2}/, '');
            if (CHUYEN_MA_MAP[suffix]) addCand(chuyenCandidates, CHUYEN_MA_MAP[suffix], CHUYEN_MA_MAP[suffix], source, isHomeroom ? baseWeight * 3 : baseWeight);
        }
        for (const m of clean.matchAll(/\bchuyên\s+(toán|văn|ngữ văn|anh|tiếng anh|lý|vật lý|hóa|hóa học|sinh|lịch sử|sử|địa|tin(?:\s*học)?)\b/giu)) {
            const key = [...monHocTrong(`chuyên ${m[1]}`)][0];
            if (key && MON_TEN_CHUAN[key]) addCand(chuyenCandidates, `Chuyên ${MON_TEN_CHUAN[key]}`, `Chuyên ${MON_TEN_CHUAN[key]}`, source, baseWeight);
        }
        const he = extractHeFromText(clean);
        if (he.tichHop) addCand(heCandidates, 'Hệ Tích hợp', 'Hệ Tích hợp', source, baseWeight);
        if (he.phoThong) addCand(heCandidates, 'Hệ Phổ thông', 'Hệ Phổ thông', source, baseWeight);
        if (/\bta\.?ccqt\b/i.test(clean)) addCand(heCandidates, 'Có TA.CCQT / Tiếng Anh tăng cường', 'TA.CCQT', source, baseWeight * 0.8);

        if (isHomeroom) addMonScore(monClassScores, clean, baseWeight);
        addMonScore(monSchoolScores, clean, baseWeight * 0.5);
    };

    // Tập tên & lớp Chủ nhân đã biết (từ config + câu đã trả lời) để lọc các tin @nhắc riêng người khác và ưu tiên khối đang học
    const myNamesNorm = new Set((cfg.canPhanHoi?.tenCuaToi || []).map(x => normNoTone(x)).filter(x => x.length >= 2));
    const existingRows = d.prepare('SELECT * FROM cau_hoi').all();
    const answeredEvents = existingRows.filter(r => r.nhom === 'su_kien' && (r.trang_thai === 'da_tra_loi' || r.trang_thai === 'bo_qua'));
    const answeredBanThanTen = existingRows.find(r => r.id === 'toi:ten' && r.trang_thai === 'da_tra_loi')?.tra_loi || '';
    for (const part of answeredBanThanTen.split(/[,;\n]/)) {
        const n = normNoTone(part);
        if (n.length >= 2) myNamesNorm.add(n);
    }
    const answeredLop = existingRows.find(r => r.id === 'toi:lop' && r.trang_thai === 'da_tra_loi')?.tra_loi || '';
    const lopParsed = tachLopVaLoaiTru(answeredLop);
    for (const code of lopParsed.positiveLops) {
        const km = code.match(/^(\d{1,2})/);
        if (km && Number(km[1]) >= 6 && Number(km[1]) <= 12) addCand(khoiCandidates, `Khối ${km[1]}`, `Khối ${km[1]}`, 'Lớp bạn đã chọn', 50);
        const suf = code.replace(/^\d{1,2}/, '');
        if (CHUYEN_MA_MAP[suf]) addCand(chuyenCandidates, CHUYEN_MA_MAP[suf], CHUYEN_MA_MAP[suf], 'Lớp bạn đã chọn', 40);
    }

    // 1. Config: tên của tôi
    for (const ten of cfg.canPhanHoi?.tenCuaToi || []) {
        addCand(tenCandidates, ten, ten, 'Cài đặt tên của bạn', 100);
    }

    // 2. Đoạn chat & tin nhắn trong kho (luôn loại bỏ camDoc và chat giả/placeholder)
    const homeroomChatKeys = new Set();
    try {
        const chats = d.prepare('SELECT doan_chat, khoa_chat, la_nhom, COUNT(*) AS n FROM tin GROUP BY khoa_chat ORDER BY n DESC LIMIT 80').all();
        for (const c of chats) {
            const chat = cleanSpace(c.doan_chat);
            if (!chat || SYNTHETIC_CHAT_RE.test(chat) || biCamDoc(chat, cfg)) continue;
            const logBoost = Math.min(6, Math.log2(c.n + 1));

            let isHomeroomChat = false;
            for (const m of chat.matchAll(/(?:l[oớ]p|lop)\s+([0-9]{1,2}(?:\/[0-9]{1,2}|[A-Za-zÀ-ỹ0-9]{1,5}))/giu)) {
                const v = `Lớp ${m[1].toUpperCase()}`;
                addCand(lopCandidates, v, v, `Nhóm "${chat}"`, 4 + logBoost);
                if (!lopParsed.excludedLops.has(m[1].toLowerCase())) isHomeroomChat = true;
            }
            if (c.la_nhom) {
                const leadClass = chat.match(/^((?:1[0-2]|[1-9])[A-Za-z]{1,5}\d{0,2})(?=[\s\-_.]|$)/u);
                if (leadClass) {
                    const v = `Lớp ${leadClass[1].toUpperCase()}`;
                    addCand(lopCandidates, v, v, `Nhóm "${chat}" (${c.n} tin)`, 5 + logBoost);
                    if (!lopParsed.excludedLops.has(leadClass[1].toLowerCase())) isHomeroomChat = true;
                }
            }
            if (isHomeroomChat && c.n >= 5) homeroomChatKeys.add(c.khoa_chat);
            scanCoCauText(chat, `Nhóm "${chat}"`, 2 + logBoost * 0.4, isHomeroomChat);
            for (const m of chat.matchAll(/(?<![\p{L}\p{N}])t[oổ]\s*(\d{1,2})(?![\p{L}\p{N}])|\(\s*to\s*([1-9]|1[0-2])\s*\)/giu)) {
                const v = `Tổ ${Number(m[1] || m[2])}`;
                addCand(toCandidates, v, v, `Nhóm "${chat}"`, 3 + logBoost * 0.5);
            }
            if (c.la_nhom && /^(?:nh[oó]m|clb|c[aâ]u l[aạ]c b[oộ]|ban|đ[oộ]i|team)\b/iu.test(chat)) {
                addCand(nhomCandidates, chat, chat, `Nhóm Zalo "${chat}"`, 5 + logBoost);
            } else if (c.la_nhom) {
                let foundSub = false;
                for (const m of chat.matchAll(/\b((?:clb|c[aâ]u l[aạ]c b[oộ]|ban)\s+[\p{L}\p{N}&._-]{2,}(?:\s+[\p{L}\p{N}&._-]{1,}){0,5})/giu)) {
                    const cand = cleanSpace(m[1]);
                    if (cand.length >= 5) {
                        addCand(nhomCandidates, cand, cand, `Nhóm Zalo "${chat}"`, 4 + logBoost * 0.5);
                        foundSub = true;
                    }
                }
                if (!foundSub && chat.length >= 3 && !/^10|^\d{1,2}[A-Z]/i.test(chat) && !/l[oớ]p/i.test(chat)) {
                    addCand(nhomCandidates, chat, chat, `Nhóm Zalo "${chat}"`, 3 + logBoost * 0.4);
                }
            }
        }

        // Tin gần đây (tối đa 500 tin, trừ camDoc)
        const boQua = camDoc.map(chuanTenChat);
        const whereBoQua = boQua.length ? `AND khoa_chat NOT IN (${boQua.map(() => '?').join(', ')})` : '';
        const tinRows = d.prepare(`SELECT doan_chat, khoa_chat, nguoi_gui, cua_toi, noi_dung FROM tin WHERE 1=1 ${whereBoQua} ORDER BY luc DESC LIMIT 500`).all(...boQua);

        const scanTinRow = (r) => {
            const chat = cleanSpace(r.doan_chat);
            if (!chat || SYNTHETIC_CHAT_RE.test(chat) || biCamDoc(chat, cfg)) return;
            const txt = cleanSpace(r.noi_dung);
            const sender = cleanSpace(r.nguoi_gui);
            if (r.cua_toi && sender && !/^t[oô]i$/i.test(sender)) {
                addCand(tenCandidates, sender, sender, `Tin bạn gửi ở "${chat}"`, 10);
            }
            for (const m of txt.matchAll(/@([\p{L}][\p{L}0-9_ ]{1,28})/gu)) {
                const rawWords = m[1].trim().split(/\s+/).filter(Boolean);
                if (!rawWords.length) continue;
                const startsUpper = /^\p{Lu}/u.test(rawWords[0]);
                const picked = [rawWords[0]];
                if (startsUpper) {
                    for (let i = 1; i < Math.min(rawWords.length, 4); i++) {
                        if (/^\p{Lu}/u.test(rawWords[i])) picked.push(rawWords[i]);
                        else break;
                    }
                }
                const candidate = picked.join(' ').trim();
                const normCand = normNoTone(candidate);
                const isKnownName = myNamesNorm.has(normCand);
                if (candidate.length >= (isKnownName ? 2 : 3) && !MENTION_STOP_RE.test(normCand)) {
                    addCand(tenCandidates, candidate, candidate, `Được @nhắc trong "${chat}"`, isKnownName ? 25 : 1.5);
                }
            }
            for (const m of txt.matchAll(/(?<![\p{L}\p{N}])t[oổ]\s*(\d{1,2})(?![\p{L}\p{N}])/giu)) {
                const n = Number(m[1]);
                if (n >= 1 && n <= 20) addCand(toCandidates, `Tổ ${n}`, `Tổ ${n}`, `Nhóm "${chat}"`, 2);
            }
            for (const m of txt.matchAll(/(?:l[oớ]p|lop)\s+([0-9]{1,2}(?:\/[0-9]{1,2}|[A-Za-z0-9]{1,4}))/giu)) {
                const v = `Lớp ${m[1].toUpperCase()}`;
                addCand(lopCandidates, v, v, `Tin nhắn ở "${chat}"`, 1.5);
            }
            for (const m of txt.matchAll(/(?<![\p{L}\p{N}])(nh[oó]m\s+\d{1,2}|(?:clb|c[aâ]u l[aạ]c b[oộ])\s+[\p{L}0-9&]{2,}(?:\s+[\p{L}0-9&]{1,}){0,4})(?![\p{L}\p{N}])/giu)) {
                const cand = cleanSpace(m[1]);
                if (!NHOM_NOISE_RE.test(cand) && cand.length >= 5) {
                    addCand(nhomCandidates, cand, cand, `Tin nhắn ở "${chat}"`, 1.5);
                }
            }
            if (homeroomChatKeys.has(r.khoa_chat || chuanTenChat(chat))) {
                addMonScore(monClassScores, txt, 0.4);
            }
        };

        for (const r of tinRows) scanTinRow(r);

        // Nếu 500 tin gần nhất chưa thấy Tổ nào, tìm rộng hơn các tin có chữ "tổ"
        if (toCandidates.size < 2) {
            const extraTo = d.prepare(`SELECT doan_chat, khoa_chat, nguoi_gui, cua_toi, noi_dung FROM tin
                WHERE (khong_dau LIKE '%to %' OR noi_dung LIKE '%Tổ %' OR noi_dung LIKE '%tổ %') ${whereBoQua}
                ORDER BY luc DESC LIMIT 200`).all(...boQua);
            for (const r of extraTo) scanTinRow(r);
        }
    } catch (e) {
        logger.warn(`[Trắc nghiệm] Quét tin nhắn kho: ${e.message}`);
    }

    // 3. Tài liệu cho AI & Kho file (TKB, lịch thi, đề cương → suy ra trường, khối, lớp, hệ, môn)
    try {
        for (const docMeta of listDocs()) {
            const doc = getDoc(docMeta.id);
            const full = cleanSpace(`${doc.ten}\n${doc.noiDung.slice(0, 4000)}`);
            const laTkb = /\btkb\b|th[oờ]i\s*kh[oó]a\s*bi[eể]u|l[iị]ch\s*h[oọ]c|m[oô]n\s*h[oọ]c/iu.test(full);
            for (const m of full.matchAll(/(?:l[oớ]p|lop)\s+([0-9]{1,2}(?:\/[0-9]{1,2}|[A-Za-z0-9]{1,4}))/giu)) {
                const v = `Lớp ${m[1].toUpperCase()}`;
                addCand(lopCandidates, v, v, `Tài liệu "${rutGonTu(doc.ten, 45)}"`, 2.5);
            }
            for (const m of full.matchAll(/(?<![\p{L}\p{N}])t[oổ]\s*(\d{1,2})(?![\p{L}\p{N}])/giu)) {
                const n = Number(m[1]);
                if (n >= 1 && n <= 20) addCand(toCandidates, `Tổ ${n}`, `Tổ ${n}`, `Tài liệu "${rutGonTu(doc.ten, 45)}"`, 1.5);
            }
            scanCoCauText(full, `Tài liệu "${rutGonTu(doc.ten, 40)}"`, laTkb ? 4 : 2, laTkb);
        }
    } catch { /* bỏ qua */ }

    try {
        const fileRows = d.prepare(`SELECT ten, doan_chat, khoa_chat, loai, chu_de, chu FROM file
            WHERE trang_thai != 'rac' ORDER BY nhan_luc DESC LIMIT 30`).all();
        for (const f of fileRows) {
            if (f.doan_chat && biCamDoc(f.doan_chat, cfg)) continue;
            const snippet = cleanSpace(`${f.ten} ${f.loai || ''} ${f.chu_de || ''} ${String(f.chu || '').slice(0, 2500)}`);
            const isHomeFile = Boolean(f.khoa_chat && homeroomChatKeys.has(f.khoa_chat));
            scanCoCauText(snippet, `File "${rutGonTu(f.ten, 40)}"`, isHomeFile ? 3 : 1.5, isHomeFile);
        }
    } catch { /* bảng file chưa có */ }

    // 4. Ghi nhớ đoạn chat (trừ camDoc)
    try {
        const { daCo = [] } = listGhiNho();
        for (const gn of daCo) {
            const chat = cleanSpace(gn.chat);
            if (!chat || biCamDoc(chat, cfg)) continue;
            for (const m of chat.matchAll(/(?:l[oớ]p|lop)\s+([0-9]{1,2}(?:\/[0-9]{1,2}|[A-Za-z0-9]{1,4}))/giu)) {
                const v = `Lớp ${m[1].toUpperCase()}`;
                addCand(lopCandidates, v, v, `Ghi nhớ "${chat}"`, 3);
            }
        }
    } catch { /* bỏ qua */ }

    // 5. Công việc mở (ngoài camDoc) → gợi ý Tổ / Lớp + gom cụm sự kiện / công việc rõ ràng
    const rawEventItems = [];
    try {
        const tasks = listTasks();
        for (const t of tasks) {
            const cleanChat = cleanSpace(t.source?.chat || t.source?.group || '');
            if (cleanChat && biCamDoc(cleanChat, cfg)) continue;
            const cleanTitle = cleanSpace(t.title);
            const cleanNote = cleanSpace(t.note);
            const cleanContent = cleanSpace(t.source?.content || '');
            const cleanSender = cleanSpace(t.source?.nguoiGui || t.source?.sender || '');
            const cleanFile = cleanSpace(t.source?.file || '');
            const text = `${cleanTitle} ${cleanNote}`;

            for (const m of text.matchAll(/(?<![\p{L}\p{N}])t[oổ]\s*(\d{1,2})(?![\p{L}\p{N}])/giu)) {
                const n = Number(m[1]);
                if (n >= 1 && n <= 20) addCand(toCandidates, `Tổ ${n}`, `Tổ ${n}`, `Công việc "${rutGonTu(cleanTitle, 45)}"`, 2);
            }
            for (const m of text.matchAll(/(?:l[oớ]p|lop)\s+([0-9]{1,2}(?:\/[0-9]{1,2}|[A-Za-z0-9]{1,4}))/giu)) {
                const v = `Lớp ${m[1].toUpperCase()}`;
                addCand(lopCandidates, v, v, `Công việc "${rutGonTu(cleanTitle, 45)}"`, 2);
            }
            for (const m of cleanContent.matchAll(/@([\p{L}][\p{L}0-9_ ]{1,28})/gu)) {
                const words = m[1].trim().split(/\s+/).filter(Boolean);
                if (!words.length) continue;
                const picked = [words[0]];
                if (/^\p{Lu}/u.test(words[0])) {
                    for (let i = 1; i < Math.min(words.length, 4) && /^\p{Lu}/u.test(words[i]); i++) picked.push(words[i]);
                }
                const cand = picked.join(' ').trim();
                const nc = normNoTone(cand);
                if (cand.length >= 3 && !MENTION_STOP_RE.test(nc)) {
                    addCand(tenCandidates, cand, cand, `Được @nhắc ở "${cleanChat || 'công việc'}"`, 3);
                }
            }

            if (nenBoQuaTaskTrongQuiz(t, cleanChat, cleanTitle, cleanContent, myNamesNorm)) continue;

            const isLichTapSeries = SERIES_LICH_TAP_RE.test(cleanTitle);
            const eventName = isLichTapSeries
                ? `Lịch tập${cleanSender ? ` theo ảnh ${cleanSender} gửi` : ''}`
                : rutTenSuKien(cleanTitle);
            if (!eventName || eventName.length < 6 || eventName.split(/\s+/).length < 2) continue;

            const chatKey = cleanChat && !SYNTHETIC_CHAT_RE.test(cleanChat) ? chuanTenChat(cleanChat) : '';
            const slug = isLichTapSeries
                ? slugify(`lich tap ${chatKey || cleanSender || 'chung'}`)
                : slugify(eventName);
            if (!slug) continue;

            const ctx = timTinGocVaNguCanh(d, t, cleanChat, cleanContent);
            const ghiChu = layGhiChuSach(t.note, cleanChat, ctx.trichDan);
            rawEventItems.push({
                task: t,
                cleanTitle,
                cleanChat: SYNTHETIC_CHAT_RE.test(cleanChat) ? '' : cleanChat,
                chatKey,
                cleanSender,
                cleanFile,
                eventName,
                slug,
                isLichTapSeries,
                keywords: chuanHoaTuKhoaNhom(eventName, cleanChat),
                kieu: phanLoaiCauHoi(cleanTitle, eventName),
                dueDay: t.due ? String(t.due).slice(0, 10) : '',
                ctx,
                ghiChu
            });
        }
    } catch (e) {
        logger.warn(`[Trắc nghiệm] Quét công việc: ${e.message}`);
    }

    // Gom cụm các task trùng / nhiều khâu của cùng 1 sự kiện / 1 chuỗi lịch tập
    // Đưa việc lớn / việc độc lập vào trước để việc con tự động gộp vào cụm của việc lớn cha
    const clusters = [];
    const clusterByTaskId = new Map();
    const orderedItems = [
        ...rawEventItems.filter(x => !x.task.parentId),
        ...rawEventItems.filter(x => x.task.parentId)
    ];
    for (const item of orderedItems) {
        let target = item.task.parentId ? clusterByTaskId.get(item.task.parentId) : null;
        if (!target) {
            target = clusters.find(cl => {
                if (cl.slug === item.slug) return true;
                if (item.isLichTapSeries && cl.isLichTapSeries && item.chatKey && cl.chatKey === item.chatKey) return true;
                if (!item.chatKey || cl.chatKey !== item.chatKey) return false;
                return cl.items.some(prev => {
                    if (prev.kieu !== item.kieu) return false;
                    let shared = 0;
                    for (const w of item.keywords) if (prev.keywords.has(w)) shared++;
                    if (shared < 2) return false;
                    const minSize = Math.max(1, Math.min(item.keywords.size, prev.keywords.size));
                    const ratio = shared / minSize;
                    if (ratio >= 0.58) return true;
                    if (item.dueDay && prev.dueDay) {
                        const diffDays = Math.abs(Date.parse(item.dueDay) - Date.parse(prev.dueDay)) / 86400000;
                        if (diffDays <= 1.5 && ratio >= 0.45) return true;
                    }
                    return false;
                });
            });
        }

        if (!target) {
            target = {
                slug: item.slug,
                chatKey: item.chatKey,
                dueDay: item.dueDay,
                isLichTapSeries: item.isLichTapSeries,
                keywords: new Set(item.keywords),
                items: [item]
            };
            clusters.push(target);
        } else {
            target.items.push(item);
            for (const w of item.keywords) target.keywords.add(w);
            if (item.dueDay && (!target.dueDay || item.dueDay < target.dueDay)) target.dueDay = item.dueDay;
        }
        if (item.task.id && !item.task.parentId) clusterByTaskId.set(item.task.id, target);
    }

    const suKienList = clusters.map(cl => {
        // Chọn đại diện rõ ràng nhất (luôn ưu tiên việc lớn cha, lịch tập gọn, tiêu đề đầy đủ, ít dấu ?/mơ hồ)
        const sorted = [...cl.items].sort((a, b) => {
            const score = (x) => {
                let s = x.eventName.length;
                if (!x.task.parentId) s += 1000;
                if (/\bh[iì]nh nh[uư]|c[aầ]n x[aá]c nh[aậ]n|\?/.test(normNoTone(x.eventName))) s -= 40;
                if (x.cleanTitle.length > x.eventName.length) s += 5;
                if (x.task.due) s += 10;
                return s;
            };
            return score(b) - score(a);
        });
        const rep = sorted[0];

        // Giữ nguyên ID nếu Chủ nhân đã trả lời / bỏ qua một hoặc nhiều câu thuộc cụm này trước đó
        const memberSlugs = new Set(cl.items.map(x => `su_kien:${x.slug}`));
        const matchingAns = answeredEvents.filter(r => {
            if (memberSlugs.has(r.id)) return true;
            const oldName = trichTenTuTieuDe(r.tieu_de);
            const oldKw = chuanHoaTuKhoaNhom(oldName, rep.cleanChat);
            if (oldKw.size < 2) return false;
            let chung = 0;
            for (const w of oldKw) if (cl.keywords.has(w)) chung++;
            return chung >= 2 && chung >= Math.ceil(Math.min(oldKw.size, cl.keywords.size) * 0.65);
        });
        const existingAns = matchingAns[0] || null;
        const extraRefreshIds = matchingAns.slice(1).map(r => r.id);

        let eventName = rep.eventName;
        if (cl.isLichTapSeries) {
            eventName = cl.items.length > 1
                ? `${rep.eventName} (${cl.items.length} buổi)`
                : rep.cleanTitle;
        }

        const kieu = cl.items.some(x => x.kieu === 'su_kien') ? 'su_kien' : 'cong_viec';
        const tieuDe = taoTieuDeCauHoi(eventName, kieu);
        const goiY = kieu === 'cong_viec' ? CONG_VIEC_OPTIONS : SU_KIEN_OPTIONS;

        const earliestDue = cl.items.map(x => x.task.due).filter(Boolean).sort()[0] || '';
        const senders = [...new Set(cl.items.map(x => x.cleanSender).filter(Boolean))];
        const chats = [...new Set(cl.items.map(x => x.cleanChat).filter(Boolean))];
        const files = [...new Set(cl.items.map(x => x.cleanFile).filter(Boolean))];
        const nguonSet = new Set(chats);
        if (!nguonSet.size && cl.items.some(x => x.task.source?.type === 'manual')) nguonSet.add('Công việc tạo tay');

        const withQuote = cl.items.find(x => x.ctx.trichDan && x.ctx.maTin) || cl.items.find(x => x.ctx.trichDan);
        const trichDan = withQuote?.ctx.trichDan || '';
        const maTin = withQuote?.ctx.maTin || cl.items.find(x => x.ctx.maTin)?.ctx.maTin || null;
        const ghiChu = cl.items.map(x => x.ghiChu).find(Boolean) || '';
        const viecLienQuan = cl.items.length > 1
            ? cl.items.map(x => {
                const ngayStr = dinhDangNgayNgan(x.task.due, x.task.dueEnd);
                return ngayStr ? `${rutGonTu(x.cleanTitle, 58)} (${ngayStr})` : rutGonTu(x.cleanTitle, 64);
            })
            : [];

        // Mô tả 1 câu rõ ràng, không lặp lại y nguyên tiêu đề
        const moTaParts = [];
        const mainChat = chats[0] || '';
        const sameSenderAndDm = senders.length === 1 && mainChat && chuanTenChat(senders[0]) === chuanTenChat(mainChat);
        if (sameSenderAndDm) {
            moTaParts.push(`${senders[0]} nhắn riêng`);
        } else if (senders.length && mainChat) {
            moTaParts.push(`${senders.slice(0, 2).join(', ')} nhắc trong nhóm "${mainChat}"`);
        } else if (senders.length) {
            moTaParts.push(`${senders[0]} gửi`);
        } else if (mainChat) {
            moTaParts.push(`Từ nhóm "${mainChat}"`);
        }
        if (files.length && !/ảnh \(GLM/i.test(files[0])) moTaParts.push(`từ file "${rutGonTu(files[0], 40)}"`);
        else if (files.length) moTaParts.push('từ ảnh lịch');
        if (cl.isLichTapSeries && cl.items.length > 1) {
            const slots = cl.items.map(x => dinhDangNgayNgan(x.task.due, x.task.dueEnd)).filter(Boolean);
            if (slots.length) moTaParts.push(`gồm ${cl.items.length} buổi (${slots.join(', ')})`);
        } else if (cl.items.length > 1) {
            moTaParts.push(`gom từ ${cl.items.length} việc liên quan`);
        }
        const hintAction = kieu === 'cong_viec'
            ? 'Chọn "Không phải việc tôi" sẽ tự đóng các việc bot tạo cho nội dung này.'
            : 'Chọn "Không tham gia" sẽ tự ẩn & đóng các lịch nhắc liên quan.';
        const moTa = moTaParts.length ? `${moTaParts.join(' · ')}. ${hintAction}` : hintAction;

        const id = existingAns ? existingAns.id : `su_kien:${cl.slug}`;
        return {
            id,
            extraRefreshIds,
            tieuDe,
            eventName,
            moTa,
            ngay: earliestDue,
            goiY,
            nguon: nguonSet,
            count: cl.items.length,
            nguCanh: {
                kieu,
                nguoiGui: senders.slice(0, 2).join(', '),
                nhomChat: chats[0] || '',
                trichDan,
                ghiChu,
                viecLienQuan: viecLienQuan.slice(0, 6),
                taskIds: cl.items.map(x => x.task.id),
                maTin,
                maViec: rep.task.id ? rep.task.id.slice(0, 6) : ''
            }
        };
    })
        .sort((a, b) => (b.count - a.count) || String(a.ngay || '9').localeCompare(String(b.ngay || '9')))
        .slice(0, 16);

    const formatList = (map, limit = 6) => [...map.values()]
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map(x => {
            const srcs = [...x.nguon].slice(0, 3);
            return { giaTri: x.giaTri, nhan: x.nhan, ghiChu: srcs.join(' · '), nguon: srcs };
        });

    const toTop = formatList(toCandidates, 6);
    if (toTop.length < 4) {
        const have = new Set(toTop.map(x => normNoTone(x.giaTri)));
        for (let i = 1; i <= 4; i++) {
            const label = `Tổ ${i}`;
            if (!have.has(normNoTone(label))) toTop.push({ giaTri: label, nhan: label, ghiChu: '', nguon: [] });
        }
    }

    // Tổng hợp gợi ý Cơ cấu Trường / Khối / Hệ (`toi:truong_he`)
    const topSchools = formatList(schoolCandidates, 2);
    const topKhois = formatList(khoiCandidates, 2);
    const topChuyens = formatList(chuyenCandidates, 2);
    const topHes = formatList(heCandidates, 3);
    const truongHeMap = new Map();
    const addTH = (parts, srcs = []) => {
        const cleanParts = parts.map(cleanSpace).filter(Boolean);
        if (!cleanParts.length) return;
        const val = cleanParts.join(' · ');
        const k = normNoTone(val);
        if (!truongHeMap.has(k)) {
            truongHeMap.set(k, { giaTri: val, nhan: val, ghiChu: srcs.slice(0, 3).join(' · '), nguon: srcs.slice(0, 3) });
        }
    };
    const s0 = topSchools[0]?.giaTri || '';
    const k0 = topKhois[0]?.giaTri || '';
    const c0 = topChuyens[0]?.giaTri || '';
    const allThSrc = [...new Set([...(topSchools[0]?.nguon || []), ...(topKhois[0]?.nguon || []), ...(topChuyens[0]?.nguon || [])])];
    const hasTichHop = topHes.some(h => /tich hop|ccqt/i.test(normNoTone(h.giaTri)));
    const hasPhoThong = topHes.some(h => /pho thong/i.test(normNoTone(h.giaTri)));
    if (s0 || k0 || c0) {
        if (hasPhoThong || hasTichHop) {
            if (hasPhoThong || !hasTichHop) addTH([s0, k0, c0, 'Hệ Phổ thông'], allThSrc);
            if (hasTichHop) addTH([s0, k0, c0, 'Hệ Tích hợp'], allThSrc);
        } else {
            addTH([s0, k0, c0, 'Hệ Phổ thông'], allThSrc);
            addTH([s0, k0, c0, 'Hệ Tích hợp'], allThSrc);
        }
    }
    for (const h of topHes) addTH([s0, k0, c0, h.giaTri], [...allThSrc, ...(h.nguon || [])]);
    if (truongHeMap.size < 2 && k0) addTH([s0, k0, c0], allThSrc);
    const truongHeTop = [...truongHeMap.values()].slice(0, 5);

    // Tổng hợp gợi ý Môn học / Môn KHÔNG học (`toi:mon_hoc`)
    const monGoiYKeys = [...monClassScores.entries()]
        .filter(([, sc]) => sc >= 1)
        .sort((a, b) => b[1] - a[1])
        .map(([k]) => k);
    const monAllSeenKeys = [...new Set([...monGoiYKeys, ...monSchoolScores.keys()])];
    const monTuChonChuaRo = monAllSeenKeys.filter(k => MON_TU_CHON_KEYS.has(k) && !monGoiYKeys.includes(k));
    const monHocTop = [];
    if (monGoiYKeys.length >= 2) {
        const hocLabels = monGoiYKeys.map(k => MON_TEN_CHUAN[k] || k);
        const combo = `Học: ${hocLabels.join(', ')}${monTuChonChuaRo.length ? ` | Không học: ${monTuChonChuaRo.map(k => MON_TEN_CHUAN[k] || k).join(', ')}` : ''}`.slice(0, 290);
        monHocTop.push({
            giaTri: combo,
            nhan: `📋 Theo TKB/lớp: ${hocLabels.slice(0, 5).join(', ')}${hocLabels.length > 5 ? '…' : ''}`,
            ghiChu: 'Suy từ TKB & tài liệu lớp của bạn',
            nguon: []
        });
    }
    const phoBienKhongChon = ['dia', 'ktpl', 'cong_nghe', 'am_nhac', 'my_thuat'].filter(k => monSchoolScores.has(k) && !monGoiYKeys.includes(k));
    if (phoBienKhongChon.length) {
        const lbls = phoBienKhongChon.map(k => MON_TEN_CHUAN[k] || k).join(', ');
        monHocTop.push({
            giaTri: `Không học: ${lbls}`,
            nhan: `🚫 Không học: ${lbls}`,
            ghiChu: 'Bấm nếu bạn không học các môn lựa chọn này',
            nguon: []
        });
    }

    return {
        banThanGoiY: {
            'toi:ten': formatList(tenCandidates, 6),
            'toi:lop': formatList(lopCandidates, 6),
            'toi:to': toTop,
            'toi:nhom': formatList(nhomCandidates, 8),
            'toi:truong_he': truongHeTop,
            'toi:mon_hoc': monHocTop
        },
        banThanNguCanh: {
            'toi:mon_hoc': {
                kieu: 'ban_than',
                monGoiY: monGoiYKeys.map(k => MON_TEN_CHUAN[k] || k),
                monKhongChac: monTuChonChuaRo.map(k => MON_TEN_CHUAN[k] || k)
            }
        },
        suKienList
    };
}

/** Đồng bộ tập câu hỏi từ tin nhắn, hồ sơ, tài liệu, công việc hiện tại mà không làm mất câu đã trả lời. */
export function lamMoiCauHoi() {
    const d = moKho();
    const now = Date.now();
    const { banThanGoiY, banThanNguCanh, suKienList } = scanCandidates(d);

    const insertStmt = d.prepare(`INSERT OR IGNORE INTO cau_hoi
        (id, nhom, tieu_de, mo_ta, ngay, goi_y_json, nguon_json, ngu_canh_json, tra_loi, trang_thai, tao_luc, cap_nhat_luc)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const updateMetaStmt = d.prepare(`UPDATE cau_hoi
        SET goi_y_json = ?, nguon_json = ?, ngu_canh_json = ?,
            tieu_de = COALESCE(NULLIF(?, ''), tieu_de),
            mo_ta = COALESCE(NULLIF(?, ''), mo_ta),
            ngay = CASE WHEN ? != '' THEN ? ELSE ngay END
        WHERE id = ?`);

    d.exec('BEGIN');
    try {
        for (const q of CORE_QUESTIONS) {
            const opts = banThanGoiY[q.id] || [];
            const nguonSet = [...new Set(opts.flatMap(o => o.nguon || []))].slice(0, 6);
            const cleanOpts = opts.map(({ giaTri, nhan, ghiChu }) => ({ giaTri, nhan, ...(ghiChu ? { ghiChu } : {}) }));
            const nguCanhJson = JSON.stringify(banThanNguCanh?.[q.id] || { kieu: q.kieu });
            insertStmt.run(q.id, 'ban_than', q.tieuDe, q.moTa, '', JSON.stringify(cleanOpts), JSON.stringify(nguonSet), nguCanhJson, '', 'cho', now, now);
            updateMetaStmt.run(JSON.stringify(cleanOpts), JSON.stringify(nguonSet), nguCanhJson, q.tieuDe, q.moTa, '', '', q.id);
        }

        const freshIds = [];
        for (const ev of suKienList) {
            freshIds.push(ev.id);
            const nguon = [...ev.nguon].slice(0, 6);
            const goiYJson = JSON.stringify(ev.goiY);
            const nguCanhJson = JSON.stringify(ev.nguCanh);
            insertStmt.run(ev.id, 'su_kien', ev.tieuDe, ev.moTa, ev.ngay || '', goiYJson, JSON.stringify(nguon), nguCanhJson, '', 'cho', now, now);
            updateMetaStmt.run(goiYJson, JSON.stringify(nguon), nguCanhJson, ev.tieuDe, ev.moTa, ev.ngay || '', ev.ngay || '', ev.id);
            for (const extraId of ev.extraRefreshIds || []) {
                updateMetaStmt.run(goiYJson, JSON.stringify(nguon), nguCanhJson, '', ev.moTa, ev.ngay || '', ev.ngay || '', extraId);
            }
        }

        // Dọn các câu sự kiện ở trạng thái 'cho' đã cũ / trùng lặp / bị lọc nhiễu (luôn giữ nguyên câu đã trả lời & bỏ qua)
        if (freshIds.length) {
            d.prepare(`DELETE FROM cau_hoi WHERE nhom = 'su_kien' AND trang_thai = 'cho' AND id NOT IN (${freshIds.map(() => '?').join(', ')})`)
                .run(...freshIds);
        } else {
            d.prepare("DELETE FROM cau_hoi WHERE nhom = 'su_kien' AND trang_thai = 'cho'").run();
        }

        d.prepare("INSERT INTO meta (khoa, gia_tri) VALUES ('trac_nghiem_ver', ?) ON CONFLICT(khoa) DO UPDATE SET gia_tri = excluded.gia_tri")
            .run(QUIZ_SCHEMA_VERSION);
        d.exec('COMMIT');
    } catch (e) {
        d.exec('ROLLBACK');
        throw e;
    }
    const status = layTrangThaiTracNghiem({ autoSeed: false });
    bus.emit('quiz', status);
    return status;
}

/** Danh sách câu hỏi & thống kê số câu chưa trả lời */
export function layTrangThaiTracNghiem({ autoSeed = true } = {}) {
    const d = moKho();
    if (autoSeed) {
        const count = d.prepare('SELECT COUNT(*) AS n FROM cau_hoi').get().n;
        const ver = d.prepare("SELECT gia_tri FROM meta WHERE khoa = 'trac_nghiem_ver'").get()?.gia_tri;
        if (count === 0 || ver !== QUIZ_SCHEMA_VERSION) return lamMoiCauHoi();
    }
    const rows = d.prepare(`SELECT * FROM cau_hoi WHERE trang_thai != 'het_han'
        ORDER BY CASE trang_thai WHEN 'cho' THEN 0 WHEN 'da_tra_loi' THEN 1 ELSE 2 END,
                 CASE nhom WHEN 'ban_than' THEN 0 WHEN 'manh_moi' THEN 1 WHEN 'nghi_dua' THEN 2 ELSE 3 END,
                 CASE id WHEN 'toi:ten' THEN 0 WHEN 'toi:lop' THEN 1 WHEN 'toi:to' THEN 2 WHEN 'toi:nhom' THEN 3 WHEN 'toi:truong_he' THEN 4 WHEN 'toi:mon_hoc' THEN 5 ELSE 9 END,
                 cap_nhat_luc DESC, id ASC`).all();
    const cauHoi = rows.map(rowToQuestion);
    // Lời nhắc cho AI mà từng câu trả lời đã tạo (Chủ nhân xem / sửa chữ / đổi hạn ngay tại câu hỏi)
    let loiNhac = new Map();
    try {
        loiNhac = new Map(listHoSo({ loai: 'toi' }).filter(x => x.cauHoi).map(x => [x.cauHoi, x]));
    } catch { /* kho lỗi: vẫn trả câu hỏi */ }
    for (const q of cauHoi) {
        const m = loiNhac.get(q.id);
        if (m) q.loiNhac = { ma: m.ma, ten: m.ten, noiDung: m.noiDung, hetHan: m.hetHan, daSuaTay: m.daSuaTay };
        // Hết hạn rồi được hỏi lại: giữ câu trả lời cũ để Chủ nhân xác nhận một chạm
        if (q.trangThai === 'cho' && q.traLoi) q.hoiLai = true;
    }
    const choTraLoi = cauHoi.filter(q => q.trangThai === 'cho').length;
    const daTraLoi = cauHoi.filter(q => q.trangThai === 'da_tra_loi').length;
    return { cauHoi, choTraLoi, daTraLoi, banThan: thongTinBanThan() };
}

/**
 * Đưa sự kiện ở "vùng xám" (nghi nói đùa / chưa rõ nghiêm túc) vào hàng đợi Trắc nghiệm 1 chạm.
 * Không ghi đè câu Chủ nhân đã trả lời ('that' → cho qua để tạo việc, 'dua' → bỏ qua im lặng).
 */
export function themCauHoiNghiDua({ ev, raw = {}, nguon = {}, lyDo = '', trichDan = '', diemDua = 0, mucDo = 'nhe' }) {
    if (!ev?.tieu_de || !ev?.due) return { action: 'invalid', id: null };
    const d = moKho();
    const now = Date.now();
    const chat = String(nguon.doan_chat || nguon.nhom || '').trim();
    const hash = crypto.createHash('md5').update(`${chat}:::${ev.tieu_de}:::${ev.due}`).digest('hex').slice(0, 12);
    const id = `nghi_dua:${hash}`;
    const cu = d.prepare('SELECT id, trang_thai, tra_loi FROM cau_hoi WHERE id = ?').get(id);
    if (cu) {
        if (cu.trang_thai === 'da_tra_loi') {
            if (cu.tra_loi === 'that') return { action: 'already_real', id };
            if (cu.tra_loi === 'dua') return { action: 'already_joke', id };
        }
        if (cu.trang_thai === 'bo_qua') return { action: 'already_skipped', id };
    }

    const tieuDe = `Sự kiện "${rutGonTu(ev.tieu_de, 85)}" là việc thật hay nói đùa?`;
    const moTa = cleanSpace(lyDo) || 'Tin nhắn có dấu hiệu đùa giỡn hoặc chưa rõ độ nghiêm túc — chọn nhanh để bot xử lý đúng.';
    const nguonSet = [...new Set([chat, nguon.nguoi_gui].map(cleanSpace).filter(Boolean))].slice(0, 6);
    const nguCanh = {
        kieu: 'nghi_dua',
        nguoiGui: cleanSpace(nguon.nguoi_gui || ''),
        nhomChat: chat,
        trichDan: cleanSpace(trichDan || ev.trich_dan || '').slice(0, 300),
        ghiChu: cleanSpace(lyDo).slice(0, 300),
        diemDua,
        mucDo,
        rawLoai: raw?.loai_su_kien || '',
        suKien: {
            tieu_de: ev.tieu_de,
            due: ev.due,
            dueEnd: ev.dueEnd || null,
            dia_diem: ev.dia_diem || '',
            ghi_chu: ev.ghi_chu || '',
            gio_ket_thuc: ev.gio_ket_thuc || '',
            ngay_ket_thuc: ev.ngay_ket_thuc || '',
            trich_dan: ev.trich_dan || ''
        },
        nguon
    };

    d.prepare(`INSERT INTO cau_hoi
        (id, nhom, tieu_de, mo_ta, ngay, goi_y_json, nguon_json, ngu_canh_json, tra_loi, trang_thai, tao_luc, cap_nhat_luc)
        VALUES (?, 'nghi_dua', ?, ?, ?, ?, ?, ?, '', 'cho', ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            tieu_de = excluded.tieu_de, mo_ta = excluded.mo_ta, ngay = excluded.ngay,
            goi_y_json = excluded.goi_y_json, nguon_json = excluded.nguon_json,
            ngu_canh_json = excluded.ngu_canh_json, cap_nhat_luc = excluded.cap_nhat_luc`)
        .run(id, tieuDe, moTa, ev.due, JSON.stringify(NGHI_DUA_OPTIONS), JSON.stringify(nguonSet), JSON.stringify(nguCanh), now, now);

    const status = layTrangThaiTracNghiem({ autoSeed: false });
    bus.emit('quiz', status);
    return { action: 'queued', id, cauHoi: status.cauHoi.find(q => q.id === id) };
}

/**
 * Đưa manh mối chưa đủ cơ sở / cần xác nhận phạm vi môn-lớp-hệ vào hàng đợi Trắc nghiệm 1 chạm.
 */
export function themCauHoiManhMoi({ manhMoiId, ev, nguon = {}, monKey = '', monDisplay = '', lyDo = '', tomTatTraCuu = '', trichDan = '' }) {
    if (!manhMoiId || !ev?.tieu_de) return { action: 'invalid', id: null };
    const d = moKho();
    const now = Date.now();
    const id = `manh_moi:${manhMoiId}`;
    const cu = d.prepare('SELECT id, trang_thai, tra_loi FROM cau_hoi WHERE id = ?').get(id);
    if (cu) {
        if (cu.trang_thai === 'da_tra_loi') {
            if (cu.tra_loi === 'tao_viec') return { action: 'already_real', id };
            if (cu.tra_loi === 'khong_hoc' || cu.tra_loi === 'bo_qua') return { action: 'already_rejected', id };
        }
        if (cu.trang_thai === 'bo_qua') return { action: 'already_skipped', id };
    }

    const chat = String(nguon.doan_chat || nguon.nhom || '').trim();
    const tieuDe = monDisplay
        ? `Mục "${rutGonTu(ev.tieu_de, 68)}" nhắc môn ${monDisplay} — bạn có học & cần lên lịch không?`
        : `Xác nhận manh mối: "${rutGonTu(ev.tieu_de, 75)}" có phải việc của bạn không?`;
    const moTa = [cleanSpace(lyDo), cleanSpace(tomTatTraCuu)].filter(Boolean).join(' · ')
        || 'Bot đang giữ làm manh mối chờ đủ cơ sở trước khi tạo công việc.';
    const goiY = [
        { giaTri: 'tao_viec', nhan: '✅ Đúng, tạo công việc' },
        ...(monDisplay ? [{ giaTri: 'khong_hoc', nhan: `🚫 Không học môn ${monDisplay}` }] : []),
        { giaTri: 'bo_qua', nhan: '❌ Bỏ qua / Không phải việc tôi' }
    ];
    const nguonSet = [...new Set([chat, nguon.file, nguon.nguoi_gui].map(cleanSpace).filter(Boolean))].slice(0, 6);
    const nguCanh = {
        kieu: 'manh_moi',
        manhMoiId,
        monKey,
        monDisplay,
        nguoiGui: cleanSpace(nguon.nguoi_gui || ''),
        nhomChat: chat,
        trichDan: cleanSpace(trichDan || ev.trich_dan || '').slice(0, 300),
        ghiChu: [cleanSpace(lyDo), cleanSpace(tomTatTraCuu)].filter(Boolean).join(' · ').slice(0, 300),
        suKien: {
            tieu_de: ev.tieu_de,
            due: ev.due || '',
            dueEnd: ev.dueEnd || null,
            dia_diem: ev.dia_diem || '',
            ghi_chu: ev.ghi_chu || '',
            gio_ket_thuc: ev.gio_ket_thuc || '',
            ngay_ket_thuc: ev.ngay_ket_thuc || '',
            trich_dan: ev.trich_dan || ''
        },
        nguon
    };

    d.prepare(`INSERT INTO cau_hoi
        (id, nhom, tieu_de, mo_ta, ngay, goi_y_json, nguon_json, ngu_canh_json, tra_loi, trang_thai, tao_luc, cap_nhat_luc)
        VALUES (?, 'manh_moi', ?, ?, ?, ?, ?, ?, '', 'cho', ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            tieu_de = excluded.tieu_de, mo_ta = excluded.mo_ta, ngay = excluded.ngay,
            goi_y_json = excluded.goi_y_json, nguon_json = excluded.nguon_json,
            ngu_canh_json = excluded.ngu_canh_json, cap_nhat_luc = excluded.cap_nhat_luc`)
        .run(id, tieuDe, moTa, ev.due || '', JSON.stringify(goiY), JSON.stringify(nguonSet), JSON.stringify(nguCanh), now, now);

    const status = layTrangThaiTracNghiem({ autoSeed: false });
    bus.emit('quiz', status);
    return { action: 'queued', id, cauHoi: status.cauHoi.find(q => q.id === id) };
}

let sauTraLoiBanThanCb = null;
/** Đăng ký callback đánh giá lại manh mối khi thông tin cơ cấu Chủ nhân thay đổi (tránh vòng import). */
export function dangKySauTraLoiBanThan(cb) {
    sauTraLoiBanThanCb = typeof cb === 'function' ? cb : null;
}

function taoViecTuCauHoi(sk, nguon, nc, dongXacNhan) {
    if (!sk?.tieu_de || !sk?.due) return null;
    const k = khoaTrung(sk.tieu_de, sk.due);
    const dedupeKey = crypto.createHash('md5').update(`lich:::${k}`).digest('hex');
    const note = [
        sk.dueEnd && sk.ngay_ket_thuc ? `Từ ${sk.due.replace('T', ' ')} đến ${sk.dueEnd.replace('T', ' ')}` : '',
        !sk.ngay_ket_thuc && sk.gio_ket_thuc ? `Đến ${sk.gio_ket_thuc}` : '',
        sk.dia_diem ? `📍 ${sk.dia_diem}` : '',
        sk.ghi_chu,
        sk.trich_dan ? `“${sk.trich_dan}”` : '',
        dongXacNhan
    ].filter(Boolean).join('\n').slice(0, 2000);
    const task = createTask({
        title: sk.tieu_de,
        note,
        due: sk.due,
        dueEnd: sk.dueEnd || null,
        priority: 'medium'
    }, {
        type: 'lich',
        sender: String(nguon.nguoi_gui || nc.nguoiGui || '').slice(0, 200),
        group: String(nguon.nhom || '').slice(0, 200),
        chat: String(nc.nhomChat || nguon.doan_chat || '').slice(0, 200),
        file: String(nguon.file || '').slice(0, 200),
        kind: nguon.loai || 'hoi_thoai',
        content: sk.trich_dan || nc.trichDan || '',
        dedupeKey
    });
    if (task) {
        bus.emit('notice', { kind: 'scheduled', title: `🗓️ Đã thêm lịch xác nhận: ${task.title}`, body: nc.nhomChat || '', at: Date.now() });
    }
    return task;
}

export function themMonVaoKhongHoc(d, monDisplay, now = Date.now()) {
    if (!monDisplay) return;
    const database = d || moKho();
    const curRow = database.prepare("SELECT tra_loi FROM cau_hoi WHERE id = 'toi:mon_hoc'").get();
    const parsed = parseMonHocBanThan(curRow?.tra_loi || '');
    const monKeys = monHocTrong(`mon ${monDisplay}`);
    for (const k of monKeys) {
        parsed.monHoc.delete(k);
        parsed.monKhongHoc.add(k);
    }
    const hocStr = [...parsed.monHoc].map(k => MON_TEN_CHUAN[k] || k).join(', ');
    const khongStr = [...parsed.monKhongHoc].map(k => MON_TEN_CHUAN[k] || k).join(', ');
    const nextVal = [hocStr ? `Học: ${hocStr}` : '', khongStr ? `Không học: ${khongStr}` : ''].filter(Boolean).join(' | ').slice(0, 300);
    if (!nextVal) return;
    const qMeta = CORE_QUESTIONS.find(q => q.id === 'toi:mon_hoc');
    database.prepare(`INSERT INTO cau_hoi
        (id, nhom, tieu_de, mo_ta, ngay, goi_y_json, nguon_json, ngu_canh_json, tra_loi, trang_thai, tao_luc, cap_nhat_luc)
        VALUES ('toi:mon_hoc', 'ban_than', ?, ?, '', '[]', '[]', '{"kieu":"ban_than"}', ?, 'da_tra_loi', ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            tra_loi = excluded.tra_loi, trang_thai = 'da_tra_loi', cap_nhat_luc = excluded.cap_nhat_luc`)
        .run(qMeta?.tieuDe || 'Môn học', qMeta?.moTa || '', nextVal, now, now);
    try {
        datHoSoHeThong('quiz:toi:mon_hoc', { loai: 'toi', ten: 'Môn học / Không học', noiDung: nextVal, hetHan: hetNamHoc(now) });
    } catch { /* bỏ qua */ }
}

function dongViecKhiKhongThamGia(row) {
    const eventTitle = trichTenTuTieuDe(row.tieu_de);
    const slug = row.id.replace(/^su_kien:/, '');
    const tkSuKien = tuKhoa(eventTitle);
    const nguCanh = parseJsonObj(row.ngu_canh_json, {});
    const bundledIds = new Set(Array.isArray(nguCanh.taskIds) ? nguCanh.taskIds : []);

    const candidates = [];
    const matchedIds = new Set();
    for (const t of [...listTasks()]) {
        if (t.status === 'done' || t.daSuaTay) continue;
        if (!['lich', 'zalo'].includes(t.source?.type)) continue;
        let khop = bundledIds.has(t.id);
        if (!khop) {
            const rut = rutTenSuKien(t.title);
            const taskSlug = slugify(rut);
            khop = Boolean(taskSlug && taskSlug === slug);
        }
        if (!khop && tkSuKien.size) {
            const tkTask = tuKhoa(`${t.title} ${t.note || ''}`);
            let chung = 0;
            for (const w of tkSuKien) if (tkTask.has(w)) chung++;
            khop = chung >= Math.max(2, Math.ceil(tkSuKien.size * 0.7));
        }
        if (!khop) continue;
        candidates.push({ task: t, reason: 'Không tham gia (trả lời trắc nghiệm)' });
        matchedIds.add(t.id);
    }
    if (matchedIds.size) {
        for (const t of [...listTasks()]) {
            if (t.status === 'done' || t.daSuaTay || matchedIds.has(t.id)) continue;
            if (!t.parentId || !matchedIds.has(t.parentId)) continue;
            if (!['lich', 'zalo'].includes(t.source?.type)) continue;
            candidates.push({ task: t, reason: 'Không tham gia việc lớn (trả lời trắc nghiệm)' });
            matchedIds.add(t.id);
        }
    }
    // Đóng việc con trước, việc lớn sau để đồng bộ tự động không lật việc lớn về 'doing' nếu còn việc con thủ công
    candidates.sort((a, b) => (b.task.parentId ? 1 : 0) - (a.task.parentId ? 1 : 0));
    const daDong = [];
    for (const { task: t, reason } of candidates) {
        const noteCu = t.note ? `${t.note}\n` : '';
        const updated = updateTask(t.id, {
            status: 'done',
            note: `${noteCu}🚫 ${reason}`.trim().slice(0, 2000)
        });
        daDong.push(updated);
    }
    return daDong;
}

/**
 * Lưu câu trả lời của Chủ nhân + đồng bộ vào `ho_so`, `config.canPhanHoi.tenCuaToi`, và tự đóng việc mở nếu `'khong'`.
 * @param {string} id
 * @param {{ chon?: string, tuNhap?: string, trangThai?: 'da_tra_loi'|'bo_qua'|'cho' }} body
 */
export function traLoiCauHoi(id, { chon, tuNhap, trangThai } = {}) {
    const cleanId = String(id || '').trim();
    if (!cleanId) throw new TracNghiemError('Thiếu mã câu hỏi', 400);
    const d = moKho();
    const row = d.prepare('SELECT * FROM cau_hoi WHERE id = ?').get(cleanId);
    if (!row) throw new TracNghiemError('Không tìm thấy câu hỏi', 404);
    const now = Date.now();

    if (trangThai === 'bo_qua' || trangThai === 'cho') {
        const nextState = trangThai === 'bo_qua' ? 'bo_qua' : 'cho';
        d.prepare('UPDATE cau_hoi SET tra_loi = ?, trang_thai = ?, cap_nhat_luc = ? WHERE id = ?')
            .run('', nextState, now, cleanId);
        try { datHoSoHeThong(`quiz:${cleanId}`, { loai: 'toi', noiDung: '' }); } catch { /* bỏ qua */ }
        const status = layTrangThaiTracNghiem({ autoSeed: false });
        bus.emit('quiz', status);
        return { cauHoi: status.cauHoi.find(q => q.id === cleanId), daDongViec: [], status };
    }

    const val = cleanSpace((tuNhap !== undefined && String(tuNhap).trim() !== '') ? tuNhap : (chon ?? ''));
    if (!val) throw new TracNghiemError('Hãy chọn một đáp án hoặc nhập câu trả lời');
    if (laNhayCam(val)) {
        throw new TracNghiemError('Không lưu thông tin nhạy cảm (mật khẩu, OTP, số tài khoản, CCCD, dãy số dài)');
    }
    if (row.nhom === 'su_kien' && !SU_KIEN_VALID.has(val)) {
        throw new TracNghiemError('Lựa chọn sự kiện phải là co, mot_phan, khong hoặc chua_ro');
    }
    if (row.nhom === 'nghi_dua' && !NGHI_DUA_VALID.has(val)) {
        throw new TracNghiemError('Lựa chọn phải là that, dua hoặc chua_ro');
    }
    if (row.nhom === 'manh_moi' && !MANH_MOI_VALID.has(val)) {
        throw new TracNghiemError('Lựa chọn manh mối phải là tao_viec, khong_hoc hoặc bo_qua');
    }

    d.prepare("UPDATE cau_hoi SET tra_loi = ?, trang_thai = 'da_tra_loi', cap_nhat_luc = ? WHERE id = ?")
        .run(val.slice(0, 300), now, cleanId);

    // Đồng bộ 2 chiều sang ho_so
    const HO_SO_MAP = {
        'toi:ten': { ten: 'Tên / biệt danh Zalo', noiDung: val },
        'toi:lop': { ten: 'Lớp / đơn vị', noiDung: val },
        'toi:to': { ten: 'Tổ', noiDung: val },
        'toi:nhom': { ten: 'Nhóm / Ban / CLB', noiDung: val },
        'toi:truong_he': { ten: 'Trường / Khối / Hệ', noiDung: val },
        'toi:mon_hoc': { ten: 'Môn học / Không học', noiDung: val }
    };
    if (HO_SO_MAP[cleanId]) {
        try {
            datHoSoHeThong(`quiz:${cleanId}`, { loai: 'toi', ...HO_SO_MAP[cleanId], hetHan: hetNamHoc(now) });
        } catch (e) {
            throw new TracNghiemError(e.message, 400);
        }
        if (cleanId === 'toi:ten') {
            const cfg = loadConfig();
            const existing = cfg.canPhanHoi?.tenCuaToi || [];
            const added = val.split(/[,;\n]/).map(s => cleanSpace(s)).filter(Boolean);
            const merged = [...existing];
            for (const name of added) {
                if (name.length <= 60 && !merged.some(x => x.toLowerCase() === name.toLowerCase())) merged.push(name);
            }
            const nextCfg = saveConfig({ canPhanHoi: { tenCuaToi: merged } });
            bus.emit('config', nextCfg);
        }
        if (sauTraLoiBanThanCb) {
            try { sauTraLoiBanThanCb(cleanId, val); } catch { /* bỏ qua lỗi tái đánh giá */ }
        }
    } else if (row.nhom === 'su_kien') {
        const cleanTitle = trichTenTuTieuDe(row.tieu_de);
        const ngay = ngayNgan(ngayCuoiSuKien(row) || row.ngay);
        // ghi kèm ngày để AI biết lời nhắc này cho dịp nào (tên đã có ngày "Hội trại 20/11" thì thôi)
        const ten = `${cleanTitle}${ngay && !/\d{1,2}\/\d{1,2}/.test(cleanTitle) ? ` (${ngay})` : ''}`;
        const label = val === 'co' ? `Tham gia: ${ten}`
            : val === 'mot_phan' ? `Tham gia một phần: ${ten}`
                : val === 'khong' ? `Không tham gia: ${ten}`
                    : '';
        try {
            datHoSoHeThong(`quiz:${cleanId}`, { loai: 'toi', ten: 'Sự kiện', noiDung: label, hetHan: hanSuKien(row, now) });
        } catch { /* đã kiểm tra laNhayCam */ }
    }

    let daDongViec = [];
    let daTaoViec = null;
    if (row.nhom === 'su_kien' && val === 'khong') {
        daDongViec = dongViecKhiKhongThamGia(row);
    } else if (row.nhom === 'nghi_dua') {
        const nc = parseJsonObj(row.ngu_canh_json, {});
        const sk = nc.suKien;
        const nguon = nc.nguon || {};
        if (val === 'that') {
            ghiPhanHoiDua({ chat: nc.nhomChat || nguon.doan_chat || '', nguoiGui: nc.nguoiGui || nguon.nguoi_gui || '', laDua: false });
            try { daTaoViec = taoViecTuCauHoi(sk, nguon, nc, '✅ Xác nhận việc thật qua Trắc nghiệm'); } catch { /* bỏ qua nếu trùng */ }
            try { d.prepare("UPDATE manh_moi SET trang_thai = ?, viec_id = COALESCE(?, viec_id), ly_do = ?, cap_nhat_luc = ? WHERE cau_hoi_id = ?").run(daTaoViec ? 'da_tao_viec' : 'cho_xac_nhan', daTaoViec?.id || '', 'Chủ nhân xác nhận việc thật qua Trắc nghiệm', now, cleanId); } catch { /* bảng chưa có */ }
        } else if (val === 'dua') {
            ghiPhanHoiDua({ chat: nc.nhomChat || nguon.doan_chat || '', nguoiGui: nc.nguoiGui || nguon.nguoi_gui || '', laDua: true });
            try { d.prepare("UPDATE manh_moi SET trang_thai = 'loai_bo', ly_do = 'Chủ nhân xác nhận là nói đùa', cap_nhat_luc = ? WHERE cau_hoi_id = ?").run(now, cleanId); } catch { /* bảng chưa có */ }
            if (sk?.tieu_de) {
                const kTarget = sk.due ? khoaTrung(sk.tieu_de, sk.due) : '';
                for (const t of [...listTasks()]) {
                    if (t.status === 'done' || t.daSuaTay) continue;
                    if (!['lich', 'zalo'].includes(t.source?.type)) continue;
                    if (kTarget && khoaTrung(t.title, t.due) === kTarget) {
                        const updated = updateTask(t.id, {
                            status: 'done',
                            note: `${t.note ? `${t.note}\n` : ''}🤡 Xác nhận là nói đùa (qua trắc nghiệm)`.trim().slice(0, 2000)
                        });
                        daDongViec.push(updated);
                    }
                }
            }
        }
    } else if (row.nhom === 'manh_moi') {
        const nc = parseJsonObj(row.ngu_canh_json, {});
        const sk = nc.suKien;
        const nguon = nc.nguon || {};
        const mmId = nc.manhMoiId || cleanId.replace(/^manh_moi:/, '');
        if (val === 'tao_viec') {
            try { daTaoViec = taoViecTuCauHoi(sk, nguon, nc, '✅ Đủ cơ sở & Chủ nhân xác nhận qua Trắc nghiệm'); } catch { /* trùng */ }
            try {
                d.prepare("UPDATE manh_moi SET trang_thai = 'da_tao_viec', viec_id = ?, ly_do = 'Chủ nhân xác nhận tạo việc', cap_nhat_luc = ? WHERE id = ? OR cau_hoi_id = ?")
                    .run(daTaoViec?.id || '', now, mmId, cleanId);
            } catch { /* bỏ qua */ }
        } else if (val === 'khong_hoc') {
            const monLbl = nc.monDisplay || '';
            themMonVaoKhongHoc(d, monLbl, now);
            const reason = monLbl ? `Bạn xác nhận không học môn ${monLbl}` : 'Bạn xác nhận không thuộc môn học của mình';
            try {
                d.prepare("UPDATE manh_moi SET trang_thai = 'loai_bo', ly_do = ?, cap_nhat_luc = ? WHERE id = ? OR cau_hoi_id = ?")
                    .run(reason, now, mmId, cleanId);
                if (nc.monKey) {
                    d.prepare("UPDATE manh_moi SET trang_thai = 'loai_bo', ly_do = ?, cap_nhat_luc = ? WHERE mon_hoc = ? AND trang_thai IN ('cho_co_so', 'cho_xac_nhan')")
                        .run(reason, now, nc.monKey);
                }
            } catch { /* bỏ qua */ }
            if (sauTraLoiBanThanCb) {
                try { sauTraLoiBanThanCb('toi:mon_hoc', monLbl); } catch { /* bỏ qua */ }
            }
        } else if (val === 'bo_qua') {
            try {
                d.prepare("UPDATE manh_moi SET trang_thai = 'loai_bo', ly_do = 'Chủ nhân chọn bỏ qua', cap_nhat_luc = ? WHERE id = ? OR cau_hoi_id = ?")
                    .run(now, mmId, cleanId);
            } catch { /* bỏ qua */ }
        }
    }

    const status = layTrangThaiTracNghiem({ autoSeed: false });
    bus.emit('quiz', status);
    return {
        cauHoi: status.cauHoi.find(q => q.id === cleanId),
        daDongViec,
        daTaoViec,
        status
    };
}

/**
 * Dọn lời nhắc hết hạn của câu hỏi nhanh (chạy lúc khởi động rồi mỗi giờ):
 *   1. Lần đầu: lời nhắc cũ chưa có hạn (tạo trước khi có hạn dùng, Chủ nhân chưa sửa tay) → gán hạn mặc định;
 *   2. Xoá lời nhắc quá hạn khỏi hồ sơ; câu "về bạn" chuyển về 'cho' (hỏi lại), câu sự kiện chuyển 'het_han' (ẩn);
 *   3. Câu sự kiện / thật-hay-đùa của sự kiện đã qua (kể cả câu chưa trả lời) → 'het_han'.
 * @returns {{ ganHan: number, xoa: number, hoiLai: number, an: number }}
 */
export function donLoiNhacHetHan(now = Date.now()) {
    const d = moKho();
    const kq = { ganHan: 0, xoa: 0, hoiLai: 0, an: 0 };
    const daGan = d.prepare("SELECT gia_tri FROM meta WHERE khoa = 'loi_nhac_han'").get()?.gia_tri;
    if (daGan !== '1') {
        const cu = d.prepare("SELECT id, khoa FROM ho_so WHERE nguon = 'trac_nghiem' AND het_han IS NULL AND da_sua_tay = 0 AND khoa LIKE 'quiz:%'").all();
        const dat = d.prepare('UPDATE ho_so SET het_han = ? WHERE id = ?');
        for (const r of cu) {
            const ma = r.khoa.slice(5);
            const row = d.prepare('SELECT * FROM cau_hoi WHERE id = ?').get(ma);
            const han = ma.startsWith('toi:') ? hetNamHoc(now) : row ? hanSuKien(row, now) : now + KHONG_NGAY_MS;
            dat.run(han, r.id);
            kq.ganHan++;
        }
        d.prepare("INSERT INTO meta (khoa, gia_tri) VALUES ('loi_nhac_han', '1') ON CONFLICT(khoa) DO UPDATE SET gia_tri = excluded.gia_tri").run();
    }
    const hoiLai = d.prepare("UPDATE cau_hoi SET trang_thai = 'cho', cap_nhat_luc = ? WHERE id = ? AND nhom = 'ban_than'");
    const an = d.prepare("UPDATE cau_hoi SET trang_thai = 'het_han', cap_nhat_luc = ? WHERE id = ? AND nhom != 'ban_than' AND trang_thai != 'het_han'");
    for (const { khoa } of xoaHoSoHetHan(now)) {
        kq.xoa++;
        if (!String(khoa).startsWith('quiz:')) continue;
        const ma = khoa.slice(5);
        if (hoiLai.run(now, ma).changes) kq.hoiLai++;
        else if (an.run(now, ma).changes) kq.an++;
    }
    for (const row of d.prepare("SELECT * FROM cau_hoi WHERE nhom IN ('su_kien', 'nghi_dua', 'manh_moi') AND trang_thai != 'het_han'").all()) {
        if (!ngayCuoiSuKien(row)) continue;   // không rõ ngày: để câu ở đó, lời nhắc (nếu có) tự hết hạn sau 30 ngày
        if (hanSuKien(row, now) <= now && an.run(now, row.id).changes) kq.an++;
    }
    if (kq.xoa || kq.hoiLai || kq.an) {
        logger.info(`[Câu hỏi nhanh] Lời nhắc hết hạn: xoá ${kq.xoa}, hỏi lại ${kq.hoiLai}, ẩn ${kq.an} câu sự kiện đã qua`);
        bus.emit('quiz', layTrangThaiTracNghiem({ autoSeed: false }));
    }
    return kq;
}

let donTimer = null;
/** Dọn ngay khi bot chạy rồi mỗi giờ một lần */
export function khoiDongDonLoiNhac() {
    if (donTimer) return;
    const chay = () => {
        try { donLoiNhacHetHan(); } catch (e) { logger.warn(`[Câu hỏi nhanh] Không dọn được lời nhắc hết hạn: ${e.message}`); }
    };
    chay();
    donTimer = setInterval(chay, 3600000);
    donTimer.unref?.();
}

export function dungDonLoiNhac() {
    clearInterval(donTimer);
    donTimer = null;
}

/**
 * Thông tin bản thân & cơ cấu học tập/đơn vị đã xác nhận từ trắc nghiệm
 * (chạy an toàn, không chạm SQLite nếu kho chưa tồn tại).
 */
export function thongTinBanThan() {
    const empty = {
        ten: [], lop: '', to: '', nhom: [], truongHe: '', khoi: '', he: '',
        lopCodes: new Set(), excludedLops: new Set(),
        monHoc: new Set(), monKhongHoc: new Set(), monHocTen: [], monKhongHocTen: [],
        raw: { ten: '', lop: '', to: '', nhom: '', truongHe: '', monHoc: '' }
    };
    if (!khoExists()) return empty;
    try {
        const rows = moKho().prepare("SELECT id, tra_loi FROM cau_hoi WHERE nhom = 'ban_than' AND trang_thai = 'da_tra_loi'").all();
        const map = new Map(rows.map(r => [r.id, cleanSpace(r.tra_loi || '')]));
        const tenRaw = map.get('toi:ten') || '';
        const lopRaw = map.get('toi:lop') || '';
        const toRaw = map.get('toi:to') || '';
        const nhomRaw = map.get('toi:nhom') || '';
        const truongHeRaw = map.get('toi:truong_he') || '';
        const monHocRaw = map.get('toi:mon_hoc') || '';

        const lopParsed = tachLopVaLoaiTru(lopRaw);
        let khoi = extractKhoisFromText(truongHeRaw)[0] || '';
        if (!khoi) {
            for (const code of lopParsed.positiveLops) {
                const km = code.match(/^(\d{1,2})/);
                if (km && Number(km[1]) >= 6 && Number(km[1]) <= 12) { khoi = km[1]; break; }
            }
        }
        const heParsed = extractHeFromText(truongHeRaw);
        const he = heParsed.tichHop && !heParsed.phoThong ? 'tich_hop'
            : heParsed.phoThong && !heParsed.tichHop ? 'pho_thong' : '';
        const monParsed = parseMonHocBanThan(monHocRaw);

        return {
            ten: tenRaw.split(/[,;\n]/).map(s => cleanSpace(s)).filter(Boolean),
            lop: lopRaw,
            to: toRaw,
            nhom: nhomRaw.split(/[,;\n]/).map(s => cleanSpace(s)).filter(Boolean),
            truongHe: truongHeRaw,
            khoi,
            he,
            lopCodes: lopParsed.positiveLops,
            excludedLops: lopParsed.excludedLops,
            monHoc: monParsed.monHoc,
            monKhongHoc: monParsed.monKhongHoc,
            monHocTen: monParsed.monHocTen,
            monKhongHocTen: monParsed.monKhongHocTen,
            raw: { ten: tenRaw, lop: lopRaw, to: toRaw, nhom: nhomRaw, truongHe: truongHeRaw, monHoc: monHocRaw }
        };
    } catch {
        return empty;
    }
}

/** Bản tóm tắt cơ cấu học tập / đơn vị ngắn gọn để chèn vào prompt AI và tool tra cứu. */
export function taoTomTatCoCau() {
    const info = thongTinBanThan();
    const lines = [];
    if (info.truongHe) lines.push(`- Trường / Khối / Hệ: ${info.truongHe}`);
    else if (info.khoi) lines.push(`- Khối đang học: Khối ${info.khoi}`);
    if (info.lop) lines.push(`- Lớp / Đơn vị chính: ${info.lop}${info.excludedLops.size ? ` (loại trừ: ${[...info.excludedLops].join(', ')})` : ''}`);
    if (info.to) lines.push(`- Tổ: ${info.to}`);
    if (info.nhom.length) lines.push(`- Nhóm / CLB tham gia: ${info.nhom.join(', ')}`);
    if (info.monHocTen.length) lines.push(`- Môn đang học: ${info.monHocTen.join(', ')}`);
    if (info.monKhongHocTen.length) lines.push(`- Môn KHÔNG học (bỏ qua lịch thi/kiểm tra các môn này): ${info.monKhongHocTen.join(', ')}`);
    return lines.join('\n');
}

/**
 * Lọc offline theo Tổ / Nhóm / Lớp / Khối / Hệ / Môn học:
 * nếu Chủ nhân ĐÃ khai báo phạm vi của mình, việc ghi rõ dành cho Tổ/Nhóm/Lớp/Khối/Hệ khác
 * hoặc thuộc môn đã xác nhận KHÔNG học → false; còn lại → true.
 */
export function laViecCuaToiTheoTo(titleOrContent) {
    const clean = cleanSpace(titleOrContent);
    const s = chuanHoaVanBan(clean);
    if (!s) return true;
    const info = thongTinBanThan();

    // 1. Kiểm Tổ: chỉ lọc khi người dùng đã khai báo tổ của mình
    if (info.to) {
        const myToNums = new Set([...chuanHoaVanBan(info.to).matchAll(/\b(?:to\s*)?(\d{1,2})\b/g)].map(m => m[1]));
        const msgToNums = [...s.matchAll(/\bto\s+(\d{1,2})\b/g)].map(m => m[1]);
        if (myToNums.size && msgToNums.length && !msgToNums.some(n => myToNums.has(n))) {
            return false;
        }
    }

    // 2. Kiểm Nhóm đánh số ("Nhóm 1" vs "Nhóm 4"): chỉ lọc khi Chủ nhân có khai báo nhóm chứa số
    if (info.nhom.length) {
        const myNhomNums = new Set();
        for (const n of info.nhom) {
            for (const m of chuanHoaVanBan(n).matchAll(/\bnhom\s+(\d{1,2})\b/g)) myNhomNums.add(m[1]);
        }
        const msgNhomNums = [...s.matchAll(/\bnhom\s+(\d{1,2})\b/g)].map(m => m[1]);
        if (myNhomNums.size && msgNhomNums.length && !msgNhomNums.some(n => myNhomNums.has(n))) {
            return false;
        }
    }

    // 3. Kiểm Lớp loại trừ (VD "trừ lớp 9/4") & Lớp cụ thể (VD "10A1" vs "10H1", "Lớp 12A" vs "Lớp 12B")
    const msgLops = extractLopCodesFromText(clean);
    if (msgLops.length) {
        if (info.excludedLops.size && msgLops.every(l => info.excludedLops.has(l))) {
            return false;
        }
        if (info.lopCodes.size && !msgLops.some(l => info.lopCodes.has(l))) {
            return false;
        }
    }

    // 4. Kiểm Khối (VD Chủ nhân ở Khối 10 / 10A1, sự kiện ghi "Khối 11", "Hóa học 11", "Địa lý 12")
    if (info.khoi) {
        const msgKhois = extractKhoisFromText(clean);
        if (msgKhois.length && !msgKhois.includes(info.khoi)) {
            return false;
        }
    }

    // 5. Kiểm Hệ / Chương trình ("Hệ Tích hợp" vs "Hệ Phổ thông")
    if (info.he) {
        const msgHe = extractHeFromText(clean);
        if (info.he === 'pho_thong' && msgHe.tichHop && !msgHe.phoThong) return false;
        if (info.he === 'tich_hop' && msgHe.phoThong && !msgHe.tichHop) return false;
    }

    // 6. Kiểm Môn KHÔNG học hoặc ngoài danh sách môn học đầy đủ đã xác nhận
    if (info.monKhongHoc.size || info.monHoc.size >= 5) {
        const msgMons = [...monHocTrong(clean)];
        if (msgMons.length) {
            if (info.monKhongHoc.size && msgMons.every(m => info.monKhongHoc.has(m))) {
                return false;
            }
            if (info.monHoc.size >= 5
                && /\b(?:kiem\s+tra|kt|thi|de\s+cuong|on\s+tap|trong\s+gio|tiet|mon|bai\s+tap)\b/.test(s)
                && msgMons.every(m => MON_TU_CHON_KEYS.has(m) && !info.monHoc.has(m))) {
                return false;
            }
        }
    }

    return true;
}

/**
 * Sự kiện mà Chủ nhân đã trả lời trắc nghiệm `'khong'` (không tham gia) → true nếu `titleOrChat` thuộc sự kiện đó.
 */
export function suKienBiBoQua(titleOrChat) {
    if (!titleOrChat || !khoExists()) return false;
    try {
        const skipped = moKho().prepare("SELECT id, tieu_de, ngu_canh_json FROM cau_hoi WHERE nhom = 'su_kien' AND trang_thai = 'da_tra_loi' AND tra_loi = 'khong'").all();
        if (!skipped.length) return false;
        const rut = rutTenSuKien(titleOrChat);
        const inputSlug = slugify(rut || titleOrChat);
        const tkInput = tuKhoa(titleOrChat);
        for (const r of skipped) {
            const evSlug = r.id.replace(/^su_kien:/, '');
            if (evSlug && inputSlug && inputSlug === evSlug) return true;
            const cleanEv = trichTenTuTieuDe(r.tieu_de);
            const nc = parseJsonObj(r.ngu_canh_json, {});
            const candidates = [cleanEv, ...(Array.isArray(nc.viecLienQuan) ? nc.viecLienQuan : [])];
            for (const cand of candidates) {
                const tkEv = tuKhoa(cand);
                if (!tkEv.size) continue;
                let chung = 0;
                for (const w of tkEv) if (tkInput.has(w)) chung++;
                if (chung === tkEv.size || (chung >= 2 && chung / tkEv.size >= 0.7)) return true;
            }
        }
        return false;
    } catch {
        return false;
    }
}
