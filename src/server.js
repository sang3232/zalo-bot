import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { loadConfig, saveConfig, ConfigError } from './config.js';
import { listTasks, createTask, updateTask, deleteTask } from './tasks.js';
import { getHistory } from './history.js';
import { getSecret, setSecret } from './store.js';
import { getAiStatus, testConnection } from './ai.js';
import { listDocs, getDoc, createDoc, updateDoc, deleteDoc, taiLenTaiLieu, MAX_UPLOAD_MB } from './tailieu.js';
import { soanChiTiet } from './soanviec.js';
import { listGhiNho, capNhatGhiNho, xoaGhiNho } from './ghinho.js';
import * as kho from './kho.js';
import { soTinDaBoQua, biCamDoc } from './camdoc.js';
import { xoaDuLieuDoanChat } from './xoadulieu.js';
import { trangThaiTuKhoiDong, datTuKhoiDong } from './tukhoidong.js';
import { hoiTroLy, danhSachPhien, layPhien, xoaPhien } from './troly/vong.js';
import { xuLyHanhDong, danhSachHanhDong } from './troly/hanhdong.js';
import { docThoiDiem } from './troly/congcu.js';
import { timFile, layFile, thongKeFile, docLai, moThuMucChua, quetVaLap, goiYSapXep, hoanTacLo } from './khofile.js';
import { deXuat } from './troly/hanhdong.js';
import { taoBanTin, danhSachCanPhanHoi, boQuaPhanHoi } from './bantin.js';
import { trangThaiAnDaXem, coTheTuMo } from './andaxem.js';
import { docBuKhoangVang, khoangChuaDocBu, trangThaiDocBu, gioiHanDocBu } from './docbu.js';

/**
 * Máy chủ giao diện quản lý.
 * Bảo mật:
 *  - Chỉ nghe trên 127.0.0.1 (máy khác trong mạng LAN không truy cập được)
 *  - Kiểm tra Host → chống DNS rebinding (trang web lạ trỏ tên miền về 127.0.0.1 để đọc dữ liệu)
 *  - Cookie phiên HttpOnly + SameSite=Strict, kiểm tra Origin / Sec-Fetch-Site, chỉ nhận JSON → chống CSRF
 *  - CSP chỉ cho chạy script của chính trang; giới hạn kích thước body
 *  - API key OpenRouter không bao giờ được gửi về trình duyệt (chỉ bản che)
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const STATIC_FILES = new Map([
    ['/', ['index.html', 'text/html; charset=utf-8']],
    ['/index.html', ['index.html', 'text/html; charset=utf-8']],
    ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
    ['/style.css', ['style.css', 'text/css; charset=utf-8']]
]);
const SESSION_COOKIE = 'zb_session';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_DOC_BODY_BYTES = 1024 * 1024;                                      // tài liệu dán chữ (60.000 ký tự tiếng Việt)
const MAX_UPLOAD_BODY_BYTES = Math.ceil(MAX_UPLOAD_MB * 1048576 * 4 / 3) + 64 * 1024;   // file tải lên, mã base64
const MODEL_ID = /^[A-Za-z0-9._\-:/~]{1,120}$/;
const API_KEY_FORMAT = /^[\x21-\x7e]{20,300}$/;
const TASK_PATH = /^\/api\/tasks\/([0-9a-f-]{36})$/;
const TASK_DETAILS_PATH = /^\/api\/tasks\/([0-9a-f-]{36})\/details$/;
const DOC_PATH = /^\/api\/docs\/([0-9a-f-]{36})$/;
const SESSION_PATH = /^\/api\/agent\/sessions\/([0-9a-f-]{36})$/;
const ACTION_PATH = /^\/api\/agent\/actions\/(\d{1,12})$/;
const MESSAGE_CONTEXT_PATH = /^\/api\/messages\/(\d{1,12})\/context$/;
const SOURCE_PATH = /^\/api\/sources\/(T|V|TL|F):([\w-]{1,40})$/;
const FILE_PATH = /^\/api\/files\/(\d{1,12})(?:\/(reveal|reread|to-doc))?$/;

// Kho mở không được (vd ổ đầy) thì giao diện vẫn chạy, chỉ thiếu phần kho
function khoAnToan(ham, macDinh = null) {
    try { return ham(); } catch (e) { logger.warn(`[Kho] ${e.message}`); return macDinh; }
}
const SECURITY_HEADERS = {
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
};

class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

function getUiToken() {
    let token = getSecret('uiToken');
    if (!token) {
        token = crypto.randomBytes(32).toString('hex');
        setSecret('uiToken', token);
    }
    return token;
}

function readCookie(req, name) {
    for (const part of String(req.headers.cookie || '').split(';')) {
        const index = part.indexOf('=');
        if (index > -1 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
    }
    return null;
}

function safeEqual(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string') return false;
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let tooLarge = false;
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > maxBytes * 16) return req.destroy();
            if (size > maxBytes) {
                tooLarge = true;
                chunks.length = 0;
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (tooLarge) return reject(new HttpError(413, 'Dữ liệu gửi lên quá lớn'));
            if (!size) return resolve({});
            try {
                const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
                if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not an object');
                resolve(body);
            } catch {
                reject(new HttpError(400, 'JSON không hợp lệ'));
            }
        });
        req.on('error', reject);
    });
}

function serveStatic(res, [file, type], token) {
    fs.readFile(path.join(PUBLIC_DIR, file), (err, data) => {
        if (err) return sendJson(res, 404, { error: 'Không tìm thấy' });
        res.setHeader('Content-Type', type);
        if (file === 'index.html') {
            res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/`);
        }
        res.writeHead(200);
        res.end(data);
    });
}

/**
 * @param {{ port: number, getBotStatus: () => object, onTestMessage: (msg: object) => Promise<object> }} options
 * @returns {Promise<{ server: http.Server, port: number }>}
 */
export function startServer({ port, getBotStatus, onTestMessage }) {
    const token = getUiToken();
    const clients = new Set();
    let allowedHosts = new Set();
    let allowedOrigins = new Set();

    // Đẩy sự kiện thời gian thực lên giao diện (Server-Sent Events)
    const broadcast = (event, data) => {
        const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
        for (const res of clients) res.write(payload);
    };
    bus.on('chat', m => broadcast('chat', m));
    bus.on('chat-update', m => broadcast('chat-update', m));
    bus.on('alert', a => broadcast('alert', a));
    bus.on('notice', n => broadcast('notice', n));   // nhắc lịch, đã lên lịch từ file/ảnh, cần tải file
    bus.on('tasks', t => broadcast('tasks', t));
    bus.on('docs', d => broadcast('docs', d));
    bus.on('memory', m => broadcast('memory', m));
    bus.on('tro-ly', e => broadcast('tro-ly', e));                      // trợ lý: từng bước tra, xong, lỗi
    bus.on('tro-ly-hanh-dong', h => broadcast('tro-ly-hanh-dong', h));  // hành động chờ duyệt / đã xử lý
    bus.on('kho-file', k => broadcast('kho-file', k));                  // kho file vừa đọc xong vài file
    bus.on('can-phan-hoi', ds => broadcast('can-phan-hoi', ds));        // danh sách tin cần Chủ nhân phản hồi đổi
    bus.on('an-da-xem', s => broadcast('an-da-xem', s));                // vừa chặn "đã xem" / tạm dừng tự mở chat
    bus.on('doc-bu', s => broadcast('doc-bu', s));                      // đọc bù khoảng vắng: bắt đầu / xong
    bus.on('thu-hoi', t => broadcast('thu-hoi', t));                    // tin bị người gửi thu hồi
    bus.on('status', s => broadcast('status', s));
    bus.on('config', c => broadcast('config', c));
    bus.on('ai', () => broadcast('ai', getAiStatus(loadConfig())));
    setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();

    async function handleApi(req, res, url) {
        const { method } = req;
        const route = url.pathname;

        if (method === 'GET' && route === '/api/state') {
            const config = loadConfig();
            return sendJson(res, 200, {
                bot: getBotStatus(), ai: getAiStatus(config), config, tasks: listTasks(), docs: listDocs(), memory: listGhiNho(),
                kho: khoAnToan(() => kho.thongKe()),
                khoFile: khoAnToan(() => thongKeFile()),
                canPhanHoi: khoAnToan(() => danhSachCanPhanHoi(), []), daBoQua: soTinDaBoQua(),
                choDuyet: khoAnToan(() => danhSachHanhDong({ trangThai: 'cho', gioiHan: 20 }), []),
                anDaXem: trangThaiAnDaXem(config),
                docBu: khoAnToan(() => trangThaiDocBu()),
                ...getHistory()
            });
        }

        if (method === 'GET' && route === '/api/events') {
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
            res.write('retry: 3000\n\n');
            clients.add(res);
            req.on('close', () => clients.delete(res));
            return;
        }

        if (method === 'PUT' && route === '/api/config') {
            const config = saveConfig(await readBody(req));
            bus.emit('config', config);
            bus.emit('ai');
            return sendJson(res, 200, { config });
        }

        if (method === 'PUT' && route === '/api/openrouter/key') {
            const { key } = await readBody(req);
            const value = typeof key === 'string' ? key.trim() : '';
            if (!API_KEY_FORMAT.test(value)) throw new HttpError(400, 'API key không hợp lệ (không được chứa khoảng trắng)');
            setSecret('openrouterApiKey', value);
            bus.emit('ai');
            return sendJson(res, 200, { ai: getAiStatus(loadConfig()) });
        }

        if (method === 'DELETE' && route === '/api/openrouter/key') {
            setSecret('openrouterApiKey', null);
            bus.emit('ai');
            return sendJson(res, 200, { ai: getAiStatus(loadConfig()) });
        }

        if (method === 'POST' && route === '/api/openrouter/test') {
            const { model } = await readBody(req);
            const useModel = typeof model === 'string' && MODEL_ID.test(model.trim()) ? model.trim() : loadConfig().ai.model;
            return sendJson(res, 200, await testConnection(useModel));
        }

        if (method === 'POST' && route === '/api/tasks') {
            return sendJson(res, 201, { task: createTask(await readBody(req), { type: 'manual' }) });
        }

        const taskMatch = route.match(TASK_PATH);
        if (taskMatch && method === 'PATCH') {
            return sendJson(res, 200, { task: updateTask(taskMatch[1], await readBody(req), { boiNguoiDung: true }) });
        }
        if (taskMatch && method === 'DELETE') {
            deleteTask(taskMatch[1]);
            return sendJson(res, 200, { ok: true });
        }

        // Nút "Soạn chi tiết": AI đọc lại hội thoại + tài liệu cho một công việc
        const detailsMatch = route.match(TASK_DETAILS_PATH);
        if (detailsMatch && method === 'POST') {
            return sendJson(res, 200, { task: await soanChiTiet(detailsMatch[1], { thuCong: true }) });
        }

        // Tài liệu cho AI (thời khoá biểu, ghi chú về các nhóm...)
        if (method === 'GET' && route === '/api/docs') {
            return sendJson(res, 200, { docs: listDocs() });
        }
        if (method === 'POST' && route === '/api/docs') {
            const body = await readBody(req, MAX_DOC_BODY_BYTES);
            return sendJson(res, 201, { doc: createDoc({ ten: body.ten, noiDung: body.noiDung, dungCho: body.dungCho }) });
        }
        if (method === 'POST' && route === '/api/docs/upload') {
            const body = await readBody(req, MAX_UPLOAD_BODY_BYTES);
            return sendJson(res, 201, { doc: await taiLenTaiLieu(body) });
        }
        const docMatch = route.match(DOC_PATH);
        if (docMatch && method === 'GET') {
            return sendJson(res, 200, { doc: getDoc(docMatch[1]) });
        }
        if (docMatch && method === 'PATCH') {
            return sendJson(res, 200, { doc: updateDoc(docMatch[1], await readBody(req, MAX_DOC_BODY_BYTES)) });
        }
        if (docMatch && method === 'DELETE') {
            deleteDoc(docMatch[1]);
            return sendJson(res, 200, { ok: true });
        }

        // Sổ ghi nhớ từng đoạn chat (tên đoạn chat nằm trong body JSON — tên Zalo có đủ loại ký tự)
        if (method === 'GET' && route === '/api/memory') {
            return sendJson(res, 200, { memory: listGhiNho() });
        }
        if ((method === 'POST' && route === '/api/memory/refresh') || (method === 'DELETE' && route === '/api/memory')) {
            const { chat } = await readBody(req);
            if (typeof chat !== 'string' || !chat.trim() || chat.length > 200) throw new HttpError(400, 'Tên đoạn chat không hợp lệ');
            if (method === 'DELETE') {
                xoaGhiNho(chat);
                return sendJson(res, 200, { ok: true });
            }
            return sendJson(res, 200, { item: await capNhatGhiNho(chat, { thuCong: true }) });
        }

        // Tra cứu tin trong kho (trang Trợ lý → "Tra cứu tin"). Mốc thời gian: YYYY-MM-DD hoặc YYYY-MM-DDTHH:MM
        if (method === 'GET' && route === '/api/messages') {
            const q = url.searchParams;
            const chu = (k, n) => String(q.get(k) || '').trim().slice(0, n) || undefined;
            let tu, den;
            try {
                tu = docThoiDiem(chu('tu', 20));
                den = docThoiDiem(chu('den', 20), { cuoiNgay: true });
            } catch (e) {
                throw new HttpError(400, e.message);
            }
            const kq = kho.timTin({
                doanChat: chu('chat', 200), nguoiGui: chu('nguoi', 200), tuKhoa: chu('q', 200), tu, den,
                chiKhan: q.get('khan') === '1', gioiHan: Math.min(Number(q.get('limit')) || 100, 300),
                thuTu: q.get('order') === 'old' ? 'cu_truoc' : 'moi_truoc', boQuaChat: loadConfig().camDoc
            });
            return sendJson(res, 200, kq);
        }
        // Các đoạn chat trong kho (gợi ý ô tìm đoạn chat, chọn đoạn chat để cấm đọc) — bỏ đoạn đã cấm
        if (method === 'GET' && route === '/api/chats') {
            return sendJson(res, 200, { chats: kho.cacDoanChat({ gioiHan: 300, boQuaChat: loadConfig().camDoc }) });
        }
        const ctxMatch = route.match(MESSAGE_CONTEXT_PATH);
        if (ctxMatch && method === 'GET') {
            const q = kho.quanhTin(ctxMatch[1], 10, 10);
            if (!q || biCamDoc(q.goc.doanChat)) throw new HttpError(404, 'Không tìm thấy tin');
            return sendJson(res, 200, q);
        }

        // Nguồn trích dẫn trong câu trả lời của trợ lý ([T:123], [V:ab12cd], [TL:ab12cd], [F:12])
        const srcMatch = route.match(SOURCE_PATH);
        if (srcMatch && method === 'GET') {
            const [, loai, ma] = srcMatch;
            if (loai === 'T') {
                const q = kho.quanhTin(ma, 6, 6);
                if (!q || biCamDoc(q.goc.doanChat)) throw new HttpError(404, 'Không tìm thấy tin');
                return sendJson(res, 200, { loai: 'tin', ...q });
            }
            if (loai === 'V') {
                const ds = listTasks().filter(t => t.id.startsWith(ma.toLowerCase()));
                if (ds.length !== 1) throw new HttpError(404, 'Không tìm thấy công việc (có thể đã bị xoá)');
                return sendJson(res, 200, { loai: 'viec', task: ds[0] });
            }
            if (loai === 'TL') {
                const d = listDocs().find(x => x.id.startsWith(ma.toLowerCase()));
                if (!d) throw new HttpError(404, 'Không tìm thấy tài liệu (có thể đã bị xoá)');
                return sendJson(res, 200, { loai: 'tai_lieu', doc: { ...d, xemTruoc: getDoc(d.id).noiDung.slice(0, 3000) } });
            }
            if (loai === 'F') {
                const f = layFile(ma);
                if (!f || biCamDoc(f.doanChat)) throw new HttpError(404, 'Không tìm thấy file (có thể đã bị chuyển / xoá)');
                const { chu, ...thongTin } = f;
                return sendJson(res, 200, { loai: 'file', file: { ...thongTin, xemTruoc: chu.slice(0, 3000) } });
            }
            throw new HttpError(404, 'Không tìm thấy nguồn');
        }

        // Kho file: tìm / xem / đọc lại / mở thư mục chứa / thêm làm tài liệu AI / quét lại
        if (method === 'GET' && route === '/api/files') {
            const q = url.searchParams;
            const chu = (k, n) => String(q.get(k) || '').trim().slice(0, n) || undefined;
            const kq = timFile({
                tuKhoa: chu('q', 200), doanChat: chu('chat', 200), nguon: chu('nguon', 20), trangThai: chu('tt', 20),
                gioiHan: Math.min(Number(q.get('limit')) || 100, 300), boQuaChat: loadConfig().camDoc
            });
            return sendJson(res, 200, { ...kq, thongKe: thongKeFile() });
        }
        if (method === 'POST' && route === '/api/files/rescan') {
            return sendJson(res, 200, await quetVaLap());
        }
        // Bot tự đề xuất cách xếp file chưa xếp → thẻ chờ duyệt (Chủ nhân tích chọn rồi Duyệt); hoàn tác theo lô
        if (method === 'POST' && route === '/api/files/propose-sort') {
            const { ma } = await readBody(req);
            const muc = goiYSapXep({ ma: Array.isArray(ma) ? ma.filter(Number.isInteger).slice(0, 500) : null, boQuaChat: loadConfig().camDoc });
            if (!muc.length) throw new HttpError(400, 'Không có file nào cần xếp — bot chỉ xếp file còn trong thư mục theo ngày, nhận trên 24 giờ và đã đọc xong');
            const trung = muc.filter(m => m.loai === 'trung_lap').length;
            const hd = deXuat({ phien: null, loai: 'sap_xep_file', thamSo: { muc }, moTa: `Sắp xếp ${muc.length} file${trung ? ` (${trung} file trùng nội dung vào _trung_lap)` : ''}` });
            return sendJson(res, 201, { hanhDong: hd });
        }
        if (method === 'POST' && route === '/api/files/undo') {
            const { lo } = await readBody(req);
            if (typeof lo !== 'string' || !/^hd-\d{1,12}$/.test(lo)) throw new HttpError(400, 'Mã lô không hợp lệ');
            return sendJson(res, 200, hoanTacLo(lo));
        }
        const fileMatch = route.match(FILE_PATH);
        if (fileMatch) {
            const [, id, viec] = fileMatch;
            const f = layFile(id);
            if (!f || biCamDoc(f.doanChat)) throw new HttpError(404, 'Không tìm thấy file');
            if (method === 'GET' && !viec) {
                const { chu, ...thongTin } = f;
                return sendJson(res, 200, { file: { ...thongTin, xemTruoc: chu.slice(0, 5000) } });
            }
            if (method === 'POST' && viec === 'reveal') {
                moThuMucChua(id);
                return sendJson(res, 200, { ok: true });
            }
            if (method === 'POST' && viec === 'reread') {
                const { chu, ...thongTin } = docLai(id);
                return sendJson(res, 200, { file: thongTin });
            }
            if (method === 'POST' && viec === 'to-doc') {
                if (!f.chu.trim()) throw new HttpError(400, 'File chưa có chữ để làm tài liệu');
                const doc = createDoc({
                    ten: (f.tenGoiY || f.ten.replace(/\.[^.]+$/, '')).slice(0, 120),
                    noiDung: f.chu.slice(0, 60000),
                    dungCho: { congViec: true, khanCap: false }
                }, { loai: 'file', file: f.ten.slice(0, 200), kichThuoc: f.kichThuoc, cachDoc: `từ kho file${f.chu.length > 60000 ? ', cắt còn 60000 ký tự' : ''}`, tuKhoFile: f.ma });
                return sendJson(res, 201, { doc });
            }
            throw new HttpError(405, 'Không hỗ trợ');
        }

        // Bản tin ngay (nút trên trang Trợ lý) + tin cần phản hồi (Tổng quan)
        if (method === 'POST' && route === '/api/digest') {
            const { buoi } = await readBody(req);
            const kq = await taoBanTin({ buoi: buoi === 'toi' ? 'toi' : buoi === 'sang' ? 'sang' : (new Date().getHours() < 15 ? 'sang' : 'toi') });
            return sendJson(res, 200, { phienId: kq.phienId, cauNgan: kq.cauNgan });
        }
        if (method === 'GET' && route === '/api/attention') {
            return sendJson(res, 200, { items: danhSachCanPhanHoi() });
        }
        if (method === 'POST' && route === '/api/attention/dismiss') {
            const { ma } = await readBody(req);
            if (!Number.isInteger(ma)) throw new HttpError(400, 'Mã tin không hợp lệ');
            boQuaPhanHoi(ma);
            return sendJson(res, 200, { items: danhSachCanPhanHoi() });
        }

        // Trợ lý: hỏi (chạy lâu — từng bước tra đẩy qua sự kiện "tro-ly"), phiên, hành động chờ duyệt
        if (method === 'POST' && route === '/api/agent/ask') {
            const body = await readBody(req);
            const phien = typeof body.phien === 'string' && /^[0-9a-f-]{36}$/.test(body.phien) ? body.phien : null;
            const kq = await hoiTroLy({ cauHoi: typeof body.cau_hoi === 'string' ? body.cau_hoi : '', phienId: phien });
            return sendJson(res, 200, { ...kq, hanhDong: danhSachHanhDong({ phien: kq.phienId }) });
        }
        if (method === 'GET' && route === '/api/agent/sessions') {
            return sendJson(res, 200, { sessions: danhSachPhien() });
        }
        const sessionMatch = route.match(SESSION_PATH);
        if (sessionMatch && method === 'GET') {
            return sendJson(res, 200, { session: layPhien(sessionMatch[1]), hanhDong: danhSachHanhDong({ phien: sessionMatch[1], gioiHan: 200 }) });
        }
        if (sessionMatch && method === 'DELETE') {
            xoaPhien(sessionMatch[1]);
            return sendJson(res, 200, { ok: true });
        }
        const actionMatch = route.match(ACTION_PATH);
        if (actionMatch && method === 'POST') {
            const { duyet, chon } = await readBody(req);
            if (typeof duyet !== 'boolean') throw new HttpError(400, 'Thiếu lựa chọn Duyệt / Bỏ');
            if (chon !== undefined && (!Array.isArray(chon) || chon.length > 500 || !chon.every(Number.isInteger))) throw new HttpError(400, 'Danh sách chọn không hợp lệ');
            return sendJson(res, 200, { hanhDong: await xuLyHanhDong(actionMatch[1], duyet, chon ? { chon } : {}) });
        }

        // Đoạn chat cấm đọc: xoá dữ liệu cũ (kho, lịch sử, ghi nhớ, log) — công việc giữ nguyên
        if (method === 'POST' && route === '/api/blocked/purge') {
            const { chat } = await readBody(req);
            if (typeof chat !== 'string' || !chat.trim() || chat.length > 200) throw new HttpError(400, 'Tên đoạn chat không hợp lệ');
            return sendJson(res, 200, { daXoa: xoaDuLieuDoanChat(chat) });
        }

        // Đọc bù khoảng bot vắng gần nhất (7 ngày) chưa được đọc bù (src/docbu.js) — chạy nền, kết quả báo qua sự kiện
        // Body { tu, den } (ms) = khoảng Chủ nhân chọn; không có thì lấy khoảng vắng gần nhất chưa đọc bù
        if (method === 'POST' && route === '/api/doc-bu') {
            const body = await readBody(req);
            let khoang;
            if (body.tu !== undefined || body.den !== undefined) {
                const tu = Number(body.tu);
                const den = Number(body.den);
                const now = Date.now();
                if (!Number.isFinite(tu) || !Number.isFinite(den)) throw new HttpError(400, 'Chọn đủ giờ "Từ" và "Đến"');
                if (den <= tu) throw new HttpError(400, '"Đến" phải sau "Từ"');
                if (den - tu < 5 * 60000) throw new HttpError(400, 'Khoảng đọc bù phải dài ít nhất 5 phút');
                if (tu > now) throw new HttpError(400, '"Từ" đang ở tương lai');
                const soNgay = gioiHanDocBu().soNgay;
                if (now - tu > soNgay * 86400000 + 3600000) throw new HttpError(400, `Cài đặt đang giới hạn đọc bù ${soNgay} ngày gần nhất (đặt 0 = không giới hạn)`);
                khoang = { tu, den: Math.min(den, now) };
            } else {
                khoang = khoangChuaDocBu();
                if (!khoang) throw new HttpError(400, 'Không có khoảng bot vắng nào (≥ 30 phút) chưa được đọc bù — chọn giờ "Từ / Đến" để đọc bù khoảng khác');
            }
            if (trangThaiDocBu().dangChay) throw new HttpError(409, 'Đang đọc bù một khoảng khác — đợi xong đã');
            const kt = coTheTuMo();
            if (!kt.ok) throw new HttpError(409, `Chưa đọc bù được: ${kt.lyDo}`);
            docBuKhoangVang({ ...khoang, lyDo: 'bạn chọn khoảng trong Cài đặt', toiThieuMs: 5 * 60000 });
            return sendJson(res, 202, { khoang, docBu: trangThaiDocBu() });
        }

        // Tự chạy bot khi đăng nhập Windows
        if (method === 'GET' && route === '/api/autostart') {
            return sendJson(res, 200, { autostart: await trangThaiTuKhoiDong() });
        }
        if (method === 'PUT' && route === '/api/autostart') {
            const { bat } = await readBody(req);
            if (typeof bat !== 'boolean') throw new HttpError(400, 'Thiếu lựa chọn bật / tắt');
            return sendJson(res, 200, { autostart: await datTuKhoiDong(bat) });
        }

        if (method === 'POST' && route === '/api/test-message') {
            const body = await readBody(req);
            const sender = typeof body.sender === 'string' ? body.sender.trim().slice(0, 100) : '';
            const content = typeof body.content === 'string' ? body.content.trim().slice(0, 2000) : '';
            if (!content) throw new HttpError(400, 'Hãy nhập nội dung tin nhắn thử');
            const isGroup = body.isGroup === true;
            const decision = await onTestMessage({
                sender: sender || 'Tin thử',
                content,
                isGroup,
                groupName: isGroup ? (sender || 'Nhóm thử') : ''
            });
            return sendJson(res, 200, { decision });
        }

        throw new HttpError(404, 'Không tìm thấy');
    }

    const server = http.createServer(async (req, res) => {
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
        try {
            if (!allowedHosts.has(req.headers.host)) throw new HttpError(403, 'Host không hợp lệ');
            const url = new URL(req.url, `http://${req.headers.host}`);

            const staticFile = STATIC_FILES.get(url.pathname);
            if (staticFile && req.method === 'GET') return serveStatic(res, staticFile, token);
            if (!url.pathname.startsWith('/api/')) throw new HttpError(404, 'Không tìm thấy');

            const fetchSite = req.headers['sec-fetch-site'];
            if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') throw new HttpError(403, 'Yêu cầu từ trang web khác bị chặn');
            if (!safeEqual(readCookie(req, SESSION_COOKIE), token)) throw new HttpError(401, 'Phiên không hợp lệ, hãy tải lại trang');
            if (req.method !== 'GET') {
                const origin = req.headers.origin;
                if (origin && !allowedOrigins.has(origin)) throw new HttpError(403, 'Origin không hợp lệ');
                if (!String(req.headers['content-type'] || '').startsWith('application/json')) throw new HttpError(415, 'Chỉ nhận dữ liệu JSON');
            }

            await handleApi(req, res, url);
        } catch (e) {
            const status = e.status || (e instanceof ConfigError ? 400 : 500);
            if (status >= 500) logger.error('[Giao diện] Lỗi máy chủ', e.message);
            if (res.headersSent) return res.end();
            sendJson(res, status, { error: status >= 500 ? 'Lỗi máy chủ, xem logs/app.log' : e.message });
        }
    });

    return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
            server.off('error', reject);
            const actualPort = server.address().port;
            allowedHosts = new Set([`127.0.0.1:${actualPort}`, `localhost:${actualPort}`]);
            allowedOrigins = new Set([...allowedHosts].map(host => `http://${host}`));
            resolve({ server, port: actualPort });
        });
    });
}
