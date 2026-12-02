import dns from 'dns';
import net from 'net';
import { createRequire } from 'module';
import { logger } from '../logger.js';
import { dauHieuTrang, dauHieuMa, maTrongHtml, gopDauHieu, loaiONhap, moTaDauHieu, chuaLenhChoAI } from './linkdoc.js';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const SANDBOX_TOTAL_TIMEOUT_MS = 20000;
const NAV_TIMEOUT_MS = 12000;
const DNS_TIMEOUT_MS = 2500;
const CLOSE_TIMEOUT_MS = 2500;
const SETTLE_MS = 1300;
const MAX_REDIRECT_HOPS = 5;
const MAX_CHU_TRANG = 15000;
const MAX_CHU_DOM = 300000;
const MAX_DATA_URL_BYTES = 65536;
const MB = 1048576;
// Giới hạn mỗi tài nguyên (đếm SAU giải nén) + cả trang — chống bom gzip / trang khổng lồ, tiết kiệm dữ liệu mạng
const GIOI_HAN_BYTE = { document: 3 * MB, subdocument: 2 * MB, script: 3 * MB, xhr: 2 * MB, fetch: 2 * MB, stylesheet: MB, other: MB };
const MAX_TONG_BYTE = 15 * MB;
const MAX_REQUEST = 150;
// Phiên KHÁM PHÁ (nhiều bước, có thể bật ảnh) cần hạn mức riêng: trước 29/11 dùng chung 15 MB của một lần đọc trang nên trang
// nặng (openrouter.ai/models + ảnh) hết hạn mức giữa chừng → trang chính bị chặn → Edge hiện trang lỗi chrome-error:// → báo nhầm
// "Chỉ đọc link http / https".
const KHAM_PHA_MAX_REQUEST = 900;
const KHAM_PHA_MAX_MB = 40;
const KHAM_PHA_MAX_MB_ANH = 80;
const MAX_QUET_MA = MB;   // chỉ soi 1 MB đầu của mỗi script / HTML tìm dấu hiệu độc

// Ảnh / phông / media / beacon... không cần để đọc chữ → chặn (bớt dữ liệu mạng, bớt điểm theo dõi)
const BLOCKED_RESOURCE_TYPES = new Set([
    'image', 'media', 'font', 'websocket', 'eventsource', 'manifest', 'texttrack', 'ping', 'cspviolationreport'
]);

const UNSAFE_MIME_RE = /^(?:application\/(?:octet-stream|x-msdownload|x-msdos-program|x-executable|x-dosexec|x-sh|x-bat|zip|x-zip-compressed|x-rar-compressed|x-7z-compressed|x-tar|gzip|vnd\.microsoft\.portable-executable|vnd\.android\.package-archive)|video\/|audio\/)/i;
const TAP_TIN_RE = /msdownload|x-msdos|x-executable|x-dosexec|portable-executable|android\.package|x-sh\b|x-bat|zip|rar|7z|x-tar|gzip|octet-stream/i;
const MA_TRANG_RE = /javascript|ecmascript|html/i;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let sandboxMutex = Promise.resolve();
function chayTuanTuSandbox(fn) {
    const p = sandboxMutex.then(fn, fn);
    sandboxMutex = p.catch(() => {});
    return p;
}

/**
 * Phân giải DNS có timeout cứng (tối đa timeoutMs) — kiểm sớm để báo lỗi rõ. Lần kiểm QUYẾT ĐỊNH nằm ở lúc kết nối
 * (taiMotLan trong web.js tra DNS và kiểm IP ngay khi nối) nên đổi DNS giữa chừng (rebinding) cũng không lọt.
 * @returns {Promise<{ address: string, family: number }[]>}
 */
export function lookupAnToanAsync(host, timeoutMs = DNS_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
        let xong = false;
        const timer = setTimeout(() => {
            if (xong) return;
            xong = true;
            reject(Object.assign(new Error(`Quá thời gian phân giải tên miền (${timeoutMs}ms)`), { code: 'DNS_TIMEOUT' }));
        }, timeoutMs);
        dns.lookup(host, { all: true }, (err, addrs) => {
            if (xong) return;
            xong = true;
            clearTimeout(timer);
            if (err) return reject(err);
            resolve(Array.isArray(addrs) ? addrs : []);
        });
    });
}

async function dongNhanh(promise, ms = CLOSE_TIMEOUT_MS) {
    if (!promise) return;
    let t;
    try {
        await Promise.race([
            Promise.resolve(promise).catch(() => {}),
            new Promise((r) => { t = setTimeout(r, ms); })
        ]);
    } finally {
        clearTimeout(t);
    }
}

const DESKTOP_VIEWPORTS = [
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1536, height: 864 },
    { width: 1280, height: 800 }
];

function taoHoSoGia({ channel, version }) {
    const major = (String(version || '').match(/^(\d+)/) || [])[1] || '136';
    const isEdge = channel === 'msedge';
    const userAgent = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36${isEdge ? ` Edg/${major}.0.0.0` : ''}`;
    const vp = DESKTOP_VIEWPORTS[Math.floor(Math.random() * DESKTOP_VIEWPORTS.length)];
    return {
        userAgent,
        locale: 'vi-VN',
        timezoneId: 'Asia/Ho_Chi_Minh',
        viewport: vp,
        screen: { width: vp.width, height: vp.height },
        deviceScaleFactor: 1,
        colorScheme: 'light',
        hasTouch: false,
        isMobile: false,
        extraHTTPHeaders: {
            'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7',
            'Upgrade-Insecure-Requests': '1',
            'DNT': '1'
        }
    };
}

/**
 * "Hố đen": proxy giả trên 127.0.0.1 — trình duyệt sandbox được trỏ proxy vào đây nên MỌI kết nối nó tự mở
 * (không đi qua bộ lọc route: WebRTC TURN/TCP, dịch vụ nền của Edge...) đều đâm vào đây, bị ghi lại rồi đóng.
 * Trình duyệt vì thế không tự ra mạng được: chỉ bộ tải của bot (đã kiểm DNS / IP) mới lấy dữ liệu từ Internet.
 */
async function moHoDen() {
    const thu = [];
    const ketNoi = new Set();
    const srv = net.createServer((s) => {
        ketNoi.add(s);
        s.on('close', () => ketNoi.delete(s));
        s.on('error', () => {});
        s.setTimeout(3000, () => s.destroy());
        s.once('data', (d) => {
            const dong = String(d).split('\r\n')[0].slice(0, 300);
            const m = dong.match(/^CONNECT\s+(\S+)/i) || dong.match(/^[A-Z]+\s+[a-z]+:\/\/([^/\s]+)/i);
            if (m && thu.length < 100) thu.push(m[1]);
            s.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
        });
    });
    await new Promise((resolve, reject) => { srv.once('error', reject); srv.listen(0, '127.0.0.1', resolve); });
    return {
        cong: srv.address().port,
        thu,
        dong: async () => {
            for (const s of ketNoi) s.destroy();
            await new Promise(r => srv.close(() => r()));
        }
    };
}

async function khoiChayTrinhDuyetCoLap(congHoDen) {
    const channels = [...new Set([process.env.BROWSER_CHANNEL || undefined, undefined, 'msedge'])];
    const args = [
        '--disable-extensions',
        '--disable-sync',
        '--disable-background-networking',
        '--disable-component-update',
        '--disable-default-apps',
        '--no-first-run',
        '--mute-audio',
        '--disable-gpu',
        '--disable-3d-apis',
        '--disable-notifications',
        '--deny-permission-prompts',
        '--no-pings',
        '--block-new-web-contents',
        // Không cho trình duyệt tự ra mạng: mọi kết nối không qua bộ lọc đều vào "hố đen" (kể cả 127.0.0.1)
        `--proxy-server=http://127.0.0.1:${congHoDen}`,
        '--proxy-bypass-list=<-loopback>',
        '--webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--force-webrtc-ip-handling-policy',
        '--host-resolver-rules=MAP localhost 0.0.0.0, MAP *.localhost 0.0.0.0, MAP *.local 0.0.0.0, MAP *.internal 0.0.0.0, MAP *.lan 0.0.0.0, MAP *.home.arpa 0.0.0.0, MAP *.ts.net 0.0.0.0',
        // Tắt JIT của V8 (lỗ hổng trình duyệt hay nhắm vào JIT) + giới hạn RAM mỗi trang
        '--js-flags=--jitless --max-old-space-size=256',
        '--disable-blink-features=AutomationControlled'
    ];
    let lastErr = null;
    for (const channel of channels) {
        try {
            const browser = await chromium.launch({
                ...(channel ? { channel } : {}),
                headless: true,
                timeout: 10000,
                chromiumSandbox: true,
                ignoreDefaultArgs: ['--enable-automation'],
                args
            });
            return { browser, channel: channel || 'chromium' };
        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('Không khởi động được trình duyệt sandbox');
}

function chuanHoaChuTrang(text) {
    return String(text || '')
        .replace(/\r/g, '')
        .replace(/[ \t ]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Header Node → header cho route.fulfill (Set-Cookie nhiều dòng nối bằng \n, còn lại nối bằng dấu phẩy) */
function headerChoTrinhDuyet(h) {
    const ra = {};
    for (const [k, v] of Object.entries(h || {})) {
        if (v == null) continue;
        ra[k] = Array.isArray(v) ? v.join(k === 'set-cookie' ? '\n' : ', ') : String(v);
    }
    return ra;
}

const tenTepTai = (disp, urlObj) => {
    const m = String(disp || '').match(/filename\*?=(?:utf-8'')?["']?([^"';]+)/i);
    if (m) { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }
    try { return decodeURIComponent((urlObj?.pathname || '').split('/').pop() || ''); } catch { return ''; }
};

const laIpChu = (h) => net.isIP(String(h || '').replace(/^\[|\]$/g, '')) > 0;
/** "host:cổng" / "[v6]:cổng" (dòng CONNECT ở hố đen) → host */
const hostCua = (hp) => {
    const s = String(hp || '');
    const m = s.match(/^\[([^\]]+)\](?::\d+)?$/) || s.match(/^([^:]+)(?::\d+)?$/);
    return m ? m[1] : s;
};
/** Link trỏ vào máy này / mạng LAN (IP nội bộ hoặc tên kiểu localhost, *.local...) */
function laDiaChiNoiBo(href, laIpNoiBo) {
    try {
        const h = new URL(href).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
        return (net.isIP(h) > 0 && laIpNoiBo(h)) || /^(?:localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa)$/i.test(h);
    } catch { return false; }
}

/**
 * Mở URL bằng trình duyệt Chromium / Edge sandbox cô lập (hồ sơ tạm, không dùng user_data Zalo):
 * - MỌI request của trang đi qua bộ tải của bot (helpers.taiMotLan): kiểm DNS / IP lúc kết nối (chống SSRF + DNS rebinding),
 *   hạn giờ tổng, giới hạn byte sau giải nén; trình duyệt bị trỏ proxy vào "hố đen" nên không tự ra mạng được
 * - acceptDownloads: false + chặn tệp tải về ngay ở bộ lọc (byte độc không vào tới trình duyệt)
 * - V8 không JIT, không WebGL, không quyền thông báo / vị trí..., popup bị đóng, hộp thoại bị tắt
 * - Ghi lại hành vi đáng ngờ (tải tệp, popup, chạm mạng nội bộ, kết nối ngầm, mã ClickFix / đào coin, ô mật khẩu / OTP gửi
 *   sang tên miền khác...) → `dauHieu`
 * - Phát hiện CAPTCHA / Turnstile / tường đăng nhập để dừng (không giải / vượt chống bot)
 * - Hạn giờ tổng cứng và đảm bảo đóng sạch trình duyệt.
 * @param {string} u
 * @param {object} helpers  hàm dùng chung từ web.js (kiemUrl, laIpNoiBo, taiMotLan, phatHienChanBot, WebError...)
 * @param {{ urlDau?: string, chuyenQua?: string[], choThemMs?: number }} [boiCanh]
 */
export async function docTrongSandbox(u, helpers, boiCanh = {}) {
    const {
        kiemUrl,
        laIpNoiBo,
        laGocTest,
        laDuoiTepNguyHiem,
        phatHienChanBot,
        taiMotLan,
        WebError,
        timeoutMs = SANDBOX_TOTAL_TIMEOUT_MS
    } = helpers;
    if (typeof taiMotLan !== 'function') throw new Error('Thiếu bộ tải an toàn (taiMotLan) cho sandbox');

    const initialUrl = kiemUrl(u);
    let urlDau = initialUrl;
    try { if (boiCanh.urlDau) urlDau = new URL(boiCanh.urlDau); } catch { /* giữ initialUrl */ }
    const choThemMs = Math.max(0, Math.min(5000, Number(boiCanh.choThemMs) || 0));
    if (laDuoiTepNguyHiem(initialUrl.pathname)) {
        throw new WebError('Link trỏ tới tệp thực thi / nén — sandbox chặn tải để bảo vệ máy');
    }

    return chayTuanTuSandbox(async () => {
        const choPhepKhamPha = typeof boiCanh.onTrangSanSang === 'function';
        const laHanTestNgan = Number(timeoutMs) < SANDBOX_TOTAL_TIMEOUT_MS;
        const hanKhamPha = (!laHanTestNgan && Number(boiCanh.tongHanMs) > 0)
            ? Math.max(15000, Math.min(180000, Number(boiCanh.tongHanMs)))
            : timeoutMs;
        const tongHan = (choPhepKhamPha ? hanKhamPha : timeoutMs) + choThemMs;
        const deadline = Date.now() + tongHan;
        const conLai = (maxMs = tongHan) => Math.max(500, Math.min(maxMs, deadline - Date.now()));
        const maxRequestTrang = choPhepKhamPha ? KHAM_PHA_MAX_REQUEST : MAX_REQUEST;
        const maxTongByte = choPhepKhamPha
            ? (Number(process.env.ZALOBOT_EXPLORER_MAX_MB) || (boiCanh.taiAnh ? KHAM_PHA_MAX_MB_ANH : KHAM_PHA_MAX_MB)) * MB
            : MAX_TONG_BYTE;
        const blockedTypes = boiCanh.taiAnh
            ? new Set(['media', 'font', 'websocket', 'eventsource', 'manifest', 'texttrack', 'ping', 'cspviolationreport'])
            : BLOCKED_RESOURCE_TYPES;

        let browser = null;
        let context = null;
        let page = null;
        let browserProc = null;
        let hoDen = null;
        let ssrfBlockedReason = '';
        let blockedFileReason = '';
        let crossOriginBlockedReason = '';
        let hetHanMucReason = '';
        let dangTai = 0;                 // request đang đi qua tường lửa (đang tải) — để biết trang SPA đã tải xong chưa        // khám phá: trang chính bị chặn vì hết hạn mức dữ liệu / request của phiên
        let khamPhaGoc = '';
        let lastMainStatus = 0;
        let lastMainHeaders = {};
        let chuyenToi = null;            // trang chính bị chuyển hướng HTTP → cho trình duyệt đi thẳng tới địa chỉ cuối
        let banLuuChinh = null;          // bản đã tải của địa chỉ cuối (khỏi tải lại)
        let mainNavHops = 0;
        let soRequest = 0;
        let tongByte = 0;
        let soNoiBo = 0;
        let soPopup = 0;
        let soHopThoai = 0;
        let soChanGhi = 0;               // khám phá: request gửi dữ liệu (POST/PUT/DELETE...) bị chặn
        const moc = { matKhau: 0, captcha: 0 };   // khám phá: số ô mật khẩu / CAPTCHA đang hiện lúc mới mở trang
        let trangSap = false;
        const chuyenQua = [...(boiCanh.chuyenQua || [])];
        const taiXuong = [];
        const dauHieuMaTrang = [];
        const ghiTaiXuong = (ten, loai) => { if (taiXuong.length < 10) taiXuong.push({ ten: String(ten || '').slice(0, 120), loai: String(loai || '').split(';')[0] }); };

        let henGio = null;
        const abortWithTimeout = new Promise((_, reject) => {
            henGio = setTimeout(() => {
                reject(new WebError(`Sandbox mở trang quá ${Math.round(tongHan / 1000)} giây`));
            }, tongHan);
            henGio.unref?.();
        });

        const dauHieuHienCo = (them = {}) => {
            // Hố đen chỉ tính kết nối tới IP trần (WebRTC / TURN...) — tên miền ở đó là dịch vụ nền của chính Edge
            const ngam = hoDen ? [...new Set(hoDen.thu.map(hostCua).filter(laIpChu))] : [];
            return dauHieuTrang({
                urlDau,
                urlCuoi: them.urlCuoi || null,
                chuyenQua,
                tieuDe: them.tieuDe || '',
                chu: them.chu || '',
                chuAn: them.chuAn || [],
                form: them.form || {},
                hanhVi: { taiXuong, popup: soPopup, hopThoai: soHopThoai, noiBo: soNoiBo + ngam.filter(h => laIpNoiBo(h)).length, ngam, ma: gopDauHieu(dauHieuMaTrang) }
            });
        };
        const loiSandbox = (lyDo, them = {}) => Object.assign(new WebError(lyDo), { dauHieu: dauHieuHienCo(them), ...them });

        /** Tải qua bộ tải an toàn của bot, tự đi theo chuyển hướng (kiểm lại từng chặng) */
        const taiQuaTuongLua = async (req, rType, isMainDoc) => {
            const reqUrl = req.url();
            let curUrl = reqUrl;
            let method = req.method();
            let body = req.postDataBuffer();
            let headers = await req.allHeaders().catch(() => req.headers());
            const gocDau = (() => { try { return new URL(reqUrl).origin; } catch { return ''; } })();
            for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
                let parsed;
                try {
                    parsed = kiemUrl(curUrl);
                } catch (e) {
                    if (laDiaChiNoiBo(curUrl, laIpNoiBo)) soNoiBo++;
                    if (isMainDoc) ssrfBlockedReason = laDiaChiNoiBo(curUrl, laIpNoiBo) ? 'Không đọc địa chỉ nội bộ (máy này / mạng LAN) — sandbox đã chặn' : e.message;
                    return { chan: true };
                }
                if ((isMainDoc || rType === 'subdocument') && laDuoiTepNguyHiem(parsed.pathname)) {
                    ghiTaiXuong(tenTepTai('', parsed), '');
                    if (isMainDoc) blockedFileReason = 'Trang dẫn tới tệp thực thi / nén (tự tải về máy) — sandbox đã chặn';
                    return { chan: true };
                }
                if (!laGocTest(parsed.origin) && !laIpChu(parsed.hostname)) {
                    try {
                        const addrs = await lookupAnToanAsync(parsed.hostname, Math.min(DNS_TIMEOUT_MS, conLai(DNS_TIMEOUT_MS)));
                        if (!addrs.length || addrs.some(a => laIpNoiBo(a.address))) {
                            soNoiBo++;
                            if (isMainDoc) ssrfBlockedReason = 'Tên miền trỏ vào địa chỉ nội bộ — đã chặn trong sandbox';
                            return { chan: true };
                        }
                    } catch {
                        if (isMainDoc) ssrfBlockedReason = 'Không phân giải được tên miền an toàn';
                        return { chan: true };
                    }
                }
                if (Date.now() >= deadline) return { chan: true, loi: 'timedout' };
                if (parsed.origin !== gocDau) {
                    // sang gốc khác: không mang theo cookie / xác thực của gốc cũ
                    headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !/^(?:cookie|authorization)$/i.test(k)));
                }
                let res;
                try {
                    res = await taiMotLan(parsed, {
                        hetLuc: Date.now() + conLai(NAV_TIMEOUT_MS),
                        method, headers, body,
                        gioiHan: GIOI_HAN_BYTE[isMainDoc ? 'document' : rType] || GIOI_HAN_BYTE.other
                    });
                } catch (fetchErr) {
                    const msg = String(fetchErr?.message || '');
                    if (fetchErr?.code === 'NOI_BO') {
                        soNoiBo++;
                        if (isMainDoc) ssrfBlockedReason = 'Tên miền trỏ vào địa chỉ nội bộ — đã chặn trong sandbox';
                    } else if (isMainDoc && /CERT|SSL|certificate|self.signed|unable to verify/i.test(`${msg} ${fetchErr?.code || ''}`)) {
                        ssrfBlockedReason = 'Chứng chỉ bảo mật SSL/HTTPS không hợp lệ — từ chối mở link';
                    } else if (isMainDoc && fetchErr?.code === 'TIMEOUT') {
                        ssrfBlockedReason = `Trang phản hồi quá chậm (${msg})`;
                    }
                    return { chan: true, loi: 'failed' };
                }
                tongByte += res.body?.length || 0;
                if (res.chuyen) {
                    if (hop === MAX_REDIRECT_HOPS) {
                        if (isMainDoc) ssrfBlockedReason = 'Trang chuyển hướng quá nhiều lần';
                        return { chan: true };
                    }
                    if (isMainDoc) chuyenQua.push(parsed.hostname);
                    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) { method = 'GET'; body = null; }
                    curUrl = res.chuyen.href;
                    continue;
                }
                return { res, url: parsed };
            }
            return { chan: true };
        };

        const thucThi = async () => {
            hoDen = await moHoDen();
            const launched = await khoiChayTrinhDuyetCoLap(hoDen.cong);
            browser = launched.browser;
            browserProc = typeof browser.process === 'function' ? browser.process() : null;
            const hoSoGia = taoHoSoGia({ channel: launched.channel, version: browser.version?.() });

            context = await browser.newContext({
                ...hoSoGia,
                acceptDownloads: false,
                serviceWorkers: 'block',
                ignoreHTTPSErrors: false,
                bypassCSP: false,
                permissions: []
            });

            page = await context.newPage();

            // Khóa popup tab, hộp thoại JS treo máy và mọi nỗ lực tải file về đĩa
            context.on('page', (p) => {
                if (p !== page) { soPopup++; p.close().catch(() => {}); }
            });
            page.on('dialog', (d) => { soHopThoai++; d.dismiss().catch(() => {}); });
            page.on('download', (d) => {
                ghiTaiXuong(d.suggestedFilename?.() || '', '');
                d.cancel().catch(() => {});
            });
            page.on('crash', () => { trangSap = true; });

            // Chặn toàn bộ WebSocket từ gốc (context.route không chặn ws:// / wss://)
            if (typeof context.routeWebSocket === 'function') {
                await context.routeWebSocket('**/*', (ws) => {
                    try { ws.close({ code: 1008, reason: 'Blocked by sandbox' }); } catch {}
                });
            }

            // Tường lửa cho TOÀN BỘ request của trang (kể cả JS fetch / iframe / popup / chuyển hướng)
            await context.route('**/*', async (route) => {
                dangTai++;
                try {
                    const req = route.request();
                    const reqUrl = req.url();
                    const rType = req.resourceType();

                    let isMainDoc = false;
                    if (req.isNavigationRequest()) {
                        try {
                            isMainDoc = req.frame() === page.mainFrame();
                        } catch {
                            // Popup / window.open() tạo navigation trước khi frame gắn xong → chặn ngay
                            return route.abort('blockedbyclient').catch(() => {});
                        }
                    }

                    if (Date.now() >= deadline) {
                        return route.abort('timedout').catch(() => {});
                    }

                    if (reqUrl.startsWith('data:')) {
                        if (isMainDoc || rType === 'subdocument' || !/^data:image\/(?:png|jpeg|jpg|gif|webp);/i.test(reqUrl) || reqUrl.length > MAX_DATA_URL_BYTES) {
                            if (isMainDoc) ssrfBlockedReason = 'Chặn điều hướng tới URL data:';
                            return route.abort('blockedbyclient').catch(() => {});
                        }
                        return route.continue().catch(() => {});
                    }

                    if (reqUrl.startsWith('blob:')) {
                        if (isMainDoc || rType === 'document' || rType === 'subdocument') {
                            if (isMainDoc) ssrfBlockedReason = 'Chặn điều hướng tới URL blob:';
                            return route.abort('blockedbyclient').catch(() => {});
                        }
                        return route.continue().catch(() => {});
                    }

                    if (khamPhaGoc && !/^(?:GET|HEAD|OPTIONS)$/i.test(req.method())) {
                        // Đang khám phá: trang không được GỬI dữ liệu đi (form, bình luận, bình chọn, "thích", sendBeacon...)
                        // dù bấm trúng nút nào. Form gửi đi (điều hướng trang chính) → trả 204: trình duyệt ĐỨNG YÊN ở trang
                        // hiện tại thay vì sang trang lỗi; request nền (fetch / XHR / beacon) → hủy.
                        soChanGhi++;
                        if (isMainDoc) return route.fulfill({ status: 204, body: '' }).catch(() => {});
                        return route.abort('blockedbyclient').catch(() => {});
                    }
                    if (blockedTypes.has(rType)) {
                        return route.abort('blockedbyclient').catch(() => {});
                    }

                    soRequest++;
                    if (soRequest > maxRequestTrang || tongByte > maxTongByte) {
                        if (isMainDoc && !hetHanMucReason) {
                            const mbChu = (b) => (b / MB).toLocaleString('vi-VN', { maximumFractionDigits: b < MB ? 2 : 1 });
                            hetHanMucReason = `Phiên đã dùng hết hạn mức (đã tải ${mbChu(tongByte)} MB · ${soRequest - 1} request; trần ${mbChu(maxTongByte)} MB · ${maxRequestTrang} request) nên trang kế tiếp bị chặn${boiCanh.taiAnh ? ' — bỏ tích "Tải ảnh" để tiết kiệm' : ''}`;
                        }
                        return route.abort('blockedbyclient').catch(() => {});
                    }

                    let kq;
                    if (isMainDoc && khamPhaGoc) {
                        let reqOrigin = '';
                        try { reqOrigin = new URL(reqUrl).origin; } catch {}
                        if (reqOrigin && reqOrigin !== khamPhaGoc) {
                            crossOriginBlockedReason = `Cú bấm cố chuyển sang miền khác (${new URL(reqUrl).hostname}) — sandbox dừng khám phá để giữ phạm vi an toàn`;
                            return route.abort('blockedbyclient').catch(() => {});
                        }
                    }
                    if (isMainDoc && banLuuChinh && banLuuChinh.url.href === reqUrl) {
                        kq = banLuuChinh;
                        banLuuChinh = null;
                    } else {
                        if (isMainDoc) {
                            mainNavHops += 1;
                            if (mainNavHops > MAX_REDIRECT_HOPS + 1) {
                                ssrfBlockedReason = 'Trang chuyển hướng quá nhiều lần';
                                return route.abort('blockedbyclient').catch(() => {});
                            }
                        }
                        kq = await taiQuaTuongLua(req, rType, isMainDoc);
                    }
                    if (kq.chan) return route.abort(kq.loi || 'blockedbyclient').catch(() => {});

                    const { res, url: urlThat } = kq;
                    if (isMainDoc && urlThat.href !== reqUrl) {
                        // Trang chính bị chuyển hướng: không trả nội dung dưới địa chỉ cũ (đường dẫn tương đối sẽ sai) mà
                        // hủy rồi cho trình duyệt đi thẳng tới địa chỉ cuối; bản đã tải được giữ lại để khỏi tải lần hai.
                        banLuuChinh = kq;
                        chuyenToi = urlThat.href;
                        return route.abort('aborted').catch(() => {});
                    }

                    const finalHeaders = res.headers || {};
                    const disp = String(finalHeaders['content-disposition'] || '').toLowerCase();
                    const ct = String(finalHeaders['content-type'] || '').toLowerCase();
                    // Chỉ trang / khung (iframe) mới "tải về": script / fetch có Content-Disposition: attachment là cách các dịch vụ
                    // (quảng cáo, API Google: f.txt, json.txt...) chống trình duyệt đoán nhầm loại tệp — không phải tải tệp.
                    // Tải kiểu <a download> không qua bộ lọc này: trình duyệt báo sự kiện download (bị hủy, byte vào "hố đen").
                    const laDieuHuong = isMainDoc || rType === 'document' || rType === 'subdocument';
                    const laTaiVe = laDieuHuong && (disp.includes('attachment') || UNSAFE_MIME_RE.test(ct));
                    if (laTaiVe) {
                        // byte của tệp không bao giờ tới trình duyệt / ổ đĩa
                        if (disp.includes('attachment') || TAP_TIN_RE.test(ct)) ghiTaiXuong(tenTepTai(disp, urlThat), ct);
                        if (isMainDoc) {
                            lastMainStatus = res.status;
                            lastMainHeaders = finalHeaders;
                            blockedFileReason = `Trang trả về tệp tải xuống (${ct.split(';')[0] || 'attachment'}) — sandbox đã chặn lưu về máy`;
                        }
                        return route.abort('blockedbyclient').catch(() => {});
                    }
                    if (res.cat && !isMainDoc && rType !== 'subdocument') {
                        // script / dữ liệu bị cắt vì quá lớn → bỏ hẳn (nửa file JS chỉ gây lỗi)
                        return route.abort('blockedbyclient').catch(() => {});
                    }
                    if (res.body?.length && MA_TRANG_RE.test(ct)) {
                        const tho = res.body.subarray(0, MAX_QUET_MA).toString('latin1');
                        dauHieuMaTrang.push(...dauHieuMa(/html/i.test(ct) ? maTrongHtml(tho) : tho));
                    }
                    return route.fulfill({ status: res.status, headers: headerChoTrinhDuyet(finalHeaders), body: res.body || Buffer.alloc(0) }).catch(() => {});
                } catch {
                    return route.abort('blockedbyclient').catch(() => {});
                } finally {
                    dangTai--;
                }
            });

            page.on('response', (res) => {
                try {
                    const req = res.request();
                    let isMainDoc = false;
                    if (req.isNavigationRequest()) {
                        try { isMainDoc = req.frame() === page.mainFrame(); } catch { isMainDoc = false; }
                    }
                    if (isMainDoc) {
                        lastMainStatus = res.status();
                        lastMainHeaders = res.headers() || {};
                    }
                } catch { /* bỏ qua */ }
            });

            // Đi tới trang; chuyển hướng HTTP của trang chính → đi lại thẳng tới địa chỉ cuối (giữ URL / đường dẫn tương đối đúng)
            let dich = initialUrl.href;
            for (let lanDi = 0; ; lanDi++) {
                chuyenToi = null;
                try {
                    await page.goto(dich, { waitUntil: 'domcontentloaded', timeout: conLai(NAV_TIMEOUT_MS) });
                } catch (e) {
                    if (blockedFileReason) throw loiSandbox(blockedFileReason);
                    if (ssrfBlockedReason) throw loiSandbox(ssrfBlockedReason);
                    if (!chuyenToi) {
                        if (trangSap) throw loiSandbox('Trang làm sập trình duyệt sandbox (ngốn bộ nhớ / mã lạ) — đã cô lập, không đọc được');
                        const msg = String(e?.message || '');
                        if (/ERR_CERT_|ERR_SSL_|SSL/i.test(msg)) throw loiSandbox('Chứng chỉ bảo mật SSL/HTTPS không hợp lệ — từ chối mở link');
                        if (/ERR_ABORTED|Download is starting/i.test(msg) && taiXuong.length) throw loiSandbox('Trang cố tự tải tệp xuống máy — sandbox đã chặn');
                        throw loiSandbox(`Sandbox không mở được trang: ${msg.split('\n')[0].slice(0, 160)}`);
                    }
                }
                if (chuyenToi) {
                    if (lanDi >= MAX_REDIRECT_HOPS) throw loiSandbox('Trang chuyển hướng quá nhiều lần');
                    dich = chuyenToi;
                    continue;
                }
                if (blockedFileReason) throw loiSandbox(blockedFileReason);
                if (ssrfBlockedReason) throw loiSandbox(ssrfBlockedReason);

                // Chờ ngắn cho SPA/JS render thêm nội dung (+ thời gian soi hành vi khi kiểm tra link; nếu chưa có chữ chờ tối đa 4.5s)
                const waitLeft = Math.min(SETTLE_MS + choThemMs, Math.max(200, deadline - Date.now() - 1200));
                if (waitLeft > 200) {
                    await Promise.race([
                        choThemMs ? sleep(waitLeft) : page.waitForLoadState('networkidle', { timeout: waitLeft }).catch(() => {}),
                        sleep(waitLeft)
                    ]);
                }
                if (!ssrfBlockedReason && !blockedFileReason && !chuyenToi) {
                    const preText = await page.evaluate(() => (document.body?.innerText || '').trim()).catch(() => '');
                    const emptyOrLoading = preText.length === 0 || (preText.length < 24 && /^(loading|đang tải|please wait|\.+)$/i.test(preText));
                    const hydrateWait = Math.min(4500, Math.max(0, deadline - Date.now() - 1000));
                    if (emptyOrLoading && hydrateWait > 300) {
                        await page.waitForFunction(
                            () => (document.body?.innerText || '').trim().length >= 40
                                || !!document.querySelector('input[type="password"], .cf-turnstile, #cf-challenge-running, .g-recaptcha, .h-captcha'),
                            null,
                            { timeout: hydrateWait }
                        ).catch(() => {});
                    }
                }
                // JS / meta refresh dẫn sang trang bị chuyển hướng HTTP → đi lại thẳng tới địa chỉ cuối
                if (chuyenToi && !blockedFileReason && !ssrfBlockedReason && lanDi < MAX_REDIRECT_HOPS) {
                    dich = chuyenToi;
                    continue;
                }
                break;
            }

            if (trangSap) throw loiSandbox('Trang làm sập trình duyệt sandbox (ngốn bộ nhớ / mã lạ) — đã cô lập, không đọc được');
            if (blockedFileReason) throw loiSandbox(blockedFileReason);
            if (ssrfBlockedReason) throw loiSandbox(ssrfBlockedReason);

            // Địa chỉ hiện tại; trình duyệt đang ở trang lỗi nội bộ (chrome-error://, about:blank...) → nói lý do THẬT thay vì
            // "Chỉ đọc link http / https" (29/11: hết hạn mức dữ liệu → trang chính bị chặn → chrome-error://)
            const urlHienTai = () => {
                const raw = String(page.url() || '');
                if (/^https?:/i.test(raw)) return kiemUrl(raw);
                if (hetHanMucReason) throw Object.assign(new WebError(hetHanMucReason), { code: 'het_han_muc' });
                throw Object.assign(new WebError(`Trang không mở được — trình duyệt sandbox đang ở trang lỗi nội bộ (${raw.split(/[/?#]/)[0] || 'trống'}), dừng khám phá`), { code: 'trang_loi' });
            };
            const soLieuMang = () => ({
                soRequest,
                tongKB: Math.round(tongByte / 1024),
                soPopup,
                soHopThoai,
                soNoiBo,
                taiXuong: taiXuong.length,
                soChanGhi,
                hanMucRequest: maxRequestTrang,
                hanMucKB: Math.round(maxTongByte / 1024),
                taiAnh: !!boiCanh.taiAnh
            });
            // Chờ trang "yên" sau cú bấm / cuộn / quay lại: không còn request đang tải VÀ độ dài chữ không đổi qua 3 lần đo cách
            // nhau 250 ms (trang SPA chuyển trang / tải dữ liệu bằng JS, không có sự kiện tải mới). Tối đa toiDaMs. Trước đây chờ
            // cố định 0,45 giây → đọc trang đang dở, ít chữ → bộ dò chống bot hiểu nhầm (29/11: openrouter.ai/pricing).
            const choTrangYen = async (toiDaMs = 2500) => {
                const het = Date.now() + Math.min(toiDaMs, Math.max(0, deadline - Date.now() - 1500));
                await sleep(Math.min(150, conLai(150)));
                let truoc = -1;
                let yen = 0;
                while (Date.now() < het && !trangSap) {
                    const dai = await page.evaluate(() => (document.body?.innerText || '').length).catch(() => -1);
                    if (dai >= 0 && truoc >= 0 && Math.abs(dai - truoc) <= 20 && dangTai === 0) {
                        if (++yen >= 2) break;
                    } else {
                        yen = 0;
                    }
                    truoc = dai;
                    await sleep(250);
                }
            };

            const xoaOverlay = () => page.evaluate(() => {
                document.getElementById('__zb_kp_overlay__')?.remove();
            }).catch(() => {});

            const chupAnh = async ({ rect = null, nhan = '' } = {}) => {
                if (rect && rect.w > 0 && rect.h > 0) {
                    await page.evaluate(({ r, label }) => {
                        document.getElementById('__zb_kp_overlay__')?.remove();
                        const wrap = document.createElement('div');
                        wrap.id = '__zb_kp_overlay__';
                        wrap.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
                        const box = document.createElement('div');
                        box.style.cssText = `position:fixed;left:${Math.max(0, r.x - 3)}px;top:${Math.max(0, r.y - 3)}px;width:${r.w + 6}px;height:${r.h + 6}px;border:3px solid #10b981;border-radius:6px;background:rgba(16,185,129,0.12);box-shadow:0 0 0 2px rgba(255,255,255,0.85);`;
                        const cur = document.createElement('div');
                        const cx = Math.min(window.innerWidth - 18, Math.max(4, r.x + Math.min(r.w * 0.65, 60)));
                        const cy = Math.min(window.innerHeight - 18, Math.max(4, r.y + r.h * 0.5));
                        cur.style.cssText = `position:fixed;left:${cx}px;top:${cy}px;width:16px;height:16px;border-radius:999px;background:#ef4444;border:2px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.45);`;
                        wrap.appendChild(box);
                        wrap.appendChild(cur);
                        if (label) {
                            const tag = document.createElement('div');
                            tag.textContent = label;
                            tag.style.cssText = `position:fixed;left:${Math.min(window.innerWidth - 220, Math.max(8, r.x))}px;top:${Math.max(8, r.y - 28)}px;background:#065f46;color:#fff;font:600 12px/1.3 sans-serif;padding:3px 8px;border-radius:4px;white-space:nowrap;`;
                            wrap.appendChild(tag);
                        }
                        document.documentElement.appendChild(wrap);
                    }, { r: rect, label: String(nhan || '').slice(0, 40) }).catch(() => {});
                }
                try {
                    const buf = await page.screenshot({ type: 'jpeg', quality: 72, timeout: conLai(4000) });
                    return { b64: buf.toString('base64'), mime: 'image/jpeg' };
                } finally {
                    if (rect) await xoaOverlay();
                }
            };

            const quetVaKiemTra = async ({ layUngVien = false } = {}) => {
                if (trangSap) throw loiSandbox('Trang làm sập trình duyệt sandbox (ngốn bộ nhớ / mã lạ) — đã cô lập, không đọc được');
                if (crossOriginBlockedReason) {
                    const anhCuoi = choPhepKhamPha ? await chupAnh().catch(() => null) : null;
                    throw Object.assign(new WebError(crossOriginBlockedReason), { code: 'cross_origin', ...(anhCuoi ? { anhCuoi } : {}) });
                }
                if (blockedFileReason) throw loiSandbox(blockedFileReason);
                if (ssrfBlockedReason) throw loiSandbox(ssrfBlockedReason);

                let currentUrlObj;
                try {
                    currentUrlObj = urlHienTai();
                } catch (e) {
                    if (e?.code) throw Object.assign(loiSandbox(e.message), { code: e.code });
                    throw loiSandbox(e.message);
                }
                if (laDuoiTepNguyHiem(currentUrlObj.pathname)) {
                    throw loiSandbox('Trang chuyển hướng tới tệp thực thi / nén — sandbox đã chặn', { urlCuoi: currentUrlObj });
                }

                await xoaOverlay();
                const dom = await page.evaluate(({ maxChu, quetUngVien }) => {
                    const title = document.title || '';
                    const body = document.body;
                    // Chữ bị ẩn (display:none, visibility:hidden, hoặc CSS tàng hình: opacity:0, font-size<2px, lệch màn hình, clip, cùng màu nền)
                    const chuAn = [];
                    const anTam = [];
                    const docRgba = (s) => {
                        const m = String(s || '').match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
                        return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])] : null;
                    };
                    const anChaCache = new WeakMap();
                    const chaBiAn = (el) => {
                        if (!el || el === document.documentElement) return false;
                        if (anChaCache.has(el)) return anChaCache.get(el);
                        let an = false;
                        const cs = getComputedStyle(el);
                        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) an = true;
                        else if (cs.clip === 'rect(0px, 0px, 0px, 0px)' || /inset\(\s*(?:100%|50%\s+50%|9\d%)/.test(cs.clipPath || '')) an = true;
                        else if (cs.transform && cs.transform !== 'none') {
                            const m = cs.transform.match(/^matrix\(\s*([-\d.e]+)\s*,\s*([-\d.e]+)\s*,\s*([-\d.e]+)\s*,\s*([-\d.e]+)/);
                            if (m && (Math.hypot(Number(m[1]), Number(m[2])) < 0.02 || Math.hypot(Number(m[3]), Number(m[4])) < 0.02)) an = true;
                        }
                        if (!an && el !== body && (cs.overflowX === 'hidden' || cs.overflowY === 'hidden' || cs.overflow === 'hidden')) {
                            const r = el.getBoundingClientRect();
                            if (r.width <= 2 || r.height <= 2) an = true;
                        }
                        if (!an && (cs.position === 'absolute' || cs.position === 'fixed')) {
                            const r = el.getBoundingClientRect();
                            if (r.right <= -50 || r.bottom <= -50 || r.left >= window.innerWidth + 2000) an = true;
                        }
                        if (!an && el.parentElement) an = chaBiAn(el.parentElement);
                        anChaCache.set(el, an);
                        return an;
                    };
                    const mauTrungNen = (el, fg) => {
                        if (!fg) return false;
                        if (fg[3] <= 0.05) return true;
                        let cur = el;
                        let coNenAnh = false;
                        while (cur && cur.nodeType === 1) {
                            const c = getComputedStyle(cur);
                            if (c.backgroundImage && c.backgroundImage !== 'none') { coNenAnh = true; break; }
                            const bg = docRgba(c.backgroundColor);
                            if (bg && bg[3] >= 0.9) {
                                return Math.abs(fg[0] - bg[0]) <= 6 && Math.abs(fg[1] - bg[1]) <= 6 && Math.abs(fg[2] - bg[2]) <= 6;
                            }
                            cur = cur.parentElement;
                        }
                        // Nền mặc định trình duyệt là trắng khi không có ảnh nền/màu nền
                        return !coNenAnh && fg[0] >= 250 && fg[1] >= 250 && fg[2] >= 250;
                    };
                    if (body) {
                        const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
                        let n;
                        let dem = 0;
                        while ((n = w.nextNode()) && dem < 20000) {
                            dem++;
                            const raw = String(n.nodeValue || '');
                            const t = raw.trim();
                            const el = n.parentElement;
                            if (!t || !el || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
                            const cs = getComputedStyle(el);
                            const trongCssThuong = !el.getClientRects().length || cs.visibility === 'hidden' || cs.display === 'none';
                            const tangHinhCss = !trongCssThuong && (
                                chaBiAn(el) || parseFloat(cs.fontSize) < 2 || mauTrungNen(el, docRgba(cs.color))
                            );
                            if (trongCssThuong || tangHinhCss) {
                                if (t.length >= 12 && chuAn.length < 30) chuAn.push(t.slice(0, 500));
                                if (tangHinhCss) {
                                    anTam.push({ nd: n, old: raw });
                                    n.nodeValue = '';
                                }
                            }
                        }
                    }
                    // innerText trên DOM sống sau khi tạm xoá các node tàng hình CSS (chống prompt injection ẩn)
                    const text = body ? String(body.innerText || '').slice(0, maxChu) : '';
                    for (const x of anTam) x.nd.nodeValue = x.old;
                    const moTaO = (i) => [i.type, i.name, i.id, i.placeholder, i.autocomplete, i.getAttribute('aria-label') || ''].join(' ');
                    const oNhap = [...document.querySelectorAll('input, textarea')].slice(0, 200).map(moTaO);
                    const soMatKhau = document.querySelectorAll('input[type="password"]').length;
                    const soMatKhauHien = [...document.querySelectorAll('input[type="password"]')]
                        .filter(i => i.getClientRects().length && getComputedStyle(i).visibility !== 'hidden').length;
                    // Khung chống bot: chỉ khung NHÌN THẤY mới tính là "gặp CAPTCHA". Khung ẩn / 0×0 (Turnstile chế độ ẩn của các
                    // dịch vụ đăng nhập, huy hiệu reCAPTCHA v3 "size=invisible") chỉ chấm điểm nền — không có gì để giải, trang vẫn
                    // đọc bình thường; khung đó muốn gửi kết quả đi thì đã bị chặn (không cho gửi dữ liệu khi khám phá).
                    const captchaEls = [...document.querySelectorAll('.cf-turnstile, #cf-challenge-running, iframe[src*="challenges.cloudflare.com"], .g-recaptcha, iframe[src*="recaptcha"], .h-captcha, iframe[src*="hcaptcha.com"], #px-captcha, iframe[src*="captcha"], iframe[src*="arkoselabs"], iframe[src*="geetest"]')];
                    const captchaHien = (e) => {
                        if (e.id === 'cf-challenge-running') return true;   // chỉ có trên trang thử thách của Cloudflare
                        if (/[?&]size=invisible\b/i.test(e.getAttribute('src') || '') || e.getAttribute('data-size') === 'invisible') return false;
                        const r = e.getBoundingClientRect();
                        return r.width >= 10 && r.height >= 10 && !chaBiAn(e);
                    };
                    const captchaHienCo = captchaEls.filter(captchaHien);
                    const soCaptcha = captchaHienCo.length;
                    const captchaChiTiet = captchaEls.slice(0, 6).map(e => {
                        const r = e.getBoundingClientRect();
                        let nguon = '';
                        try { nguon = e.getAttribute('src') ? new URL(e.getAttribute('src'), location.href).hostname : ''; } catch { /* src hỏng */ }
                        return { the: e.tagName.toLowerCase(), ten: String(e.id || e.className || '').slice(0, 40), nguon, w: Math.round(r.width), h: Math.round(r.height), hien: captchaHienCo.includes(e) };
                    });
                    const forms = [...document.forms].slice(0, 30).map(f => ({
                        action: f.getAttribute('action') ? f.action : '',
                        o: [...f.querySelectorAll('input, textarea')].slice(0, 50).map(moTaO)
                    }));
                    const links = [];
                    const thay = new Set();
                    for (const a of document.querySelectorAll('a[href]')) {
                        if (links.length >= 60) break;
                        const href = String(a.href || '');
                        if (!/^https?:/i.test(href) || thay.has(href) || !a.getClientRects().length) continue;
                        thay.add(href);
                        links.push({ url: href, chu: String(a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 100) });
                    }
                    // Thu thập các tag/tab điều hướng an toàn khi ở chế độ khám phá
                    const ungVien = [];
                    for (const old of document.querySelectorAll('[data-zb-kp]')) old.removeAttribute('data-zb-kp');
                    if (quetUngVien && body) {
                        const CAM_TAG = /(?:đăng\s*nhập|login|sign\s*in|sign\s*up|đăng\s*ký|quên\s*mật|mật\s*khẩu|password|tôi\s*không\s*phải\s*robot|xác\s*minh|captcha|turnstile|recaptcha|hcaptcha|tải\s*về|tải\s*xuống|download|\.exe\b|\.apk\b|\.zip\b|\.rar\b|\.7z\b|\.msi\b|thanh\s*toán|payment|chuyển\s*tiền|xóa|xoá|delete|đăng\s*xuất|logout|gửi\s*đi|submit)/i;
                        const seenKey = new Set();
                        const nodes = document.querySelectorAll('[role="tab"], details > summary, button, [aria-expanded], [aria-controls], [data-bs-toggle], [data-toggle], a[href]');
                        for (const el of nodes) {
                            if (ungVien.length >= 24) break;
                            if (el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') continue;
                            if (!el.getClientRects().length || chaBiAn(el)) continue;
                            if (el.closest('.cf-turnstile, .g-recaptcha, .h-captcha, [id*="captcha" i], [class*="captcha" i]')) continue;
                            if (el.hasAttribute('download')) continue;
                            const frm = el.closest('form');
                            if (frm && (frm.querySelector('input[type="password"]') || String(el.getAttribute('type') || (el.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase() === 'submit')) continue;
                            const r = el.getBoundingClientRect();
                            if (r.width < 8 || r.height < 8) continue;
                            let loai = 'button';
                            let href = '';
                            if (el.getAttribute('role') === 'tab' || el.hasAttribute('data-bs-toggle') || el.hasAttribute('data-toggle')) loai = 'tab';
                            else if (el.tagName === 'SUMMARY') loai = 'summary';
                            else if (el.tagName === 'A') {
                                loai = 'link';
                                href = String(el.href || '');
                                try {
                                    const u = new URL(href, location.href);
                                    if (!/^https?:$/.test(u.protocol) || u.origin !== location.origin || u.href === location.href) continue;
                                    if (/\.(?:exe|msi|bat|cmd|ps1|vbs|hta|scr|apk|ipa|dmg|zip|rar|7z|pdf|docx?|xlsx?)$/i.test(u.pathname)) continue;
                                } catch { continue; }
                            }
                            const ariaMeta = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`.replace(/\s+/g, ' ').trim().slice(0, 140);
                            const nhan = String(el.innerText || ariaMeta).replace(/\s+/g, ' ').trim().slice(0, 90);
                            if (!nhan || CAM_TAG.test(nhan) || CAM_TAG.test(ariaMeta) || CAM_TAG.test(href)) continue;
                            const key = `${loai}:${nhan}:${href}`;
                            if (seenKey.has(key)) continue;
                            seenKey.add(key);
                            const ma = `E${ungVien.length + 1}`;
                            el.setAttribute('data-zb-kp', ma);
                            ungVien.push({
                                ma, loai, nhan, meta: ariaMeta, href,
                                dangMo: el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-expanded') === 'true' || el.classList?.contains('active') || false,
                                rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }
                            });
                        }
                    }
                    const hasTurnstile = captchaHienCo.some(e => e.matches('.cf-turnstile, #cf-challenge-running, iframe[src*="challenges.cloudflare.com"]'));
                    const hasRecaptcha = captchaHienCo.some(e => e.matches('.g-recaptcha, iframe[src*="google.com/recaptcha"], iframe[src*="recaptcha.net"]'));
                    const hasHcaptcha = captchaHienCo.some(e => e.matches('.h-captcha, iframe[src*="hcaptcha.com"]'));
                    const bodyHtmlSample = (document.documentElement?.outerHTML || '').slice(0, 24000);
                    return { title, text, chuAn, oNhap, soMatKhau, soMatKhauHien, soCaptcha, captchaChiTiet, forms, links, ungVien, hasTurnstile, hasRecaptcha, hasHcaptcha, bodyHtmlSample };
                }, { maxChu: MAX_CHU_DOM, quetUngVien: layUngVien });

                const cleanText = chuanHoaChuTrang(dom.text);
                const tieuDe = String(dom.title || '').replace(/\s+/g, ' ').trim();

                // Ô nhập nhạy cảm + nơi form gửi dữ liệu tới
                const form = { matKhau: dom.soMatKhau || 0, otp: false, the: false, cccd: false, guiSang: [] };
                for (const o of dom.oNhap || []) {
                    const l = loaiONhap(o);
                    form.otp ||= l.otp;
                    form.the ||= l.the;
                    form.cccd ||= l.cccd;
                }
                for (const f of dom.forms || []) {
                    if (!f.action || !(f.o || []).some(o => { const l = loaiONhap(o); return l.matKhau || l.otp || l.the || l.cccd; })) continue;
                    try { const a = new URL(f.action); if (/^https?:$/.test(a.protocol)) form.guiSang.push(a.hostname); } catch { /* action hỏng */ }
                }
                const thongTinTrang = { urlCuoi: currentUrlObj, tieuDe, chu: cleanText, chuAn: (dom.chuAn || []).filter(t => chuaLenhChoAI(t)), form };
                const dauHieu = dauHieuHienCo(thongTinTrang);

                // CAPTCHA / Turnstile / Cloudflare / HTTP 429 / tường đăng nhập → DỪNG RÕ RÀNG, không vượt
                // Khám phá: so với lúc mới mở trang — chỉ thoát khi cú bấm làm HIỆN THÊM ô mật khẩu / CAPTCHA.
                // Trang trường học hay có sẵn ô đăng nhập ở thanh bên: không coi đó là tường đăng nhập (trước đây thoát ngay bước 1).
                const soMatKhauHien = dom.soMatKhauHien || 0;
                const soCaptcha = dom.soCaptcha || 0;
                if (!khamPhaGoc) { moc.matKhau = soMatKhauHien; moc.captcha = soCaptcha; }
                const domChallenge = (cleanText.length < 2500 && (dom.hasTurnstile || dom.hasRecaptcha || dom.hasHcaptcha))
                    || (choPhepKhamPha && !!khamPhaGoc && soCaptcha > moc.captcha);
                const explorerPasswordGate = choPhepKhamPha && (
                    (!!khamPhaGoc && soMatKhauHien > moc.matKhau)
                    || (soMatKhauHien > 0 && cleanText.length < 1200)
                );
                const khungThay = (dom.captchaChiTiet || []).filter(c => c.hien).slice(0, 2)
                    .map(c => `${c.nguon || c.ten || c.the} ${c.w}×${c.h}`).join(', ');
                const chan = domChallenge
                    ? { loai: 'captcha', lyDo: `Trang có xác minh chống bot (CAPTCHA / Cloudflare Turnstile${khungThay ? ` — thấy khung ${khungThay}` : ''}) — bot dừng lại để bạn tự mở kiểm tra trên trình duyệt.` }
                    : explorerPasswordGate
                        ? { loai: 'login', lyDo: 'Trang / tab vừa mở có ô nhập mật khẩu — sandbox tự thoát để giữ an toàn.' }
                        : phatHienChanBot({
                            status: lastMainStatus,
                            headers: lastMainHeaders,
                            html: dom.bodyHtmlSample,
                            text: cleanText,
                            title: tieuDe,
                            hasPasswordInput: (dom.soMatKhau || 0) > 0,
                            url: currentUrlObj.href,
                            fromSandbox: true,
                            coKhungHien: soCaptcha > 0
                        });

                if (chan) {
                    const anhCuoi = choPhepKhamPha ? await chupAnh().catch(() => null) : null;
                    throw Object.assign(new WebError(chan.lyDo), { code: chan.loai, choMs: chan.choMs, hostCooldown: currentUrlObj.hostname, dauHieu, tieuDe, urlCuoi: currentUrlObj.href, ...(anhCuoi ? { anhCuoi } : {}) });
                }

                if (lastMainStatus >= 400 && !cleanText) {
                    throw Object.assign(new WebError(`Trang trả lỗi HTTP ${lastMainStatus}`), { dauHieu });
                }

                if (!cleanText) {
                    throw Object.assign(new WebError('Trang mở trong sandbox nhưng không có chữ hiển thị'), { dauHieu, tieuDe, urlCuoi: currentUrlObj.href });
                }

                const ungVien = (dom.ungVien || []).filter(u => !chuaLenhChoAI(`${u.nhan} ${u.meta || ''} ${u.href || ''}`));
                const canhBao = dauHieu.map(moTaDauHieu);
                return {
                    url: currentUrlObj.href,
                    tieuDe,
                    chu: cleanText.slice(0, MAX_CHU_TRANG),
                    cat: cleanText.length > MAX_CHU_TRANG,
                    cheDo: 'sandbox',
                    canhBao,
                    dauHieu,
                    lienKet: (dom.links || []).slice(0, 40),
                    ungVien,
                    chongBot: dom.captchaChiTiet || [],
                    thongKe: {
                        ...soLieuMang(),
                        soChuTrang: cleanText.length,
                        khungChongBot: (dom.captchaChiTiet || []).length,
                        khungChongBotHien: dom.soCaptcha || 0
                    }
                };
            };

            const ketQuaDau = await quetVaKiemTra({ layUngVien: choPhepKhamPha });
            logger.info(`[Trợ lý] 🛡️ Đã đọc qua sandbox cô lập: ${initialUrl.hostname} (${ketQuaDau.chu.length} ký tự, ${soRequest} request, ${Math.round(tongByte / 1024)} KB${ketQuaDau.canhBao.length ? `, ${ketQuaDau.canhBao.length} cảnh báo` : ''})`);

            if (choPhepKhamPha) {
                let hienTai = ketQuaDau;
                const gocBanDau = new URL(ketQuaDau.url).origin;
                khamPhaGoc = gocBanDau;
                const urlDaDi = [ketQuaDau.url];
                const phien = {
                    conLaiMs: () => Math.max(0, deadline - Date.now()),
                    lanDau: ketQuaDau,
                    chupAnh: () => chupAnh(),
                    // Khung hình nhanh cho màn xem trực tiếp (chất lượng thấp, không vẽ khung bấm) + số liệu mạng tức thời
                    chupNhanh: async () => {
                        if (trangSap) return null;
                        const buf = await page.screenshot({ type: 'jpeg', quality: 45, timeout: Math.min(2500, conLai(2500)) });
                        return { b64: buf.toString('base64'), mime: 'image/jpeg' };
                    },
                    soLieu: () => soLieuMang(),
                    quetLai: async () => {
                        hienTai = await quetVaKiemTra({ layUngVien: true });
                        return hienTai;
                    },
                    bamTag: async (ma, { onTruocKhiBam } = {}) => {
                        const target = (hienTai.ungVien || []).find(u => u.ma === ma);
                        if (!target) throw new WebError(`Tag "${ma}" không nằm trong danh sách phần tử an toàn trên trang`);
                        const loc = page.locator(`[data-zb-kp="${ma}"]`).first();
                        await loc.scrollIntoViewIfNeeded({ timeout: conLai(3000) }).catch(() => {});
                        const box = await loc.boundingBox().catch(() => null);
                        const rect = box
                            ? { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.width), h: Math.round(box.height) }
                            : target.rect;
                        if (typeof onTruocKhiBam === 'function') {
                            const preview = await chupAnh({ rect, nhan: `${ma}: ${target.nhan}` }).catch(() => null);
                            if (preview) await onTruocKhiBam({ target, anh: preview });
                        }
                        if (rect && rect.w > 0 && rect.h > 0) {
                            await page.mouse.move(rect.x + rect.w / 2, rect.y + rect.h / 2, { steps: 5 }).catch(() => {});
                        }
                        const taiTruoc = taiXuong.length;
                        await loc.click({ timeout: conLai(5000) }).catch(() => {});
                        await Promise.race([
                            page.waitForLoadState('domcontentloaded', { timeout: conLai(2500) }).catch(() => {}),
                            sleep(Math.min(750, conLai(750)))
                        ]);
                        await choTrangYen(2500);
                        if (crossOriginBlockedReason) {
                            const anhCuoi = await chupAnh().catch(() => null);
                            throw Object.assign(new WebError(crossOriginBlockedReason), { code: 'cross_origin', ...(anhCuoi ? { anhCuoi } : {}) });
                        }
                        if (taiXuong.length > taiTruoc || blockedFileReason) {
                            const anhCuoi = await chupAnh().catch(() => null);
                            const safeU = (() => { try { return kiemUrl(page.url()); } catch { return initialUrl; } })();
                            throw Object.assign(new WebError('Phần tử vừa bấm kích hoạt tải tệp về máy — sandbox chặn và thoát ngay'), { code: 'download', dauHieu: dauHieuHienCo({ urlCuoi: safeU }), ...(anhCuoi ? { anhCuoi } : {}) });
                        }
                        const sauUrl = urlHienTai();
                        if (sauUrl.origin !== gocBanDau) {
                            const anhCuoi = await chupAnh().catch(() => null);
                            throw Object.assign(new WebError(`Cú bấm tự chuyển sang miền khác (${sauUrl.hostname}) — dừng khám phá để giữ phạm vi an toàn`), { code: 'cross_origin', urlCuoi: sauUrl.href, ...(anhCuoi ? { anhCuoi } : {}) });
                        }
                        if (urlDaDi[urlDaDi.length - 1] !== sauUrl.href) urlDaDi.push(sauUrl.href);
                        hienTai = await quetVaKiemTra({ layUngVien: true });
                        return { target, trang: hienTai };
                    },
                    cuon: async (huong = 'xuong') => {
                        const delta = huong === 'len' ? -520 : 520;
                        await page.mouse.wheel(0, delta).catch(() => page.evaluate(d => window.scrollBy(0, d), delta));
                        await choTrangYen(1500);
                        hienTai = await quetVaKiemTra({ layUngVien: true });
                        return hienTai;
                    },
                    quayLai: async () => {
                        if (urlDaDi.length <= 1) return hienTai;
                        await page.goBack({ waitUntil: 'domcontentloaded', timeout: conLai(5000) }).catch(() => {});
                        await choTrangYen(2500);
                        urlDaDi.pop();
                        hienTai = await quetVaKiemTra({ layUngVien: true });
                        return hienTai;
                    }
                };
                return await boiCanh.onTrangSanSang(phien);
            }

            return {
                url: ketQuaDau.url,
                tieuDe: ketQuaDau.tieuDe,
                chu: ketQuaDau.chu,
                cat: ketQuaDau.cat,
                cheDo: ketQuaDau.cheDo,
                canhBao: ketQuaDau.canhBao,
                dauHieu: ketQuaDau.dauHieu,
                lienKet: ketQuaDau.lienKet
            };
        };

        try {
            return await Promise.race([thucThi(), abortWithTimeout]);
        } finally {
            clearTimeout(henGio);
            await dongNhanh(page?.close(), 1200);
            await dongNhanh(context?.close(), 1800);
            await dongNhanh(browser?.close(), CLOSE_TIMEOUT_MS);
            if (browserProc && browserProc.exitCode === null && !browserProc.killed) {
                try { browserProc.kill('SIGKILL'); } catch { /* đã thoát */ }
            }
            await dongNhanh(hoDen?.dong(), 1000);
        }
    });
}
