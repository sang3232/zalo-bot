import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { getOcrModelsDir } from './paths.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PY_LOCAL_OCR = path.resolve(__dirname, '../tools/ocr_local.py');
const DEFAULT_URL = 'http://127.0.0.1:5000/ocr';
const TIMEOUT_MS = 60000;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', bmp: 'image/bmp' };

/**
 * Chạy script Python và đọc một dòng JSON ở cuối stdout. Tự thử lần lượt python / py -3 / python3 trên Windows
 * (kể cả khi gặp Windows Store shim hoặc launcher không tìm thấy Python).
 * @returns {Promise<any>}
 */
export function chayPythonJson(scriptPath, args = [], { label = path.basename(scriptPath), timeout = 120000 } = {}) {
    const explicitPy = process.env.PYTHON?.trim();
    const candidates = explicitPy
        ? [[explicitPy, []]]
        : process.platform === 'win32'
            ? [['python', []], ['py', ['-3']], ['python3', []]]
            : [['python3', []], ['python', []]];

    const run = (idx) => new Promise((resolve, reject) => {
        const [bin, preArgs] = candidates[idx];
        execFile(bin, [...preArgs, scriptPath, ...args], {
            timeout,
            maxBuffer: 64 * 1024 * 1024,
            windowsHide: true,
            env: { ...process.env, PYTHONIOENCODING: 'utf-8', ZALOBOT_OCR_MODELS_DIR: getOcrModelsDir() }
        }, (err, stdout, stderr) => {
            if (err) {
                const msg = String(stderr || err.message || '');
                const missingBin = ['ENOENT', 'EACCES'].includes(err.code)
                    || err.code === 9009
                    || /Python was not found|No installed Python found/i.test(msg);
                if (missingBin && idx + 1 < candidates.length) {
                    return run(idx + 1).then(resolve, reject);
                }
                return reject(new Error(`${label} lỗi: ${msg.slice(0, 300)}`));
            }
            const lastLine = String(stdout || '').trim().split(/\r?\n/).filter(Boolean).pop() || '';
            let j;
            try {
                j = JSON.parse(lastLine);
            } catch {
                return reject(new Error(`${label} trả dữ liệu hỏng`));
            }
            if (!j || j.ok === false) return reject(new Error(j?.error || `${label} báo lỗi`));
            resolve(j);
        });
    });

    return run(0);
}

export function cheDoOcr() {
    const raw = String(process.env.OCR_ENGINE || 'local').trim().toLowerCase();
    if (['off', 'none', 'disabled', '0', 'false'].includes(raw)) return 'off';
    if (['http', 'server', 'yuyuko'].includes(raw)) return 'http';
    return 'local';
}

async function ocrHttp(filePath, lang) {
    const ext = path.extname(filePath).slice(1).toLowerCase();
    const form = new FormData();
    form.append('image', new Blob([fs.readFileSync(filePath)], { type: MIME[ext] || 'application/octet-stream' }), path.basename(filePath));
    form.append('lang', lang);

    let res;
    try {
        res = await fetch(process.env.OCR_SERVER_URL || DEFAULT_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
        throw new Error(e.name === 'TimeoutError' ? `Máy chủ OCR không phản hồi sau ${TIMEOUT_MS / 1000} giây` : `Không kết nối được máy chủ OCR: ${e.message}`);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`Máy chủ OCR báo HTTP ${res.status}${data?.error ? `: ${data.error}` : ''}`);
    if (data?.error) throw new Error(`OCR báo lỗi: ${data.error}`);
    return { text: String(data?.text || ''), lines: data?.line_count || 0, engine: 'http' };
}

/**
 * Đọc chữ trong ảnh bằng dây chuyền OCR cục bộ (Python ONNX: RapidOCR + AsterNet tiếng Việt),
 * không phụ thuộc máy chủ ngoài. Có thể tắt (`OCR_ENGINE=off`) để fallback sang AI vision hoặc dùng HTTP (`OCR_ENGINE=http`).
 * @returns {Promise<{ text: string, lines: number, engine: string }>}
 */
export async function ocrImage(filePath, lang = 'vi') {
    const mode = cheDoOcr();
    if (mode === 'off') throw new Error('OCR đang tắt (OCR_ENGINE=off)');
    if (mode === 'http') return ocrHttp(filePath, lang);

    const data = await chayPythonJson(PY_LOCAL_OCR, ['--lang', String(lang || 'vi'), '--json', filePath], {
        label: 'ocr_local.py',
        timeout: 120000
    });
    return { text: String(data?.text || ''), lines: Number(data?.line_count) || 0, engine: data?.engine || 'local' };
}

/**
 * Đọc nhiều ảnh cùng lúc trong một tiến trình Python (tránh nạp lại model ONNX nhiều lần cho PDF nhiều trang).
 * @returns {Promise<Array<{ path: string, ok: boolean, text: string, lines: number, engine: string, error?: string }>>}
 */
export async function ocrImages(filePaths, lang = 'vi') {
    const ds = (Array.isArray(filePaths) ? filePaths : []).filter(Boolean);
    if (!ds.length) return [];
    const mode = cheDoOcr();
    if (mode === 'off') throw new Error('OCR đang tắt (OCR_ENGINE=off)');

    if (mode === 'http') {
        const ra = [];
        for (const p of ds) {
            try {
                const r = await ocrHttp(p, lang);
                ra.push({ path: p, ok: true, ...r });
            } catch (e) {
                ra.push({ path: p, ok: false, text: '', lines: 0, engine: 'http', error: e.message });
            }
        }
        return ra;
    }

    const out = [];
    for (let i = 0; i < ds.length; i += 20) {
        const chunk = ds.slice(i, i + 20);
        const data = await chayPythonJson(PY_LOCAL_OCR, ['--lang', String(lang || 'vi'), '--json', '--batch', ...chunk], {
            label: 'ocr_local.py',
            timeout: Math.max(120000, chunk.length * 30000)
        });
        for (const r of (data?.results || [])) {
            out.push({
                path: r.path,
                ok: !!r.ok,
                text: String(r.text || ''),
                lines: Number(r.line_count) || 0,
                engine: r.engine || 'local',
                ...(r.error ? { error: r.error } : {})
            });
        }
    }
    return out;
}
