import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { ocrImage, ocrImages, chayPythonJson } from './ocr.js';
import { logger } from './logger.js';

/**
 * "Mở" file để đọc = TRÍCH CHỮ BẰNG CODE. Không bao giờ mở bằng Word/Excel/ứng dụng mặc định,
 * không chạy macro, không giải nén file nén: file từ Zalo có thể do người lạ gửi.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PY_HELPER = path.resolve(__dirname, '../tools/doc_text.py');

export const TEXT_EXT = new Set(['txt', 'csv', 'tsv', 'md', 'json', 'log']);
export const OFFICE_EXT = new Set(['pdf', 'docx', 'xlsx', 'xls', 'pptx']);   // .xls cần gói Python xlrd
export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp']);
const MIME_ANH = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp' };
const MAX_SCAN_IMAGES = 10;
export const MAX_TEXT_CHARS = 200000;

// File chạy được / cài đặt / lối tắt: không tải về (dù bot không bao giờ mở file, để trên ổ vẫn dễ bấm nhầm)
const NGUY_HIEM_EXT = new Set(['exe', 'msi', 'msix', 'msixbundle', 'msp', 'appx', 'appxbundle', 'appref-ms', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl',
    'dll', 'ocx', 'sys', 'drv', 'ps1', 'psm1', 'psd1', 'psc1', 'vbs', 'vbe', 'js', 'jse', 'mjs', 'wsf', 'wsh', 'wsc', 'hta', 'lnk', 'url', 'reg', 'inf',
    'scf', 'chm', 'jar', 'apk', 'xapk', 'aab', 'ipa', 'iso', 'img', 'vhd', 'vhdx', 'application', 'gadget', 'msc', 'sct', 'shb', 'ws']);

// Vẫn tải (bạn có thể cần: bài lập trình, file nén tài liệu…) nhưng mở ra là chạy được mã / dễ bị lợi dụng → vào khu cách ly
// (src/cachly.js): giữ dưới tên vô hại, quét Defender + soi dấu hiệu, chỉ ra Kho file khi Chủ nhân xác nhận.
export const CACH_LY_EXT = new Set([
    'py', 'pyw', 'pyz', 'pyzw', 'pyc', 'sh', 'bash',                                           // máy có Python / Git Bash: bấm đúp là chạy
    'html', 'htm', 'xhtml', 'xht', 'shtml', 'mht', 'mhtml', 'svg', 'svgz',                     // trang lừa / giấu file trong trang
    'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'tbz', 'xz', 'txz', 'zst', 'lz', 'lzh', 'lha', 'arj', 'ace', 'cab', 'z', 'uue', 'xpi',
    'docm', 'dotm', 'xlsm', 'xltm', 'xlsb', 'xlam', 'xla', 'pptm', 'potm', 'ppsm', 'ppam', 'ppa', 'sldm', 'rtf',   // Office có macro / nhúng đối tượng
    'xll', 'wll', 'one', 'onepkg', 'mdb', 'accdb', 'accde', 'ade', 'adp', 'mde',
    'rdp', 'iqy', 'dqy', 'oqy', 'rqy', 'slk', 'search-ms', 'searchconnector-ms', 'library-ms', 'settingcontent-ms',
    'appinstaller', 'msu', 'website', 'theme', 'themepack', 'deskthemepack', 'jnlp', 'xbap',
    'cer', 'crt', 'der', 'p7b', 'p7c', 'spc', 'sst', 'stl', 'pfx', 'p12'
]);

// Ký tự ẩn hay dùng để đội lốt đuôi file: đảo chiều chữ (RLO), chữ rộng 0, gạch nối mềm, ký tự điều khiển
const KY_TU_AN = /[\u0000-\u001f\u007f­؜᠎​-‏‪-‮⁠-⁤⁦-⁩﻿]/g;

/** Tên file như Windows sẽ lưu: bỏ ký tự ẩn, bỏ dấu cách / dấu chấm ở cuối ("bai.exe " → "bai.exe") */
export function chuanTenTep(ten) {
    return String(ten || '').normalize('NFC').replace(KY_TU_AN, '').trim().replace(/[. ]+$/, '');
}

/** Đuôi file (chữ thường, '' = không có) tính trên tên đã chuẩn hoá */
export function duoiTep(ten) {
    return path.extname(chuanTenTep(ten)).slice(1).toLowerCase();
}

/**
 * File tải từ Zalo thuộc nhóm nào:
 *  'chan'    — chạy được (.exe, .apk, .bat…): bot không tự tải; lỡ tải về (bấm tay, tên đổi lúc tải) thì vào khu cách ly
 *  'cach_ly' — tải nhưng cách ly (.py, .sh, .html, file nén, Office có macro…; cả file không có đuôi)
 *  'thuong'  — tài liệu / ảnh / video thường: lưu thẳng vào Kho file
 */
export function phanLoaiTep(ten) {
    const ext = duoiTep(ten);
    if (!ext) return 'cach_ly';
    if (NGUY_HIEM_EXT.has(ext)) return 'chan';
    return CACH_LY_EXT.has(ext) ? 'cach_ly' : 'thuong';
}

/** Bot có nên tải file này về để giữ lâu dài không (Zalo chỉ giữ file một thời gian): mọi loại trừ file chạy được */
export function luuDuocKhong(ten) {
    const ext = duoiTep(ten);
    return !!ext && !NGUY_HIEM_EXT.has(ext);
}

export function docDuocKhong(ten) {
    const ext = path.extname(ten).slice(1).toLowerCase();
    return TEXT_EXT.has(ext) || OFFICE_EXT.has(ext) || IMAGE_EXT.has(ext);
}

/**
 * @returns {Promise<{ ok: boolean, loai?: string, text?: string, soTrang?: number, ghiChu?: string }>}
 */
export async function docFile(filePath, { maxMB = 20, ocrLang = 'vi' } = {}) {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    if (!docDuocKhong(filePath)) return { ok: false, ghiChu: `không đọc loại file .${ext}` };

    const size = fs.statSync(filePath).size;
    if (size > maxMB * 1024 * 1024) {
        return { ok: false, ghiChu: `file ${(size / 1048576).toFixed(1)} MB, quá giới hạn ${maxMB} MB` };
    }

    if (TEXT_EXT.has(ext)) {
        const text = fs.readFileSync(filePath, 'utf-8').replace(/^﻿/, '');
        return { ok: true, loai: ext, text: text.slice(0, MAX_TEXT_CHARS) };
    }

    if (IMAGE_EXT.has(ext)) {
        const r = await ocrImage(filePath, ocrLang);
        return { ok: true, loai: 'anh', text: r.text, ghiChu: `OCR ${r.lines} dòng` };
    }

    const imgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-anh-'));
    try {
        const r = await chayPython(filePath, imgDir);
        let text = r.text || '';
        const anhQuet = (r.images || []).slice(0, MAX_SCAN_IMAGES);
        let soAnhOcr = 0;
        // PDF quét: trang không có lớp chữ → chạy batch OCR cục bộ một lượt
        if (anhQuet.length) {
            try {
                const kq = await ocrImages(anhQuet, ocrLang);
                for (const o of kq) {
                    if (o.ok) {
                        text += `\n\n[OCR ${path.basename(o.path, '.png')}]\n${o.text}`;
                        soAnhOcr++;
                    } else {
                        logger.warn(`[Đọc file] OCR ảnh trong PDF lỗi (${path.basename(o.path)}): ${o.error}`);
                    }
                }
            } catch (e) {
                logger.warn(`[Đọc file] OCR ảnh trong PDF lỗi: ${e.message}`);
            }
        }
        const ghiChu = [r.note, soAnhOcr ? `OCR ${soAnhOcr} ảnh quét` : ''].filter(Boolean).join(', ');
        return { ok: true, loai: ext, text: text.slice(0, MAX_TEXT_CHARS), soTrang: r.pages ?? undefined, ghiChu };
    } finally {
        fs.rmSync(imgDir, { recursive: true, force: true });
    }
}

/**
 * PDF quét: ảnh nhúng của các trang không có lớp chữ (tối đa `toiDa` ảnh) lưu ở thư mục tạm — để GLM đọc khi OCR
 * không chạy. Gọi `don()` khi xong.
 * @returns {Promise<{ anh: string[], don: () => void }>}
 */
export async function anhTrangQuet(filePath, toiDa = 3) {
    const imgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-anh-'));
    const don = () => fs.rmSync(imgDir, { recursive: true, force: true });
    try {
        const r = await chayPython(filePath, imgDir);
        return { anh: (r.images || []).slice(0, toiDa), don };
    } catch (e) {
        don();
        throw e;
    }
}

/**
 * Kết xuất tài liệu (.pdf, .docx, .xlsx, .xls, .pptx, hoặc văn bản) thành loạt ảnh ghép từng trang/phần (tối đa `maxAnh`)
 * kèm chữ trích xuất bổ trợ — dùng để giao cho AI Vision (Bonsai / OpenRouter) đọc trực quan như con người.
 * Luôn gọi `don()` trong `finally` để xoá thư mục ảnh tạm.
 * @returns {Promise<{ ok: boolean, loai?: string, anh: { b64: string, mime: string, path: string }[], text?: string, soTrang?: number, ghiChu?: string, don: () => void }>}
 */
export async function taoAnhTaiLieu(filePath, { maxAnh = 4, maxMB = 20 } = {}) {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const nopDon = () => {};
    if (!docDuocKhong(filePath)) return { ok: false, anh: [], ghiChu: `không đọc loại file .${ext}`, don: nopDon };
    const size = fs.statSync(filePath).size;
    if (size > maxMB * 1024 * 1024) {
        return { ok: false, anh: [], ghiChu: `file ${(size / 1048576).toFixed(1)} MB, quá giới hạn ${maxMB} MB`, don: nopDon };
    }
    if (IMAGE_EXT.has(ext)) {
        const mime = MIME_ANH[ext] || 'image/png';
        return {
            ok: true,
            loai: 'anh',
            anh: [{ b64: fs.readFileSync(filePath).toString('base64'), mime, path: filePath }],
            text: '',
            don: nopDon
        };
    }

    const imgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-docimg-'));
    const don = () => { try { fs.rmSync(imgDir, { recursive: true, force: true }); } catch { /* bỏ */ } };
    try {
        const r = await chayPythonJson(PY_HELPER, [filePath, imgDir, '--render-pages', String(Math.max(1, Math.min(8, Number(maxAnh) || 4)))], {
            label: 'doc_text.py --render-pages',
            timeout: 120000
        });
        const dsPath = Array.isArray(r.page_images) ? r.page_images : [];
        const anh = dsPath
            .filter(p => p && fs.existsSync(p))
            .slice(0, maxAnh)
            .map(p => ({ b64: fs.readFileSync(p).toString('base64'), mime: 'image/png', path: p }));
        return {
            ok: true,
            loai: ext,
            anh,
            text: String(r.text || '').slice(0, MAX_TEXT_CHARS),
            soTrang: r.pages ?? undefined,
            ghiChu: r.note || '',
            don
        };
    } catch (e) {
        don();
        throw e;
    }
}

function chayPython(file, imgDir) {
    return chayPythonJson(PY_HELPER, [file, imgDir], { label: 'doc_text.py', timeout: 120000 });
}
