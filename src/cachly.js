import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { DATA_DIR, readJson, writeJson } from './store.js';
import { logger } from './logger.js';
import { bus } from './bus.js';
import { chuanTenTep, duoiTep, phanLoaiTep } from './docs.js';
import { ghiNhan as ghiNhanFile } from './khofile.js';
import { chayPythonJson } from './ocr.js';
import { dauHieuMa, maTrongHtml, loaiONhap, gopDauHieu, MA_LENH } from './troly/linkdoc.js';
import { biCamDoc } from './camdoc.js';

/**
 * KHU CÁCH LY cho file tải từ Zalo mà mở ra là chạy được mã / dễ bị lợi dụng (.py, .sh, .html, file nén, Office có macro,
 * .xll, .one, .rdp, chứng chỉ… — danh sách ở docs.js CACH_LY_EXT; cả file chạy được lỡ tải về qua đường khác):
 *  1. File nằm ở data/cach_ly/<mã>.cachly — đuôi lạ, không ứng dụng nào nhận → bấm đúp KHÔNG chạy. Dấu "tải từ Internet"
 *     (Zone.Identifier) của Edge được giữ nguyên.
 *  2. Quét bằng Microsoft Defender (MpCmdRun -Scan -ScanType 3, quét cả bên trong file nén) + soi dấu hiệu bằng quy tắc
 *     (file nén có mật khẩu / giấu file chạy được, trang đăng nhập giả, lệnh tải-rồi-chạy, macro tự chạy…). Không mở file,
 *     không giải nén ra đĩa, không chạy gì trong file.
 *  3. Chỉ ra Kho file (data/files) khi Chủ nhân bấm Xác nhận. Ngay trước khi ra: quét lại (mẫu virus mới nhất) + kiểm mã băm.
 *     File Defender báo có mã độc không đưa ra được — chỉ xoá (Chủ nhân bấm). Bot không tự xoá file nào.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PY_SOI = path.resolve(__dirname, '../tools/soi_tep.py');
export const CACH_LY_DIR = path.join(DATA_DIR, 'cach_ly');
const DS_FILE = path.join('cach_ly', 'danh_sach.json');   // tương đối với data/
const DUOI_CACH_LY = '.cachly';
const ID_RE = /^cl-\d{13}-[0-9a-f]{6}$/;
const MAX_MUC = 400;
const MAX_DOC_BYTE = 25 * 1048576;      // giới hạn tải file 20 MB + dư
const MAX_SOI_CHU = 2 * 1048576;
const QUET_TIMEOUT_MS = 3 * 60000;
const MB = 1048576;

const DANG_GIU = new Set(['cho_quet', 'dang_quet', 'sach', 'nghi_ngo', 'doc_hai', 'loi']);
export const NHAN_TRANG_THAI = {
    cho_quet: 'Chờ quét', dang_quet: 'Đang quét', sach: 'Không thấy mã độc — chờ bạn xác nhận', nghi_ngo: 'Có dấu hiệu nguy hiểm',
    doc_hai: 'Có mã độc', loi: 'Chưa quét được', da_tha: 'Đã đưa ra Kho file', da_xoa: 'Đã xoá'
};

export class CachLyError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

// ---------- Danh sách (data/cach_ly/danh_sach.json) ----------

let ds = null;
function dsMuc() {
    if (!ds) {
        const v = readJson(DS_FILE, []);
        ds = Array.isArray(v) ? v.filter(m => m && ID_RE.test(m.id)) : [];
    }
    return ds;
}
function luu() {
    const tat = dsMuc();
    if (tat.length > MAX_MUC) {
        // bỏ bớt mục đã xong (đã đưa ra / đã xoá) cũ nhất, không bao giờ bỏ mục đang giữ
        const xong = tat.filter(m => !DANG_GIU.has(m.trangThai)).sort((a, b) => a.luc - b.luc);
        const bo = new Set(xong.slice(0, tat.length - MAX_MUC).map(m => m.id));
        ds = tat.filter(m => !bo.has(m.id));
    }
    fs.mkdirSync(CACH_LY_DIR, { recursive: true });
    writeJson(DS_FILE, ds);
}
const timMuc = (id) => dsMuc().find(m => m.id === id) || null;
function capNhat(id, thay) {
    const m = timMuc(id);
    if (!m) return null;
    Object.assign(m, thay);
    luu();
    return m;
}

function duongCua(id) {
    if (!ID_RE.test(String(id))) throw new CachLyError(400, 'Mã cách ly không hợp lệ');
    return path.join(CACH_LY_DIR, `${id}${DUOI_CACH_LY}`);
}
const taoId = () => `cl-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
// Đọc từng đoạn (file nén tải tay có thể rất lớn) → không nạp cả file vào RAM
const bamFile = (abs) => new Promise((ok, loi) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(abs).on('data', c => h.update(c)).on('end', () => ok(h.digest('hex'))).on('error', loi);
});
const tenAnToan = (s) => chuanTenTep(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150) || 'file';
const khoaTen = (s) => chuanTenTep(s).toLowerCase().replace(/\s*\(\d+\)(?=\.[^.]+$)/, '');
const pad = (n) => String(n).padStart(2, '0');

// ---------- Vì sao loại file này bị cách ly ----------

const LY_DO_LOAI = [
    [/^(py|pyw|pyz|pyzw|pyc)$/, 'Mã Python — máy bạn có cài Python nên bấm đúp là chạy ngay.'],
    [/^(sh|bash)$/, 'Mã shell — máy bạn có Git Bash nên bấm đúp là chạy.'],
    [/^(html?|xhtml?|xht|shtml|mht|mhtml)$/, 'Trang web dạng file — mở bằng trình duyệt là chạy mã của trang; hay bị dùng làm trang đăng nhập giả.'],
    [/^svgz?$/, 'Ảnh SVG có thể chứa mã JavaScript, chạy khi mở bằng trình duyệt.'],
    [/^(zip|rar|7z|tar|gz|tgz|bz2|tbz|xz|txz|zst|lz|lzh|lha|arj|ace|cab|z|uue|xpi)$/, 'File nén — bot không giải nén; nguy hiểm nằm ở file bên trong (hay giấu .exe, lối tắt).'],
    [/^(docm|dotm|xlsm|xltm|xlsb|xlam|xla|pptm|potm|ppsm|ppam|ppa|sldm)$/, 'Office có macro — macro là chương trình chạy bên trong Word / Excel / PowerPoint.'],
    [/^rtf$/, 'RTF có thể nhúng đối tượng để khai thác lỗi Word.'],
    [/^(xll|wll)$/, 'Add-in Excel / Word là mã máy — mở là chạy với quyền của bạn.'],
    [/^(one|onepkg)$/, 'OneNote hay bị dùng để giấu file chạy được bên trong.'],
    [/^(mdb|accdb|accde|ade|adp|mde)$/, 'Cơ sở dữ liệu Access có thể chứa macro / mã VBA.'],
    [/^rdp$/, 'File kết nối Remote Desktop — có thể nối máy bạn với máy lạ và chia sẻ ổ đĩa / clipboard.'],
    [/^(iqy|dqy|oqy|rqy|slk)$/, 'File truy vấn / dữ liệu Excel — có thể kéo dữ liệu và lệnh từ web vào Excel.'],
    [/^(search-ms|searchconnector-ms|library-ms|settingcontent-ms)$/, 'Lối tắt tìm kiếm / thư mục của Windows — có thể mở thư mục trên máy lạ qua mạng.'],
    [/^(appinstaller|msu|jnlp|xbap)$/, 'Gói cài đặt / chạy ứng dụng.'],
    [/^(website|theme|themepack|deskthemepack)$/, 'Có thể trỏ tới tài nguyên trên máy lạ (Windows tự gửi thông tin đăng nhập).'],
    [/^(cer|crt|der|p7b|p7c|spc|sst|stl|pfx|p12)$/, 'Chứng chỉ — cài nhầm chứng chỉ gốc giả thì kẻ gian nghe lén / giả mạo được trang HTTPS.']
];

export function lyDoCachLy(ten) {
    if (phanLoaiTep(ten) === 'chan') return 'File chạy được (chương trình / lệnh / lối tắt) — bot không tự tải loại này; file này về máy qua đường khác nên được giữ lại trong cách ly.';
    const duoi = duoiTep(ten);
    if (!duoi) return 'File không có đuôi — không biết là loại gì.';
    return LY_DO_LOAI.find(([re]) => re.test(duoi))?.[1] || 'Loại file có thể chạy mã khi mở.';
}

// ---------- Microsoft Defender ----------

/** MpCmdRun.exe mới nhất (Platform\<phiên bản>), không có thì bản trong Program Files */
export function timMpCmdRun() {
    if (process.platform !== 'win32') return null;
    const plat = path.join(process.env.ProgramData || 'C:\\ProgramData', 'Microsoft', 'Windows Defender', 'Platform');
    const thu = [path.join(plat, 'CurrentVersion', 'MpCmdRun.exe')];
    try {
        const so = (v) => v.split(/[.-]/).map(n => Number(n) || 0);
        const ban = fs.readdirSync(plat).filter(n => /^\d+\.\d+/.test(n)).sort((a, b) => {
            const x = so(a), y = so(b);
            for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
            return 0;
        });
        for (const n of ban) thu.push(path.join(plat, n, 'MpCmdRun.exe'));
    } catch { /* không có thư mục Platform */ }
    thu.push(path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Windows Defender', 'MpCmdRun.exe'));
    return thu.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

/**
 * Quét một file bằng Microsoft Defender (không cần quyền admin; -DisableRemediation: chỉ báo, file vẫn ở chỗ cũ để Chủ nhân
 * thấy và tự xoá). Mã thoát 0 = sạch, 2 = có mối đe doạ.
 * @returns {Promise<{ ketQua: 'sach'|'co_ma_doc'|'mat'|'loi', moiDeDoa?: string, chiTiet?: string, congCu: string }>}
 */
export function quetDefender(abs, { timeoutMs = QUET_TIMEOUT_MS } = {}) {
    return new Promise((resolve) => {
        const exe = timMpCmdRun();
        if (!exe) return resolve({ ketQua: 'loi', congCu: 'Microsoft Defender', chiTiet: 'Không tìm thấy Microsoft Defender (MpCmdRun.exe) trên máy' });
        execFile(exe, ['-Scan', '-ScanType', '3', '-File', abs, '-DisableRemediation'], { windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * MB }, (err, stdout, stderr) => {
            const ra = `${stdout || ''}\n${stderr || ''}`;
            const ma = err ? (Number.isInteger(err.code) ? err.code : null) : 0;
            const moiDeDoa = [...ra.matchAll(/^\s*Threat\s*:\s*(.+?)\s*$/gim)].map(m => m[1]).filter(Boolean).slice(0, 3).join(', ');
            const conFile = fs.existsSync(abs);
            if (ma === 2 || /found [1-9]\d* threats?/i.test(ra)) {
                return resolve({ ketQua: 'co_ma_doc', congCu: 'Microsoft Defender', moiDeDoa, chiTiet: conFile ? '' : 'Defender đã tự cách ly / xoá file' });
            }
            if (!conFile) return resolve({ ketQua: 'mat', congCu: 'Microsoft Defender', chiTiet: 'File biến mất trong lúc quét — Defender đã tự cách ly / xoá (thường là vì có mã độc)' });
            if (ma === 0) return resolve({ ketQua: 'sach', congCu: 'Microsoft Defender' });
            const dongCuoi = ra.trim().split(/\r?\n/).filter(Boolean).pop() || '';
            resolve({
                ketQua: 'loi', congCu: 'Microsoft Defender',
                chiTiet: err?.killed ? `Defender quét quá ${Math.round(timeoutMs / 1000)} giây` : `Defender báo lỗi${ma !== null ? ` (mã ${ma})` : ''}${dongCuoi ? `: ${dongCuoi.slice(0, 160)}` : ''}`
            });
        });
    });
}

let boQuet = quetDefender;   // test thay bằng bộ quét giả (_noiBo.datBoQuet)

// ---------- Soi dấu hiệu (chỉ đọc byte / chữ, không chạy) ----------

const NEN = new Set(['zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'xz', 'txz', 'zst', 'lz', 'lzh', 'lha', 'arj', 'ace', 'cab', 'z', 'uue', 'xpi']);
const MACRO = new Set(['docm', 'dotm', 'xlsm', 'xltm', 'xlsb', 'xlam', 'xla', 'pptm', 'potm', 'ppsm', 'ppam', 'ppa', 'sldm']);
const WEB = new Set(['html', 'htm', 'xhtml', 'xht', 'shtml', 'mht', 'mhtml', 'svg']);
const MA = new Set(['py', 'pyw', 'sh', 'bash']);
const CHUNG_CHI = new Set(['cer', 'crt', 'der', 'p7b', 'p7c', 'spc', 'sst', 'stl', 'pfx', 'p12']);
const CHAY_DUOC = new Set(['exe', 'dll', 'scr', 'com', 'cpl', 'ocx', 'sys', 'drv', 'xll', 'wll']);
const cao = (lyDo, ma) => ({ muc: 'cao', lyDo, ...(ma ? { ma } : {}) });
const vua = (lyDo, ma) => ({ muc: 'vua', lyDo, ...(ma ? { ma } : {}) });
const thap = (lyDo, ma) => ({ muc: 'thap', lyDo, ...(ma ? { ma } : {}) });
const cat = (ds, n = 4) => `${ds.slice(0, n).join(', ')}${ds.length > n ? '…' : ''}`;
export function dungLuong(b) {
    const n = Number(b) || 0;
    const [g, don] = [[2 ** 50, 'PB'], [2 ** 40, 'TB'], [2 ** 30, 'GB'], [2 ** 20, 'MB'], [2 ** 10, 'KB']].find(([x]) => n >= x) || [1, 'byte'];
    const v = n / g;
    return `${v.toLocaleString('vi-VN', { maximumFractionDigits: v < 10 && g > 1 ? 1 : 0 })} ${don}`;
}
const soLan = (x) => (x >= 1e6 ? `${(x / 1e6).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} triệu` : Math.round(x).toLocaleString('vi-VN'));

/** Ruột file thật sự là gì (theo vài byte đầu), bất kể đuôi */
export function loaiRuot(buf) {
    if (buf.length >= 0x40 && buf[0] === 0x4d && buf[1] === 0x5a) {
        const e = buf.readUInt32LE(0x3c);
        if (e > 0 && e + 4 <= buf.length && buf.readUInt32LE(e) === 0x00004550) return 'pe';
    }
    if (buf.length >= 8 && buf.readUInt32LE(0) === 0x4c && buf.readUInt32LE(4) === 0x00021401) return 'lnk';
    if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && [3, 5, 7].includes(buf[2])) return 'zip';
    if (buf.length >= 7 && buf.subarray(0, 6).toString('latin1') === 'Rar!\x1a\x07') return 'rar';
    if (buf.length >= 6 && buf.subarray(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]))) return '7z';
    if (buf.length >= 3 && buf[0] === 0x1f && buf[1] === 0x8b) return 'gz';
    if (buf.length >= 4 && buf.subarray(0, 3).toString('latin1') === 'BZh') return 'bz2';
    if (buf.length >= 6 && buf.subarray(0, 6).equals(Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]))) return 'xz';
    if (buf.length >= 4 && buf.readUInt32LE(0) === 0xfd2fb528) return 'zst';
    return '';
}

// Hành vi đọc được trong mã chương trình (tools/soi_tep.py → soi_pe; đọc tĩnh, không chạy)
const HANH_VI_PE = {
    tai_ve_chay: ['cao', 'tải file từ mạng về rồi chạy'],
    tiem_ma: ['cao', 'chèn mã vào chương trình khác đang chạy (kiểu mã độc ẩn mình)'],
    an_cap: ['cao', 'đọc mật khẩu / cookie đã lưu của trình duyệt, Telegram, Discord hoặc ví tiền ảo'],
    gui_ra: ['cao', 'gửi dữ liệu ra ngoài qua Discord / Telegram / máy chủ ẩn'],
    nap_an: ['cao', 'giải mã rồi nạp một chương trình giấu bên trong'],
    ma_hoa_file: ['cao', 'mã hoá hàng loạt file (kiểu mã tống tiền)'],
    ghi_phim: ['cao', 'theo dõi phím bấm và cửa sổ đang mở'],
    tu_khoi_dong: ['vua', 'tự cài để chạy mỗi lần bật máy'],
    chong_soi: ['vua', 'dò xem có đang bị phân tích / chạy trong máy ảo không'],
    pyinstaller: ['vua', 'đóng gói từ mã Python (kiểu hay gặp ở mã ăn cắp tài khoản tự viết)'],
    tai_ve: ['vua', 'tải dữ liệu từ mạng'],
    chay_lenh: ['vua', 'chạy lệnh / chương trình khác']
};

function dauHieuChuongTrinh(p) {
    const ds = [];
    const ten = `"${p.ten}"`;
    if (p.tu_xau?.length) ds.push(cao(`Bên trong chương trình ${ten} có tên kiểu mã độc: ${cat(p.tu_xau, 3)}.`, 'ten_xau'));
    if (p.doi_ten && p.ten_goc) ds.push(cao(`Chương trình ${ten} vốn tên là "${p.ten_goc}" — đã bị đổi tên để người nhận tưởng là thứ khác.`, 'doi_ten'));
    if (p.moi_nhu) ds.push(cao(`${ten} tự xưng là game / phần mềm miễn phí gửi qua chat — chiêu "thử game giúp mình" hay dùng để phát tán mã đánh cắp tài khoản Zalo / Facebook.`, 'moi_nhu'));
    const hv = p.hanh_vi || [];
    const boQua = new Set(hv.includes('tai_ve_chay') ? ['tai_ve', 'chay_lenh'] : []);
    const theoMuc = (muc) => hv.filter(h => !boQua.has(h) && HANH_VI_PE[h]?.[0] === muc).map(h => HANH_VI_PE[h][1]);
    if (theoMuc('cao').length) ds.push(cao(`Mã của ${ten} có phần để ${cat(theoMuc('cao'), 4)}.`, 'hanh_vi'));
    if (theoMuc('vua').length) ds.push(vua(`Mã của ${ten} có phần để ${cat(theoMuc('vua'), 4)}.`));
    if (p.nen_cao) ds.push(vua(`${ten} bị nén / mã hoá để giấu nội dung (packer) — mã độc hay làm vậy để né phần mềm diệt virus.`));
    if (p.qua_lon) {
        ds.push(thap(`${ten} lớn quá (${dungLuong(p.byte)}) nên bot không đọc hết mã — chỉ dựa vào Defender.`));
    } else if (p.kieu) {
        const loai = p.kieu === 'net' ? '.NET' : `Windows ${p.kieu === 'pe64' ? '64-bit' : '32-bit'}`;
        ds.push(thap(`${ten}: chương trình ${loai}, ${dungLuong(p.byte)}, ${p.ky_so ? 'có chữ ký số (bot chưa kiểm được chữ ký có hợp lệ không)' : 'KHÔNG có chữ ký số của nhà phát hành'}${p.ten_goc && !p.doi_ten ? `, tên gốc "${p.ten_goc}"` : ''}. Bot chỉ đọc mã, không chạy.`));
    }
    return ds;
}

function moTaBom(r) {
    const phan = [];
    if (r.du_kien) phan.push(`giải nén hết sẽ ra khoảng ${dungLuong(r.du_kien)} từ ${dungLuong(r.kich)} (gấp ${soLan(r.du_kien / Math.max(1, r.kich))} lần)`);
    if (r.chong_lan) phan.push(`${r.chong_lan.toLocaleString('vi-VN')} mục dùng chung / chồng lên cùng một khối dữ liệu`);
    if (r.lech_khai_bao) phan.push(`danh mục khai gian kích thước ở ${r.lech_khai_bao.toLocaleString('vi-VN')} mục`);
    if (r.sau >= 2) phan.push(`lồng ${r.sau} tầng file nén`);
    if (r.do_ti_le >= 100 && r.do_ra) phan.push(`giải thử: ${dungLuong(r.do_ra)} chỉ từ ${dungLuong(r.do_ra / r.do_ti_le)} dữ liệu nén${r.cham_tran ? ' mà vẫn chưa hết' : ''}`);
    return phan.join('; ');
}

async function soiBenTrong(abs, duoi, ten = '') {
    let r;
    try {
        r = await chayPythonJson(PY_SOI, [abs, ...(ten ? [String(ten)] : [])], { label: 'soi_tep.py', timeout: 60000 });
    } catch (e) {
        return [thap(`Không soi được bên trong file (${String(e.message).slice(0, 120)}) — chỉ dựa vào Defender.`)];
    }
    if (!r.kieu) return NEN.has(duoi) ? [thap(`Bot không đọc được danh sách file bên trong .${duoi} — chỉ dựa vào Defender.`)] : [];
    const ds = [];
    const bom = Array.isArray(r.bom) && r.bom.length > 0;
    // Bom giải nén lên ĐẦU: thông báo lấy dấu hiệu nguy hiểm đầu tiên làm nội dung
    if (bom) ds.push(cao(`Bom giải nén (zip bomb): ${moTaBom(r)}. Giải nén ra sẽ làm đầy ổ đĩa, treo máy — đừng giải nén, nên xoá.`, 'bom'));
    const loiNhan = 'Nếu người gửi nhắn kèm mật khẩu giải nén thì càng đáng ngờ — đó là cách hay dùng để lọt qua phần mềm diệt virus.';
    if (r.ma_hoa_tieu_de) ds.push(cao(`File nén khoá mật khẩu cả danh sách file — Defender không quét được bên trong. ${loiNhan}`));
    else if (r.ma_hoa) ds.push(cao(`${r.ma_hoa}/${r.so_tep} file bên trong có mật khẩu — Defender không quét được phần đó. ${loiNhan}`));
    if (r.kieu === '7z' && !r.ma_hoa) ds.push(thap('Bot chỉ kiểm được .7z có khoá mật khẩu không, không đọc được tên file bên trong — dựa vào Defender.'));
    if (r.hong) ds.push(thap('Cấu trúc file nén bất thường — bot đọc không hết danh sách file bên trong.'));
    if (r.so_tep_chay) ds.push(cao(`Bên trong có ${r.so_tep_chay} file chạy được (${cat(r.tep_chay)}) — đừng giải nén ra để mở.`));
    if (r.hai_duoi?.length) ds.push(cao(`Tên file bên trong đội lốt (đuôi kép / ký tự ẩn / nhiều dấu cách): ${cat(r.hai_duoi, 3)}.`));
    if (r.vuot_thu_muc) ds.push(cao('Đường dẫn bên trong thoát ra ngoài thư mục giải nén (kiểu tấn công lỗi WinRAR / 7-Zip) — đừng giải nén.'));
    if (!bom) {
        if (r.nen_long?.length) ds.push(vua(`Có file nén lồng bên trong (${cat(r.nen_long, 3)}) — diệt virus soi sâu kém hơn.`));
        if (r.chong_lan) ds.push(vua('Cấu trúc zip bất thường: có mục dùng chung / chồng lên dữ liệu của mục khác — file nén bình thường không như vậy.'));
        const duKien = Number(r.du_kien) || 0;
        if (duKien >= 200 * MB && duKien / Math.max(1, r.kich || 1) >= 20) ds.push(vua(`Giải nén ra khá lớn (khoảng ${dungLuong(duKien)} từ ${dungLuong(r.kich)}) — xem ổ đĩa còn trống không trước khi giải nén.`));
        if (r.lech_khai_bao) ds.push(thap(`Danh mục file nén ghi kích thước khác tiêu đề ở ${r.lech_khai_bao} mục — có thể do công cụ nén lạ.`));
    }
    if (r.khong_ho_tro) ds.push(thap('Có mục nén bằng cách bot chưa giải thử được (vd Deflate64) — phần đó chỉ dựa vào Defender.'));
    for (const p of (r.chuong_trinh || []).slice(0, 6)) ds.push(...dauHieuChuongTrinh(p));
    if (r.macro) {
        const tu = r.macro_tu_khoa || [];
        const tuChay = tu.filter(k => /^(auto_?open|document_open|workbook_open|autoexec|auto_?close|document_close)$/i.test(k));
        const lenh = tu.filter(k => !tuChay.includes(k));
        if (tuChay.length && lenh.length) ds.push(cao(`Macro tự chạy khi mở (${cat(tuChay, 3)}) và gọi lệnh hệ thống / tải file (${cat(lenh)}).`));
        else ds.push(vua(`Có macro (VBA)${tuChay.length ? ` tự chạy khi mở (${cat(tuChay, 3)})` : ''}${lenh.length ? `, có gọi ${cat(lenh)}` : ''} — đừng bấm "Enable Content / Bật nội dung".`));
    }
    if (r.xlm) ds.push(cao('Có macro Excel 4.0 (XLM) — kiểu macro cũ hay bị mã độc dùng.'));
    return ds;
}

function soiWeb(s, duoi) {
    const ds = [];
    let mk = false, otp = false, the = false;
    for (const o of (s.match(/<input\b[^>]{0,2000}>/gi) || []).slice(0, 300)) {
        const l = loaiONhap(o);
        mk ||= l.matKhau;
        otp ||= l.otp;
        the ||= l.the || l.cccd;
    }
    if (mk || otp || the) {
        const gui = [...s.matchAll(/<form\b[^>]{0,2000}?\baction\s*=\s*["']?(https?:\/\/[^"'\s>]{1,300})/gi)]
            .map(m => { try { return new URL(m[1]).hostname; } catch { return ''; } }).filter(Boolean);
        ds.push(cao(`Trang có ô nhập ${[mk && 'mật khẩu', otp && 'mã OTP', the && 'số thẻ / CCCD'].filter(Boolean).join(', ')}${gui.length ? ` và gửi đi ${gui[0]}` : ''} — file trang web gửi qua Zalo mà đòi đăng nhập / nhập mã thì gần như chắc là lừa đảo. Đừng nhập gì.`));
    }
    const taoTai = /\.download\s*=|\bdownload\s*=\s*["']|msSaveOrOpenBlob|msSaveBlob/i.test(s);
    const giaiMa = /atob\s*\(|base64,|fromCharCode|Uint8Array|new\s+Blob\s*\(/i.test(s);
    if (taoTai && giaiMa && /[A-Za-z0-9+/]{20000,}/.test(s)) ds.push(cao('Trang giấu sẵn một file bên trong và tự tạo ra khi mở (kiểu "HTML smuggling" để lọt qua diệt virus).'));
    if (duoi === 'svg' && /<script\b|\son[a-z]+\s*=|javascript:/i.test(s)) ds.push(cao('Ảnh SVG chứa mã JavaScript — ảnh thường không cần mã; mở bằng trình duyệt là mã chạy.'));
    if (/<meta[^>]{0,300}http-equiv\s*=\s*["']?refresh[^>]{0,300}url\s*=\s*["']?https?:/i.test(s) || /\blocation(?:\.href)?\s*=\s*["']https?:|location\.(?:replace|assign)\s*\(\s*["']https?:/i.test(s)) {
        ds.push(vua('Mở ra là tự chuyển sang một trang web khác.'));
    }
    ds.push(...dauHieuMa(maTrongHtml(s)));
    return ds;
}

function soiMa(s) {
    // bỏ dòng chú thích (# …, giữ dòng #! đầu file) → chữ "powershell" trong ghi chú bài tập không bị tính
    const m = s.split(/\r?\n/).filter((d, i) => !/^\s*#/.test(d) || (i === 0 && d.startsWith('#!'))).join('\n');
    const ds = [];
    const goiLenh = /(?:os\.system|os\.popen|subprocess\.\w+|Popen|check_output)\s*\(([^)]{0,400})\)/gi;
    let x;
    while ((x = goiLenh.exec(m))) {
        if (MA_LENH.test(x[1])) { ds.push(cao('Gọi lệnh hệ thống hay bị mã độc dùng (PowerShell / mshta / certutil / rundll32…).')); break; }
    }
    if (/(?:^|[\n;&|])\s*(?:sudo\s+)?(?:powershell|pwsh|mshta|certutil(?:\.exe)?\s+-urlcache|bitsadmin|rundll32|regsvr32|wscript|cscript)\b/i.test(m)) {
        ds.push(cao('Gọi lệnh hệ thống hay bị mã độc dùng (PowerShell / mshta / certutil / rundll32…).'));
    }
    if (/\b(?:exec|eval)\s*\(\s*(?:requests\.get|urlopen|urllib\.request\.urlopen|httpx\.get)\b/i.test(m)
        || /\b(?:curl|wget)\b[^\n|;]{0,300}\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i.test(m)
        || /(?:urlretrieve|DownloadFile|Invoke-WebRequest|wget|curl)\b[^\n]{0,300}\.(?:exe|scr|bat|cmd|ps1|vbs|msi|dll|hta)\b/i.test(m)) {
        ds.push(cao('Tải mã / file chạy được từ mạng về rồi chạy.'));
    }
    if (/\bexec\s*\(\s*(?:__import__\s*\(\s*["'](?:base64|zlib|marshal|codecs)|base64\.|zlib\.|marshal\.|codecs\.decode|bytes\.fromhex|compile\s*\()/i.test(m)
        || (/\b(?:exec|eval)\s*\(/.test(m) && /[A-Za-z0-9+/=]{3000,}/.test(m))) {
        ds.push(cao('Mã bị giấu (mã hoá / nén) rồi tự giải ra để chạy — kiểu che mắt hay gặp ở mã độc.'));
    }
    if (/Login Data|Local State|\\Network\\Cookies|wallet\.dat|Local Storage[\\/]+leveldb|Telegram Desktop|[\\/]tdata\b|Exodus[\\/]|Electrum[\\/]|MetaMask/i.test(m)) {
        ds.push(cao('Đọc mật khẩu / cookie đã lưu của trình duyệt, Telegram hoặc ví tiền ảo — kiểu mã ăn cắp tài khoản.'));
    }
    if (/discord(?:app)?\.com\/api\/webhooks|api\.telegram\.org\/bot/i.test(m)) ds.push(cao('Gửi dữ liệu ra ngoài qua Discord / Telegram bot.'));
    if (/socket\.socket\s*\([\s\S]{0,800}?(?:subprocess|os\.dup2|pty\.spawn|cmd\.exe|\/bin\/(?:ba)?sh)/i.test(m) || /\/dev\/tcp\/[\w.-]+\/\d+/.test(m)) {
        ds.push(cao('Mở cửa hậu cho máy khác điều khiển máy bạn (reverse shell).'));
    }
    if (/\bpynput\b|GetAsyncKeyState|SetWindowsHookEx|keyboard\.(?:on_press|hook)\b/i.test(m)) ds.push(cao('Ghi lại phím bấm (keylogger).'));
    if (/CurrentVersion\\{1,2}Run\b|schtasks(?:\.exe)?\s+\/create|Start Menu\\{1,2}Programs\\{1,2}Startup|\bcrontab\s+-|>>\s*~\/\.(?:bashrc|profile)/i.test(m)) {
        ds.push(vua('Tự cài để chạy mỗi lần bật máy / mở Terminal.'));
    }
    if (/vssadmin\s+delete|wmic\s+shadowcopy|bcdedit\s+\/set/i.test(m) || (/\bFernet\s*\(|AES\.new\s*\(/.test(m) && /os\.walk|\brglob\s*\(|glob\.glob/.test(m))) {
        ds.push(cao('Mã hoá / phá hàng loạt file trên máy (kiểu mã tống tiền).'));
    }
    if (/\brm\s+-rf\s+(?:\/|~|\$HOME|\/\*)(?:\s|$)|shutil\.rmtree\s*\(\s*["'](?:[A-Za-z]:\\\\|\/["'])|\bdel\s+\/[sfq]\b[^\n]{0,80}[A-Za-z]:\\/i.test(m)) {
        ds.push(cao('Xoá hàng loạt file / thư mục.'));
    }
    return ds;
}

function soiRdp(s) {
    const lay = (k) => (s.match(new RegExp(`^\\s*${k}:[is]:(.*)$`, 'im')) || [])[1]?.trim() || '';
    const may = lay('full address') || lay('alternate full address');
    const chiaSe = [
        (lay('drivestoredirect') || (lay('redirectdrives') === '1' ? '*' : '')) && 'ổ đĩa',
        lay('redirectclipboard') === '1' && 'clipboard',
        (lay('devicestoredirect') || lay('redirectsmartcards') === '1') && 'thiết bị',
        lay('remoteapplicationmode') === '1' && 'chạy ứng dụng từ xa'
    ].filter(Boolean);
    if (!may) return [];
    return [(chiaSe.length ? cao : vua)(`Kết nối Remote Desktop tới ${may.slice(0, 80)}${chiaSe.length ? `, cho máy đó dùng ${chiaSe.join(', ')} của bạn` : ''} — kiểu lừa đã dùng để lấy dữ liệu. Chỉ mở khi chính bạn cần nối máy đó.`)];
}

function soiOneNote(buf) {
    // Khối "file đính kèm" của OneNote (GUID {BDE316E7-2665-4511-A4C4-8D4D0B7A9EAC}) + tên file chạy được (UTF-16)
    if (buf.indexOf(Buffer.from('e716e3bd65261145a4c48d4d0b7a9eac', 'hex')) < 0) return [];
    const tim = ['.hta', '.cmd', '.bat', '.vbs', '.vbe', '.js', '.jse', '.wsf', '.exe', '.scr', '.lnk', '.ps1', '.chm', '.msi']
        .filter(d => buf.indexOf(Buffer.from(d, 'utf16le')) >= 0 || buf.indexOf(Buffer.from(d.toUpperCase(), 'utf16le')) >= 0);
    return tim.length
        ? [cao(`OneNote nhúng file chạy được (${cat(tim)}) — kiểu mã độc: bấm vào "file đính kèm" là chạy.`)]
        : [vua('OneNote có file đính kèm bên trong — đừng bấm mở file đính kèm nếu không biết rõ.')];
}

function docDau(abs, n) {
    const fd = fs.openSync(abs, 'r');
    try {
        const buf = Buffer.alloc(n);
        const doc = fs.readSync(fd, buf, 0, n, 0);
        return buf.subarray(0, doc);
    } finally {
        fs.closeSync(fd);
    }
}

/** Dấu hiệu nguy hiểm của một file (không chạy file, không giải nén ra đĩa) */
export async function soiDauHieu(abs, ten) {
    const duoi = duoiTep(ten);
    const buf = docDau(abs, Math.min(fs.statSync(abs).size, MAX_DOC_BYTE));
    const ds = [];
    const ruot = loaiRuot(buf);
    if (ruot === 'pe' && !CHAY_DUOC.has(duoi)) ds.push(cao(`Ruột là chương trình Windows (.exe) đội tên .${duoi || '(không đuôi)'} — đừng đổi tên, đừng mở.`));
    if (ruot === 'lnk' && duoi !== 'lnk') ds.push(cao('Ruột là lối tắt Windows (.lnk) đội tên khác — kiểu hay dùng để chạy lệnh ngầm.'));
    if (['zip', 'rar', '7z', 'gz', 'bz2', 'xz', 'zst', 'pe'].includes(ruot) || NEN.has(duoi) || MACRO.has(duoi)) ds.push(...await soiBenTrong(abs, duoi, ten));
    const dau = buf.subarray(0, MAX_SOI_CHU);
    const chu = dau[0] === 0xff && dau[1] === 0xfe ? dau.toString('utf16le') : dau.toString('utf8');
    if (WEB.has(duoi)) ds.push(...soiWeb(chu, duoi));
    if (MA.has(duoi)) ds.push(...soiMa(chu));
    if (duoi === 'rtf' && /\\obj(?:data|update|emb|link|autlink|class)\b|Equation\.3/i.test(chu)) ds.push(cao('RTF nhúng đối tượng OLE — kiểu file hay dùng để khai thác lỗi Word (Equation Editor, Follina).'));
    if (duoi === 'rdp') ds.push(...soiRdp(chu));
    if (['search-ms', 'searchconnector-ms', 'library-ms', 'settingcontent-ms'].includes(duoi) && /\\\\[\w.-]+\\|\b(?:https?|file):\/\/|webdav/i.test(chu)) {
        ds.push(cao('Mở thư mục / tìm kiếm trên máy lạ qua mạng — kiểu dụ bấm file độc hoặc làm lộ mật khẩu Windows.'));
    }
    if (duoi === 'settingcontent-ms' && /<DeepLink>[^<]{0,300}(?:cmd|powershell|mshta|\.exe)/i.test(chu)) ds.push(cao('Lối tắt Cài đặt chạy lệnh hệ thống.'));
    if (['iqy', 'dqy', 'oqy', 'rqy'].includes(duoi)) ds.push(vua('Truy vấn web của Excel — mở là Excel tải dữ liệu từ địa chỉ trong file về.'));
    if (duoi === 'slk' && /\bEEXEC\b|=\s*cmd\s*\||\bDDE\b/i.test(chu)) ds.push(cao('File SYLK có lệnh chạy chương trình (DDE / EXEC).'));
    if (['one', 'onepkg'].includes(duoi)) ds.push(...soiOneNote(buf));
    if (['xll', 'wll'].includes(duoi)) ds.push(cao('Add-in là mã máy: mở trong Excel / Word là chạy ngay với quyền của bạn. Chỉ xác nhận khi người gửi đáng tin và bạn biết rõ dùng làm gì.'));
    if (CHUNG_CHI.has(duoi)) ds.push(vua('Đừng cài chứng chỉ này nếu thầy cô / nhà trường không hướng dẫn rõ — chứng chỉ gốc giả cho kẻ gian nghe lén trang HTTPS.'));
    if (['website', 'theme', 'themepack', 'deskthemepack'].includes(duoi) && /\\\\[\w.-]+\\|https?:\/\//i.test(chu)) {
        ds.push(vua('Trỏ tới tài nguyên trên máy lạ / web — mở ra Windows có thể tự gửi thông tin đăng nhập.'));
    }
    if (phanLoaiTep(ten) === 'chan') ds.push(cao('File chạy được: mở là chạy chương trình / lệnh trên máy bạn.'));
    return gopDauHieu(ds);
}

// ---------- Nhận file, quét, xác nhận, xoá ----------

let hangDoi = Promise.resolve();
const dangQuet = new Map();   // id → promise

/** Xếp lượt quét (một file một lúc). Trả về mục sau khi quét xong. */
export function henQuet(id) {
    if (dangQuet.has(id)) return dangQuet.get(id);
    const p = hangDoi.then(() => quetNgay(id)).catch((e) => {
        logger.warn(`[Cách ly] Lỗi khi quét ${id}: ${e.message}`);
        return timMuc(id);
    }).finally(() => dangQuet.delete(id));
    dangQuet.set(id, p);
    hangDoi = p.catch(() => {});
    return p;
}

async function quetNgay(id) {
    const muc = timMuc(id);
    if (!muc || !DANG_GIU.has(muc.trangThai)) return muc;
    const abs = duongCua(id);
    capNhat(id, { trangThai: 'dang_quet' });
    bus.emit('cach-ly', thongKeCachLy());
    // Bot tự soi dấu hiệu TRƯỚC (dưới 1 giây, kể cả bom giải nén) và hiện ngay; Defender quét sau — file bom có thể làm
    // Defender quét hơn 1 phút (30/11: 88 giây với 32-256.zip)
    let dauHieu = [];
    if (fs.existsSync(abs)) {
        try { dauHieu = await soiDauHieu(abs, muc.ten); } catch (e) { dauHieu = [thap(`Không soi được dấu hiệu: ${e.message}`)]; }
        capNhat(id, { dauHieu });
        bus.emit('cach-ly', thongKeCachLy());
    }
    const kq = fs.existsSync(abs)
        ? await boQuet(abs).catch(e => ({ ketQua: 'loi', congCu: 'Microsoft Defender', chiTiet: e.message }))
        : { ketQua: 'mat', congCu: 'Microsoft Defender', chiTiet: 'File không còn trong khu cách ly — Microsoft Defender đã tự cách ly / xoá (thường là vì có mã độc)' };
    const trangThai = kq.ketQua === 'co_ma_doc' || kq.ketQua === 'mat' ? 'doc_hai'
        : kq.ketQua === 'loi' ? 'loi'
            : dauHieu.some(d => d.muc === 'cao') ? 'nghi_ngo' : 'sach';
    const truoc = muc.trangThaiTruoc;
    const moi = capNhat(id, { trangThai, quet: { luc: Date.now(), ...kq }, dauHieu, trangThaiTruoc: trangThai });
    logger.info(`[Cách ly] "${moi.ten}": ${NHAN_TRANG_THAI[trangThai]}${kq.moiDeDoa ? ` (${kq.moiDeDoa})` : ''}${dauHieu.length ? `, ${dauHieu.length} dấu hiệu` : ''}`);
    if (truoc !== trangThai) thongBao(moi);
    bus.emit('cach-ly', thongKeCachLy());
    return moi;
}

function thongBao(m) {
    const tu = [m.doanChat, m.nguoiGui && m.nguoiGui !== m.doanChat ? m.nguoiGui : ''].filter(Boolean).join(' · ');
    const ten = `"${m.ten}"${tu ? ` (${tu})` : ''}`;
    const bom = (m.dauHieu || []).some(d => d.ma === 'bom');
    const tb = {
        sach: ['cach-ly', `Khu cách ly: ${ten} không thấy mã độc`, 'Đang giữ trong khu cách ly — vào Kho file bấm Xác nhận nếu bạn cần file này.'],
        nghi_ngo: ['cach-ly-nguy', bom ? `Khu cách ly: ${ten} là bom giải nén (zip bomb)` : `Khu cách ly: ${ten} có dấu hiệu nguy hiểm`, m.dauHieu.find(d => d.muc === 'cao')?.lyDo || ''],
        doc_hai: ['cach-ly-nguy', `Khu cách ly: ${ten} có mã độc${m.quet?.moiDeDoa ? ` (${m.quet.moiDeDoa})` : ''}`, 'Bot giữ file trong khu cách ly, không mở. Nên xoá file và báo người gửi (có thể họ bị hack).'],
        loi: ['cach-ly', `Khu cách ly: chưa quét được ${ten}`, m.quet?.chiTiet || '']
    }[m.trangThai];
    if (tb) bus.emit('notice', { kind: tb[0], title: tb[1], body: tb[2], at: Date.now() });
}

function taoMuc(id, meta, them = {}) {
    const tenGoc = String(meta.ten || 'khong_ten').slice(0, 260);
    const muc = {
        id,
        ten: chuanTenTep(tenGoc) || 'khong_ten',
        tenGoc,
        duoi: duoiTep(tenGoc),
        loai: phanLoaiTep(tenGoc),
        doanChat: String(meta.doanChat || '').slice(0, 200),
        nguoiGui: String(meta.nguoiGui || '').slice(0, 200),
        nguon: meta.nguon || 'zalo',
        luc: Date.now(),
        kichThuoc: 0,
        sha256: '',
        trangThai: 'cho_quet',
        lyDoCachLy: lyDoCachLy(tenGoc),
        quet: null,
        dauHieu: [],
        thaRa: null,
        ...them
    };
    dsMuc().push(muc);
    luu();
    return muc;
}

/** File đã nằm ở đường dẫn cách ly → ghi danh sách (file trùng nội dung với mục cũ thì bỏ bản mới) + hẹn quét */
async function nhanVao(id, abs, meta) {
    const st = fs.statSync(abs);
    const sha256 = await bamFile(abs);
    const cu = dsMuc().find(m => m.sha256 === sha256 && m.id !== id && m.trangThai !== 'da_xoa');
    if (cu) {
        fs.rmSync(abs, { force: true });
        logger.info(`[Cách ly] "${meta.ten}" trùng nội dung với file đã nhận lúc ${new Date(cu.luc).toLocaleString('vi-VN')} (${NHAN_TRANG_THAI[cu.trangThai]}) — bỏ bản mới`);
        return cu;
    }
    const daXoa = dsMuc().find(m => m.sha256 === sha256 && m.trangThai === 'da_xoa');
    const muc = taoMuc(id, meta, { kichThuoc: st.size, sha256, ...(daXoa ? { ghiChu: 'Bạn đã xoá một bản giống hệt file này trước đây.' } : {}) });
    logger.info(`[Cách ly] Đã cách ly "${muc.ten}"${muc.doanChat ? ` từ "${muc.doanChat}"` : ''} (${(st.size / 1024).toFixed(0)} KB) — đang quét`);
    bus.emit('cach-ly', thongKeCachLy());
    henQuet(id);
    return muc;
}

/**
 * Nhận một file Playwright vừa tải (sự kiện 'download' của trang Zalo) THẲNG vào khu cách ly — không qua data/files.
 * @param {import('playwright').Download} dl
 * @param {{ ten?: string, doanChat?: string, nguoiGui?: string, nguon?: string }} meta
 */
export async function nhanTaiVe(dl, meta = {}) {
    fs.mkdirSync(CACH_LY_DIR, { recursive: true });
    const id = taoId();
    const abs = duongCua(id);
    const ten = String(meta.ten || dl.suggestedFilename?.() || 'khong_ten');
    try {
        await dl.saveAs(abs);
    } catch (e) {
        const loi = String((await Promise.resolve(dl.failure?.()).catch(() => null)) || e.message || '');
        const docHai = /virus|malware|threat|blocked|security|quarantin/i.test(loi);
        const muc = taoMuc(id, { ...meta, ten }, {
            trangThai: docHai ? 'doc_hai' : 'loi', trangThaiTruoc: docHai ? 'doc_hai' : 'loi',
            quet: { luc: Date.now(), ketQua: docHai ? 'mat' : 'loi', congCu: 'Microsoft Defender', chiTiet: docHai ? `Windows chặn ngay lúc tải: ${loi.slice(0, 160)}` : `Không lưu được file: ${loi.slice(0, 160)}` }
        });
        logger.warn(`[Cách ly] Không nhận được "${ten}": ${loi.slice(0, 160)}`);
        thongBao(muc);
        bus.emit('cach-ly', thongKeCachLy());
        return muc;
    }
    try {
        return await nhanVao(id, abs, { ...meta, ten });
    } catch (e) {
        if (fs.existsSync(abs)) throw e;
        // Defender (bảo vệ thời gian thực) xoá file ngay sau khi lưu, trước khi bot kịp ghi danh sách → vẫn báo cho Chủ nhân
        const muc = taoMuc(id, { ...meta, ten }, {
            trangThai: 'doc_hai', trangThaiTruoc: 'doc_hai',
            quet: { luc: Date.now(), ketQua: 'mat', congCu: 'Microsoft Defender', chiTiet: 'File biến mất ngay sau khi tải — Microsoft Defender đã tự chặn / cách ly (thường là vì có mã độc)' }
        });
        logger.warn(`[Cách ly] "${ten}" biến mất ngay sau khi tải (Defender đã xử lý)`);
        thongBao(muc);
        bus.emit('cach-ly', thongKeCachLy());
        return muc;
    }
}

/** Chuyển một file có sẵn trên đĩa vào khu cách ly (test, hoặc file lỡ nằm ngoài) */
export async function cachLyTep(src, meta = {}) {
    fs.mkdirSync(CACH_LY_DIR, { recursive: true });
    const id = taoId();
    const abs = duongCua(id);
    try {
        fs.renameSync(src, abs);
    } catch {
        fs.copyFileSync(src, abs);
        fs.rmSync(src, { force: true });
    }
    return nhanVao(id, abs, { ten: meta.ten || path.basename(src), ...meta });
}

/** Quét lại theo yêu cầu của Chủ nhân (nút "Quét lại") */
export async function quetLai(id) {
    duongCua(id);
    const muc = timMuc(id);
    if (!muc) throw new CachLyError(404, 'Không tìm thấy file trong khu cách ly');
    if (!DANG_GIU.has(muc.trangThai)) throw new CachLyError(409, `File ${NHAN_TRANG_THAI[muc.trangThai].toLowerCase()}`);
    return congKhai(await henQuet(id));
}

/**
 * Chủ nhân xác nhận: đưa file ra Kho file (data/files/<ngày>/…) với tên thật. Chỉ khi đã quét xong mà không có mã độc;
 * file có dấu hiệu nguy hiểm cần chapNhanNghiNgo. Ngay trước khi đưa ra: kiểm mã băm (file không bị đổi) + quét lại.
 */
export async function xacNhan(id, { chapNhanNghiNgo = false } = {}) {
    const abs = duongCua(id);
    const muc = timMuc(id);
    if (!muc) throw new CachLyError(404, 'Không tìm thấy file trong khu cách ly');
    const chan = (m) => {
        if (m.trangThai === 'da_tha') return 'File đã được đưa ra Kho file rồi';
        if (m.trangThai === 'da_xoa') return 'File đã bị xoá';
        if (m.trangThai === 'doc_hai') return 'Defender báo file có mã độc — không đưa ra được, chỉ xoá';
        if (m.trangThai === 'loi') return 'Chưa quét được file — bấm "Quét lại" trước khi xác nhận';
        if (m.trangThai === 'cho_quet' || m.trangThai === 'dang_quet') return 'File đang chờ quét — chờ quét xong rồi xác nhận';
        if (m.trangThai === 'nghi_ngo' && !chapNhanNghiNgo) return 'File có dấu hiệu nguy hiểm — cần bạn xác nhận thêm một lần nữa';
        return '';
    };
    let lyDo = chan(muc);
    if (lyDo) throw new CachLyError(409, lyDo);
    if (!fs.existsSync(abs)) {
        await henQuet(id);   // file mất → ghi nhận "Defender đã tự xoá"
        throw new CachLyError(409, 'File không còn trong khu cách ly (Defender đã tự cách ly / xoá)');
    }
    if (await bamFile(abs) !== muc.sha256) {
        capNhat(id, { trangThai: 'loi', quet: { ...(muc.quet || {}), luc: Date.now(), ketQua: 'loi', chiTiet: 'File trong khu cách ly đã bị thay đổi sau lần quét trước — bấm "Quét lại"' } });
        bus.emit('cach-ly', thongKeCachLy());
        throw new CachLyError(409, 'File trong khu cách ly đã bị thay đổi sau lần quét trước — bấm "Quét lại"');
    }
    const sau = await henQuet(id);   // mẫu virus có thể vừa cập nhật → quét lại ngay trước khi đưa ra
    lyDo = sau ? chan(sau) : 'Không tìm thấy file trong khu cách ly';
    if (lyDo) throw new CachLyError(409, lyDo);
    const d = new Date();
    const thuMuc = path.join(DATA_DIR, 'files', `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
    fs.mkdirSync(thuMuc, { recursive: true });
    const dich = path.join(thuMuc, `${Date.now()}_${tenAnToan(sau.ten)}`);
    fs.renameSync(abs, dich);   // cùng ổ đĩa: giữ nguyên dấu "tải từ Internet" (Zone.Identifier)
    const ma = ghiNhanFile({ duong: dich, nguon: 'zalo', doanChat: sau.doanChat, nguoiGui: sau.nguoiGui, ten: sau.ten });
    const xong = capNhat(id, { trangThai: 'da_tha', thaRa: { luc: Date.now(), duong: path.relative(DATA_DIR, dich).split(path.sep).join('/'), ma: ma ?? null, chapNhanNghiNgo: sau.trangThai === 'nghi_ngo' } });
    logger.info(`[Cách ly] Chủ nhân xác nhận "${sau.ten}" → Kho file${sau.trangThai === 'nghi_ngo' ? ' (dù có dấu hiệu nguy hiểm)' : ''}`);
    bus.emit('cach-ly', thongKeCachLy());
    return { muc: congKhai(xong), ma: ma ?? null };
}

/** Chủ nhân bấm Xoá: xoá hẳn file khỏi khu cách ly (mục vẫn giữ trong danh sách để bot không tải lại) */
export function xoa(id) {
    const abs = duongCua(id);
    const muc = timMuc(id);
    if (!muc) throw new CachLyError(404, 'Không tìm thấy file trong khu cách ly');
    if (muc.trangThai === 'da_tha') throw new CachLyError(409, 'File đã ở Kho file — không xoá ở đây');
    if (muc.trangThai === 'da_xoa') return congKhai(muc);
    if (dangQuet.has(id)) throw new CachLyError(409, 'File đang được quét — chờ một chút rồi xoá');
    fs.rmSync(abs, { force: true });
    const moi = capNhat(id, { trangThai: 'da_xoa', xoaLuc: Date.now() });
    logger.info(`[Cách ly] Chủ nhân xoá "${moi.ten}" khỏi khu cách ly`);
    bus.emit('cach-ly', thongKeCachLy());
    return congKhai(moi);
}

/**
 * File (tên + dung lượng gần đúng như trên thẻ Zalo) đã nhận vào khu cách ly chưa — để bot khỏi tải lại file đang giữ,
 * file bạn đã xoá hay file có mã độc. Mục đã đưa ra Kho file thì Kho file lo.
 */
export function timTrongCachLy(ten, soByte = 0) {
    const k = khoaTen(ten);
    const n = Number(soByte) || 0;
    return dsMuc().filter(m => m.trangThai !== 'da_tha' && khoaTen(m.ten) === k
        && (!n || !m.kichThuoc || Math.abs(m.kichThuoc - n) <= Math.max(4096, m.kichThuoc * 0.03)))
        .sort((a, b) => b.luc - a.luc)[0] || null;
}

const congKhai = (m) => (m ? { ...m, nhanTrangThai: NHAN_TRANG_THAI[m.trangThai] || m.trangThai } : null);

/** Cho giao diện: mục đang giữ (mới nhất trước) + vài mục đã xong gần đây. Đoạn chat bị cấm đọc thì ẩn. */
export function danhSachCachLy({ soDaXong = 15 } = {}) {
    const tat = dsMuc().filter(m => !m.doanChat || !biCamDoc(m.doanChat)).sort((a, b) => b.luc - a.luc);
    return {
        dangGiu: tat.filter(m => DANG_GIU.has(m.trangThai)).map(congKhai),
        daXong: tat.filter(m => !DANG_GIU.has(m.trangThai)).slice(0, soDaXong).map(congKhai),
        thongKe: thongKeCachLy(),
        coDefender: !!timMpCmdRun()
    };
}

export function thongKeCachLy() {
    const dem = (...tt) => dsMuc().filter(m => tt.includes(m.trangThai) && (!m.doanChat || !biCamDoc(m.doanChat))).length;
    return { dangGiu: dem(...DANG_GIU), choXacNhan: dem('sach', 'nghi_ngo'), nghiNgo: dem('nghi_ngo'), docHai: dem('doc_hai'), dangQuet: dem('cho_quet', 'dang_quet') };
}

/** Lúc bot khởi động: quét tiếp các file chưa quét xong lần trước (bot tắt giữa chừng) */
export function khoiDongCachLy() {
    for (const m of dsMuc()) if (m.trangThai === 'cho_quet' || m.trangThai === 'dang_quet') henQuet(m.id);
}

export const _noiBo = {
    datBoQuet(fn) { boQuet = fn || quetDefender; },
    choQuetXong: () => hangDoi,
    datLaiDanhSach() { ds = null; },
    duongCua
};
