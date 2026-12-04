// App nhỏ độc lập: Bonsai Web Explorer — cho link để xem trực tiếp Bonsai điều khiển sandbox ZaloBot khám phá trang.
// Chạy riêng: npm run explorer  (hoặc node tools/web_explorer.js --open). Trong bot: Giao diện → 🧭 Khám phá web (/explorer).
// Không mở Zalo Web, không đụng user_data/.
//
// Bảo mật giống giao diện bot (src/server.js): chỉ nghe 127.0.0.1; kiểm Host (chống DNS rebinding); cookie phiên ngẫu nhiên
// HttpOnly + SameSite=Strict cấp khi mở trang; /api/* phải có cookie, không nhận yêu cầu từ trang web khác (Sec-Fetch-Site /
// Origin) và chỉ nhận JSON (form / text từ trang lạ bị từ chối → trang lạ không bấm "Khám phá" hộ được); CSP không cho script
// nội tuyến. Link được kiểm (http/https cổng 80/443, không địa chỉ nội bộ) trước khi mở sandbox.

import '../src/env.js';
import fs from 'fs';
import path from 'path';
import http from 'http';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { logger } from '../src/logger.js';
import { khamPhaWebVoiBonsai } from '../src/troly/bonsai_explorer.js';
import { taoQuanLyExplorer } from '../src/troly/explorer_phien.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '../public');
const TEP_TINH = new Map([
    ['/', ['explorer.html', 'text/html; charset=utf-8']],
    ['/explorer', ['explorer.html', 'text/html; charset=utf-8']],
    ['/explorer.js', ['explorer.js', 'text/javascript; charset=utf-8']],
    ['/explorer.css', ['explorer.css', 'text/css; charset=utf-8']]
]);
const COOKIE = 'zb_explorer';
const MAX_BODY_BYTES = 32768;
const HEADER_AN_TOAN = {
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
};

function sendJson(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
    const chunks = [];
    let total = 0;
    for await (const c of req) {
        total += c.length;
        if (total > MAX_BODY_BYTES) throw Object.assign(new Error('Dữ liệu gửi lên quá lớn'), { status: 413 });
        chunks.push(c);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    if (!raw) return {};
    try {
        const body = JSON.parse(raw);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('not object');
        return body;
    } catch {
        throw Object.assign(new Error('JSON không hợp lệ'), { status: 400 });
    }
}

const docCookie = (req, ten) => {
    for (const p of String(req.headers.cookie || '').split(';')) {
        const i = p.indexOf('=');
        if (i > -1 && p.slice(0, i).trim() === ten) return p.slice(i + 1).trim();
    }
    return null;
};
const bangNhau = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * @param {{ port?: number, open?: boolean, quyetDinhFn?: Function, moSandboxFn?: Function }} [tuyChon]  quyetDinhFn / moSandboxFn: chỉ test
 */
export async function startExplorerServer({ port = 3949, open = false, quyetDinhFn = null, moSandboxFn = null } = {}) {
    const token = crypto.randomBytes(32).toString('hex');
    let hostHopLe = new Set();
    let originHopLe = new Set();
    const quanLy = taoQuanLyExplorer({
        khamPhaFn: (o) => khamPhaWebVoiBonsai({ ...o, ...(quyetDinhFn ? { quyetDinhFn } : {}), ...(moSandboxFn ? { moSandboxFn } : {}) })
    });

    const server = http.createServer(async (req, res) => {
        for (const [k, v] of Object.entries(HEADER_AN_TOAN)) res.setHeader(k, v);
        try {
            if (!hostHopLe.has(req.headers.host)) return sendJson(res, 403, { error: 'Host không hợp lệ' });
            const pathname = new URL(req.url || '/', `http://${req.headers.host}`).pathname;

            const tep = TEP_TINH.get(pathname);
            if (tep && req.method === 'GET') {
                const noiDung = fs.readFileSync(path.join(PUBLIC_DIR, tep[0]));
                const them = tep[0] === 'explorer.html' ? { 'Set-Cookie': `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/` } : {};
                res.writeHead(200, { 'Content-Type': tep[1], ...them });
                return res.end(noiDung);
            }
            if (!pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Không tìm thấy đường dẫn' });

            const site = req.headers['sec-fetch-site'];
            if (site && site !== 'same-origin' && site !== 'none') return sendJson(res, 403, { error: 'Yêu cầu từ trang web khác bị chặn' });
            if (!bangNhau(docCookie(req, COOKIE), token)) return sendJson(res, 401, { error: 'Phiên không hợp lệ, hãy tải lại trang' });
            if (req.method !== 'GET') {
                if (req.headers.origin && !originHopLe.has(req.headers.origin)) return sendJson(res, 403, { error: 'Origin không hợp lệ' });
                if (!String(req.headers['content-type'] || '').startsWith('application/json')) return sendJson(res, 415, { error: 'Chỉ nhận dữ liệu JSON' });
            }

            if (req.method === 'GET' && pathname === '/api/explorer/status') {
                return sendJson(res, 200, { ...quanLy.trangThai(), trongBot: false });
            }
            if (req.method === 'GET' && pathname === '/api/explorer/events') {
                if (!quanLy.themNguoiXem(req, res)) return sendJson(res, 429, { error: 'Quá nhiều trang đang xem' });
                return;
            }
            if (req.method === 'POST' && pathname === '/api/explorer/start') {
                const body = await readJsonBody(req);
                const kq = quanLy.batDau({
                    url: body.url,
                    mucTieu: typeof body.mucTieu === 'string' ? body.mucTieu : undefined,
                    maxBuoc: Math.max(1, Math.min(8, Number(body.maxBuoc) || 5)),
                    taiAnh: body.taiAnh === true,
                    dungOpenRouterFallback: body.dungOpenRouterFallback === true,
                    nguon: 'app'
                });
                return sendJson(res, 200, { ok: true, url: kq.url });
            }
            if (req.method === 'POST' && pathname === '/api/explorer/stop') {
                return sendJson(res, 200, { ok: true, stopped: quanLy.dung() });
            }
            return sendJson(res, 404, { error: 'Không tìm thấy đường dẫn' });
        } catch (e) {
            if (res.headersSent) return res.end();
            const status = e.status || 500;
            if (status >= 500) logger.error('[Explorer] Lỗi máy chủ', e.message);
            return sendJson(res, status, { error: status >= 500 ? 'Lỗi máy chủ' : e.message });
        }
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
    });
    const boundPort = server.address().port;
    hostHopLe = new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`]);
    originHopLe = new Set([...hostHopLe].map(h => `http://${h}`));
    const baseUrl = `http://127.0.0.1:${boundPort}`;
    logger.info(`[Explorer] 🧭 Giao diện Bonsai Web Explorer sẵn sàng tại ${baseUrl}`);

    if (open && process.platform === 'win32') {
        execFile('cmd.exe', ['/c', 'start', '', baseUrl], { timeout: 5000 }).unref?.();
    }

    return {
        server,
        port: boundPort,
        url: baseUrl,
        quanLy,
        close: async () => {
            quanLy.dong();
            await new Promise(r => server.close(() => r()));
        }
    };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
    const args = process.argv.slice(2);
    const open = args.includes('--open');
    const portArg = args.find(a => a.startsWith('--port='));
    const port = portArg ? Number(portArg.split('=')[1]) : 3949;
    const srv = await startExplorerServer({ port, open });
    console.log(`\n🧭 Bonsai Web Explorer đang chạy tại: ${srv.url}`);
    console.log('Nhấn Ctrl+C để thoát.\n');
    const shutdown = async () => { await srv.close(); process.exit(0); };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
}
