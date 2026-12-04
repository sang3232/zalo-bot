import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { logger } from './logger.js';
import { loadConfig } from './config.js';
import { DATA_DIR } from './store.js';
import { createTask, listTasks, updateTask, deleteTask } from './tasks.js';
import { bus } from './bus.js';
import { timTheFile, theTuDom } from './filecard.js';
import { timMocThoiGian, nenGuiGLM } from './dates.js';
import { docFile, docDuocKhong, luuDuocKhong, phanLoaiTep, taoAnhTaiLieu } from './docs.js';
import { ghiNhan as ghiNhanFile, timFileGiong } from './khofile.js';
import { nhanTaiVe as nhanVaoCachLy, timTrongCachLy, khoiDongCachLy, NHAN_TRANG_THAI as NHAN_CACH_LY } from './cachly.js';
import { congDuLieu } from './tietkiem.js';
import { laFileNhayCam } from './bimat.js';
import { danhGiaFile, trichLich } from './planner.js';
import { coAiLapLich } from './llm.js';
import {
    chuanHoa, khoaTrung, giongViec, moTaDue, docDue,
    khoangThoiGianViec, cungHanDongTienHoacNop, coNhanConKhacNhau, moTaKhoangDue
} from './lich.js';
import { chuanHoaVanBan } from './ngunghia.js';
import { xuLyManhMoi, danhDauDaTaoViec } from './manhmoi.js';
import { guiYuyuko } from './yuyuko.js';
import { ghiNhoNgan, layGhiNho } from './ghinho.js';
import { phanTichTinHieuDua, phanTichFileDua } from './tinhieudua.js';
import { listHoSo } from './hoso.js';
import { coTheTuMo, choChanTu, ghiNhanKhongThayChan } from './andaxem.js';
import { thoiGianChoDong, choDieuKien } from './ketnoimang.js';
import { chuanTenChat, biCamDoc } from './camdoc.js';
import { layAnhTuCacheMang } from './listener.js';
import { nenTamHoanNen, dangKyXaHangDoi } from './localai.js';
import { timTinTuongTu, ganAnhChoTin, timTinAnhChuaGan, layTin } from './kho.js';
import { suaAnhTin, suaAnhTinTheoKho } from './history.js';

/**
 * Lịch tự động từ Zalo (GLM qua OpenRouter, mặc định z-ai/glm-5.3-flash):
 *  1. Tin nhắn có thẻ file → chờ gom thêm tin phía sau (mặc định 90 giây).
 *  2. Có file trong tay (bot tự bấm "Lưu về máy" / Chủ nhân bấm tải trong trình duyệt của bot / thả vào
 *     data/hop_file) → trích chữ bằng code; ảnh đi qua OCR cục bộ Python ONNX (tools/ocr_local.py).
 *  3. File có ngày rõ ràng → GLM đọc cả file. Không có → GLM xem tên file + người gửi + nhóm +
 *     tin trước/sau (+ đoạn đầu file) để quyết có đọc cả file không.
 *  4. Việc tìm được → công việc (tasks.js, hiện trên lịch của giao diện) → reminders.js nhắc đúng giờ
 *     qua giao diện + Yuyuko.
 * Ảnh trong khung chat đang mở: lấy ảnh từ trang → OCR → có ngày giờ thì đi bước 3–4 như file.
 * OCR cục bộ không đọc được → gửi ảnh thẳng cho GLM (autoSchedule.visionFallback). Ảnh trong khung chat
 * chỉ được gửi khi tin nhắn quanh ảnh có dấu hiệu lịch, để không đẩy mọi ảnh trong nhóm lên mạng.
 * Tin nhắn chữ: theo dõi theo ĐOẠN HỘI THOẠI. Một đoạn chat có manh mối (ngày / giờ / hạn, hoặc "ok, chốt"
 * ngay sau manh mối) → chờ hội thoại ngớt (60 giây) → gửi GLM cả đoạn gần đây (kèm giờ gửi thật) để ghép
 * manh mối rải rác thành việc đã chốt. AI phân tích tin (ai.js) chỉ thấy từng tin lẻ; việc trùng với việc
 * nó đã tạo (cùng đoạn chat + cùng giờ, hoặc tên gần giống) bị bỏ.
 * Hội thoại đổi giờ / ngày / địa điểm hoặc huỷ một việc bot đã ghi từ đoạn chat đó → GLM trả cap_nhat →
 * bot sửa hạn chót (ghi "Đổi lịch: cũ → mới") hoặc đánh dấu "❌ Huỷ" (không xoá). Việc tạo tay không bị đụng.
 */

const FILES_DIR = path.join(DATA_DIR, 'files');
export const DROP_DIR = path.join(DATA_DIR, 'hop_file');   // thả file vào đây là bot tự đọc
const JOB_TICK_MS = 5000;
const DROP_TICK_MS = 10000;
const CHO_FILE_MS = 24 * 3600 * 1000;
const TRUNG_FILE_MS = 30 * 60 * 1000;
const TIN_GAN_DAY_MAX = 40;
// "ok", "chốt", "được"... ngay sau manh mối → hẹn vừa được chốt, xét lại đoạn hội thoại
const CHOT_RE = /(?<![\p{L}\p{N}])(?:ok|oke|okie|okela|ô kê|chốt|chot|được|duoc|đc|dc|nhất trí|nhat tri|đồng ý|dong y|thống nhất|thong nhat|vậy nhé|vay nhe|hẹn|hen)(?![\p{L}\p{N}])/iu;
const pad = n => String(n).padStart(2, '0');

export function cauHinhLich() {
    return loadConfig().autoSchedule;
}

const tinGanDay = new Map();   // đoạn chat → [{ sender, content, at }]
const viecCho = [];            // file / ảnh vừa thấy, đang gom tin nhắn phía sau
const choFile = [];            // GLM bảo nên đọc mà bot chưa có file → chờ file trong 24 giờ
const daThayFile = new Map();  // khoá tên file → lúc thấy (khung chat và thanh bên cùng báo một file)
const fileDaTai = new Map();   // khoá tên file → đường dẫn đã lưu
const daCachLy = new Map();    // khoá tên file → mã trong khu cách ly (src/cachly.js) — file tải về nhưng bot không đọc
const dangCachLy = (ten) => daCachLy.has(khoaTen(ten)) || !!timTrongCachLy(ten);
const dangXuLyTay = new Set();
const luotGoiTin = [];         // mốc các lượt GLM cho tin chữ (giới hạn mỗi giờ)
const luotAnh = [];            // mốc các lượt lấy ảnh để OCR (giới hạn mỗi giờ)
const daThayAnh = new Set();   // msgId của tin ảnh đã xử lý OCR/lịch
const anhDangLuu = new Map();  // msgId → Promise chụp & lưu ảnh (chống lưu trùng)
const anhDaLuu = new Map();    // msgId → { fileIds, items, maKho, khoa, capturedAt, upgraded }
// "huỷ / hoãn / dời / đổi / thôi / bận / đùa / troll..." — chỉ đáng xét khi đoạn chat đang có việc bot đã ghi
const HUY_DOI_RE = /(?<![\p{L}\p{N}])(?:huỷ|hủy|huy keo|huy hen|hoãn|dời|đổi|thôi|bận|cancel|lùi|chuyển sang|chuyển qua|đùa|dua|giỡn|gion|xạo|xao|bịp|bip|troll|cá tháng tư|ca thang tu|cá tháng 4|nói chơi|noi choi|tưởng thật|tuong that)(?![\p{L}\p{N}])/iu;
const hoiThoaiCho = new Map(); // đoạn chat → { batDau, hanYen, hanCuoi, coMoi, nguoi, laNhom } đang chờ hội thoại ngớt
const manhMoiGanNhat = new Map(); // đoạn chat → lúc có manh mối thời gian gần nhất
let trang = null;
let daKhoiDong = false;

const chatCua = t => t.source?.chat || t.source?.group || t.source?.sender || '';   // việc AI phân tích tin: sender = tên đoạn chat
const diaDiemCua = t => (String(t.note || '').match(/^📍 (.*)$/m) || [])[1] || '';
const safeName = s => String(s).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150);
const khoaTen = s => safeName(s).toLowerCase().replace(/\s*\(\d+\)(?=\.[^.]+$)/, '');   // "a (1).pdf" → "a.pdf"
const homNay = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
// Thẻ tin nhắn Zalo hay dính giờ gửi ở dòng cuối ("…\n18:42")
const boGioCuoi = s => String(s || '').replace(/(\s*\n\s*\d{1,2}:\d{2})+\s*$/, '').trim();

function moTaNguon(n) {
    const phan = [];
    if (n.loai === 'hoi_thoai') return `đoạn chat "${n.doan_chat}"`;
    if (n.loai === 'anh') phan.push('ảnh');
    else if (n.file) phan.push(`file "${n.file}"`);
    if (n.nguoi_gui) phan.push(`từ ${n.nguoi_gui}`);
    if (n.nhom && n.nhom !== n.nguoi_gui) phan.push(`(${n.nhom})`);
    return phan.join(' ') || 'từ Zalo';
}

// Thông báo lên giao diện quản lý (toast + thông báo trình duyệt)
function thongBao(kind, title, body = '') {
    bus.emit('notice', { kind, title, body, at: Date.now() });
}

function timFileDaCo(ten) {
    const duong = fileDaTai.get(khoaTen(ten));
    return duong && fs.existsSync(duong) ? duong : null;
}

// Video / âm thanh: tốn wifi, bot không đọc được → giới hạn riêng (autoSchedule.maxMediaMB, mặc định 5 MB)
const MEDIA_EXT = new Set(['mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv', 'flv', '3gp', 'm4v', 'mpg', 'mpeg', 'ts',
    'mp3', 'm4a', 'wav', 'aac', 'ogg', 'oga', 'opus', 'flac', 'wma', 'amr']);
const DON_VI = { B: 1, KB: 1024, MB: 1024 ** 2, GB: 1024 ** 3 };

/** "300.62 MB" / "850 KB" / "1,2 GB" → số byte (0 = không đọc được) */
export function doiDungLuong(s) {
    const m = String(s || '').trim().match(/^(\d+(?:[.,]\d+)?)\s*(B|KB|MB|GB)$/i);
    return m ? Math.round(parseFloat(m[1].replace(',', '.')) * DON_VI[m[2].toUpperCase()]) : 0;
}

/**
 * Lý do bot KHÔNG tự tải file này ('' = được tải): file chạy được, hoặc quá giới hạn dung lượng theo loại.
 * soByte = 0 (chưa biết, vd chỉ thấy ở thanh bên) → chưa chặn; taiTuDong đọc lại dung lượng trên thẻ file trước khi bấm.
 */
export function lyDoKhongTai(ten, soByte, cfg = cauHinhLich()) {
    if (!luuDuocKhong(ten)) return 'file chạy được — không tải để an toàn';
    const duoi = path.extname(String(ten || '')).slice(1).toLowerCase();
    const media = MEDIA_EXT.has(duoi);
    const maxMB = media ? Number(cfg.maxMediaMB ?? 5) : (Number(cfg.maxFileMB) || 20);
    if (Number(soByte) > maxMB * 1048576) {
        return `${media ? 'video / âm thanh' : 'file'} ${(soByte / 1048576).toFixed(1)} MB, quá giới hạn ${maxMB} MB`;
    }
    return '';
}

function giuChoFile(job) {
    if (dangCachLy(job.file.ten)) return;   // file đã về nhưng nằm cách ly — không chờ, không đọc
    if (choFile.some(j => khoaTen(j.file.ten) === khoaTen(job.file.ten))) return;
    choFile.push({ ...job, luc: Date.now() });
}

/**
 * Gắn trang Zalo Web: mọi file tải về trong trình duyệt của bot (bot tự bấm, hoặc Chủ nhân bấm
 * tay) đều được lưu vào data/files và ghép với thẻ file đang chờ. Gọi lại sau mỗi lần kết nối lại.
 */
export function layTrangZalo() {
    return trang;
}

export function ganTrang(page) {
    trang = page;
    // Biết lúc Chủ nhân đang dùng cửa sổ Zalo của bot → bot chưa tự chuyển đoạn chat
    page.addInitScript(theoDoiNguoiDung).catch(() => {});
    page.evaluate(theoDoiNguoiDung).catch(() => {});
    page.on('download', async (dl) => {
        try {
            const ten = dl.suggestedFilename();
            // Xét theo TÊN THẬT lúc tải (tên trên thẻ Zalo có thể khác): file chạy được / mở ra chạy được mã (.py, .html, file nén,
            // Office có macro…) → khu cách ly (src/cachly.js), KHÔNG vào data/files, bot không đọc để lên lịch
            if (phanLoaiTep(ten) !== 'thuong') {
                const nguonCL = viecCho.find(j => !j.laAnh && khoaTen(j.file.ten) === khoaTen(ten)) || choFile.find(j => khoaTen(j.file.ten) === khoaTen(ten));
                const muc = await nhanVaoCachLy(dl, {
                    ten, nguon: 'zalo',
                    doanChat: nguonCL && nguonCL.khoa !== 'tay' ? nguonCL.khoa : '',
                    nguoiGui: nguonCL && nguonCL.khoa !== 'tay' ? nguonCL.nguoiGui : ''
                });
                daCachLy.set(khoaTen(ten), muc.id);
                try { congDuLieu('tai_file', muc.kichThuoc || 0); } catch { /* chỉ là số liệu */ }
                const i = choFile.findIndex(j => khoaTen(j.file.ten) === khoaTen(ten));
                if (i >= 0) choFile.splice(i, 1);
                return;
            }
            const thuMuc = path.join(FILES_DIR, homNay());
            fs.mkdirSync(thuMuc, { recursive: true });
            const duong = path.join(thuMuc, `${Date.now()}_${safeName(ten)}`);
            await dl.saveAs(duong);
            fileDaTai.set(khoaTen(ten), duong);
            try { congDuLieu('tai_file', fs.statSync(duong).size); } catch { /* chỉ là số liệu */ }
            logger.info(`[Lịch] Đã tải file "${ten}" → ${duong}`);
            // Kho file: thẻ file đang chờ (cùng tên) cho biết file từ đoạn chat nào, ai gửi
            const nguon = viecCho.find(j => !j.laAnh && khoaTen(j.file.ten) === khoaTen(ten)) || choFile.find(j => khoaTen(j.file.ten) === khoaTen(ten));
            ghiNhanFile({ duong, nguon: 'zalo', doanChat: nguon && nguon.khoa !== 'tay' ? nguon.khoa : '', nguoiGui: nguon && nguon.khoa !== 'tay' ? nguon.nguoiGui : '', ten });

            const i = choFile.findIndex(j => khoaTen(j.file.ten) === khoaTen(ten));
            if (i >= 0) {
                const job = choFile.splice(i, 1)[0];
                job.duong = duong;
                xuLyFile(job, cauHinhLich()).catch(e => logger.error(`[Lịch] Lỗi xử lý file "${ten}"`, e.message));
            }
        } catch (e) {
            logger.warn(`[Lịch] Không lưu được file tải về: ${e.message}`);
        }
    });
}

/**
 * Bấm "Lưu về máy" của thẻ file trong khung chat đang mở (DOM soi trên Zalo Web thật 01/10):
 *   .file-message__container
 *     .file-message__content-title[title = tên đầy đủ]
 *     .file-message__content-actions.none > a.file-message__actions.download[title="Lưu về máy"]
 * Nút chỉ hiện khi rê chuột vào thẻ → rê chuột rồi bấm; không được thì bấm bằng JS.
 * Không bấm được thì Chủ nhân tải tay trong trình duyệt của bot hoặc thả file vào data/hop_file.
 */
async function taiTuDong(the) {
    if (!trang || trang.isClosed()) return false;
    // Mọi đường tự tải đều qua đây → kiểm giới hạn dung lượng ở một chỗ (17/11: tự mở chat đã tải lỡ video 300 MB)
    const lyDoTruoc = lyDoKhongTai(the.ten, the.soByte);
    if (lyDoTruoc) {
        logger.info(`[Lịch] Không tải "${the.ten}" (${lyDoTruoc}) — chỉ xét tin nhắn kèm`);
        return false;
    }
    let daBam = false;
    try {
        const thay = await trang.evaluate((ten) => {
            const chuan = s => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
            document.querySelectorAll('[data-zalobot-tai]').forEach(e => e.removeAttribute('data-zalobot-tai'));
            const the = [...document.querySelectorAll('.file-message__container')].reverse().find(c => {   // thẻ mới nhất nằm cuối
                const t = c.querySelector('.file-message__content-title');
                return t && (chuan(t.getAttribute('title')) === chuan(ten) || chuan(t.textContent) === chuan(ten));
            });
            if (!the) return null;
            the.setAttribute('data-zalobot-tai', '1');
            return { dungLuong: (the.querySelector('.file-message__content-info-size')?.textContent || '').trim() };
        }, the.ten);
        // Thẻ file trong khung chat có dung lượng thật (thanh bên thì không) → kiểm lại trước khi bấm
        const soByte = Math.max(Number(the.soByte) || 0, doiDungLuong(thay?.dungLuong));
        const lyDo = thay ? lyDoKhongTai(the.ten, soByte) : '';
        if (lyDo) {
            logger.info(`[Lịch] Không tải "${the.ten}" (${lyDo}) — chỉ xét tin nhắn kèm`);
            return false;
        }
        // File cùng tên, cùng dung lượng đã có trong Kho file (vd người gửi lại) → không tải lại
        let trung = null;
        try { trung = thay && soByte ? timFileGiong(the.ten, soByte) : null; } catch { trung = null; }   // kho lỗi: cứ tải
        if (trung) {
            fileDaTai.set(khoaTen(the.ten), trung);
            logger.info(`[Lịch] "${the.ten}" đã có trong Kho file (cùng tên, cùng dung lượng) — không tải lại`);
            return true;
        }
        // Đang giữ trong khu cách ly / bạn đã xoá / có mã độc → không tải lại
        let cl = null;
        try { cl = thay && soByte ? timTrongCachLy(the.ten, soByte) : null; } catch { cl = null; }
        if (cl) {
            daCachLy.set(khoaTen(the.ten), cl.id);
            logger.info(`[Lịch] "${the.ten}" đã có trong khu cách ly (${NHAN_CACH_LY[cl.trangThai] || cl.trangThai}) — không tải lại`);
            return true;
        }
        if (thay) {
            const toClick = thoiGianChoDong(3000, { minMs: 2500, maxMs: 7000 });
            const khung = trang.locator('[data-zalobot-tai="1"]');
            const nut = khung.locator('a.file-message__actions.download, [data-translate-title="STR_DOWNLOAD_FILE"]').first();
            await botThaoTac(async () => {
                try {
                    await khung.hover({ timeout: toClick });
                    await nut.click({ timeout: toClick });
                } catch (e) {
                    await nut.evaluate(el => el.click(), undefined, { timeout: toClick });   // nút còn ẩn / lớp phủ chặn chuột
                }
            });
            daBam = true;
        }
    } catch (e) {
        logger.warn(`[Lịch] Lỗi khi thử bấm tải "${the.ten}": ${e.message}`);
    }
    if (!daBam) {
        logger.info(`[Lịch] Chưa tự bấm tải được "${the.ten}" (đoạn chat không mở trong trình duyệt của bot?) — tải tay trong trình duyệt của bot hoặc thả vào ${DROP_DIR}`);
        return false;
    }
    const taiMaxMs = thoiGianChoDong(20000, { minMs: 12000, maxMs: 50000 });
    const daVe = await choDieuKien(
        () => timFileDaCo(the.ten) || daCachLy.has(khoaTen(the.ten)),
        { coSoMs: taiMaxMs, minMs: taiMaxMs, maxMs: taiMaxMs, buocMs: 350 }
    );
    if (daVe) return true;
    logger.warn(`[Lịch] Đã bấm tải "${the.ten}" nhưng ${Math.round(taiMaxMs / 1000)} giây chưa thấy file về`);
    return false;
}

/**
 * Lấy ảnh của một tin trong khung chat (ảnh Zalo hiển thị bằng blob: URL — chỉ đọc được từ trong trang).
 * Khi đọc bù / mở lại chat (`scrollIfNeeded`), cuộn tin vào vùng nhìn và đợi ngắn để Zalo nạp ảnh lazy-load;
 * nếu URL ngoài bị chặn CORS mà <img> đã hiện rõ thì chụp đúng phần tử <img>.
 * @returns {Promise<Array<{ b64: string, mime: string }>>}
 */
async function layAnhTrongTin(msgId, toiDa = 4, { minBytes = 2000, scrollIfNeeded = false, waitLoadMs = 0 } = {}) {
    if (!trang || trang.isClosed() || !msgId) return [];
    const tuTrang = await trang.evaluate(async ({ msgId, toiDa, minBytes, scrollIfNeeded, waitLoadMs }) => {
        const khung = document.getElementById(msgId);
        const snap = window.__zbKhoTinGoc?.get?.(msgId) || null;
        const parseSnapImgs = () => {
            const out = [];
            for (const src of (snap?.anhDataUrls || []).slice(0, toiDa)) {
                const m = String(src || '').match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
                if (m?.[2]) out.push({ b64: m[2], mime: m[1].toLowerCase() });
            }
            return out;
        };
        if (!khung) {
            const tuSnap = parseSnapImgs();
            if (tuSnap.length) return tuSnap;
            return (snap?.imgUrls || []).slice(0, toiDa).map(u => ({ cacheUrl: u }));
        }
        const SEL_ANH = 'img.zimg-el, .image-box__image img, .collage-wrapper img, .chat-message-picture img, .img-msg-v2 img, [class*="photo-message" i] img';
        const locAnh = () => [...new Set([...khung.querySelectorAll(SEL_ANH)])]
            .filter(img => !img.closest('.file-message__container, .image-box__preview-thumb, [class*="quote" i], .emoji-list-wrapper, .zavatar'));
        if (scrollIfNeeded) {
            try { khung.scrollIntoView({ block: 'center', behavior: 'instant' }); } catch { khung.scrollIntoView(); }
            if (waitLoadMs > 0) {
                const het = Date.now() + waitLoadMs;
                while (Date.now() < het) {
                    const ds = locAnh();
                    if (ds.length && ds.every(img => img.src && (!/^https?:/i.test(img.src) || (img.complete && img.naturalWidth > 0)))) break;
                    await new Promise(r => setTimeout(r, 120));
                }
            }
        }
        const ra = [];
        for (const old of document.querySelectorAll('[data-zb-anh-snap]')) old.removeAttribute('data-zb-anh-snap');
        const imgs = locAnh().slice(0, toiDa);
        for (let i = 0; i < imgs.length; i++) {
            const img = imgs[i];
            try {
                if (!img.src) continue;
                const blob = await (await fetch(img.src)).blob();
                if (!blob.type.startsWith('image/') || blob.size < minBytes || blob.size > 15 * 1048576) continue;
                const b64 = await new Promise((ok, loi) => {
                    const r = new FileReader();
                    r.onload = () => ok(String(r.result).split(',')[1] || '');
                    r.onerror = () => loi(r.error);
                    r.readAsDataURL(blob);
                });
                if (b64) ra.push({ b64, mime: blob.type });
            } catch (e) {
                if (img.src && /^https?:/i.test(img.src)) {
                    ra.push({ cacheUrl: img.src, ...(img.complete && img.naturalWidth > 0 && img.naturalHeight > 0 ? { snapIdx: String(i), mime: 'image/jpeg' } : {}) });
                } else if (img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
                    img.setAttribute('data-zb-anh-snap', String(i));
                    ra.push({ snapIdx: String(i), mime: 'image/jpeg' });
                }
                if (ra.length && ra.at(-1).cacheUrl && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
                    img.setAttribute('data-zb-anh-snap', String(i));
                }
            }
        }
        if (!ra.length) {
            const tuSnap = parseSnapImgs();
            if (tuSnap.length) return tuSnap;
            if (snap?.imgUrls?.length) return snap.imgUrls.slice(0, toiDa).map(u => ({ cacheUrl: u }));
        }
        return ra;
    }, { msgId, toiDa, minBytes, scrollIfNeeded, waitLoadMs });

    if (!tuTrang.some(x => x.snapIdx != null || x.cacheUrl)) return tuTrang;
    const cacheUrls = tuTrang.map(x => x.cacheUrl).filter(Boolean);
    const cacheHits = cacheUrls.length ? layAnhTuCacheMang(cacheUrls) : [];
    const hitByUrl = new Map(cacheHits.map(h => [h.url, h]));
    const ra = [];
    for (const item of tuTrang) {
        if (item.cacheUrl && hitByUrl.has(item.cacheUrl)) {
            const h = hitByUrl.get(item.cacheUrl);
            if (Buffer.from(h.b64, 'base64').length >= minBytes) {
                ra.push({ b64: h.b64, mime: h.mime });
                continue;
            }
        }
        if (item.snapIdx == null) {
            if (item.b64) ra.push(item);
            continue;
        }
        try {
            const loc = trang.locator(`[data-zb-anh-snap="${item.snapIdx}"]`).first();
            const buf = await loc.screenshot({ type: 'jpeg', quality: 90, timeout: thoiGianChoDong(3000, { minMs: 2500, maxMs: 7000 }) });
            if (buf && buf.length >= minBytes && buf.length <= 15 * 1048576) {
                ra.push({ b64: buf.toString('base64'), mime: 'image/jpeg' });
            }
        } catch { /* bỏ qua phần tử không chụp được */ }
    }
    await trang.evaluate(() => {
        for (const el of document.querySelectorAll('[data-zb-anh-snap]')) el.removeAttribute('data-zb-anh-snap');
    }).catch(() => {});
    return ra;
}

// Chat với chính mình (My Documents): dòng ghim ở thanh bên + dòng phụ dưới tiêu đề khi đang mở (soi 01/10)
const MY_DOCS_ITEM = '.msg-item[data-id="div_TabMsg_ThrdChFileXFER"]';
const MY_DOCS_HEADER = '#header [data-translate-inner="STR_SEND2ME_STATUS_TEXT_CLOUD"]';
const TIEU_DE_CHAT = '#header .header-title, .threadChat__title .header-title';
const LA_ANH = /^\[?(?:\d+\s+)?(?:hình ảnh|ảnh|image|photo)\]?$/i;
const MUC_HOI_THOAI = '.msg-item';                  // một dòng ở thanh bên
const TEN_HOI_THOAI = '.conv-item-title__name';
const GOM_MO_MS = 4000;                             // ảnh / file đến liền nhau trong một đoạn chat → mở một lần
const NGUOI_DUNG_MS = 90 * 1000;                    // Chủ nhân vừa thao tác trong cửa sổ bot → chưa tự chuyển chat
const ANH_MOI_LAN_MO = 8;                           // mỗi lần tự mở chat lấy ảnh của tối đa 8 tin
let dangLayMyDocs = null;
let hangDoiChat = Promise.resolve();
const henMo = new Map();                            // đoạn chat → { msg, truoc, the: [], tu, hen, lanHoan }
const luotMo = [];                                  // mốc các lần tự mở đoạn chat (giới hạn mỗi giờ)
const daBaoKhongMo = new Set();                     // lý do chưa tự mở đã ghi log (mỗi lần chạy một lần)
const nghi = ms => new Promise(r => setTimeout(r, ms));

// Mọi thao tác chuyển đoạn chat trong cửa sổ bot chạy lần lượt (không hai việc cùng bấm chuyển chat)
function xepHang(fn) {
    const p = hangDoiChat.then(fn, fn);
    hangDoiChat = p.catch(() => {});
    return p;
}

// Chạy TRONG trang: ghi lúc Chủ nhân bấm chuột / gõ phím / cuộn trong cửa sổ Zalo của bot (thao tác của bot thì bỏ)
function theoDoiNguoiDung() {
    if (window.__zbTheoDoiNguoiDung) return;
    window.__zbTheoDoiNguoiDung = true;
    window.__zbLanChamCuoi = 0;
    const ghi = () => { if (!window.__zbBotDangThaoTac) window.__zbLanChamCuoi = Date.now(); };
    for (const ev of ['mousedown', 'keydown', 'wheel', 'touchstart']) window.addEventListener(ev, ghi, true);
}

// Bot bấm / rê chuột trong trang → không tính là Chủ nhân đang dùng cửa sổ
async function botThaoTac(fn) {
    await trang.evaluate(() => { window.__zbBotDangThaoTac = (window.__zbBotDangThaoTac || 0) + 1; }).catch(() => {});
    try {
        return await fn();
    } finally {
        await trang.evaluate(() => {
            setTimeout(() => { window.__zbBotDangThaoTac = Math.max(0, (window.__zbBotDangThaoTac || 1) - 1); }, 500);
        }).catch(() => {});
    }
}

// Tên đoạn chat đang mở trong cửa sổ bot ('' = chưa mở chat nào). Không chờ như trang.textContent.
async function tieuDeDangMo() {
    if (!trang || trang.isClosed()) return '';
    return trang.evaluate((sel) => (document.querySelector(sel)?.textContent || '').trim(), TIEU_DE_CHAT).catch(() => '');
}

/**
 * Mở chat của chính Chủ nhân (My Documents) trong cửa sổ Zalo của bot. Chat này chỉ có Chủ nhân nên mở ra không báo
 * "đã xem" cho ai. chiKhiChuaMo: Chủ nhân đang mở chat khác trong cửa sổ bot thì để yên. im: không ghi log khi mở được.
 * @returns {Promise<boolean>} My Documents đang mở
 */
export async function moChatCuaToi({ chiKhiChuaMo = false, im = false } = {}) {
    if (!trang || trang.isClosed()) return false;
    try {
        if (await trang.$(MY_DOCS_HEADER)) return true;
        if (chiKhiChuaMo && await trang.$(TIEU_DE_CHAT)) return false;
        await botThaoTac(() => trang.click(MY_DOCS_ITEM, { timeout: thoiGianChoDong(5000, { minMs: 3500, maxMs: 11000 }) }));
        await trang.waitForSelector(MY_DOCS_HEADER, { timeout: thoiGianChoDong(8000, { minMs: 5000, maxMs: 18000 }) });
        if (!im) logger.info('[My Documents] Đã mở chat của chính mình trong cửa sổ Zalo của bot — ảnh / file gửi vào đây bot đọc được');
        return true;
    } catch (e) {
        logger.warn(`[My Documents] Không mở được chat của chính mình: ${String(e.message).split('\n')[0]}`);
        return false;
    }
}

/**
 * Mở đoạn chat `ten` bằng cách bấm dòng của nó ở thanh bên (đoạn chat có tin mới nằm trên cùng). Không thấy, hoặc có
 * nhiều đoạn chat trùng tên → không mở (tránh mở nhầm). Chỉ dùng khi đã ẩn "Đã xem" (andaxem.js).
 */
async function moChatTheoTen(ten) {
    if (!trang || trang.isClosed() || !ten) return false;
    if (await tieuDeDangMo() === ten) return true;
    const n = await trang.evaluate(({ ten, muc, tenSel }) => {
        document.querySelectorAll('[data-zalobot-mo]').forEach(e => e.removeAttribute('data-zalobot-mo'));
        const ds = [...document.querySelectorAll(muc)].filter(m => (m.querySelector(tenSel)?.textContent || '').trim() === ten);
        if (ds.length === 1) ds[0].setAttribute('data-zalobot-mo', '1');
        return ds.length;
    }, { ten, muc: MUC_HOI_THOAI, tenSel: TEN_HOI_THOAI });
    if (n !== 1) {
        logger.info(`[Tự mở chat] ${n ? `Có ${n} đoạn chat cùng tên "${ten}" — không mở để tránh nhầm` : `Không thấy "${ten}" ở thanh bên`}`);
        return false;
    }
    await botThaoTac(() => trang.click('[data-zalobot-mo="1"]', { timeout: thoiGianChoDong(5000, { minMs: 3500, maxMs: 11000 }) }));
    await trang.waitForFunction(({ sel, ten }) => (document.querySelector(sel)?.textContent || '').trim() === ten,
        { sel: TIEU_DE_CHAT, ten }, { timeout: thoiGianChoDong(8000, { minMs: 5000, maxMs: 18000 }) });
    return true;
}

/**
 * Chờ khung chat vừa mở ổn định phần tử tin nhắn (thoát sớm khi đã render xong, tăng hạn chờ khi mạng yếu).
 */
export async function choKhungChatSanSang(page = trang) {
    if (!page || page.isClosed?.()) return false;
    let truoc = '';
    let nhipOn = 0;
    return choDieuKien(async () => {
        const snap = await page.evaluate(() => {
            const ds = document.querySelectorAll('.chat-message[id]');
            const cuoi = ds.length ? ds[ds.length - 1].id : '';
            return `${ds.length}|${cuoi}`;
        }).catch(() => '');
        if (!snap) return false;
        const [cntStr] = snap.split('|');
        const cnt = Number(cntStr) || 0;
        if (cnt > 0 && snap === truoc) {
            if (++nhipOn >= 2) return true;
        } else {
            truoc = snap;
            nhipOn = 0;
        }
        return false;
    }, { coSoMs: 1500, minMs: 550, maxMs: 3600, toiThieuMs: 220, buocMs: 110 });
}

/**
 * Chờ ảnh trong các tin mới (>= `tuLuc`) thay xong ảnh mờ xem trước bằng ảnh thật đã nạp xong.
 */
async function choAnhChatSanSang(page = trang, tuLuc = 0) {
    if (!page || page.isClosed?.()) return false;
    return choDieuKien(async () => {
        return await page.evaluate((tu) => {
            const SEL_ANH = 'img.zimg-el, .image-box__image img, .collage-wrapper img, .chat-message-picture img, .img-msg-v2 img, [class*="photo-message" i] img';
            const nodes = [...document.querySelectorAll('.chat-message[id]')];
            const ung = nodes.filter((el) => {
                if (tu <= 0) return true;
                let ts = Number((el.id.match(/^bb_msg_id_(\d{13})/) || [])[1]) || 0;
                if (!ts) {
                    const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
                    for (let f = fk ? el[fk] : null, i = 0; f && i < 8; i++, f = f.return) {
                        const x = f.memoizedProps?.data;
                        const n = Number(x?.serverTime || x?.sendDttm);
                        if (n > 1e12 && n < 1e13) { ts = n; break; }
                    }
                }
                return !ts || ts >= tu;
            });
            const coAnh = ung.filter(el => el.querySelector('.image-box__preview-thumb') || el.querySelector(SEL_ANH));
            if (!coAnh.length) return nodes.length > 0;
            return coAnh.every((el) => {
                const imgs = [...el.querySelectorAll(SEL_ANH)]
                    .filter(img => !img.closest('.file-message__container, .image-box__preview-thumb, [class*="quote" i], .emoji-list-wrapper, .zavatar'));
                if (!imgs.length) return false;
                return imgs.every(img => !!img.src && img.complete && img.naturalWidth > 0);
            });
        }, tuLuc).catch(() => false);
    }, { coSoMs: 2500, minMs: 800, maxMs: 6000, toiThieuMs: 380, buocMs: 120 });
}

/**
 * Tin có ảnh trong khung chat đang mở, gửi từ `tuLuc` (id khung tin = lúc gửi), chưa lấy (đã thấy / đã lưu file).
 * @returns {Promise<Array<{ id: string, ts: number, soAnh: number, nguoi: string, cuaToi: boolean }>>}
 */
async function anhMoiTrongChat(tuLuc) {
    const daLuu = tenFileDaLuu();
    const ds = await trang.evaluate((tu) => {
        const SEL_ANH = 'img.zimg-el, .image-box__image img, .collage-wrapper img, .chat-message-picture img, .img-msg-v2 img, [class*="photo-message" i] img';
        const nodes = [...document.querySelectorAll('.chat-message[id]')];
        return nodes.map((el) => {
            // Tên người gửi + giờ gửi: ưu tiên dữ liệu React của tin (sendDttm / serverTime / dName), rồi mới tới id khung tin
            let d = null;
            const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
            for (let f = fk ? el[fk] : null, i = 0; f && i < 8; i++, f = f.return) {
                const x = f.memoizedProps?.data;
                if (x && typeof x === 'object' && ('sendDttm' in x || 'cliMsgId' in x || 'serverTime' in x)) { d = x; break; }
            }
            let ts = 0;
            for (const v of [d?.serverTime, d?.sendDttm]) {
                const n = Number(v);
                if (n > 1e12 && n < 1e13) { ts = n; break; }
            }
            if (!ts) ts = Number((el.id.match(/^bb_msg_id_(\d{13})/) || [])[1]) || 0;
            const anhEls = [...el.querySelectorAll(SEL_ANH)]
                .filter(img => !img.closest('.file-message__container, .image-box__preview-thumb, [class*="quote" i], .emoji-list-wrapper, .zavatar'));
            const soAnh = new Set(anhEls).size || (el.querySelector('.image-box__preview-thumb') && !el.querySelector('.file-message__container') ? 1 : 0);
            return {
                id: el.id,
                ts,
                soAnh,
                nguoi: String(d?.dName || '').trim(),
                cuaToi: el.matches('.me') || !!el.closest('.chat-item.me') || !!el.querySelector('.message-wrapper--me')
            };
        }).filter(x => x.ts >= tu && x.soAnh > 0);
    }, tuLuc);
    return ds.filter(t => !daThayAnh.has(t.id) && !daLuu.some(f => f.includes(`_anh_${safeName(t.id)}_`)));
}

/**
 * Ảnh / file mới ở một đoạn chat khác mà bot chỉ thấy ở thanh bên → hẹn tự mở đoạn chat đó để đọc (Cài đặt → "Bot tự
 * mở đoạn chat có ảnh / file mới"; chỉ khi đã chặn được "đã xem", xem andaxem.js). Gom tin đến liền nhau, mở một lần.
 * @returns {boolean} đã hẹn mở
 */
function henTuMoChat(msg, khoa, truoc, cfg, the = null) {
    const ax = loadConfig().anDaXem || {};
    if (!ax.tuMoChat || !trang || msg.isSelf || msg.kenhCuaToi || msg.isTest) return false;
    if ((Array.isArray(ax.khongTuMo) ? ax.khongTuMo : []).some(x => chuanTenChat(x) === chuanTenChat(khoa))) return false;
    const kt = coTheTuMo();
    if (!kt.ok) {
        if (!daBaoKhongMo.has(kt.lyDo)) {
            daBaoKhongMo.add(kt.lyDo);
            logger.info(`[Tự mở chat] Chưa tự mở "${khoa}": ${kt.lyDo}`);
        }
        return false;
    }
    let v = henMo.get(khoa);
    if (!v) {
        // Lấy cả ảnh chưa đọc trong 2 giờ qua: ảnh gửi liền nhau có thể không làm đổi dòng xem trước ở thanh bên
        v = { msg, truoc, the: [], tu: Date.now() - 2 * 3600000, hen: null, lanHoan: 0 };
        henMo.set(khoa, v);
    }
    if (the && !v.the.some(t => khoaTen(t.ten) === khoaTen(the.ten))) v.the.push(the);
    clearTimeout(v.hen);
    v.hen = setTimeout(() => {
        henMo.delete(khoa);
        xepHang(() => chayTuMoChat(khoa, v, cfg)).catch(e => logger.warn(`[Tự mở chat] Lỗi ở "${khoa}": ${e.message}`));
    }, thoiGianChoDong(GOM_MO_MS, { minMs: 1600, maxMs: 8000 }));
    v.hen.unref?.();
    return true;
}

// Mở đoạn chat `khoa`, lấy ảnh mới + tải file đã hẹn, kiểm "đã xem" bị chặn, rồi quay về chỗ cũ
async function chayTuMoChat(khoa, v, cfg) {
    const ax = loadConfig().anDaXem || {};
    if (!ax.tuMoChat || !coTheTuMo().ok || !trang || trang.isClosed()) return;

    // Chủ nhân đang dùng cửa sổ Zalo của bot → chờ (tối đa 10 lần, mỗi lần 1 phút)
    const cham = Number(await trang.evaluate(() => window.__zbLanChamCuoi || 0).catch(() => 0));
    if (Date.now() - cham < NGUOI_DUNG_MS) {
        if (++v.lanHoan <= 10) {
            logger.info(`[Tự mở chat] Bạn đang dùng cửa sổ Zalo của bot — 1 phút nữa mới mở "${khoa}"`);
            setTimeout(() => { xepHang(() => chayTuMoChat(khoa, v, cfg)).catch(() => {}); }, 60000).unref?.();
        }
        return;
    }
    const now = Date.now();
    while (luotMo.length && now - luotMo[0] > 3600000) luotMo.shift();
    if (luotMo.length >= (Number(ax.maxMoiGio) || 20)) {
        logger.warn(`[Tự mở chat] Đã tự mở ${luotMo.length} lần trong 1 giờ — bỏ qua "${khoa}" (đổi giới hạn trong Cài đặt)`);
        return;
    }

    const truocDo = await tieuDeDangMo();
    const oMyDocs = !!(await trang.$(MY_DOCS_HEADER));
    const hien = await trang.evaluate(() => document.visibilityState === 'visible').catch(() => false);
    const moc = Date.now();
    let daMo = false;
    try {
        daMo = await moChatTheoTen(khoa);
        if (!daMo) return;
        luotMo.push(moc);
        logger.info(`[Tự mở chat] Đã mở "${khoa}" để đọc ${v.the.length ? `${v.the.length} file + ` : ''}ảnh mới (không báo "đã xem")`);
        await choAnhChatSanSang(trang, v.tu);                             // chờ ảnh thật thay ảnh mờ xem trước
        const anh = (await anhMoiTrongChat(v.tu)).filter(t => !t.cuaToi).slice(-ANH_MOI_LAN_MO);   // các tin mới nhất
        for (const t of anh) {
            await xuLyAnh({ ...v.msg, kind: 'chat', msgId: t.id, soAnh: t.soAnh, guiLuc: t.ts, nguoiGui: t.nguoi || v.msg.nguoiGui, content: '[Hình ảnh]', _skipWait: true }, khoa, v.truoc, cfg);
        }
        let soFile = 0;
        for (const the of v.the) {
            if (timFileDaCo(the.ten) || await taiTuDong(the)) soFile++;
        }
        logger.info(`[Tự mở chat] "${khoa}": lấy ảnh của ${anh.length} tin, tải ${soFile}/${v.the.length} file`);
        // Lúc mở có chặn được "đã xem" không. Cửa sổ bot đang ẩn thì Zalo có thể chưa gửi → không tính.
        if (!await choChanTu(moc, thoiGianChoDong(4000, { minMs: 2200, maxMs: 7500 })) && hien) ghiNhanKhongThayChan(khoa);
    } catch (e) {
        logger.warn(`[Tự mở chat] Lỗi khi đọc "${khoa}": ${String(e.message).split('\n')[0]}`);
    } finally {
        // Quay về chỗ cũ: My Documents (mặc định), hoặc đoạn chat Chủ nhân đang mở trước đó
        if (!truocDo || await tieuDeDangMo() !== truocDo) {
            if (oMyDocs || !truocDo) await moChatCuaToi({ im: true });
            else await moChatTheoTen(truocDo).catch(() => false);
        }
    }
}

// Tên các file ảnh đã lưu (có mã tin trong tên: <giờ>_anh_<mã tin>_<n>.<đuôi>) → biết tin nào đã lấy ảnh
function tenFileDaLuu() {
    const ten = new Set();
    const duyet = (dir) => {
        let ds;
        try { ds = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of ds) {
            if (e.isDirectory()) duyet(path.join(dir, e.name));
            else if (e.name.includes('_anh_')) ten.add(e.name);
        }
    };
    duyet(FILES_DIR);
    return [...ten];
}

/**
 * Ảnh gửi vào My Documents lúc chat đó không mở: thanh bên chỉ ghi "Hình ảnh" → mở My Documents, tìm các tin có ảnh gửi
 * từ `tuLuc` (id khung tin = lúc gửi) mà chưa lấy, rồi xử lý như ảnh trong khung chat. My Documents để mở luôn → lần sau
 * tin vào thẳng khung chat.
 */
async function layAnhMyDocuments(msg, khoa, truoc, cfg, { tuLuc = Date.now() - 5 * 60000 } = {}) {
    if (dangLayMyDocs) return dangLayMyDocs;
    dangLayMyDocs = xepHang(async () => {
        if (!await moChatCuaToi()) {
            logger.info(`[My Documents] Chưa lấy được ảnh — dán ảnh vào trang Tài liệu (Ctrl+V) hoặc thả vào ${DROP_DIR}`);
            return 0;
        }
        await choAnhChatSanSang(trang, tuLuc);                           // chờ ảnh thật thay ảnh mờ xem trước
        const ds = await anhMoiTrongChat(tuLuc);
        for (const t of ds) {
            await xuLyAnh({ ...msg, kind: 'chat', msgId: t.id, soAnh: t.soAnh, guiLuc: t.ts, content: '[Hình ảnh]', _skipWait: true }, khoa, truoc, cfg);
        }
        logger.info(`[My Documents] ${ds.length ? `Lấy ảnh của ${ds.length} tin` : 'Không có ảnh mới cần đọc'}`);
        return ds.length;
    }).catch(e => {
        logger.warn(`[My Documents] Lỗi khi lấy ảnh: ${e.message}`);
        return 0;
    }).finally(() => { dangLayMyDocs = null; });
    return dangLayMyDocs;
}

/**
 * Lúc bot kết nối Zalo xong: chưa mở chat nào thì mở My Documents, rồi đọc bù ảnh gửi vào đó trong 24 giờ qua mà bot
 * chưa lấy (bot tắt / chat không mở lúc Chủ nhân gửi). Chủ nhân đang mở chat khác trong cửa sổ bot thì để yên.
 */
export async function docAnhMyDocumentsBoLo() {
    const cfg = cauHinhLich();
    if (!cfg.enabled || !cfg.ocrInlineImages) return 0;
    if (!await moChatCuaToi({ chiKhiChuaMo: true })) return 0;
    const ten = String(await trang.textContent(TIEU_DE_CHAT).catch(() => '') || '').trim() || 'My Documents';
    const msg = { sender: ten, groupName: ten, nguoiGui: 'Tôi', isGroup: false, kenhCuaToi: true };
    return layAnhMyDocuments(msg, ten, [], cfg, { tuLuc: Date.now() - 24 * 3600000 });
}

const DUOI_ANH = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp' };
const MIME_ANH = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp' };
const NGU_CANH_ANH_MS = 30 * 60 * 1000;

function nhoDaLuuAnh(msgId, meta) {
    anhDaLuu.set(msgId, meta);
    if (anhDaLuu.size > 500) anhDaLuu.delete(anhDaLuu.values().next().value);
}

/**
 * Chụp & lưu ảnh trong khung chat NGAY LẬP TỨC (0ms, thử lại tối đa +150ms/+450ms nếu blob chưa kịp nạp)
 * để giữ lại ảnh trước khi người gửi thu hồi. Độc lập với autoSchedule.enabled / ocrInlineImages / isSelf.
 */
export function luuAnhNhanh(msg, { maKho = null, recordId = null, skipRetry = false, scrollIfNeeded = false, waitLoadMs = 0 } = {}) {
    if (!trang || trang.isClosed() || !msg?.msgId || msg.kind !== 'chat' || !(Number(msg.soAnh) > 0) || msg.isTest) {
        return Promise.resolve(null);
    }
    const khoa = String(msg.groupName || msg.sender || '').trim();
    if (!khoa || biCamDoc(khoa)) return Promise.resolve(null);

    const truoc = anhDangLuu.get(msg.msgId);
    if (truoc) {
        return truoc.then(saved => {
            if (!saved?.items?.length) return saved;
            const resolvedMa = maKho || saved.maKho;
            if (resolvedMa && !saved.maKho && saved.fileIds?.length) {
                try {
                    const t = ganAnhChoTin(resolvedMa, saved.fileIds);
                    saved.maKho = resolvedMa;
                    if (t?.anh?.length) saved.anhMeta = t.anh;
                } catch { /* bỏ */ }
            }
            if (recordId && saved.anhMeta?.length) {
                suaAnhTin(recordId, { anh: saved.anhMeta, maKho: resolvedMa, soAnh: saved.anhMeta.length });
            }
            return saved;
        });
    }

    const daCo = anhDaLuu.get(msg.msgId);
    if (daCo) {
        if (maKho && !daCo.maKho && daCo.fileIds?.length) {
            try {
                const t = ganAnhChoTin(maKho, daCo.fileIds);
                daCo.maKho = maKho;
                if (t?.anh?.length) daCo.anhMeta = t.anh;
            } catch { /* bỏ */ }
        }
        if (recordId && daCo.anhMeta?.length) {
            suaAnhTin(recordId, { anh: daCo.anhMeta, maKho: maKho || daCo.maKho, soAnh: daCo.anhMeta.length });
        }
        return Promise.resolve(daCo);
    }

    const job = (async () => {
        const toiDa = Math.max(1, Math.min(4, Number(msg.soAnh) || 4));
        let anh = [];
        const delays = skipRetry ? [0] : [0, 150, 450];
        for (let k = 0; k < delays.length; k++) {
            const delay = delays[k];
            if (delay > 0) await new Promise(r => setTimeout(r, delay));
            if (!trang || trang.isClosed()) break;
            anh = await layAnhTrongTin(msg.msgId, toiDa, { minBytes: 300, scrollIfNeeded, waitLoadMs: k === 0 ? waitLoadMs : 0 }).catch(() => []);
            if (anh.length) break;
            const conKhung = await trang.evaluate((id) => !!document.getElementById(id), msg.msgId).catch(() => false);
            if (!conKhung) break;
        }
        if (!anh.length) return { fileIds: [], items: [], anhMeta: [], maKho, khoa, capturedAt: Date.now(), upgraded: false };

        const thuMuc = path.join(FILES_DIR, homNay());
        fs.mkdirSync(thuMuc, { recursive: true });
        const nguoi = msg.isSelf ? 'Tôi' : (msg.nguoiGui || msg.sender || '');
        const luc = Number(msg.guiLuc) || Date.now();
        const tsTen = Date.now();
        const items = [];
        const fileIds = [];
        for (const [i, a] of anh.entries()) {
            const ext = DUOI_ANH[a.mime] || 'png';
            const buf = Buffer.from(a.b64, 'base64');
            if (!buf.length) continue;
            const duong = path.join(thuMuc, `${tsTen}_anh_${safeName(msg.msgId)}_${i + 1}.${ext}`);
            fs.writeFileSync(duong, buf);
            const ten = `${msg.kenhCuaToi ? `Ảnh gửi vào ${khoa}` : (msg.isSelf ? `Ảnh Tôi gửi (${khoa})` : `Ảnh từ ${nguoi}`)}${anh.length > 1 ? ` (${i + 1})` : ''}.${ext}`;
            const fileId = ghiNhanFile({
                duong, nguon: 'anh_zalo', doanChat: khoa, nguoiGui: nguoi, luc,
                baoKhiXong: !!msg.kenhCuaToi, ten
            });
            if (fileId) fileIds.push(fileId);
            items.push({ fileId, duong, ten, duoi: ext, mime: a.mime, kichThuoc: buf.length, b64: a.b64 });
        }

        let targetMaKho = maKho;
        if (!targetMaKho && fileIds.length) {
            try {
                targetMaKho = timTinAnhChuaGan({ doanChat: khoa, nguoiGui: nguoi, luc, msgId: msg.msgId })
                    || timTinTuongTu({ doanChat: khoa, noiDung: msg.content, luc, msgId: msg.msgId });
            } catch { targetMaKho = null; }
        }
        let tinSau = null;
        if (targetMaKho && fileIds.length) {
            try { tinSau = ganAnhChoTin(targetMaKho, fileIds); } catch { /* kho lỗi */ }
        }
        const anhMeta = tinSau?.anh?.length
            ? tinSau.anh
            : items.filter(x => x.fileId).map(x => ({
                ma: x.fileId, ten: x.ten, duoi: x.duoi, kichThuoc: x.kichThuoc, url: `/api/files/${x.fileId}/anh`, tomTat: ''
            }));

        if (anhMeta.length) {
            if (recordId) suaAnhTin(recordId, { anh: anhMeta, maKho: targetMaKho, soAnh: anhMeta.length });
            else suaAnhTinTheoKho({ maKho: targetMaKho, doanChat: khoa, luc, anh: anhMeta, soAnh: anhMeta.length });
        }

        const kq = { fileIds, items, anhMeta, maKho: targetMaKho, recordId, khoa, capturedAt: Date.now(), upgraded: false };
        nhoDaLuuAnh(msg.msgId, kq);
        return kq;
    })().finally(() => {
        anhDangLuu.delete(msg.msgId);
    });

    anhDangLuu.set(msg.msgId, job);
    return job;
}

/** Nếu tin chưa bị thu hồi sau 2.5s và DOM có ảnh nét hơn (>15% dung lượng), ghi đè lại file cũ giữ nguyên fileId. */
export async function nangCapAnh(msg, saved, { recordId = null, skipWait = false } = {}) {
    if (!saved || saved.upgraded || !msg?.msgId || !trang || trang.isClosed()) return saved;
    saved.upgraded = true;
    const daQua = Date.now() - (saved.capturedAt || Date.now());
    const canCho = skipWait ? 0 : Math.max(0, 2500 - daQua);
    if (canCho > 0) await new Promise(r => setTimeout(r, canCho));
    if (!trang || trang.isClosed()) return saved;

    const toiDa = Math.max(1, Math.min(4, Number(msg.soAnh) || 4));
    const hi = await layAnhTrongTin(msg.msgId, toiDa, { minBytes: 300 }).catch(() => []);
    if (!hi.length) return saved;   // đã bị thu hồi hoặc rời khung chat — giữ nguyên bản đã lưu

    const khoa = saved.khoa || String(msg.groupName || msg.sender || '').trim();
    const nguoi = msg.isSelf ? 'Tôi' : (msg.nguoiGui || msg.sender || '');
    const luc = Number(msg.guiLuc) || Date.now();
    let doi = false;

    for (const [i, a] of hi.entries()) {
        const hiBuf = Buffer.from(a.b64, 'base64');
        if (!hiBuf.length) continue;
        const cu = saved.items[i];
        if (cu) {
            if (hiBuf.length <= cu.kichThuoc * 1.15) continue;
            fs.writeFileSync(cu.duong, hiBuf);
            const fileId = ghiNhanFile({
                duong: cu.duong, nguon: 'anh_zalo', doanChat: khoa, nguoiGui: nguoi, luc,
                baoKhiXong: !!msg.kenhCuaToi, ten: cu.ten
            });
            cu.kichThuoc = hiBuf.length;
            cu.b64 = a.b64;
            cu.mime = a.mime || cu.mime;
            if (fileId && !saved.fileIds.includes(fileId)) saved.fileIds.push(fileId);
            doi = true;
        } else {
            const ext = DUOI_ANH[a.mime] || 'png';
            const thuMuc = path.join(FILES_DIR, homNay());
            fs.mkdirSync(thuMuc, { recursive: true });
            const duong = path.join(thuMuc, `${Date.now()}_anh_${safeName(msg.msgId)}_${i + 1}.${ext}`);
            fs.writeFileSync(duong, hiBuf);
            const ten = `${msg.kenhCuaToi ? `Ảnh gửi vào ${khoa}` : (msg.isSelf ? `Ảnh Tôi gửi (${khoa})` : `Ảnh từ ${nguoi}`)}${hi.length > 1 ? ` (${i + 1})` : ''}.${ext}`;
            const fileId = ghiNhanFile({
                duong, nguon: 'anh_zalo', doanChat: khoa, nguoiGui: nguoi, luc,
                baoKhiXong: !!msg.kenhCuaToi, ten
            });
            if (fileId) saved.fileIds.push(fileId);
            saved.items.push({ fileId, duong, ten, duoi: ext, mime: a.mime, kichThuoc: hiBuf.length, b64: a.b64 });
            doi = true;
        }
    }

    if (doi) {
        let tinSau = null;
        if (saved.maKho && saved.fileIds.length) {
            try { tinSau = ganAnhChoTin(saved.maKho, saved.fileIds); } catch { /* bỏ */ }
        }
        saved.anhMeta = tinSau?.anh?.length
            ? tinSau.anh
            : saved.items.filter(x => x.fileId).map(x => ({
                ma: x.fileId, ten: x.ten, duoi: x.duoi, kichThuoc: x.kichThuoc, url: `/api/files/${x.fileId}/anh`, tomTat: ''
            }));
        const rec = recordId || saved.recordId;
        if (saved.anhMeta.length) {
            if (rec) suaAnhTin(rec, { anh: saved.anhMeta, maKho: saved.maKho, soAnh: saved.anhMeta.length });
            else suaAnhTinTheoKho({ maKho: saved.maKho, doanChat: khoa, luc, anh: saved.anhMeta, soAnh: saved.anhMeta.length });
        }
    }
    return saved;
}

// Tin nhắn quanh ảnh (30 phút) có nhắc ngày giờ / họp / thi / lịch... không
function coDauHieuLich(job) {
    const tu = Date.now() - NGU_CANH_ANH_MS;
    const chu = [...job.truoc, ...job.sau].filter(t => !t.at || t.at >= tu).map(t => t.content).join('\n');
    const k = timMocThoiGian(chu);
    return k.ngayRo || k.ngayMo || k.gio || k.han || k.tuLich;
}

// Ảnh trong tin → đảm bảo đã lưu ảnh vào Kho file trước, sau đó mới xét lọc meme / OCR cục bộ / lên lịch
async function xuLyAnh(msg, khoa, truoc, cfg) {
    if (!msg.msgId || daThayAnh.has(msg.msgId)) return;
    daThayAnh.add(msg.msgId);
    if (daThayAnh.size > 500) daThayAnh.delete(daThayAnh.values().next().value);

    const saved = await luuAnhNhanh(msg, { maKho: msg.maKho || null, recordId: msg.recordId || null, skipRetry: !!msg._skipWait });
    if (saved) await nangCapAnh(msg, saved, { recordId: msg.recordId || null, skipWait: !!msg._skipWait });

    if (!cfg.ocrInlineImages) return;

    // Bỏ qua OCR / Vision đối với ảnh kèm tin trêu chọc / meme / không quan trọng (ảnh vẫn được giữ để Chủ nhân xem)
    const xetKem = phanTichFileDua({ textKem: msg.content, laAnh: true });
    if (xetKem.laRac) {
        logger.info(`[Lịch] Bỏ qua đọc ảnh trêu chọc / meme từ ${msg.nguoiGui || msg.sender} — ${xetKem.lyDo}`);
        return;
    }

    const now = Date.now();
    while (luotAnh.length && now - luotAnh[0] > 3600000) luotAnh.shift();
    if (luotAnh.length >= cfg.maxImagesPerHour) {
        logger.warn(`[Lịch] Đã đọc ${luotAnh.length} lượt ảnh trong 1 giờ — tạm bỏ qua ảnh từ ${msg.nguoiGui || msg.sender}`);
        return;
    }
    luotAnh.push(now);

    const items = saved?.items || [];
    if (!items.length) {
        logger.info(`[Lịch] Không lấy được ảnh trong tin của ${msg.nguoiGui || msg.sender}`);
        return;
    }
    const anh = items.map(x => ({ b64: x.b64, mime: x.mime }));
    const chu = [];
    for (const item of items) {
        try {
            const doc = await docFile(item.duong, { maxMB: cfg.maxFileMB, ocrLang: cfg.ocrLang });
            if (doc.ok && doc.text.trim()) chu.push(doc.text.trim());
        } catch (e) {
            logger.warn(`[Lịch] OCR bổ trợ lỗi: ${e.message}`);
        }
    }
    const vanBan = chu.join('\n\n');
    if (vanBan && laFileNhayCam('anh.png', vanBan)) {
        logger.info(`[Lịch] Bỏ qua ảnh từ ${msg.nguoiGui || msg.sender} vì chữ OCR chứa thông tin nhạy cảm / bí mật`);
        return;
    }

    if (vanBan) {
        const xetOcr = phanTichFileDua({ textKem: msg.content, textOcr: vanBan, laAnh: true });
        if (xetOcr.laRac) {
            logger.info(`[Lịch] Bỏ qua ảnh trêu chọc / meme từ ${msg.nguoiGui || msg.sender} (chữ OCR) — ${xetOcr.lyDo}`);
            return;
        }
    }
    const tenAnh = anh.length > 1 ? `${anh.length} ảnh` : 'ảnh';
    const coMocOcr = !!vanBan && nenGuiGLM(timMocThoiGian(vanBan), true);
    if (cfg.visionFallback && coAiLapLich(cfg)) {
        // Đọc ảnh trực tiếp bằng AI Vision trước, kèm chữ OCR (nếu có) làm bổ trợ; lúc hết chờ mới kiểm tra dấu hiệu lịch để tránh tốn token cho ảnh meme
        viecCho.push({
            khoa, nguoiGui: msg.nguoiGui || msg.sender, nhom: msg.groupName || '', laNhom: !!msg.isGroup,
            file: { ten: `${tenAnh} (đọc ảnh trực tiếp)`, duoi: 'png', dungLuong: '', soByte: 0, dongTruoc: [] },
            laAnh: true, anh, ...(vanBan ? { vanBan } : {}), coMocOcr, truoc, sau: [], hanChay: Date.now() + cfg.contextWaitSeconds * 1000
        });
        logger.info(`[Lịch] Giữ ${tenAnh} từ ${msg.nguoiGui || msg.sender}${vanBan ? ` (+ OCR bổ trợ ${vanBan.length} ký tự)` : ''} — gom tin phía sau ${cfg.contextWaitSeconds}s rồi đọc trực tiếp`);
        return;
    }
    if (!coMocOcr) {
        logger.info(`[Lịch] Ảnh từ ${msg.nguoiGui || msg.sender}: ${vanBan ? `${vanBan.length} ký tự, không thấy ngày giờ` : 'không có chữ'} — bỏ qua`);
        return;
    }
    viecCho.push({
        khoa, nguoiGui: msg.nguoiGui || msg.sender, nhom: msg.groupName || '', laNhom: !!msg.isGroup,
        file: { ten: `${tenAnh} (chữ đọc bằng OCR)`, duoi: 'png', dungLuong: '', soByte: 0, dongTruoc: [] },
        laAnh: true, vanBan, coMocOcr, truoc, sau: [], hanChay: Date.now() + cfg.contextWaitSeconds * 1000
    });
    logger.info(`[Lịch] Ảnh từ ${msg.nguoiGui || msg.sender} có mốc thời gian (OCR ${vanBan.length} ký tự) — gom tin nhắn phía sau ${cfg.contextWaitSeconds}s rồi hỏi AI`);
}

/**
 * Gọi cho MỌI tin nhắn mới (từ pipeline.js). Không chặn: việc nặng chạy nền.
 * @param {object} msg tin từ listener ({ sender, content, isGroup, groupName, nguoiGui, isSelf, file, soAnh, msgId, kind, guiLuc })
 */
export function ghiNhanTin(msg) {
    const cfg = cauHinhLich();
    if (!cfg.enabled || msg.isTest) return;
    const khoa = msg.groupName || msg.sender;
    const noiDung = boGioCuoi(msg.content);
    // Trong nhóm: tên thành viên gửi (listener đọc được) thay cho tên nhóm
    const ban = { sender: msg.nguoiGui || msg.sender, content: noiDung, at: msg.guiLuc || Date.now() };   // giờ gửi thật nếu đọc được

    // Tin đến sau file → gom vào các file đang chờ của cùng đoạn chat
    for (const v of viecCho) {
        if (v.khoa === khoa && v.sau.length < cfg.messagesAfter) v.sau.push(ban);
    }

    const truoc = (tinGanDay.get(khoa) || []).slice(-cfg.messagesBefore);
    const the = msg.file ? theTuDom(msg.file) : timTheFile(noiDung);
    if (the) {
        themViecFile(khoa, msg, the, truoc, cfg);
    } else if (msg.soAnh && msg.kind === 'chat') {
        if (cfg.ocrInlineImages) xuLyAnh(msg, khoa, truoc, cfg).catch(e => logger.error('[Lịch] Lỗi đọc ảnh', e.message));
    } else if (msg.kenhCuaToi && msg.kind === 'conv' && LA_ANH.test(noiDung)) {
        layAnhMyDocuments(msg, khoa, truoc, cfg);
    } else {
        // Ảnh ở đoạn chat khác đang đóng (thanh bên chỉ ghi "Hình ảnh") → tự mở đoạn chat đó để đọc, nếu được phép (andaxem.tuMoChat)
        if (msg.kind === 'conv' && LA_ANH.test(noiDung)) henTuMoChat(msg, khoa, truoc, cfg);
        if (cfg.scheduleFromText) theoDoiHoiThoai(khoa, msg, ban, cfg);
    }

    const ds = tinGanDay.get(khoa) || [];
    ds.push(ban);
    if (ds.length > TIN_GAN_DAY_MAX) ds.splice(0, ds.length - TIN_GAN_DAY_MAX);
    tinGanDay.set(khoa, ds);
}

function themViecFile(khoa, msg, the, truoc, cfg) {
    // Bỏ qua file trêu chọc / meme / không quan trọng
    const racFile = phanTichFileDua({ tenFile: the.ten, textKem: msg.content });
    if (racFile.laRac) {
        logger.info(`[Lịch] Bỏ qua file trêu chọc / meme "${the.ten}" từ ${msg.nguoiGui || msg.sender} — ${racFile.lyDo}`);
        return;
    }

    const now = Date.now();
    const k = khoaTen(the.ten);   // khung chat có dung lượng, thanh bên thì không → so theo tên
    if (now - (daThayFile.get(k) || 0) < TRUNG_FILE_MS) return;
    daThayFile.set(k, now);
    for (const [kk, t] of daThayFile) if (now - t > TRUNG_FILE_MS) daThayFile.delete(kk);

    viecCho.push({
        khoa, nguoiGui: msg.nguoiGui || msg.sender, nhom: msg.groupName || '', laNhom: !!msg.isGroup,
        file: the, truoc, sau: [], hanChay: now + cfg.contextWaitSeconds * 1000
    });
    logger.info(`[Lịch] Thấy file "${the.ten}"${the.dungLuong ? ` (${the.dungLuong})` : ''} từ ${msg.nguoiGui || msg.sender} — gom tin nhắn phía sau ${cfg.contextWaitSeconds}s rồi xử lý`);

    // Tải ngay lúc thẻ còn trong khung chat
    // Tải mọi file (trừ file chạy được) — Zalo chỉ giữ file một thời gian; loại đọc được thì đọc tiếp như cũ
    // Quá giới hạn dung lượng / file chạy được → không tải, cũng không tự mở chat chỉ vì file này
    const lyDo = lyDoKhongTai(the.ten, the.soByte, cfg);
    if (lyDo) {
        logger.info(`[Lịch] Không tải "${the.ten}" (${lyDo}) — chỉ xét tin nhắn kèm`);
    } else if (msg.kind === 'conv' && msg.kenhCuaToi) {
        // File gửi vào My Documents: mở chat của chính mình rồi tải (không báo "đã xem" cho ai)
        xepHang(async () => ((await moChatCuaToi()) ? taiTuDong(the) : false)).catch(() => {});
    } else if (msg.kind === 'conv') {
        if (henTuMoChat(msg, khoa, truoc, cfg, the)) {
            logger.info(`[Lịch] "${the.ten}" ở đoạn chat đang đóng — bot sẽ tự mở "${khoa}" để tải (đã ẩn "đã xem")`);
        } else {
            logger.info(`[Lịch] "${the.ten}" chỉ thấy ở thanh bên (đoạn chat không mở) — bot không tự tải, chỉ xét tin nhắn kèm`);
        }
    } else {
        if (!docDuocKhong(the.ten)) logger.info(`[Lịch] Tải "${the.ten}" về để giữ lâu dài (bot chưa đọc được loại file này — chỉ cất, không đọc)`);
        taiTuDong(the).catch(() => {});
    }
}

function coManhMoi(text) {
    const k = timMocThoiGian(text);
    return k.ngayRo || k.ngayMo || k.gio || k.han;
}

/**
 * Theo dõi đoạn chat có manh mối hẹn. Mọi tin sau đó trong đoạn chat gia hạn chờ, để GLM nhận cả cuộc
 * bàn bạc ("Thứ 7 rảnh không?" → "Rảnh" → "9h ở Highlands nhé" → "Ok") chứ không từng mẩu.
 */
function theoDoiHoiThoai(khoa, msg, ban, cfg) {
    const now = Date.now();
    const manhMoi = coManhMoi(ban.content) || !!msg.isPinned || !!msg.poll || msg.kind === 'pin' || msg.kind === 'poll';
    const chot = CHOT_RE.test(ban.content) || !!msg.poll?.daChot;
    if (manhMoi) manhMoiGanNhat.set(khoa, now);
    const conNong = now - (manhMoiGanNhat.get(khoa) || 0) < 60 * 60000;
    const doiHuy = HUY_DOI_RE.test(ban.content) && viecMoCuaDoanChat(khoa).length > 0;
    let ht = hoiThoaiCho.get(khoa);
    if (!ht) {
        if (!manhMoi && !(chot && conNong) && !doiHuy) return;
        ht = { batDau: now, coMoi: false };
        hoiThoaiCho.set(khoa, ht);
        logger.info(`[Lịch] Đoạn chat "${khoa}" có manh mối hẹn — chờ hội thoại ngớt ${cfg.conversationQuietSeconds}s rồi gửi GLM ghép lịch`);
    }
    if (manhMoi || chot || doiHuy) ht.coMoi = true;
    ht.hanYen = now + cfg.conversationQuietSeconds * 1000;
    ht.hanCuoi = ht.batDau + cfg.conversationMaxWaitSeconds * 1000;
    ht.nguoi = msg.nguoiGui || msg.sender;
    ht.laNhom = !!msg.isGroup;
}

async function xuLyHoiThoai(khoa, ht, cfg) {
    const now = Date.now();
    while (luotGoiTin.length && now - luotGoiTin[0] > 3600000) luotGoiTin.shift();
    if (luotGoiTin.length >= cfg.maxTextCallsPerHour) {
        logger.warn(`[Lịch] Đã hỏi GLM ${luotGoiTin.length} lần cho tin chữ trong 1 giờ — tạm bỏ qua đoạn chat "${khoa}"`);
        return;
    }
    const tu = now - cfg.conversationWindowMinutes * 60000;
    const hoiThoai = (tinGanDay.get(khoa) || []).filter(t => t.at >= tu).slice(-cfg.conversationMaxMessages);
    if (!hoiThoai.length) return;
    luotGoiTin.push(now);
    const theoMa = new Map(viecMoCuaDoanChat(khoa).map((t, i) => [`V${i + 1}`, t]));
    const viecDaGhi = [...theoMa].map(([ma, t]) => ({ ma, tieu_de: t.title, thoi_gian: moTaKhoangDue(t), dia_diem: diaDiemCua(t) }));
    logger.info(`[Lịch] Gửi GLM ${hoiThoai.length} tin của đoạn chat "${khoa}" để ghép lịch${viecDaGhi.length ? ` (kèm ${viecDaGhi.length} việc đã ghi để xét đổi / huỷ)` : ''}`);
    const kq = await trichLich({ now: new Date(), nguoiGui: ht.nguoi, nhom: khoa, laNhom: ht.laNhom, hoiThoai, viecDaGhi, ghiNho: ghiNhoNgan(khoa, 800) });
    const nguon = { nguoi_gui: ht.nguoi, nhom: ht.laNhom ? khoa : '', doan_chat: khoa, file: '', loai: 'hoi_thoai' };
    const capNhat = apDungCapNhat(kq?.cap_nhat || [], theoMa, nguon, cfg);   // trước: việc vừa đổi giờ không bị coi là việc mới
    return { ...apDungKetQua(kq, nguon, cfg, { hoiThoai }), capNhat };
}

/** Việc bot đã ghi từ đoạn chat này, chưa xong, hạn (hoặc ngày kết thúc) từ hôm qua trở đi (tối đa 10) — để GLM xét đổi / huỷ / xong */
function viecMoCuaDoanChat(khoa) {
    const tu = Date.now() - 86400000;
    return listTasks()
        .filter(t => t.status !== 'done' && ['lich', 'zalo'].includes(t.source?.type) && chatCua(t) === khoa
            && (khoangThoiGianViec(t)?.endMs ?? docDue(t.due)?.date.getTime() ?? 0) >= tu)
        .sort((a, b) => String(a.due).localeCompare(String(b.due)))
        .slice(0, 10);
}

/**
 * Áp dụng đổi / huỷ / đã xong GLM trả về cho việc đã ghi. Huỷ = đánh dấu xong + "❌ Huỷ:" (không xoá, còn dấu vết).
 * @returns {{ loai: 'doi'|'huy'|'xong', task: object, moTa?: string }[]}
 */
function apDungCapNhat(ds, theoMa, nguon, cfg) {
    const ketQua = [];
    const d = new Date();
    const luc = `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
    for (const cn of ds) {
        const task = theoMa.get(String(cn?.ma || '').trim().toUpperCase());
        if (!task) continue;
        if ((cn.do_chac ?? 0) < cfg.minConfidence) {
            const nhan = cn.hanh_dong === 'huy' ? 'huỷ' : cn.hanh_dong === 'xong' ? 'đánh dấu xong' : 'đổi';
            logger.info(`[Lịch] Chưa ${nhan} "${task.title}": GLM chưa chắc (${cn.do_chac})`);
            continue;
        }
        const lyDo = String(cn.ly_do || '').trim().slice(0, 200);
        const trich = String(cn.trich_dan || '').trim().slice(0, 200);
        try {
            if (cn.hanh_dong === 'huy') {
                const ten = task.title, khi = moTaKhoangDue(task);   // updateTask sửa thẳng trên object → giữ bản cũ để báo
                const sua = updateTask(task.id, {
                    status: 'done',
                    title: `❌ Huỷ: ${task.title}`.slice(0, 200),
                    note: `${task.note || ''}\n❌ Huỷ lúc ${luc}${lyDo ? `: ${lyDo}` : ''}${trich ? ` “${trich}”` : ''}`.trim().slice(0, 2000)
                });
                ketQua.push({ loai: 'huy', task: sua });
                thongBao('cancelled', `❌ Huỷ lịch: ${ten}`, `${khi}${lyDo ? ` — ${lyDo}` : ''} (${moTaNguon(nguon)})`);
                guiYuyuko('thong_bao', { noi_dung: `Chủ nhân ơi, "${ten}" (${khi}) bị huỷ rồi nha.` });
                logger.info(`[Lịch] ❌ Huỷ "${ten}" (${khi})${lyDo ? ` — ${lyDo}` : ''}`);
            } else if (cn.hanh_dong === 'xong' || cn.hanh_dong === 'ket_thuc') {
                const ten = task.title, khi = moTaKhoangDue(task);
                const cfgAutoXoa = loadConfig().tuDongXoaSuKienKetThuc || {};
                const laKetThuc = cn.hanh_dong === 'ket_thuc' || /(?:kết thúc|ket thuc|bế mạc|be mac|tan họp|tan hop|diễn ra xong|dien ra xong)/i.test(`${lyDo} ${trich}`);
                if (cfgAutoXoa.enabled !== false && cfgAutoXoa.xoaKhiTinNhanBaoKetThuc !== false && laKetThuc) {
                    deleteTask(task.id, { xoaViecCon: true });
                    ketQua.push({ loai: 'xoa', task });
                    thongBao('deleted', `🗑️ Tự động xoá sự kiện đã kết thúc: ${ten}`, `${khi}${lyDo ? ` — ${lyDo}` : ''} (${moTaNguon(nguon)})`);
                    guiYuyuko('thong_bao', { noi_dung: `Chủ nhân ơi, sự kiện "${ten}" (${khi}) đã kết thúc nên Yuyuko đã tự động xoá khỏi lịch rồi nha.` });
                    logger.info(`[Lịch] 🗑️ Tự động xoá sự kiện đã kết thúc: "${ten}" (${khi})${lyDo ? ` — ${lyDo}` : ''}`);
                } else {
                    const sua = updateTask(task.id, {
                        status: 'done',
                        note: `${task.note || ''}\n✅ Hoàn thành lúc ${luc}${lyDo ? `: ${lyDo}` : ''}${trich ? ` “${trich}”` : ''}`.trim().slice(0, 2000)
                    });
                    ketQua.push({ loai: 'xong', task: sua });
                    thongBao('updated', `✅ Đã xong: ${ten}`, `${khi}${lyDo ? ` — ${lyDo}` : ''} (${moTaNguon(nguon)})`);
                    logger.info(`[Lịch] ✅ Đánh dấu xong "${ten}"${lyDo ? ` — ${lyDo}` : ''}`);
                }
            } else if (cn.hanh_dong === 'doi') {
                // GLM bỏ trống giờ khi chỉ đổi ngày / địa điểm → giữ giờ cũ (không biến hẹn có giờ thành "cả ngày")
                const gioCu = task.due.includes('T') ? task.due.slice(11, 16) : '';
                const ngayKetThucCu = task.dueEnd ? task.dueEnd.slice(0, 10) : '';
                const { ev, loi } = chuanHoa({
                    tieu_de: task.title, ngay: cn.ngay || task.due.slice(0, 10), gio: cn.gio || gioCu,
                    ngay_ket_thuc: cn.ngay_ket_thuc ?? ngayKetThucCu,
                    gio_ket_thuc: cn.gio_ket_thuc, dia_diem: cn.dia_diem
                }, new Date());
                if (!ev) { logger.info(`[Lịch] Không đổi "${task.title}": ${loi}`); continue; }
                const choCu = diaDiemCua(task);
                const doiGio = ev.due !== task.due || (ev.dueEnd || null) !== (task.dueEnd || null);
                const doiCho = !!ev.dia_diem && ev.dia_diem !== choCu;
                if (!doiGio && !doiCho) continue;
                let note = task.note || '';
                if (doiCho) note = choCu ? note.replace(/^📍 .*$/m, `📍 ${ev.dia_diem}`) : `📍 ${ev.dia_diem}\n${note}`;
                const moTa = [
                    doiGio ? `${moTaKhoangDue(task)} → ${moTaDue(ev.due, ev.gio_ket_thuc, ev.dueEnd)}` : '',
                    doiCho ? `${choCu || '(chưa có chỗ)'} → ${ev.dia_diem}` : ''
                ].filter(Boolean).join('; ');
                note = `${note}\n🔁 Đổi lịch lúc ${luc}: ${moTa}${lyDo ? ` — ${lyDo}` : ''}`.trim().slice(0, 2000);
                const ten = task.title;
                const sua = updateTask(task.id, { due: ev.due, dueEnd: ev.dueEnd || null, note });
                ketQua.push({ loai: 'doi', task: sua, moTa });
                thongBao('updated', `🔁 Đổi lịch: ${ten}`, `${moTa} (${moTaNguon(nguon)})`);
                guiYuyuko('thong_bao', { noi_dung: `Chủ nhân ơi, "${ten}" đổi lịch rồi: ${moTa}.` });
                logger.info(`[Lịch] 🔁 Đổi "${ten}": ${moTa}${lyDo ? ` — ${lyDo}` : ''}`);
            }
        } catch (e) {
            logger.warn(`[Lịch] Không sửa được "${task.title}": ${e.message}`);
        }
    }
    return ketQua;
}

/**
 * Xử lý một file (có hoặc chưa có nội dung) cùng ngữ cảnh tin nhắn.
 * opts.chiXem = true: chỉ trả kết quả GLM, không tạo công việc / không báo giao diện, Yuyuko.
 */
export async function xuLyFile(job, cfg, opts = {}) {
    const ten = job.file.ten;
    if (laFileNhayCam(ten)) {
        logger.info(`[Lịch] Bỏ qua file nhạy cảm "${ten}" — không đọc, không gửi AI`);
        return { boQua: true, lyDo: 'file nhạy cảm / bí mật — không gửi AI' };
    }
    const duong = job.laAnh ? null : (job.duong || timFileDaCo(ten));
    let doc = job.vanBan ? { ok: true, text: job.vanBan } : null;   // ảnh: chữ đã OCR sẵn
    if (!doc && duong) {
        try {
            doc = await docFile(duong, { maxMB: cfg.maxFileMB, ocrLang: cfg.ocrLang });
        } catch (e) {
            doc = { ok: false, ghiChu: e.message };
        }
        logger.info(`[Lịch] Đọc "${ten}": ${doc.ok ? `${doc.text.length} ký tự${doc.ghiChu ? ` (${doc.ghiChu})` : ''}` : `không được — ${doc.ghiChu}`}`);
    }
    if (doc?.ok && laFileNhayCam(ten, doc.text)) {
        logger.info(`[Lịch] Bỏ qua file "${ten}" (chứa thông tin nhạy cảm / bí mật) — không gửi AI`);
        return { boQua: true, lyDo: 'file chứa thông tin nhạy cảm / bí mật — không gửi AI' };
    }
    const coChu = !!(doc?.ok && doc.text.trim());
    const trich = coChu ? doc.text.slice(0, 1500) : '';
    const ctx = { now: new Date(), nguoiGui: job.nguoiGui, nhom: job.nhom, laNhom: job.laNhom, truoc: job.truoc, sau: job.sau, file: job.file, ghiNho: ghiNhoNgan(job.khoa, 800) };
    const laFileAnh = !!duong && /\.(png|jpe?g|webp|bmp)$/i.test(duong);
    const laTaiLieu = !!duong && /\.(pdf|docx|xlsx|xls|pptx)$/i.test(duong);
    const nguon = { nguoi_gui: job.nguoiGui, nhom: job.nhom || '', doan_chat: job.khoa || '', file: ten, loai: job.laAnh || laFileAnh ? 'anh' : 'file' };

    // Đọc ảnh trực tiếp trước (kèm chữ OCR bổ trợ nếu có)
    let anh = job.anh || null;
    if (!anh && laFileAnh && cfg.visionFallback && fs.statSync(duong).size <= cfg.maxFileMB * 1048576) {
        anh = [{ b64: fs.readFileSync(duong).toString('base64'), mime: MIME_ANH[path.extname(duong).slice(1).toLowerCase()] }];
    }
    if (anh?.length) {
        if (job.laAnh && !job.coMocOcr && !coDauHieuLich(job)) {
            logger.info(`[Lịch] "${ten}" từ ${job.nguoiGui}: tin nhắn quanh ảnh không nhắc lịch — không gửi ảnh cho AI`);
            return { lyDo: 'ảnh không kèm dấu hiệu lịch' };
        }
        const ocrBoTro = job.vanBan || trich || null;
        logger.info(`[Lịch] Gửi ${anh.length} ảnh "${ten}" cho AI đọc trực tiếp${ocrBoTro ? ` (+ OCR bổ trợ ${ocrBoTro.length} ký tự)` : ''}`);
        const kq = await trichLich({ ...ctx, anh, fileText: ocrBoTro });
        if (opts.chiXem) return { kq, docCaFile: true, quaAnh: true };
        return { kq, docCaFile: true, quaAnh: true, ...apDungKetQua(kq, nguon, cfg) };
    }

    let docCaFile = coChu && nenGuiGLM(timMocThoiGian(doc.text), true);
    if (!docCaFile) {
        if (!coChu && job.truoc.length + job.sau.length === 0) {
            if (!duong) giuChoFile(job);
            logger.info(`[Lịch] "${ten}": chưa có nội dung file, cũng không có tin nhắn kèm — ${duong ? 'bỏ qua' : 'chờ file'}`);
            return { lyDo: 'không có gì để xét' };
        }
        const dg = await danhGiaFile({ ...ctx, trich });
        logger.info(`[Lịch] AI xét "${ten}": ${dg.doc_file ? 'NÊN đọc file' : 'không cần đọc file'}${dg.co_lich_trong_tin ? ', tin nhắn có lịch' : ''} — ${dg.ly_do}`);
        if (dg.doc_file && !coChu && !duong && !opts.chiXem) {
            if (dangCachLy(ten)) {
                logger.info(`[Lịch] "${ten}" đang nằm trong khu cách ly — bot không đọc; cần thì xác nhận ở trang Kho file rồi đọc lại`);
            } else {
                giuChoFile(job);
                baoCanFile(job, dg.ly_do);
            }
        }
        docCaFile = dg.doc_file && coChu;
        if (!docCaFile && !dg.co_lich_trong_tin) return { lyDo: dg.ly_do, danhGia: dg };
    }

    // Tài liệu Office/PDF nên đọc toàn bộ: kết xuất thành loạt ảnh ghép từng trang/bảng/slide gửi AI Vision kèm chữ trích bổ trợ
    let anhTaiLieu = [];
    let renderedDoc = null;
    if (docCaFile && laTaiLieu && cfg.visionFallback !== false && coAiLapLich(cfg)) {
        try {
            renderedDoc = await taoAnhTaiLieu(duong, { maxAnh: 4, maxMB: cfg.maxFileMB });
            if (renderedDoc?.anh?.length) anhTaiLieu = renderedDoc.anh;
        } catch (e) {
            logger.warn(`[Lịch] Kết xuất ảnh "${ten}" lỗi (dùng chữ trích): ${e.message}`);
        }
    }
    try {
        let kq;
        try {
            kq = await trichLich({
                ...ctx,
                ...(anhTaiLieu.length ? { anh: anhTaiLieu } : {}),
                fileText: docCaFile ? doc.text.slice(0, cfg.maxFileChars) : null,
                trich
            });
        } catch (err) {
            if (anhTaiLieu.length && (err?.unsupported || err?.name === 'LocalAiUnsupportedError') && docCaFile && doc?.text) {
                anhTaiLieu = [];
                kq = await trichLich({ ...ctx, fileText: doc.text.slice(0, cfg.maxFileChars), trich });
            } else {
                throw err;
            }
        }
        if (opts.chiXem) return { kq, docCaFile, ...(anhTaiLieu.length ? { quaAnh: true } : {}) };
        return { kq, docCaFile, ...(anhTaiLieu.length ? { quaAnh: true } : {}), ...apDungKetQua(kq, nguon, cfg) };
    } finally {
        renderedDoc?.don?.();
    }
}

function baoCanFile(job, lyDo) {
    thongBao('need-file', `📎 File "${job.file.ten}" ${moTaNguon({ nguoi_gui: job.nguoiGui, nhom: job.nhom })} có vẻ chứa lịch`,
        `${lyDo} — bấm tải trong trình duyệt của bot, hoặc lưu file (giữ nguyên tên) vào ${DROP_DIR} trong 24 giờ là bot tự đọc.`);
    guiYuyuko('thong_bao', { noi_dung: `Có file "${job.file.ten}" trên Zalo hình như chứa lịch, Chủ nhân tải giúp Yuyuko nhé!` });
}

/** Việc kéo dài nhiều ngày không ghi giờ (vd "trong giờ học 12-19/12", "trong tuần", "hạn nộp") → không cảnh báo đụng giờ với sự kiện có giờ cố định. */
function laKhoangLinhHoat(task, k) {
    if (!k || k.coGio || !k.nhieuNgay) return false;
    if ((k.endMs - k.startMs) >= 4 * 86400000) return true;
    return /\b(?:trong\s+gio\s+hoc|theo\s+tkb|trong\s+tuan|tuan\s+kiem\s+tra|han\s+nop)\b/
        .test(chuanHoaVanBan(`${task?.title || ''} ${task?.note || ''}`));
}

/**
 * Xử lý 2 pha:
 *   Pha 1 — Chuyển mọi ứng viên từ GLM qua `xuLyManhMoi` (công cụ tra cứu cơ cấu / TKB / kho tin + lưu manh mối);
 *   Pha 2 — Chỉ khi đủ cơ sở & đúng đối tượng mới tạo công việc chính thức (hoặc cập nhật việc trùng), đồng thời kiểm tra đụng lịch hợp lý.
 */
function apDungKetQua(kq, nguon, cfg, opts = {}) {
    const tatCa = kq?.su_kien || [];
    const jokeFilter = cfg?.jokeFilter || loadConfig().autoSchedule?.jokeFilter || 'balanced';
    const minConf = cfg?.minConfidence ?? 0.6;
    const chon = tatCa.filter(ev => ev?.danh_cho_chu_nhan && (ev.do_chac ?? 0) >= 0.25);
    const daCo = listTasks().map(t => ({
        id: t.id, title: t.title, due: t.due, dueEnd: t.dueEnd || null, note: t.note || '',
        status: t.status, daSuaTay: !!t.daSuaTay, source: t.source, chat: chatCua(t)
    }));
    const doanChat = nguon.doan_chat || '';
    const hoSoList = (() => { try { return listHoSo({ loai: 'nguoi' }); } catch { return []; } })();
    const ghiNhoLuuY = doanChat ? (layGhiNho(doanChat)?.luuY || '') : '';
    const hoiThoai = Array.isArray(opts.hoiThoai) ? opts.hoiThoai : [];
    const them = [];
    const loi = [];
    const xungDot = [];
    const nghiDua = [];
    const biBoDua = [];
    const choXacNhan = [];
    const choCoSo = [];
    const nowD = new Date();
    const luc = `${pad(nowD.getHours())}:${pad(nowD.getMinutes())} ${pad(nowD.getDate())}/${pad(nowD.getMonth() + 1)}`;

    for (const raw of chon) {
        const loaiSk = raw?.loai_su_kien || 'viec_that';
        let th = null;
        if (jokeFilter !== 'off') {
            const textXet = [raw?.trich_dan, raw?.tieu_de, raw?.ghi_chu].filter(Boolean).join(' ');
            const needle = String(raw?.trich_dan || '').trim().toLowerCase().slice(0, 28);
            const idxHit = needle ? hoiThoai.findIndex(m => String(m?.content || '').toLowerCase().includes(needle)) : -1;
            const sauXet = idxHit >= 0 ? hoiThoai.slice(idxHit + 1, idxHit + 4) : [];
            th = phanTichTinHieuDua(textXet, {
                sau: sauXet,
                nguoiGui: nguon.nguoi_gui || '',
                doanChat,
                hoSoList,
                ghiNhoLuuY
            });
            const laDuaChac = loaiSk === 'noi_dua'
                || loaiSk === 'gia_dinh'
                || th.coNgayVoLy
                || (!th.coPivotingThat && th.mucDo === 'chac_chan' && loaiSk !== 'viec_that_noi_vui');
            if (laDuaChac) {
                const lyDo = raw?.ly_do_nghiem_tuc || th.tomTat || `loại ${loaiSk}`;
                logger.info(`[Lịch] 🤡 Bỏ qua sự kiện đùa/giả định "${raw?.tieu_de}": ${lyDo}`);
                loi.push(`${raw?.tieu_de || '?'}: nói đùa / giả định (${lyDo})`);
                biBoDua.push({ tieuDe: raw?.tieu_de || '?', lyDo });
                continue;
            }
        }

        const { ev, loi: e } = chuanHoa(raw, new Date());
        if (!ev) { loi.push(`${raw?.tieu_de || '?'}: ${e}`); continue; }

        const mmRes = xuLyManhMoi({ ev, raw, nguon, cfg, th, jokeFilter, minConf });
        if (mmRes.action === 'loai_bo') {
            loi.push(`${ev.tieu_de}: ${mmRes.lyDo}`);
            continue;
        }
        if (mmRes.action === 'already_joke') {
            loi.push(`${ev.tieu_de}: đã xác nhận là nói đùa ở Trắc nghiệm`);
            biBoDua.push({ tieuDe: ev.tieu_de, lyDo: 'đã xác nhận nói đùa' });
            continue;
        }
        if (mmRes.action === 'nghi_dua') {
            logger.info(`[Lịch] 🎭 Đưa vào Trắc nghiệm xác nhận thật/đùa "${ev.tieu_de}" (${mmRes.lyDo})`);
            nghiDua.push({ id: mmRes.quizId, tieuDe: ev.tieu_de, lyDo: mmRes.lyDo });
            loi.push(`${ev.tieu_de}: đang chờ xác nhận thật/đùa ở Trắc nghiệm`);
            continue;
        }
        if (mmRes.action === 'cho_xac_nhan') {
            choXacNhan.push({ id: mmRes.manhMoi?.id, quizId: mmRes.quizId, tieuDe: ev.tieu_de, lyDo: mmRes.lyDo });
            loi.push(`${ev.tieu_de}: đang giữ manh mối chờ xác nhận (${mmRes.lyDo})`);
            continue;
        }
        if (mmRes.action === 'cho_co_so') {
            choCoSo.push(mmRes.manhMoi);
            loi.push(`${ev.tieu_de}: đã lưu manh mối chờ thêm cơ sở`);
            continue;
        }

        const k = khoaTrung(ev.tieu_de, ev.due);
        const evObj = { title: ev.tieu_de, due: ev.due, dueEnd: ev.dueEnd || null, source: { content: ev.trich_dan } };
        const trung = daCo.find(t => !String(t.title || '').startsWith('❌')
            && (giongViec(t, evObj) || cungHanDongTienHoacNop(t, evObj)));

        if (trung) {
            const coTheCapNhat = trung.id && !trung.daSuaTay && trung.status !== 'done'
                && ['lich', 'zalo'].includes(trung.source?.type);
            if (coTheCapNhat) {
                const sameDay = trung.due && ev.due.slice(0, 10) === trung.due.slice(0, 10);
                let nextDue = trung.due;
                if (!trung.due) nextDue = ev.due;
                else if (sameDay && !trung.due.includes('T') && ev.due.includes('T')) nextDue = ev.due;
                else if (!sameDay && ev.due.slice(0, 10) > trung.due.slice(0, 10)) nextDue = ev.due;
                else if (!sameDay && ev.due.slice(0, 10) === trung.due.slice(0, 10) && !trung.due.includes('T') && ev.due.includes('T')) nextDue = ev.due;

                const nextDueEnd = (!trung.dueEnd && ev.dueEnd && (!nextDue || ev.dueEnd.slice(0, 10) >= nextDue.slice(0, 10)))
                    ? ev.dueEnd
                    : trung.dueEnd;
                const extraDiaDiem = ev.dia_diem && !String(trung.note || '').toLowerCase().includes(ev.dia_diem.toLowerCase()) ? `📍 ${ev.dia_diem}` : '';
                const extraGhiChu = ev.ghi_chu && !String(trung.note || '').toLowerCase().includes(ev.ghi_chu.toLowerCase()) ? ev.ghi_chu : '';

                if (nextDue !== trung.due || nextDueEnd !== trung.dueEnd || extraDiaDiem || extraGhiChu) {
                    const boSungText = [extraDiaDiem, extraGhiChu].filter(Boolean).join(' · ');
                    const dongThem = `🔁 Bổ sung lúc ${luc}: "${ev.tieu_de}" (${moTaDue(ev.due, ev.gio_ket_thuc, ev.dueEnd)})${boSungText ? ` — ${boSungText}` : ''} từ ${moTaNguon(nguon)}`;
                    const nextNote = `${trung.note || ''}\n${dongThem}`.trim().slice(0, 2000);
                    try {
                        updateTask(trung.id, { due: nextDue, dueEnd: nextDueEnd, note: nextNote });
                        trung.due = nextDue;
                        trung.dueEnd = nextDueEnd;
                        trung.note = nextNote;
                    } catch { /* bỏ qua nếu xung đột cập nhật */ }
                }
            }
            if (mmRes.manhMoi?.id) danhDauDaTaoViec(mmRes.manhMoi.id, trung.id || '', `Gộp vào việc "${trung.title}"`);
            loi.push(`${ev.tieu_de}: đã có trong công việc ("${trung.title}")`);
            continue;
        }

        const baseNote = [
            ev.dueEnd && ev.ngay_ket_thuc ? `Từ ${ev.due.replace('T', ' ')} đến ${ev.dueEnd.replace('T', ' ')}` : '',
            !ev.ngay_ket_thuc && ev.gio_ket_thuc ? `Đến ${ev.gio_ket_thuc}` : '',
            ev.dia_diem ? `📍 ${ev.dia_diem}` : '',
            ev.ghi_chu,
            ev.trich_dan ? `“${ev.trich_dan}”` : '',
            `Nguồn: ${moTaNguon(nguon)}`
        ].filter(Boolean).join('\n');

        const kMoi = khoangThoiGianViec({ title: ev.tieu_de, due: ev.due, dueEnd: ev.dueEnd || null, note: baseNote });
        const dungVoi = [];
        if (kMoi) {
            for (const t of daCo) {
                if (t.status === 'done' || String(t.title || '').startsWith('❌')) continue;
                if (t.source?.type === 'holiday' && t.source?.laNgayNghi === false) continue;
                const kCu = khoangThoiGianViec(t);
                if (!kCu) continue;
                if (!((kMoi.coGio && kCu.coGio) || kMoi.nhieuNgay || kCu.nhieuNgay)) continue;
                if (kMoi.coGio && laKhoangLinhHoat(t, kCu)) continue;
                if (kCu.coGio && laKhoangLinhHoat({ title: ev.tieu_de, note: baseNote }, kMoi)) continue;
                const trungNhau = (kMoi.coKhoang || kCu.coKhoang || kMoi.nhieuNgay || kCu.nhieuNgay)
                    ? (kMoi.startMs < kCu.endMs && kCu.startMs < kMoi.endMs)
                    : (kMoi.startMs === kCu.startMs && !coNhanConKhacNhau(ev.tieu_de, t.title));
                if (trungNhau) dungVoi.push({ title: t.title, when: moTaKhoangDue(t) });
            }
        }
        const canhBao = dungVoi.length
            ? `⚠️ Đụng lịch với "${dungVoi[0].title}" (${dungVoi[0].when})${dungVoi.length > 1 ? ` và ${dungVoi.length - 1} việc khác` : ''}`
            : '';
        const note = [canhBao, baseNote].filter(Boolean).join('\n').slice(0, 2000);

        try {
            const task = createTask({
                title: ev.tieu_de, note, due: ev.due, dueEnd: ev.dueEnd || null, priority: 'medium'
            }, {
                type: 'lich',
                sender: String(nguon.nguoi_gui || '').slice(0, 200),
                group: String(nguon.nhom || '').slice(0, 200),
                chat: String(doanChat).slice(0, 200),
                file: String(nguon.file || '').slice(0, 200),
                kind: nguon.loai,
                content: ev.trich_dan,
                dedupeKey: crypto.createHash('md5').update(`lich:::${k}`).digest('hex')
            });
            if (task) {
                if (mmRes.manhMoi?.id) danhDauDaTaoViec(mmRes.manhMoi.id, task.id, mmRes.lyDo);
                them.push({ task, ev });
                daCo.push({
                    id: task.id, title: task.title, due: task.due, dueEnd: task.dueEnd || null, note: task.note,
                    status: task.status, daSuaTay: !!task.daSuaTay, source: task.source, chat: doanChat
                });
                if (dungVoi.length) {
                    xungDot.push({ taskId: task.id, tieuDe: task.title, due: task.due, dueEnd: task.dueEnd || null, voi: dungVoi });
                }
            }
        } catch (err) {
            loi.push(`${ev.tieu_de}: ${err.message}`);
        }
    }
    if (loi.length) logger.info(`[Lịch] Không thêm: ${loi.join('; ')}`);
    if (nghiDua.length) {
        thongBao('quiz-joke', `🎭 ${nghiDua.length} sự kiện chưa rõ thật hay đùa`,
            `“${nghiDua[0].tieuDe}” — bấm vào Trắc nghiệm để xác nhận 1 chạm.`);
    }
    if (choXacNhan.length) {
        thongBao('quiz-clue', `🔎 ${choXacNhan.length} manh mối cần bạn xác nhận`,
            `“${choXacNhan[0].tieuDe}” (${choXacNhan[0].lyDo}) — bấm ở Trắc nghiệm để chốt.`);
    }
    if (!them.length) {
        const bo = tatCa.length - chon.length;
        logger.info(`[Lịch] Không có việc mới từ ${moTaNguon(nguon)}${bo ? ` (bỏ ${bo} việc không chắc / không dành cho Chủ nhân / chưa chốt)` : ''}`);
        return { them: [], loi, xungDot, nghiDua, biBoDua, choXacNhan, choCoSo };
    }

    const dong = them.map(({ task, ev }) => `${moTaKhoangDue(task)} — ${task.title}${ev.dia_diem ? ` (${ev.dia_diem})` : ''}`);
    thongBao('scheduled', `🗓️ Đã lên lịch ${them.length} việc ${moTaNguon(nguon)}`, dong.slice(0, 5).join(' · ') + (dong.length > 5 ? ' …' : ''));
    if (xungDot.length) {
        const first = xungDot[0];
        thongBao('conflict', `⚠️ Đụng lịch: ${first.tieuDe}`, `Trùng khung giờ với "${first.voi[0].title}" (${first.voi[0].when})`);
    }
    guiYuyuko('thong_bao', { noi_dung: `Yuyuko vừa ghi ${them.length} việc từ Zalo vào lịch: ${them.slice(0, 3).map(x => x.task.title).join('; ')}${them.length > 3 ? '...' : ''}` });
    for (const { task, ev } of them) {
        const [ngay, gioPhut] = task.due.split('T');
        const [gio, phut] = gioPhut ? gioPhut.split(':').map(Number) : [7, 0];
        guiYuyuko('lich_moi', { tieu_de: task.title, ghi_chu: [ev.dia_diem, ev.ghi_chu].filter(Boolean).join(' — '), ngay, gio, phut });
    }
    logger.info(`[Lịch] 🗓️ Đã lên lịch ${them.length} việc: ${dong.join(' | ')}`);
    return { them: them.map(x => x.task), loi, xungDot, nghiDua, biBoDua, choXacNhan, choCoSo };
}

function chayViecDenHan(cfg) {
    if (nenTamHoanNen('lich', cfg)) return;
    const now = Date.now();
    for (const [khoa, ht] of hoiThoaiCho) {
        if (now < ht.hanYen && now < ht.hanCuoi) continue;
        hoiThoaiCho.delete(khoa);
        if (ht.coMoi) xuLyHoiThoai(khoa, ht, cfg).catch(e => logger.error(`[Lịch] Lỗi ghép lịch đoạn chat "${khoa}"`, e.message));
    }
    for (let i = viecCho.length - 1; i >= 0; i--) {
        if (viecCho[i].hanChay > now) continue;
        const job = viecCho.splice(i, 1)[0];
        xuLyFile(job, cfg).catch(e => logger.error(`[Lịch] Lỗi xử lý file "${job.file.ten}"`, e.message));
    }
    for (let i = choFile.length - 1; i >= 0; i--) {
        if (now - choFile[i].luc > CHO_FILE_MS) choFile.splice(i, 1);
    }
}

// Chủ nhân thả file vào data/hop_file → ghép với thẻ file đang chờ (cùng tên) hoặc đọc riêng
function quetHopFile(cfg) {
    if (nenTamHoanNen('lich', cfg)) return;
    let ten;
    try { ten = fs.readdirSync(DROP_DIR); } catch (e) { return; }
    for (const name of ten) {
        const full = path.join(DROP_DIR, name);
        if (dangXuLyTay.has(full)) continue;
        let st;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (!st.isFile() || Date.now() - st.mtimeMs < 3000) continue;     // đang chép dở

        // File đang trong lúc gom tin nhắn phía sau → gắn file vào đó, đọc cùng lúc khi hết giờ chờ
        const dangGom = viecCho.find(j => !j.duong && !j.laAnh && khoaTen(j.file.ten) === khoaTen(name));
        const i = dangGom ? -1 : choFile.findIndex(j => khoaTen(j.file.ten) === khoaTen(name));
        const job = i >= 0 ? choFile.splice(i, 1)[0] : {
            khoa: 'tay', nguoiGui: 'Chủ nhân (thả file tay)', nhom: '', laNhom: false,
            file: { ten: name, dungLuong: '' }, truoc: [], sau: []
        };
        // Chuyển sang kho đã đọc TRƯỚC khi xử lý, để file lỗi không bị đọc lại mãi
        const dich = path.join(FILES_DIR, 'da_doc', homNay());
        const moi = path.join(dich, `${Date.now()}_${safeName(name)}`);
        try {
            fs.mkdirSync(dich, { recursive: true });
            fs.renameSync(full, moi);
        } catch (e) {
            logger.warn(`[Lịch] Chưa chuyển được "${name}" (file đang mở?): ${e.message}`);
            if (i >= 0) choFile.push(job);
            continue;
        }
        const tuJob = dangGom || (i >= 0 ? job : null);   // file thả tay khớp thẻ file đang chờ → biết đoạn chat gốc
        ghiNhanFile({ duong: moi, nguon: 'tha_tay', doanChat: tuJob ? tuJob.khoa : '', nguoiGui: tuJob ? tuJob.nguoiGui : '', ten: name });
        if (dangGom) {
            dangGom.duong = moi;
            logger.info(`[Lịch] Nhận file thả tay "${name}" — đọc cùng tin nhắn kèm khi hết giờ chờ`);
            continue;
        }
        job.duong = moi;
        dangXuLyTay.add(full);
        logger.info(`[Lịch] Đọc file thả tay "${name}"${i >= 0 ? ` (ghép với file từ ${job.nguoiGui})` : ''}`);
        xuLyFile(job, cfg)
            .catch(e => logger.error(`[Lịch] Lỗi xử lý file "${name}"`, e.message))
            .finally(() => dangXuLyTay.delete(full));
    }
}

/** Vòng việc chờ + hộp file thả tay. Chạy cả khi --ui-only (thả file vẫn được đọc). */
export function khoiDongLichTuDong() {
    if (daKhoiDong) return;
    daKhoiDong = true;
    fs.mkdirSync(DROP_DIR, { recursive: true });
    fs.mkdirSync(FILES_DIR, { recursive: true });
    try { khoiDongCachLy(); } catch (e) { logger.warn(`[Cách ly] Chưa quét tiếp được file cũ: ${e.message}`); }
    setInterval(() => { try { chayViecDenHan(cauHinhLich()); } catch (e) { logger.error('[Lịch] Lỗi vòng việc chờ', e.message); } }, JOB_TICK_MS);
    setInterval(() => { try { quetHopFile(cauHinhLich()); } catch (e) { logger.error('[Lịch] Lỗi quét hop_file', e.message); } }, DROP_TICK_MS);
    dangKyXaHangDoi('lich', () => { chayViecDenHan(cauHinhLich()); quetHopFile(cauHinhLich()); });
    const cfg = cauHinhLich();
    logger.info(`🗓️ Lịch tự động: ${cfg.enabled ? `BẬT (${cfg.model})` : 'TẮT'} — thả file vào ${DROP_DIR} để bot đọc tay`);
}

// Cho test — không dùng trong bot
// ---------- Cho đọc bù khoảng vắng (src/docbu.js) ----------
export { xepHang, moChatTheoTen, tieuDeDangMo, botThaoTac };
export const trangZalo = () => (trang && !trang.isClosed() ? trang : null);

/** Còn được tự mở chat trong giờ này không (chung giới hạn anDaXem.maxMoiGio với tự mở chat có ảnh / file) */
export function conLuotTuMo(now = Date.now()) {
    while (luotMo.length && now - luotMo[0] > 3600000) luotMo.shift();
    return luotMo.length < (Number(loadConfig().anDaXem?.maxMoiGio) || 20);
}
/** Số lần còn được tự mở chat trong giờ này */
export function soLuotTuMoConLai(now = Date.now()) {
    conLuotTuMo(now);
    return Math.max(0, (Number(loadConfig().anDaXem?.maxMoiGio) || 20) - luotMo.length);
}
export function ghiLuotTuMo(luc = Date.now()) {
    luotMo.push(luc);
}

/** Lúc Chủ nhân thao tác gần nhất trong cửa sổ Zalo của bot (ms, 0 = chưa) */
export async function lanChamCuoi() {
    if (!trang || trang.isClosed()) return 0;
    return Number(await trang.evaluate(() => window.__zbLanChamCuoi || 0).catch(() => 0));
}

/**
 * Đọc ảnh của các tin trong khung chat đang mở gửi trong [tuLuc, denLuc] (mới nhất trước, tối đa `toiDa` tin).
 * Luôn chụp & lưu ảnh vào Kho file + gắn vào `tin` (kể cả khi tắt OCR/lên lịch), cuộn từng tin vào vùng nhìn nếu bị ẩn.
 */
export async function docAnhChatDangMo(khoa, { tuLuc, denLuc = Infinity, toiDa = 4, laNhom = false, tinAnh = [], gomCuaToi = false, skipWait = true } = {}) {
    const cfg = cauHinhLich();
    if (!trang || trang.isClosed()) return 0;
    const domDs = await anhMoiTrongChat(tuLuc);
    const byId = new Map();
    for (const t of domDs) byId.set(t.id, t);
    for (const t of Array.isArray(tinAnh) ? tinAnh : []) {
        if (!t?.msgId) continue;
        const cur = byId.get(t.msgId);
        if (cur) {
            if (!cur.maTin && t.maTin) cur.maTin = t.maTin;
            if (!cur.nguoi && t.nguoiGui) cur.nguoi = t.nguoiGui;
            continue;
        }
        byId.set(t.msgId, {
            id: t.msgId,
            maTin: t.maTin || null,
            ts: Number(t.guiLuc) || 0,
            soAnh: Number(t.soAnh) || 1,
            nguoi: t.nguoiGui || '',
            cuaToi: !!t.isSelf
        });
    }
    const daLuu = tenFileDaLuu();
    const han = Number.isFinite(Number(toiDa)) && Number(toiDa) > 0 ? Number(toiDa) : Infinity;
    const ung = [...byId.values()]
        .filter(t => (gomCuaToi || !t.cuaToi) && t.ts >= tuLuc && t.ts <= denLuc)
        .filter(t => !daLuu.some(f => f.includes(`_anh_${safeName(t.id)}_`)));
    const ds = Number.isFinite(han) ? ung.slice(-han) : ung;

    let soDaLuu = 0;
    const baseMsg = { sender: khoa, groupName: khoa, isGroup: laNhom };
    for (const t of ds) {
        const msg = {
            ...baseMsg, kind: 'chat', msgId: t.id, soAnh: t.soAnh || 1, guiLuc: t.ts,
            isSelf: !!t.cuaToi, nguoiGui: t.cuaToi ? 'Tôi' : (t.nguoi || (laNhom ? '' : khoa)),
            content: '[Hình ảnh]', _skipWait: skipWait
        };
        const saved = await luuAnhNhanh(msg, { maKho: t.maTin || null, skipRetry: true, scrollIfNeeded: true, waitLoadMs: thoiGianChoDong(1200, { minMs: 500, maxMs: 3200 }) }).catch(() => null);
        if (saved?.fileIds?.length) soDaLuu++;
        if (cfg.enabled && cfg.ocrInlineImages && !t.cuaToi) {
            await xuLyAnh(msg, khoa, [], cfg).catch(e => logger.warn(`[Lịch] Lỗi OCR ảnh đọc bù ở "${khoa}": ${e.message}`));
        }
    }
    return soDaLuu;
}

/** Tải file (thẻ file đang hiện trong khung chat đang mở) + ghi nguồn để lịch tự động xét như file vừa gửi */
export async function taiFileChatDangMo(khoa, theFile, { nguoiGui = '', laNhom = false } = {}) {
    const cfg = cauHinhLich();
    const the = theTuDom(theFile);
    if (!the || lyDoKhongTai(the.ten, the.soByte, cfg)) return false;
    if (timFileDaCo(the.ten)) return true;
    const k = khoaTen(the.ten);
    if (cfg.enabled && !viecCho.some(j => !j.laAnh && khoaTen(j.file.ten) === k)) {
        daThayFile.set(k, Date.now());
        viecCho.push({ khoa, nguoiGui, nhom: laNhom ? khoa : '', laNhom, file: the, truoc: [], sau: [], hanChay: Date.now() + cfg.contextWaitSeconds * 1000 });
    }
    return taiTuDong(the);
}

export const _noiBo = {
    taiTuDong, layAnhTrongTin, luuAnhNhanh, nangCapAnh, apDungKetQua, chayViecDenHan: () => chayViecDenHan(cauHinhLich()),
    moChatTheoTen, anhMoiTrongChat, tieuDeDangMo,
    // Chờ các việc tự mở chat đang hẹn / đang chạy xong (test)
    async choTuMoXong() {
        while (henMo.size) await nghi(200);
        await hangDoiChat;
    }
};
