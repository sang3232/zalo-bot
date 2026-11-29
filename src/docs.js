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

const TEXT_EXT = new Set(['txt', 'csv', 'tsv', 'md', 'json', 'log']);
const OFFICE_EXT = new Set(['pdf', 'docx', 'xlsx', 'xls', 'pptx']);   // .xls cần gói Python xlrd
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'bmp']);
const MAX_SCAN_IMAGES = 10;
export const MAX_TEXT_CHARS = 200000;

// File chạy được / cài đặt / lối tắt: không tải về (dù bot không bao giờ mở file, để trên ổ vẫn dễ bấm nhầm)
const NGUY_HIEM_EXT = new Set(['exe', 'msi', 'msix', 'msp', 'appx', 'appxbundle', 'bat', 'cmd', 'com', 'scr', 'pif', 'cpl', 'dll', 'sys', 'drv',
    'ps1', 'psm1', 'psd1', 'vbs', 'vbe', 'js', 'jse', 'mjs', 'wsf', 'wsh', 'hta', 'lnk', 'url', 'reg', 'inf', 'scf', 'chm', 'jar', 'apk', 'xapk',
    'aab', 'ipa', 'iso', 'img', 'vhd', 'vhdx', 'application', 'gadget', 'msc', 'sct', 'shb', 'ws']);

/** Bot có nên tải file này về để giữ lâu dài không (Zalo chỉ giữ file một thời gian): mọi loại trừ file chạy được */
export function luuDuocKhong(ten) {
    const ext = path.extname(String(ten || '')).slice(1).toLowerCase();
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

function chayPython(file, imgDir) {
    return chayPythonJson(PY_HELPER, [file, imgDir], { label: 'doc_text.py', timeout: 120000 });
}
