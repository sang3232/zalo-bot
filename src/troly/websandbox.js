import dns from 'dns';
import net from 'net';
import { createRequire } from 'module';
import { logger } from '../logger.js';
import { dauHieuTrang, dauHieuMa, maTrongHtml, gopDauHieu, loaiONhap, moTaDauHieu, LENH_CHO_AI } from './linkdoc.js';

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
        const tongHan = timeoutMs + choThemMs;
        const deadline = Date.now() + tongHan;
        const conLai = (maxMs = tongHan) => Math.max(500, Math.min(maxMs, deadline - Date.now()));

        let browser = null;
        let context = null;
        let page = null;
        let browserProc = null;
        let hoDen = null;
        let ssrfBlockedReason = '';
        let blockedFileReason = '';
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

                    if (BLOCKED_RESOURCE_TYPES.has(rType)) {
                        return route.abort('blockedbyclient').catch(() => {});
                    }

                    soRequest++;
                    if (soRequest > MAX_REQUEST || tongByte > MAX_TONG_BYTE) {
                        return route.abort('blockedbyclient').catch(() => {});
                    }

                    let kq;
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

                // Chờ ngắn cho SPA/JS render thêm nội dung (+ thời gian soi hành vi khi kiểm tra link)
                const waitLeft = Math.min(SETTLE_MS + choThemMs, Math.max(200, deadline - Date.now() - 1200));
                if (waitLeft > 200) {
                    await Promise.race([
                        choThemMs ? sleep(waitLeft) : page.waitForLoadState('networkidle', { timeout: waitLeft }).catch(() => {}),
                        sleep(waitLeft)
                    ]);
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

            let finalUrlObj;
            try {
                finalUrlObj = kiemUrl(page.url());
            } catch (e) {
                throw loiSandbox(e.message);
            }
            if (laDuoiTepNguyHiem(finalUrlObj.pathname)) {
                throw loiSandbox('Trang chuyển hướng tới tệp thực thi / nén — sandbox đã chặn', { urlCuoi: finalUrlObj });
            }

            const dom = await page.evaluate((maxChu) => {
                const title = document.title || '';
                const body = document.body;
                // innerText trên DOM sống: Chromium tự bỏ phần tử display:none / visibility:hidden (chống prompt injection ẩn)
                const text = body ? String(body.innerText || '').slice(0, maxChu) : '';
                // Chữ bị ẩn (để soi câu ra lệnh cho AI giấu trong trang)
                const chuAn = [];
                if (body) {
                    const w = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
                    let n;
                    let dem = 0;
                    while ((n = w.nextNode()) && dem < 20000 && chuAn.length < 30) {
                        dem++;
                        const t = String(n.nodeValue || '').trim();
                        const el = n.parentElement;
                        if (t.length < 12 || !el || /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
                        if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') chuAn.push(t.slice(0, 500));
                    }
                }
                const moTaO = (i) => [i.type, i.name, i.id, i.placeholder, i.autocomplete, i.getAttribute('aria-label') || ''].join(' ');
                const oNhap = [...document.querySelectorAll('input, textarea')].slice(0, 200).map(moTaO);
                const soMatKhau = document.querySelectorAll('input[type="password"]').length;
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
                const hasTurnstile = !!document.querySelector('.cf-turnstile, #cf-challenge-running, iframe[src*="challenges.cloudflare.com"]');
                const hasRecaptcha = !!document.querySelector('.g-recaptcha, iframe[src*="google.com/recaptcha"], iframe[src*="recaptcha.net"]');
                const hasHcaptcha = !!document.querySelector('.h-captcha, iframe[src*="hcaptcha.com"]');
                const bodyHtmlSample = (document.documentElement?.outerHTML || '').slice(0, 24000);
                return { title, text, chuAn, oNhap, soMatKhau, forms, links, hasTurnstile, hasRecaptcha, hasHcaptcha, bodyHtmlSample };
            }, MAX_CHU_DOM);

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
            const thongTinTrang = { urlCuoi: finalUrlObj, tieuDe, chu: cleanText, chuAn: (dom.chuAn || []).filter(t => LENH_CHO_AI.test(t)), form };
            const dauHieu = dauHieuHienCo(thongTinTrang);

            // CAPTCHA / Turnstile / Cloudflare / HTTP 429 / tường đăng nhập → DỪNG RÕ RÀNG, không vượt
            const domChallenge = cleanText.length < 2500 && (dom.hasTurnstile || dom.hasRecaptcha || dom.hasHcaptcha);
            const chan = domChallenge
                ? { loai: 'captcha', lyDo: 'Trang có xác minh chống bot (CAPTCHA / Cloudflare Turnstile) — bot dừng lại để bạn tự mở kiểm tra trên trình duyệt.' }
                : phatHienChanBot({
                    status: lastMainStatus,
                    headers: lastMainHeaders,
                    html: dom.bodyHtmlSample,
                    text: cleanText,
                    title: tieuDe,
                    hasPasswordInput: (dom.soMatKhau || 0) > 0,
                    url: finalUrlObj.href,
                    fromSandbox: true
                });

            if (chan) {
                throw Object.assign(new WebError(chan.lyDo), { code: chan.loai, choMs: chan.choMs, hostCooldown: finalUrlObj.hostname, dauHieu, tieuDe, urlCuoi: finalUrlObj.href });
            }

            if (lastMainStatus >= 400 && !cleanText) {
                throw Object.assign(new WebError(`Trang trả lỗi HTTP ${lastMainStatus}`), { dauHieu });
            }

            if (!cleanText) {
                throw Object.assign(new WebError('Trang mở trong sandbox nhưng không có chữ hiển thị'), { dauHieu, tieuDe, urlCuoi: finalUrlObj.href });
            }

            const canhBao = dauHieu.map(moTaDauHieu);
            logger.info(`[Trợ lý] 🛡️ Đã đọc qua sandbox cô lập: ${finalUrlObj.hostname} (${cleanText.length} ký tự, ${soRequest} request, ${Math.round(tongByte / 1024)} KB${canhBao.length ? `, ${canhBao.length} cảnh báo` : ''})`);
            return {
                url: finalUrlObj.href,
                tieuDe,
                chu: cleanText.slice(0, MAX_CHU_TRANG),
                cat: cleanText.length > MAX_CHU_TRANG,
                cheDo: 'sandbox',
                canhBao,
                dauHieu,
                lienKet: (dom.links || []).slice(0, 40)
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
