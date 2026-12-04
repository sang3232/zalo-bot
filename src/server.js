import http from 'http';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { loadConfig, saveConfig, ConfigError } from './config.js';
import { getPaths } from './paths.js';
import { listTasks, createTask, updateTask, deleteTask } from './tasks.js';
import { getHistory } from './history.js';
import { getSecret, setSecret } from './store.js';
import { getAiStatus, testConnection } from './ai.js';
import { trangThaiLocalAi, epTatServer, epXaHangDoiBu, apDungCauHinhMoi } from './localai.js';
import { thongKeAiUsage } from './aiusage.js';
import { thongKeDuLieu } from './tietkiem.js';
import { listDocs, getDoc, createDoc, updateDoc, deleteDoc, taiLenTaiLieu, MAX_UPLOAD_MB } from './tailieu.js';
import { soanChiTiet, gopCongViecBangAI, tachViecConBangAI } from './soanviec.js';
import { listGhiNho, capNhatGhiNho, xoaGhiNho } from './ghinho.js';
import * as kho from './kho.js';
import { soTinDaBoQua, biCamDoc } from './camdoc.js';
import { xoaDuLieuDoanChat } from './xoadulieu.js';
import { trangThaiTuKhoiDong, datTuKhoiDong } from './tukhoidong.js';
import { trangThaiEdge, yeuCauKhoiDongLai } from './khoidonglai.js';
import { quanLyExplorer, ExplorerError } from './troly/explorer_phien.js';
import { hoiTroLy, danhSachPhien, layPhien, xoaPhien, dungTroLy } from './troly/vong.js';
import { listHoSo, themHoSo, suaHoSo, xoaHoSo } from './hoso.js';
import { goiYHoSo } from './troly/goiyhoso.js';
import { xuLyHanhDong, danhSachHanhDong } from './troly/hanhdong.js';
import { docThoiDiem } from './troly/congcu.js';
import { timFile, layFile, thongKeFile, docLai, docLaiTatCa, moThuMucChua, quetVaLap, goiYSapXep, hoanTacLo, luuAnhTroLy, MAX_ANH_TRO_LY_MB, docAnhKho, datUuTienFile, henLapChiMuc, datRacFile, gomKhongQuanTrongVaoRac, khoiPhucTatCaRac, xoaVinhVienFile, donSachMucRac } from './khofile.js';
import { deXuat } from './troly/hanhdong.js';
import { taoBanTin, danhSachCanPhanHoi, boQuaPhanHoi } from './bantin.js';
import { trangThaiAnDaXem, coTheTuMo } from './andaxem.js';
import { docBuKhoangVang, khoangChuaDocBu, trangThaiDocBu, gioiHanDocBu } from './docbu.js';
import { layTrangThaiTracNghiem, lamMoiCauHoi, traLoiCauHoi } from './tracnghiem.js';
import { dsManhMoi, thongKeManhMoi, xuLyManhMoiThuCong } from './manhmoi.js';
import { tomTatOnThi, chiTietOnThi, suaOnThi, lenKeHoachOn, soanCauHoi, themCauHoi, suaCauHoi, xoaCauHoi, ghiKetQua } from './onthi.js';
import { kiemTraSucKhoeDOM, layBaoCaoDOMWatchdog } from './domwatchdog.js';
import { layTrangZalo } from './autoplan.js';
import { dongBoCauHinhTrang } from './listener.js';
import { layThuHoiCamDoc, xoaThuHoiCamDoc } from './thuhoi.js';
import { layTrangThaiMang, kiemTraMangNgay } from './ketnoimang.js';
import { danhSachCachLy, thongKeCachLy, quetLai as quetLaiCachLy, xacNhan as xacNhanCachLy, xoa as xoaCachLy } from './cachly.js';
import { layViTriNguoiDung, tinhNgayLeTrongNam, layNgayLeSapToi, dongBoNgayLeVaoLich } from './ngayle.js';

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
    ['/explorer', ['explorer.html', 'text/html; charset=utf-8']],
    ['/explorer.html', ['explorer.html', 'text/html; charset=utf-8']],
    ['/explorer.js', ['explorer.js', 'text/javascript; charset=utf-8']],
    ['/explorer.css', ['explorer.css', 'text/css; charset=utf-8']],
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
const TASK_SUBTASKS_PATH = /^\/api\/tasks\/([0-9a-f-]{36})\/subtasks$/;
const TASK_SUBTASKS_AI_PATH = /^\/api\/tasks\/([0-9a-f-]{36})\/subtasks\/suggest$/;
const DOC_PATH = /^\/api\/docs\/([0-9a-f-]{36})$/;
const SESSION_PATH = /^\/api\/agent\/sessions\/([0-9a-f-]{36})$/;
const STOP_PATH = /^\/api\/agent\/stop\/([0-9a-f-]{36})$/;
const HO_SO_PATH = /^\/api\/ho-so\/(\d{1,12})$/;
const MAX_ANH_HOI = 4;
const MAX_ASK_BODY_BYTES = Math.ceil(MAX_ANH_HOI * MAX_ANH_TRO_LY_MB * 1048576 * 4 / 3) + 64 * 1024;   // câu hỏi + tối đa 4 ảnh base64
const ACTION_PATH = /^\/api\/agent\/actions\/(\d{1,12})$/;
const MESSAGE_CONTEXT_PATH = /^\/api\/messages\/(\d{1,12})\/context$/;
const SOURCE_PATH = /^\/api\/sources\/(T|V|TL|F):([\w-]{1,40})$/;
const FILE_PATH = /^\/api\/files\/(\d{1,12})(?:\/(reveal|reread|to-doc|anh|priority))?$/;
const CACH_LY_PATH = /^\/api\/cach-ly\/(cl-\d{13}-[0-9a-f]{6})\/(quet|xac-nhan|xoa)$/;
const QUIZ_ANSWER_PATH = /^\/api\/quiz\/([^/]{1,100})\/answer$/;
// Góc ôn thi: mã bài thi = mã công việc (UUID); câu hỏi ôn = số
const ON_THI_PATH = /^\/api\/on-thi\/([0-9a-f-]{36})(?:\/(ke-hoach|cau-hoi\/soan|cau-hoi|ket-qua))?$/;
const ON_THI_CAU_PATH = /^\/api\/on-thi\/cau-hoi\/(\d{1,12})$/;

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
        if (file === 'index.html' || file === 'explorer.html') {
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
    bus.on('tro-ly', e => broadcast('tro-ly', e));                      // trợ lý: từng bước tra, suy nghĩ, chữ chạy dần, xong, lỗi
    bus.on('tro-ly-trang-thai', e => broadcast('tro-ly-trang-thai', e)); // trạng thái trực tiếp: đang suy nghĩ / đang chạy lệnh
    bus.on('tro-ly-hanh-dong', h => broadcast('tro-ly-hanh-dong', h));  // hành động chờ duyệt / đã xử lý
    bus.on('ho-so', e => broadcast('ho-so', e));                        // hồ sơ "về bạn" / "ai là ai" đổi
    bus.on('du-lieu-mang', d => broadcast('du-lieu-mang', d));          // đồng hồ dữ liệu trình duyệt bot (src/tietkiem.js)
    bus.on('quiz', q => broadcast('quiz', q));                          // câu hỏi trắc nghiệm đổi
    bus.on('on-thi', o => broadcast('on-thi', o));                      // Góc ôn thi: bài thi / lịch ôn / câu hỏi ôn đổi
    bus.on('kho-file', k => broadcast('kho-file', k));                  // kho file vừa đọc xong vài file
    bus.on('cach-ly', t => broadcast('cach-ly', t));                    // khu cách ly: file mới / quét xong / xác nhận / xoá
    bus.on('can-phan-hoi', ds => broadcast('can-phan-hoi', ds));        // danh sách tin cần Chủ nhân phản hồi đổi
    bus.on('an-da-xem', s => broadcast('an-da-xem', s));                // vừa chặn "đã xem" / tạm dừng tự mở chat
    bus.on('doc-bu', s => broadcast('doc-bu', s));                      // đọc bù khoảng vắng: bắt đầu / xong
    bus.on('thu-hoi', t => broadcast('thu-hoi', t));                    // tin bị người gửi thu hồi
    bus.on('thu-hoi-camdoc', t => broadcast('thu-hoi-camdoc', t));      // tin thu hồi của đoạn chat Cấm đọc
    bus.on('mang', m => broadcast('mang', m));                          // trạng thái kết nối Internet / Zalo
    bus.on('status', s => broadcast('status', s));
    bus.on('config', c => broadcast('config', c));
    bus.on('ai', () => broadcast('ai', getAiStatus(loadConfig())));
    bus.on('local-ai', s => broadcast('local-ai', s || trangThaiLocalAi(loadConfig())));
    bus.on('ai-usage', u => broadcast('ai-usage', u));
    setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000).unref();

    async function handleApi(req, res, url) {
        const { method } = req;
        const route = url.pathname;

        if (method === 'GET' && route === '/api/state') {
            const config = loadConfig();
            const hist = getHistory();
            const messages = khoAnToan(() => kho.boSungAnhLichSu(hist.messages), hist.messages);
            return sendJson(res, 200, {
                bot: getBotStatus(), mang: khoAnToan(() => layTrangThaiMang()), ai: getAiStatus(config), localAi: trangThaiLocalAi(config), config, paths: getPaths(), tasks: listTasks(), docs: listDocs(), memory: listGhiNho(),
                kho: khoAnToan(() => kho.thongKe()),
                aiUsage: khoAnToan(() => thongKeAiUsage()),
                duLieuMang: khoAnToan(() => thongKeDuLieu(14)),
                khoFile: khoAnToan(() => thongKeFile()),
                cachLy: khoAnToan(() => thongKeCachLy()),
                canPhanHoi: khoAnToan(() => danhSachCanPhanHoi(), []), daBoQua: soTinDaBoQua(),
                choDuyet: khoAnToan(() => danhSachHanhDong({ trangThai: 'cho', gioiHan: 20 }), []),
                anDaXem: trangThaiAnDaXem(config),
                docBu: khoAnToan(() => trangThaiDocBu()),
                quiz: khoAnToan(() => layTrangThaiTracNghiem(), { cauHoi: [], choTraLoi: 0, daTraLoi: 0 }),
                onThi: khoAnToan(() => tomTatOnThi(), { baiThi: [], sapToi: 0 }),
                messages,
                alerts: hist.alerts
            });
        }

        if (method === 'GET' && route === '/api/ai/usage') {
            const days = Math.max(1, Math.min(Number(url.searchParams.get('days')) || 14, 60));
            return sendJson(res, 200, thongKeAiUsage({ ngayLimit: days }));
        }

        if (method === 'GET' && route === '/api/backup') {
            const taiLieu = listDocs().map(d => {
                try { return getDoc(d.id); } catch { return d; }
            });
            const payload = {
                exportedAt: new Date().toISOString(),
                app: 'Zalo Monitor',
                config: loadConfig(),
                tasks: listTasks(),
                hoSo: khoAnToan(() => listHoSo(), []),
                tracNghiem: khoAnToan(() => layTrangThaiTracNghiem({ autoSeed: false }).cauHoi, []),
                taiLieu,
                ghiNho: listGhiNho().daCo || []
            };
            const ngay = new Date().toISOString().slice(0, 10);
            res.writeHead(200, {
                'Content-Type': 'application/json; charset=utf-8',
                'Content-Disposition': `attachment; filename="zalobot-backup-${ngay}.json"`
            });
            return res.end(JSON.stringify(payload, null, 2) + '\n');
        }

        if (method === 'GET' && route === '/api/events') {
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive' });
            res.write('retry: 3000\n\n');
            clients.add(res);
            req.on('close', () => clients.delete(res));
            return;
        }

        // 🧭 Khám phá web (Bonsai Web Explorer, src/troly/explorer_phien.js) — trang /explorer; trợ lý dùng chung phiên
        if (method === 'GET' && route === '/api/explorer/status') {
            return sendJson(res, 200, { ...quanLyExplorer().trangThai(), trongBot: true });
        }
        if (method === 'GET' && route === '/api/explorer/events') {
            if (!quanLyExplorer().themNguoiXem(req, res)) throw new HttpError(429, 'Quá nhiều trang đang xem');
            return;
        }
        if (method === 'POST' && route === '/api/explorer/start') {
            const body = await readBody(req);
            try {
                const kq = quanLyExplorer().batDau({
                    url: body.url,
                    mucTieu: typeof body.mucTieu === 'string' ? body.mucTieu : undefined,
                    maxBuoc: Math.max(1, Math.min(8, Number(body.maxBuoc) || 5)),
                    taiAnh: body.taiAnh === true,
                    dungOpenRouterFallback: body.dungOpenRouterFallback === true,
                    nguon: 'giao_dien'
                });
                return sendJson(res, 200, { ok: true, url: kq.url });
            } catch (e) {
                if (e instanceof ExplorerError) throw new HttpError(e.status, e.message);
                throw e;
            }
        }
        if (method === 'POST' && route === '/api/explorer/stop') {
            return sendJson(res, 200, { ok: true, stopped: quanLyExplorer().dung() });
        }

        if (method === 'PUT' && route === '/api/config') {
            const config = saveConfig(await readBody(req));
            bus.emit('config', config);
            bus.emit('ai');
            if (config.khoFile?.enabled) henLapChiMuc(500);
            dongBoCauHinhTrang(layTrangZalo?.()).catch(() => {});
            const localAi = await apDungCauHinhMoi().catch(() => trangThaiLocalAi(config));
            bus.emit('local-ai', localAi);
            return sendJson(res, 200, { config, localAi });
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

        if (method === 'GET' && route === '/api/local-ai') {
            return sendJson(res, 200, { localAi: trangThaiLocalAi(loadConfig()) });
        }
        if (method === 'POST' && route === '/api/local-ai/pause') {
            const body = await readBody(req).catch(() => ({}));
            const cur = loadConfig();
            const paused = typeof body?.paused === 'boolean' ? body.paused : !cur.localAi?.tamDungThuCong;
            const config = saveConfig({ localAi: { tamDungThuCong: paused } });
            if (paused) await epTatServer().catch(() => false);
            const localAi = await apDungCauHinhMoi().catch(() => trangThaiLocalAi(config));
            bus.emit('config', config);
            bus.emit('local-ai', localAi);
            return sendJson(res, 200, { config, localAi });
        }
        if (method === 'POST' && route === '/api/local-ai/unload') {
            const unloaded = await epTatServer();
            const localAi = trangThaiLocalAi(loadConfig());
            bus.emit('local-ai', localAi);
            return sendJson(res, 200, { unloaded, localAi });
        }
        if (method === 'POST' && route === '/api/local-ai/drain') {
            const result = await epXaHangDoiBu();
            const localAi = trangThaiLocalAi(loadConfig());
            bus.emit('local-ai', localAi);
            return sendJson(res, 200, { ok: true, result, localAi });
        }
        if (method === 'POST' && route === '/api/local-ai/test') {
            const body = await readBody(req).catch(() => ({}));
            const cur = loadConfig();
            const model = typeof body?.model === 'string' && MODEL_ID.test(body.model.trim())
                ? body.model.trim()
                : (cur.localAi?.model || 'bonsai-2.5-27b');
            return sendJson(res, 200, await testConnection(model));
        }

        if (method === 'POST' && route === '/api/tasks') {
            return sendJson(res, 201, { task: createTask(await readBody(req), { type: 'manual' }) });
        }

        // Gộp nhiều việc cũ: AI tổng hợp nội dung, xoá toàn bộ việc cũ và tạo 1 việc mới
        if (method === 'POST' && route === '/api/tasks/merge') {
            const { ids } = await readBody(req);
            if (!Array.isArray(ids) || ids.length < 2 || ids.length > 15 || !ids.every(x => typeof x === 'string' && /^[0-9a-f-]{36}$/i.test(x.trim()))) {
                throw new HttpError(400, 'Chọn 2–15 công việc hợp lệ để gộp');
            }
            return sendJson(res, 200, await gopCongViecBangAI(ids.map(x => x.trim())));
        }

        // Tự động dọn dẹp các sự kiện đã kết thúc
        if (method === 'POST' && route === '/api/events/cleanup') {
            const { quetVaXoaSuKienKetThuc } = await import('./sukien.js');
            const r = quetVaXoaSuKienKetThuc(new Date(), loadConfig());
            return sendJson(res, 200, { ok: true, daXoa: r.daXoa });
        }

        const taskMatch = route.match(TASK_PATH);
        if (taskMatch && method === 'PATCH') {
            const body = await readBody(req);
            const { hoanThanhCon, ...patch } = body;
            const prevParentId = listTasks().find(x => x.id === taskMatch[1])?.parentId || null;
            const task = updateTask(taskMatch[1], patch, { boiNguoiDung: true, hoanThanhCon: Boolean(hoanThanhCon) });
            const relatedParentId = task.parentId || prevParentId;
            const parent = relatedParentId ? listTasks().find(t => t.id === relatedParentId) || null : null;
            return sendJson(res, 200, {
                task,
                ...(parent ? { parent } : {}),
                ...(hoanThanhCon ? { children: listTasks().filter(t => t.parentId === task.id) } : {})
            });
        }
        if (taskMatch && method === 'DELETE') {
            const cascade = url.searchParams.get('cascade') === '1';
            const prevParentId = listTasks().find(x => x.id === taskMatch[1])?.parentId || null;
            const { deletedIds } = deleteTask(taskMatch[1], { xoaViecCon: cascade });
            const parent = prevParentId ? listTasks().find(t => t.id === prevParentId) || null : null;
            return sendJson(res, 200, parent ? { ok: true, deletedIds, parent } : { ok: true, deletedIds });
        }

        // Nút "Soạn chi tiết": AI đọc lại hội thoại + tài liệu cho một công việc
        const detailsMatch = route.match(TASK_DETAILS_PATH);
        if (detailsMatch && method === 'POST') {
            const updated = await soanChiTiet(detailsMatch[1], { thuCong: true });
            const deletedIds = updated && updated.id !== detailsMatch[1]
                ? (updated.source?.mergedIds || updated.source?.mergedFrom?.map(x => x.id) || [detailsMatch[1]])
                : [];
            return sendJson(res, 200, { task: updated, deletedIds });
        }

        // Tạo công việc con trực tiếp dưới một công việc lớn
        const subtasksMatch = route.match(TASK_SUBTASKS_PATH);
        if (subtasksMatch && method === 'POST') {
            const parentId = subtasksMatch[1];
            const body = await readBody(req);
            const task = createTask({ ...body, parentId }, { type: 'manual' });
            const parent = listTasks().find(t => t.id === parentId) || null;
            return sendJson(res, 201, { task, parent });
        }

        // AI gợi ý và tạo các công việc con từ một công việc lớn
        const subtasksAiMatch = route.match(TASK_SUBTASKS_AI_PATH);
        if (subtasksAiMatch && method === 'POST') {
            const result = await tachViecConBangAI(subtasksAiMatch[1]);
            return sendJson(res, 201, result);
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
        if (method === 'GET' && route === '/api/recalls/camdoc') {
            return sendJson(res, 200, { ok: true, items: layThuHoiCamDoc() });
        }
        if (method === 'DELETE' && route === '/api/recalls/camdoc') {
            return sendJson(res, 200, xoaThuHoiCamDoc());
        }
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
            const gioiHan = Math.max(1, Math.min(Number(q.get('limit')) || 50, 200));
            const offset = Math.max(0, Math.floor(Number(q.get('offset')) || 0));
            const kq = kho.timTin({
                doanChat: chu('chat', 200), nguoiGui: chu('nguoi', 200), tuKhoa: chu('q', 200), tu, den,
                chiKhan: q.get('khan') === '1', chiThuHoi: q.get('thuhoi') === '1', chiAnh: q.get('anh') === '1',
                offset, gioiHan,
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
            return sendJson(res, 200, { ...q, traLoi: khoAnToan(() => kho.cacTinTraLoi(q.goc.ma, 20), []) });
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
                const prefix = ma.toLowerCase();
                let ds = listTasks().filter(t => t.id.startsWith(prefix));
                if (!ds.length) {
                    ds = listTasks().filter(t =>
                        (t.source?.mergedIds || []).some(id => String(id).startsWith(prefix))
                        || (t.source?.mergedFrom || []).some(m => String(m.id || '').startsWith(prefix)));
                }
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
            const gioiHan = Math.max(1, Math.min(Number(q.get('limit')) || 30, 200));
            const offset = Math.max(0, Math.floor(Number(q.get('offset')) || 0));
            const baoGomRac = q.get('rac') === '1' || q.get('rac') === 'true' || chu('tt', 20) === 'rac';
            const kq = timFile({
                tuKhoa: chu('q', 200), doanChat: chu('chat', 200), nguon: chu('nguon', 20), trangThai: chu('tt', 20),
                loai: chu('loai', 20),
                chiThuHoi: q.get('thuhoi') === '1' || q.get('thuhoi') === 'true',
                chiUuTien: q.get('uutien') === '1' || q.get('uutien') === 'true',
                sapXep: chu('sort', 20) === 'uu_tien' ? 'uu_tien' : 'moi',
                baoGomRac,
                offset, gioiHan, boQuaChat: loadConfig().camDoc
            });
            return sendJson(res, 200, { ...kq, thongKe: thongKeFile() });
        }
        if (method === 'POST' && route === '/api/files/mark-junk') {
            const { ma, laRac } = await readBody(req);
            const updated = datRacFile(ma, laRac !== false);
            if (!updated) throw new HttpError(404, 'Không tìm thấy file');
            const { chu, ...thongTin } = updated;
            return sendJson(res, 200, { ok: true, ma: updated.ma, trangThai: updated.trangThai, file: thongTin });
        }
        if (method === 'POST' && route === '/api/files/trash/collect') {
            const body = await readBody(req).catch(() => ({}));
            const kieu = body.kieu === 'loi' ? 'loi' : 'khong_chu';
            return sendJson(res, 200, { ok: true, ...gomKhongQuanTrongVaoRac({ kieu }), thongKe: thongKeFile() });
        }
        if (method === 'POST' && route === '/api/files/trash/restore-all') {
            return sendJson(res, 200, { ok: true, ...khoiPhucTatCaRac(), thongKe: thongKeFile() });
        }
        if (method === 'POST' && route === '/api/files/trash/empty') {
            return sendJson(res, 200, { ok: true, ...donSachMucRac(), thongKe: thongKeFile() });
        }
        if (method === 'POST' && route === '/api/files/rescan') {
            return sendJson(res, 200, await quetVaLap());
        }
        if (method === 'POST' && route === '/api/files/reread-all') {
            const body = await readBody(req).catch(() => ({}));
            const phamVi = ['chua_vision', 'khong_chu_va_loi', 'tat_ca'].includes(body.phamVi) ? body.phamVi : 'chua_vision';
            return sendJson(res, 200, { ok: true, ...docLaiTatCa({ phamVi, baoGomRac: body.baoGomRac === true }) });
        }
        // Khu cách ly (src/cachly.js): file dễ chạy mã tải từ Zalo — chỉ ra Kho file khi Chủ nhân xác nhận
        if (method === 'GET' && route === '/api/cach-ly') {
            return sendJson(res, 200, danhSachCachLy());
        }
        const cachLyMatch = route.match(CACH_LY_PATH);
        if (cachLyMatch && method === 'POST') {
            const [, id, viec] = cachLyMatch;
            if (viec === 'quet') return sendJson(res, 200, { muc: await quetLaiCachLy(id) });
            if (viec === 'xoa') return sendJson(res, 200, { muc: xoaCachLy(id) });
            const { chapNhanNghiNgo } = await readBody(req);
            return sendJson(res, 200, await xacNhanCachLy(id, { chapNhanNghiNgo: chapNhanNghiNgo === true }));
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
            if (method === 'DELETE' && !viec) {
                const del = xoaVinhVienFile(id);
                if (!del) throw new HttpError(404, 'Không tìm thấy file');
                return sendJson(res, 200, { ok: true, ...del, thongKe: thongKeFile() });
            }
            // Ảnh trong Kho file (ảnh gửi kèm câu hỏi trợ lý, ảnh trong tin) — chỉ đuôi ảnh, đường dẫn đã kiểm trong data/
            if (method === 'GET' && viec === 'anh') {
                let anhData;
                try {
                    anhData = docAnhKho(id, { maxMB: 25 });
                } catch (e) {
                    if (e?.code === 'ENOENT') throw new HttpError(404, 'File ảnh không còn trên ổ đĩa');
                    throw new HttpError(e?.status || 400, e.message);
                }
                const { file: fa, mime, b64 } = anhData;
                const buf = Buffer.from(b64, 'base64');
                const download = url.searchParams.get('download') === '1';
                const ext = String(fa.duoi || 'png').toLowerCase().replace(/[^a-z0-9]/g, '') || 'png';
                res.writeHead(200, {
                    'Content-Type': mime,
                    'Content-Length': buf.length,
                    'X-Content-Type-Options': 'nosniff',
                    'Cache-Control': 'private, max-age=86400',
                    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="anh-${fa.ma}.${ext}"`
                });
                return res.end(buf);
            }
            if (method === 'POST' && viec === 'reveal') {
                moThuMucChua(id);
                return sendJson(res, 200, { ok: true });
            }
            if (method === 'POST' && viec === 'reread') {
                const { chu, ...thongTin } = docLai(id);
                return sendJson(res, 200, { file: thongTin });
            }
            if (method === 'POST' && viec === 'priority') {
                const body = await readBody(req).catch(() => ({}));
                const muc = body.muc !== undefined ? Number(body.muc) : (f.uuTienThuCong >= 2 ? 0 : 2);
                if (![-1, 0, 2].includes(muc)) throw new HttpError(400, 'Mức ưu tiên không hợp lệ (-1, 0, 2)');
                const { chu, ...thongTin } = datUuTienFile(id, muc);
                return sendJson(res, 200, { ok: true, file: thongTin });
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
            const kq = await taoBanTin({ buoi: buoi === 'toi' ? 'toi' : buoi === 'sang' ? 'sang' : (new Date().getHours() < 15 ? 'sang' : 'toi'), thuCong: true });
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
            const body = await readBody(req, MAX_ASK_BODY_BYTES);
            const phien = typeof body.phien === 'string' && /^[0-9a-f-]{36}$/.test(body.phien) ? body.phien : null;
            const dsAnh = body.anh === undefined ? [] : body.anh;
            if (!Array.isArray(dsAnh) || dsAnh.length > MAX_ANH_HOI) throw new HttpError(400, `Gửi tối đa ${MAX_ANH_HOI} ảnh mỗi câu hỏi`);
            if (!dsAnh.every(a => a && typeof a === 'object' && typeof a.b64 === 'string' && typeof a.mime === 'string')) throw new HttpError(400, 'Ảnh không hợp lệ');
            // Ảnh lưu vào Kho file trước (data/files/tro_ly) → trợ lý trích được [F:số], hỏi lại sau được
            const anh = dsAnh.map(a => luuAnhTroLy({ ten: typeof a.ten === 'string' ? a.ten : '', mime: a.mime, b64: a.b64 }));
            const kq = await hoiTroLy({ cauHoi: typeof body.cau_hoi === 'string' ? body.cau_hoi : '', phienId: phien, anh });
            return sendJson(res, 200, { ...kq, hanhDong: danhSachHanhDong({ phien: kq.phienId }) });
        }
        const stopMatch = route.match(STOP_PATH);
        if (stopMatch && method === 'POST') {
            return sendJson(res, 200, { dung: dungTroLy(stopMatch[1]) });
        }

        // Hồ sơ "về bạn" / "ai là ai" (src/hoso.js) — sửa tay; gợi ý từ tin nhắn thành thẻ chờ duyệt
        if (method === 'GET' && route === '/api/ho-so') {
            return sendJson(res, 200, { items: listHoSo() });
        }
        if (method === 'POST' && route === '/api/ho-so') {
            return sendJson(res, 201, themHoSo(await readBody(req), 'tay'));
        }
        if (method === 'POST' && route === '/api/ho-so/goi-y') {
            return sendJson(res, 200, await goiYHoSo());
        }
        const hoSoMatch = route.match(HO_SO_PATH);
        if (hoSoMatch && method === 'PUT') {
            return sendJson(res, 200, { muc: suaHoSo(Number(hoSoMatch[1]), await readBody(req)) });
        }
        if (hoSoMatch && method === 'DELETE') {
            xoaHoSo(Number(hoSoMatch[1]));
            return sendJson(res, 200, { ok: true });
        }
        // DOM Watchdog: theo dõi sức khỏe bộ chọn DOM của Zalo Web
        if (method === 'GET' && route === '/api/dom-watchdog') {
            return sendJson(res, 200, layBaoCaoDOMWatchdog());
        }
        if (method === 'POST' && route === '/api/dom-watchdog/check') {
            const report = await kiemTraSucKhoeDOM(layTrangZalo?.());
            return sendJson(res, 200, report);
        }

        // Câu hỏi trắc nghiệm nhanh ("tôi là ai", lớp, tổ, nhóm, tham gia sự kiện)
        if (method === 'GET' && route === '/api/quiz') {
            return sendJson(res, 200, layTrangThaiTracNghiem());
        }
        if (method === 'POST' && route === '/api/quiz/refresh') {
            return sendJson(res, 200, lamMoiCauHoi());
        }
        const quizMatch = route.match(QUIZ_ANSWER_PATH);
        if (quizMatch && method === 'POST') {
            let id;
            try { id = decodeURIComponent(quizMatch[1]); } catch { throw new HttpError(400, 'Mã câu hỏi không hợp lệ'); }
            return sendJson(res, 200, traLoiCauHoi(id, await readBody(req)));
        }
        // Hệ manh mối 2 pha (src/manhmoi.js)
        if (method === 'GET' && route === '/api/manh-moi') {
            const urlObj = new URL(req.url, 'http://localhost');
            return sendJson(res, 200, {
                items: dsManhMoi({
                    trangThai: urlObj.searchParams.get('trangThai') || 'tat_ca',
                    tuKhoa: urlObj.searchParams.get('tuKhoa') || '',
                    gioiHan: Number(urlObj.searchParams.get('gioiHan')) || 50
                }),
                thongKe: thongKeManhMoi()
            });
        }
        const mmMatch = route.match(/^\/api\/manh-moi\/([a-f0-9-]{6,36})\/action$/i);
        if (mmMatch && method === 'POST') {
            const b = await readBody(req);
            const r = xuLyManhMoiThuCong(mmMatch[1], b.hanhDong || b.action, { ghiChu: b.ghiChu || '' });
            if (!r.ok) throw new HttpError(400, r.error || 'Không xử lý được manh mối');
            return sendJson(res, 200, r);
        }
        // Góc ôn thi (src/onthi.js)
        if (method === 'GET' && route === '/api/on-thi') {
            return sendJson(res, 200, tomTatOnThi());
        }
        const onThiCau = route.match(ON_THI_CAU_PATH);
        if (onThiCau && method === 'PUT') {
            return sendJson(res, 200, { cauHoi: suaCauHoi(Number(onThiCau[1]), await readBody(req)) });
        }
        if (onThiCau && method === 'DELETE') {
            xoaCauHoi(Number(onThiCau[1]));
            return sendJson(res, 200, { ok: true });
        }
        const onThi = route.match(ON_THI_PATH);
        if (onThi) {
            const [, viecId, phan] = onThi;
            if (!phan && method === 'GET') return sendJson(res, 200, chiTietOnThi(viecId));
            if (!phan && method === 'PUT') return sendJson(res, 200, { baiThi: suaOnThi(viecId, await readBody(req)) });
            if (phan === 'ke-hoach' && method === 'POST') {
                const b = await readBody(req);
                return sendJson(res, 200, await lenKeHoachOn(viecId, { gio: b.gio, soBuoi: b.soBuoi }));
            }
            if (phan === 'cau-hoi/soan' && method === 'POST') {
                const b = await readBody(req);
                return sendJson(res, 200, await soanCauHoi(viecId, { soCau: b.soCau }));
            }
            if (phan === 'cau-hoi' && method === 'POST') return sendJson(res, 201, { cauHoi: themCauHoi(viecId, await readBody(req)) });
            if (phan === 'ket-qua' && method === 'POST') return sendJson(res, 200, ghiKetQua(viecId, (await readBody(req)).ketQua));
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

        // Trình duyệt của bot: Edge có bản vá đang chờ không + nút khởi động lại (src/khoidonglai.js)
        if (method === 'GET' && route === '/api/trinh-duyet') {
            return sendJson(res, 200, { edge: trangThaiEdge() });
        }
        if (method === 'POST' && route === '/api/trinh-duyet/khoi-dong-lai') {
            try {
                return sendJson(res, 202, yeuCauKhoiDongLai('bạn bấm trong giao diện'));
            } catch (e) {
                throw new HttpError(e.status || 409, e.message);
            }
        }

        // Ngày lễ & kỳ nghỉ trong năm theo vị trí người dùng
        if (method === 'GET' && route === '/api/holidays') {
            const q = url.searchParams;
            const vt = layViTriNguoiDung();
            const nam = Number(q.get('nam')) || new Date().getFullYear();
            const quocGia = (q.get('quocGia') || vt.quocGia || 'VN').toUpperCase();
            const tinhThanh = q.get('tinhThanh') ?? vt.tinhThanh ?? '';
            return sendJson(res, 200, {
                viTri: vt,
                nam,
                holidays: tinhNgayLeTrongNam(nam, { quocGia, tinhThanh }),
                sapToi: layNgayLeSapToi(60)
            });
        }
        if (method === 'POST' && route === '/api/holidays/sync') {
            const body = await readBody(req);
            const nam = body.nam ? Number(body.nam) : null;
            const quocGia = body.quocGia ? String(body.quocGia) : null;
            const tinhThanh = body.tinhThanh !== undefined ? String(body.tinhThanh) : null;
            const ghiDe = body.ghiDe === true;
            const ketQua = dongBoNgayLeVaoLich({ nam, quocGia, tinhThanh, ghiDe, silent: false });
            return sendJson(res, 200, { ok: true, ketQua });
        }

        // Giám sát kết nối Internet (src/ketnoimang.js)
        if (method === 'GET' && route === '/api/network') {
            return sendJson(res, 200, { mang: layTrangThaiMang() });
        }
        if (method === 'POST' && route === '/api/network/check') {
            return sendJson(res, 200, { mang: await kiemTraMangNgay({ buoc: true }) });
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
