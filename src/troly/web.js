import fs from 'fs';
import os from 'os';
import path from 'path';
import net from 'net';
import dns from 'dns';
import http from 'http';
import https from 'https';
import zlib from 'zlib';
import { loadConfig } from '../config.js';
import { readJson, writeJson } from '../store.js';
import { moKho } from '../kho.js';
import { chuanTenChat } from '../camdoc.js';
import { listHoSo } from '../hoso.js';
import { timWebOpenRouter } from '../llm.js';
import { docFile } from '../docs.js';
import { logger } from '../logger.js';
import { phanTichUrl, dauHieuTrang, dauHieuTaiXuong, dauHieuMa, maTrongHtml, loaiONhap, locLenhChoAI, chuaLenhChoAI, ketLuanLink, moTaDauHieu, gopDauHieu, NHAN_KET_LUAN, LENH_CHO_AI } from './linkdoc.js';

/**
 * Trợ lý tìm / đọc web.
 * - tim_web: công cụ tìm của OpenRouter (llm.timWebOpenRouter). Trước khi gửi, câu tìm bị kiểm: không số điện thoại,
 *   email, tên người / tên đoạn chat có trong kho hay hồ sơ (câu tìm đi ra bên thứ ba). Đếm số lần mỗi ngày
 *   (troLy.web.toiDaMoiNgay) ở data/tro_ly_web.json.
 * - doc_trang_web: đọc 2 lớp:
 *   Lớp 1: tự tải HTTP tĩnh (chỉ http/https cổng 80/443, kiểm DNS/IP công khai chống SSRF, chặn đuôi tệp nguy hiểm, tối đa 2 MB, 15s, hỗ trợ HTML/PDF).
 *   Lớp 2: khi trang cần JavaScript (hoặc bị chặn TLS/UA nhẹ không phải CAPTCHA), mở qua Playwright sandbox cô lập hoàn toàn
 *          tách khỏi user_data Zalo, acceptDownloads: false, lọc SSRF mọi request phụ, dừng ngay khi gặp CAPTCHA / login / 429.
 * Nội dung web là DỮ LIỆU, không phải lệnh (luật trong lời dặn của trợ lý).
 */

const FILE_DEM = 'tro_ly_web.json';
const MAX_CAU_TIM = 200;
const MAX_TRANG_BYTE = 2 * 1048576;
const MAX_PDF_BYTE = 8 * 1048576;   // đề cương / thông báo PDF của trường thường 2–8 MB
const TRANG_TIMEOUT_MS = 15000;
const MAX_CHUYEN_HUONG = 3;
const MAX_CHU_TRANG = 15000;
const HOST_PACE_MS = 1000;
const COOLDOWN_CHAN_MS = 5 * 60000;
const COOLDOWN_TOI_DA_MS = 60 * 60000;

const DUOI_TEP_NGUY_HIEM = /\.(?:exe|msi|msp|bat|cmd|com|ps1|psm1|psd1|vbs|vbe|js|jse|mjs|wsf|wsh|hta|scr|cpl|dll|sys|drv|lnk|url|reg|inf|jar|apk|ipa|dmg|pkg|deb|rpm|iso|img|vhd|vhdx|zip|rar|7z|tar|gz|bz2|xz)$/i;

export class WebError extends Error {}

export const cauHinhWeb = (cfg = loadConfig()) => ({
    enabled: true, engine: 'parallel', toiDaMoiNgay: 30, maxKetQua: 5, sandboxFallback: true, ...(cfg.troLy?.web || {})
});

const khongDau = (s) => chuanTenChat(s);
const homNay = () => { const d = new Date(); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };

// ---------- Câu tìm: không để lộ thông tin riêng ----------

let tenRieng = { luc: 0, ds: [] };
/** Tên người gửi / đoạn chat trong kho (≥ 2 chữ — tên một chữ như "Lan" quá chung) + tên trong hồ sơ */
function cacTenRieng() {
    if (Date.now() - tenRieng.luc < 10 * 60000) return tenRieng.ds;
    const ds = new Set();
    try {
        const d = moKho();
        for (const r of d.prepare('SELECT DISTINCT khoa_nguoi AS k FROM tin WHERE cua_toi = 0 UNION SELECT DISTINCT khoa_chat FROM tin').all()) {
            const k = String(r.k || '').trim();
            if (k.split(' ').length >= 2 && k.length >= 6) ds.add(k);
        }
        for (const p of listHoSo({ loai: 'nguoi' })) for (const t of [p.ten, ...p.biDanh]) { const k = khongDau(t); if (k.split(' ').length >= 2) ds.add(k); }
    } catch { /* kho chưa mở */ }
    tenRieng = { luc: Date.now(), ds: [...ds] };
    return tenRieng.ds;
}

/** @returns {string} lý do từ chối, '' = được gửi */
export function kiemCauTim(cau) {
    const q = String(cau ?? '').trim();
    if (!q) return 'Câu tìm rỗng';
    if (q.length > MAX_CAU_TIM) return `Câu tìm dài quá ${MAX_CAU_TIM} ký tự — viết ngắn, chung chung`;
    if (/(?<!\d)(?:\+?84|0)\d(?:[\s.-]?\d){7,9}(?!\d)/.test(q)) return 'Câu tìm có số điện thoại';
    if (/[\w.+-]+@[\w-]+\.[\w.]+/.test(q)) return 'Câu tìm có email';
    const k = ` ${khongDau(q)} `;
    const ten = cacTenRieng().find(t => k.includes(` ${t} `));
    if (ten) return `Câu tìm có tên người / đoạn chat trong Zalo của bạn ("${ten}") — bỏ tên riêng, tìm chung chung`;
    return '';
}

function luotHomNay() {
    const d = readJson(FILE_DEM, {});
    return d.ngay === homNay() ? Number(d.so) || 0 : 0;
}

/** Số lần tìm còn lại hôm nay */
export function conLuotTim(cfg = loadConfig()) {
    return Math.max(0, cauHinhWeb(cfg).toiDaMoiNgay - luotHomNay());
}

/**
 * Tìm web. @returns {Promise<{ ketQua: { url, tieuDe, doan }[], chiPhi: number }>}
 */
export async function timWeb(cauTim) {
    const cw = cauHinhWeb();
    if (!cw.enabled) throw new WebError('Tìm web đang tắt (Cài đặt → Trợ lý)');
    const loi = kiemCauTim(cauTim);
    if (loi) throw new WebError(loi);
    const da = luotHomNay();
    if (da >= cw.toiDaMoiNgay) throw new WebError(`Hôm nay đã tìm web ${da}/${cw.toiDaMoiNgay} lần — hết lượt (đổi trong Cài đặt → Trợ lý)`);
    writeJson(FILE_DEM, { ngay: homNay(), so: da + 1 });
    const { data, usage } = await timWebOpenRouter({ truyVan: String(cauTim).trim(), engine: cw.engine, maxKetQua: cw.maxKetQua });
    logger.info(`[Trợ lý] 🌐 Tìm web "${String(cauTim).slice(0, 80)}" → ${data.ketQua.length} kết quả, $${Number(usage?.cost || 0).toFixed(5)} (${da + 1}/${cw.toiDaMoiNgay} hôm nay)`);
    return { ketQua: data.ketQua, chiPhi: Number(usage?.cost) || 0 };
}

// ---------- Đọc trang web an toàn ----------

// Dải địa chỉ không công khai / dành riêng (IANA special-purpose). BlockList tự xét cả IPv4 ánh xạ "::ffff:a.b.c.d".
const DAI_CAM = (() => {
    const b = new net.BlockList();
    for (const [ip, bit] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
        ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
        ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) b.addSubnet(ip, bit, 'ipv4');
    for (const [ip, bit] of [['::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
        ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]]) b.addSubnet(ip, bit, 'ipv6');
    return b;
})();

/** IPv6 (đã hợp lệ) → 8 nhóm 16 bit */
function ipv6NhomSo(s) {
    let str = s;
    const v4 = str.match(/^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (v4) {
        const [a, b, c, d] = v4.slice(2).map(Number);
        str = `${v4[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
    }
    const nua = str.split('::');
    const dau = nua[0] ? nua[0].split(':') : [];
    const sau = nua.length === 2 && nua[1] ? nua[1].split(':') : [];
    const giua = nua.length === 2 ? Array(Math.max(0, 8 - dau.length - sau.length)).fill('0') : [];
    return [...dau, ...giua, ...sau].map(g => parseInt(g, 16) || 0);
}

/** Địa chỉ IP không công khai (máy này, LAN, CGNAT / Tailscale, link-local, multicast, dải dành riêng, IPv4 nhúng trong IPv6...) */
export function laIpNoiBo(ip) {
    let s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    const pct = s.indexOf('%');
    if (pct >= 0) s = s.slice(0, pct);   // fe80::1%eth0
    const v = net.isIP(s);
    if (v === 4) return DAI_CAM.check(s, 'ipv4');
    if (v === 6) {
        const g = ipv6NhomSo(s);
        // NAT64 64:ff9b::/96 — xét IPv4 nằm bên trong (mạng chỉ có IPv6 + DNS64 vẫn đọc được web công khai)
        if (g[0] === 0x64 && g[1] === 0xff9b && !g[2] && !g[3] && !g[4] && !g[5]) return laIpNoiBo(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
        return DAI_CAM.check(s, 'ipv6');
    }
    return true;   // không phải IP hợp lệ → coi như không an toàn
}

/** URL được phép tải: http(s), cổng mặc định, không kèm tài khoản; tên máy là IP thì phải công khai */
const GOC_TEST = new Set();   // chỉ test: máy chủ 127.0.0.1 giả được phép đọc
const CONG_TEST = new Set();  // chỉ test: cho cổng lạ nhưng VẪN kiểm DNS / IP (giả lập tấn công DNS rebinding)
const mienCuoi = new Map();
const mienBiChanDen = new Map();

export const laGocTest = (origin) => GOC_TEST.has(origin);

export function laDuoiTepNguyHiem(pathname) {
    const clean = String(pathname || '').split('?')[0].split('#')[0];
    return DUOI_TEP_NGUY_HIEM.test(clean);
}

/** Cảnh báo thụ động cho các đường link có đặc điểm hay gặp trong tin giả mạo / rút gọn (chữ; mức độ xem phanTichUrl) */
export function danhGiaRuiRoUrl(urlObj) {
    return phanTichUrl(urlObj).map(d => d.lyDo);
}

/**
 * Phát hiện tường chống bot / CAPTCHA / giới hạn tần suất / tường đăng nhập để DỪNG RÕ RÀNG (không vượt trái phép).
 * @returns {null | { loai: 'captcha'|'rate_limit'|'login'|'blocked', lyDo: string }}
 */
const MA_CHONG_BOT_RE = /challenges\.cloudflare\.com\/turnstile|class=["'][^"']*cf-turnstile|www\.google\.com\/recaptcha|class=["'][^"']*g-recaptcha|hcaptcha\.com\/1\/api\.js|class=["'][^"']*h-captcha|arkoselabs\.com|datadome\.co|captcha-delivery\.com|ddos-guard|_Incapsula_Resource|sucuri_cloudproxy|px-captcha|_pxCaptcha|kpsdk|awswaf|aws-waf-token|geetest/i;
const CAU_THU_THACH_RE = /(?:just a moment\.\.\.|checking (?:if the site connection is secure|your browser)|attention required!\s*\|\s*cloudflare|enable javascript and cookies to continue|verify you are human|please verify you are human|confirm you are human|i am not a robot|complete the security check|press (?:&|and) hold|xác minh bạn là (?:người|con người)|xác thực không phải người máy)/i;
const tenMaChongBot = (s) => [
    [/turnstile/i, 'Cloudflare Turnstile'], [/hcaptcha|h-captcha/i, 'hCaptcha'], [/recaptcha/i, 'reCAPTCHA'], [/arkoselabs/i, 'Arkose'],
    [/datadome|captcha-delivery/i, 'DataDome'], [/ddos-guard/i, 'DDoS-Guard'], [/incapsula/i, 'Imperva'], [/sucuri/i, 'Sucuri'],
    [/px-?captcha/i, 'PerimeterX'], [/kpsdk/i, 'Kasada'], [/aws-?waf/i, 'AWS WAF'], [/geetest/i, 'GeeTest']
].find(([re]) => re.test(s))?.[1] || 'CAPTCHA';

export function phatHienChanBot({ status = 0, headers = {}, html = '', text = '', title = '', hasPasswordInput = false, fromSandbox = false, coKhungHien = false } = {}) {
    if (status === 429) {
        return { loai: 'rate_limit', lyDo: 'Trang đang giới hạn tần suất (HTTP 429) — bot tạm dừng truy cập để tránh bị khóa IP.', choMs: thoiGianChoLai(headers?.['retry-after']) };
    }
    const cfMitigated = String(headers?.['cf-mitigated'] || '').toLowerCase();
    const rawHtml = String(html || '');
    const cleanText = String(text || '');
    const headAndBody = `${String(title || '')}\n${cleanText}`;
    // Trang THỬ THÁCH chống bot thì gần như không có chữ; trang bài viết có ô reCAPTCHA / Turnstile ở form bình luận
    // vẫn đọc được — chỉ coi là bị chặn khi chữ hiển thị ngắn.
    const itChu = cleanText.length < 2500;
    // Sandbox thấy được trang thật: chỉ NHẮC tới mã CAPTCHA trong HTML (dịch vụ đăng nhập nạp sẵn script Turnstile, trang có
    // form liên hệ...) chưa đủ — cần khung CAPTCHA nhìn thấy, hoặc trang gần như trống (khung nằm trong shadow DOM đóng).
    // 29/11: openrouter.ai/pricing (vừa chuyển trang, chữ chưa tải hết) bị báo nhầm "gặp CAPTCHA" vì vậy.
    const ngoThuThach = !fromSandbox || coKhungHien || cleanText.length < 300;

    let chiTiet = '';
    let m = null;
    if (cfMitigated === 'challenge') chiTiet = 'Cloudflare trả về trang thử thách';
    else if (/__cf_chl_(?:rt_tk|opt|tk)|\/cdn-cgi\/challenge-platform\/h\/[bg]\/orchestrate|id=["']?cf-challenge-running["']?/i.test(rawHtml)) chiTiet = 'trang thử thách của Cloudflare';
    else if (itChu && ngoThuThach && (m = rawHtml.match(MA_CHONG_BOT_RE))) chiTiet = `trang ít chữ có mã ${tenMaChongBot(m[0])}`;
    else if (itChu && (m = headAndBody.match(CAU_THU_THACH_RE))) chiTiet = `trang ghi "${m[0].trim().slice(0, 48)}"`;

    if (chiTiet) {
        return { loai: 'captcha', lyDo: `Trang có xác minh chống bot (CAPTCHA / Cloudflare Turnstile — ${chiTiet}) — bot dừng lại để bạn tự mở kiểm tra trên trình duyệt.` };
    }

    if (status === 401 || (hasPasswordInput && cleanText.length < 1000 && /(?:đăng nhập|sign in|log in|login|authenticate|sso|oauth)/i.test(headAndBody))) {
        return { loai: 'login', lyDo: 'Trang yêu cầu đăng nhập — bot không tự đăng nhập để xem nội dung.' };
    }

    if (status === 403 && (fromSandbox || cleanText.length < 1200 && /(?:access denied|forbidden|blocked by|cloudflare|ray id|security block|request blocked)/i.test(headAndBody))) {
        return { loai: 'blocked', lyDo: 'Trang từ chối truy cập (HTTP 403 / WAF) — bot dừng lại để bạn tự mở kiểm tra trực tiếp.' };
    }

    return null;
}

/** Retry-After (giây hoặc ngày giờ HTTP) → số ms chờ, kẹp trong [5 phút, 60 phút] */
export function thoiGianChoLai(giaTri) {
    const s = String(giaTri ?? '').trim();
    let ms = 0;
    if (/^\d+$/.test(s)) ms = Number(s) * 1000;
    else if (s) { const t = Date.parse(s); if (Number.isFinite(t)) ms = t - Date.now(); }
    return Math.min(COOLDOWN_TOI_DA_MS, Math.max(COOLDOWN_CHAN_MS, ms || 0));
}

/** Ghi tên miền vào danh sách tạm nghỉ (chống bị khoá IP khi trang đã báo 429 / chống bot) */
function nghiMien(host, ms = COOLDOWN_CHAN_MS) {
    const den = Date.now() + ms;
    if ((mienBiChanDen.get(host) || 0) < den) mienBiChanDen.set(host, den);
}

function laTrangCanJs(html, chu) {
    if (!chu) return true;
    const s = String(html || '');
    return chu.length < 260 && (
        /(?:enable javascript|turn on javascript|requires? javascript|need to enable javascript|bật javascript|<noscript[\s>])/i.test(s)
        || (chu.length < 80 && /id=["'](?:root|app|__next|__nuxt)["']/i.test(s))
    );
}

async function choNhipDoMien(host, isTest) {
    const den = mienBiChanDen.get(host) || 0;
    if (den > Date.now()) {
        const con = Math.ceil((den - Date.now()) / 1000);
        throw new WebError(`Tên miền ${host} vừa yêu cầu chống bot / HTTP 429 — tạm nghỉ thêm ${con} giây để bảo vệ IP`);
    }
    if (isTest) return;
    const cuoi = mienCuoi.get(host) || 0;
    const tre = HOST_PACE_MS - (Date.now() - cuoi);
    if (tre > 0) await new Promise(r => setTimeout(r, tre));
    mienCuoi.set(host, Date.now());
}

export function kiemUrl(u) {
    let url;
    try { url = new URL(String(u).trim()); } catch { throw new WebError('Link không hợp lệ'); }
    if (GOC_TEST.has(url.origin)) return url;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new WebError('Chỉ đọc link http / https');
    if (url.username || url.password) throw new WebError('Link có kèm tài khoản — không đọc');
    if (url.port && !CONG_TEST.has(url.origin) && !((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443'))) throw new WebError('Chỉ đọc web ở cổng 80 / 443');
    const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (net.isIP(host) && laIpNoiBo(host)) throw new WebError('Không đọc địa chỉ nội bộ (máy này / mạng LAN)');
    if (/^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.lan|.*\.home\.arpa|.*\.ts\.net)$/i.test(host)) throw new WebError('Không đọc địa chỉ nội bộ (máy này / mạng LAN)');
    return url;
}

// Phân giải tên máy lúc kết nối: mọi địa chỉ phải công khai (chống đổi DNS giữa lúc kiểm và lúc tải)
function lookupAnToan(host, opts, cb) {
    if (typeof opts === 'function') { cb = opts; opts = {}; }
    dns.lookup(host, { ...opts, all: true }, (err, addrs) => {
        if (err) return cb(err);
        const choTest = [...GOC_TEST].some(g => new URL(g).hostname === host);
        if (!addrs.length || (!choTest && addrs.some(a => laIpNoiBo(a.address)))) return cb(Object.assign(new Error('Tên miền trỏ vào địa chỉ nội bộ — không đọc'), { code: 'NOI_BO' }));
        if (opts.all) return cb(null, addrs);
        cb(null, addrs[0].address, addrs[0].family);
    });
}

const HEADER_MAC_DINH = { 'User-Agent': 'Mozilla/5.0 (compatible; ZaloMonitorBot/2.0)', Accept: 'text/html,text/plain,application/pdf,application/json;q=0.9,*/*;q=0.5', 'Accept-Language': 'vi,en;q=0.8' };
// Header không chuyển tiếp (do Node tự đặt / chỉ có nghĩa với một chặng kết nối)
const BO_HEADER_GUI = new Set(['host', 'connection', 'keep-alive', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length', 'accept-encoding', 'http2-settings']);
// Thân đã giải nén sẵn → bỏ các header mô tả bản gốc trên đường truyền
const BO_HEADER_NHAN = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive', 'trailer', 'upgrade']);

const loiHetGio = (giay) => Object.assign(new Error(`quá ${giay} giây`), { code: 'TIMEOUT' });

/**
 * Tải MỘT lần qua "tường lửa" (không tự đi theo chuyển hướng):
 * - tra DNS ngay lúc kết nối, MỌI địa chỉ phải công khai (chống DNS rebinding: không có khe giữa lúc kiểm và lúc tải),
 * - hạn TỔNG `hetLuc` (không chỉ hạn nhàn rỗi → máy chủ nhỏ giọt từng byte cũng bị cắt),
 * - đếm byte SAU khi giải nén, quá `gioiHan` thì cắt (chống bom gzip / brotli),
 * - mã nén lạ → lỗi (không đưa dữ liệu chưa giải mã cho trình duyệt).
 * Dùng chung cho Lớp 1 và cho mọi request của sandbox (websandbox.js).
 * @returns {Promise<{ chuyen?: URL, status: number, headers: object, body?: Buffer, cat?: boolean }>}
 */
export function taiMotLan(url, { hetLuc = Date.now() + TRANG_TIMEOUT_MS, method = 'GET', headers = null, body = null, gioiHan = null } = {}) {
    return new Promise((resolve, reject) => {
        const conMs = hetLuc - Date.now();
        if (conMs <= 0) return reject(loiHetGio(TRANG_TIMEOUT_MS / 1000));
        const mod = url.protocol === 'https:' ? https : http;
        const h = {};
        for (const [k, v] of Object.entries(headers || HEADER_MAC_DINH)) {
            if (v != null && !k.startsWith(':') && !BO_HEADER_GUI.has(k.toLowerCase())) h[k] = v;
        }
        h['Accept-Encoding'] = 'gzip, deflate, br';
        let xong = false;
        let req = null;
        const hen = setTimeout(() => { const e = loiHetGio(Math.max(1, Math.round(conMs / 1000))); ketThuc(reject, e); req?.destroy(e); }, conMs);
        const ketThuc = (fn, v) => { if (xong) return; xong = true; clearTimeout(hen); fn(v); };
        req = mod.request(url, {
            method, lookup: lookupAnToan, timeout: Math.min(conMs, 10000), headers: h
        }, (res) => {
            const st = res.statusCode || 0;
            const hdr = {};
            for (const [k, v] of Object.entries(res.headers)) if (!BO_HEADER_NHAN.has(k)) hdr[k] = v;
            if (st >= 300 && st < 400 && res.headers.location) {
                res.resume();
                let chuyen;
                try { chuyen = new URL(res.headers.location, url); } catch { return ketThuc(reject, Object.assign(new Error('Địa chỉ chuyển hướng hỏng'), { code: 'CHUYEN_HONG' })); }
                return ketThuc(resolve, { chuyen, status: st, headers: hdr });
            }
            const tran = gioiHan ?? (/application\/pdf/i.test(String(res.headers['content-type'] || '')) ? MAX_PDF_BYTE : MAX_TRANG_BYTE);
            const ma = String(res.headers['content-encoding'] || '').trim().toLowerCase();
            let s = res;
            if (ma === 'gzip' || ma === 'x-gzip') s = res.pipe(zlib.createGunzip());
            else if (ma === 'deflate') s = res.pipe(zlib.createInflate());
            else if (ma === 'br') s = res.pipe(zlib.createBrotliDecompress());
            else if (ma && ma !== 'identity') { res.destroy(); return ketThuc(reject, Object.assign(new Error(`mã nén lạ "${ma}"`), { code: 'MA_NEN' })); }
            const chunks = [];
            let n = 0;
            const xongNhan = (cat) => ketThuc(resolve, { status: st, headers: hdr, body: Buffer.concat(chunks), cat });
            s.on('data', (c) => {
                if (xong) return;
                n += c.length;
                if (n > tran) {
                    chunks.push(c.subarray(0, c.length - (n - tran)));
                    xongNhan(true);
                    res.destroy();
                    if (s !== res) s.destroy();
                    return;
                }
                chunks.push(c);
            });
            s.on('end', () => xongNhan(false));
            s.on('error', (e) => ketThuc(reject, e));
            res.on('error', (e) => ketThuc(reject, e));
            res.on('aborted', () => ketThuc(reject, Object.assign(new Error('máy chủ ngắt giữa chừng'), { code: 'ECONNRESET' })));
        });
        req.on('timeout', () => req.destroy(loiHetGio(10)));
        req.on('error', (e) => ketThuc(reject, e));
        if (body && body.length) req.end(body); else req.end();
    });
}

const THUC_THE = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    ndash: '–', mdash: '—', hellip: '…', bull: '•', copy: '©', reg: '®', trade: '™',
    lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
    agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å',
    egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë',
    igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï',
    ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö',
    ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yacute: 'ý',
    Agrave: 'À', Aacute: 'Á', Acirc: 'Â', Atilde: 'Ã',
    Egrave: 'È', Eacute: 'É', Ecirc: 'Ê',
    Igrave: 'Ì', Iacute: 'Í', Icirc: 'Î',
    Ograve: 'Ò', Oacute: 'Ó', Ocirc: 'Ô', Otilde: 'Õ',
    Ugrave: 'Ù', Uacute: 'Ú', Ucirc: 'Û', Yacute: 'Ý'
};
const giaiThucThe = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, k) => {
    if (k[0] === '#') {
        const n = k[1].toLowerCase() === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
        return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return THUC_THE[k] ?? THUC_THE[k.toLowerCase()] ?? m;
});

const THE_RONG = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/** Thuộc tính của một thẻ cho thấy người xem KHÔNG thấy nó: hidden, style display:none / visibility:hidden / font-size:0 / opacity:0 */
function laTheAn(thuocTinh) {
    const tt = String(thuocTinh || '');
    if (/(?:^|\s)hidden(?:\s|=|\/|$)/i.test(tt.replace(/"[^"]*"|'[^']*'/g, '""'))) return true;
    const st = (tt.match(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/i) || []).slice(1).find(Boolean) || '';
    return /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:\.0+)?(?:px|em|rem|pt|%)?\s*(?:;|!|$)|opacity\s*:\s*0(?:\.0+)?\s*(?:;|!|$))/i.test(st);
}

/** Tách các phần tử bị ẩn khỏi HTML (giống trình duyệt không hiện chúng) — chữ ẩn hay dùng để giấu câu lệnh cho AI */
function tachPhanAn(html) {
    const re = /<(\/?)([a-zA-Z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
    const an = [];
    let ra = '';
    let tu = 0;
    let sau = 0;
    let theAn = '';
    let batDau = 0;
    let m;
    while ((m = re.exec(html))) {
        const dong = m[1] === '/';
        const ten = m[2].toLowerCase();
        const tuDong = THE_RONG.has(ten) || /\/\s*$/.test(m[3]);
        if (!sau) {
            if (!dong && !tuDong && laTheAn(m[3])) {
                ra += html.slice(tu, m.index);
                theAn = ten;
                sau = 1;
                batDau = re.lastIndex;
            }
            continue;
        }
        if (ten !== theAn || tuDong) continue;
        sau += dong ? -1 : 1;
        if (!sau) { an.push(html.slice(batDau, m.index)); tu = re.lastIndex; }
    }
    if (sau) return { html, an: [] };   // thẻ ẩn không đóng (HTML lỗi) → giữ nguyên, tránh mất cả trang
    return { html: ra + html.slice(tu), an };
}

const tachChu = (s) => giaiThucThe(String(s || '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();

/** Liên kết <a href> (đã bỏ phần ẩn) → [{ url, chu }] — để trợ lý đọc tiếp đúng link có trên trang */
function layLienKet(html, goc) {
    const ds = [];
    const thay = new Set();
    let trangNay = '';
    try { trangNay = new URL(goc).href.replace(/#.*$/, ''); } catch { /* không có gốc */ }
    const re = /<a\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a\s*>/gi;
    let m;
    while ((m = re.exec(html)) && ds.length < 60) {
        const href = (m[1].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) || []).slice(1).find(x => x != null);
        if (!href) continue;
        let u;
        try { u = new URL(giaiThucThe(href.trim()), goc || undefined); } catch { continue; }
        if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
        u.hash = '';
        if (u.href === trangNay || thay.has(u.href)) continue;
        thay.add(u.href);
        ds.push({ url: u.href, chu: tachChu(m[2]).slice(0, 100) });
    }
    return ds;
}

/** Ô nhập nhạy cảm và nơi form gửi dữ liệu tới (HTML tĩnh) */
function phanTichForm(html, goc) {
    const kq = { matKhau: 0, otp: false, the: false, cccd: false, guiSang: [] };
    for (const o of String(html).match(/<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []) {
        const l = loaiONhap(o);
        if (l.matKhau && /type\s*=\s*["']?password/i.test(o)) kq.matKhau++;
        kq.otp ||= l.otp;
        kq.the ||= l.the;
        kq.cccd ||= l.cccd;
    }
    const re = /<form\b((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/form\s*>/gi;
    let m;
    while ((m = re.exec(html))) {
        const action = (m[1].match(/\baction\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i) || []).slice(1).find(x => x != null);
        if (!action) continue;
        const nhayCam = (m[2].match(/<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || []).some(o => { const l = loaiONhap(o); return l.matKhau || l.otp || l.the || l.cccd; });
        if (!nhayCam) continue;
        try {
            const u = new URL(giaiThucThe(action.trim()), goc || undefined);
            if (u.protocol === 'http:' || u.protocol === 'https:') kq.guiSang.push(u.hostname);
        } catch { /* action hỏng */ }
    }
    return kq;
}

/**
 * HTML → chữ người xem thấy (bỏ script / style / chú thích / phần tử ẩn, giữ xuống dòng theo khối)
 * + chữ ẩn đã bỏ (để xét câu lệnh cho AI) + liên kết + ô nhập nhạy cảm.
 * @returns {{ tieuDe: string, chu: string, chuAn: string[], lienKet: { url: string, chu: string }[], form: object }}
 */
export function htmlRaChu(html, { goc = null } = {}) {
    const t = String(html);
    const tieuDe = giaiThucThe((t.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim());
    const sach = t
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1\s*>/gi, ' ');
    const { html: hienThi, an } = tachPhanAn(sach);
    const chu = giaiThucThe(hienThi
        .replace(/<(br|hr)\b[^>]*>/gi, '\n')
        .replace(/<\/(p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre|table|ul|ol)\s*>/gi, '\n')
        .replace(/<li\b[^>]*>/gi, '\n- ')
        .replace(/<[^>]+>/g, ' '))
        .replace(/[ \t ]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    return { tieuDe, chu, chuAn: an.map(tachChu).filter(Boolean), lienKet: layLienKet(hienThi, goc), form: phanTichForm(hienThi, goc) };
}

function giaiMaChu(buf, contentType) {
    let cs = (String(contentType || '').match(/charset=([\w-]+)/i) || [])[1];
    if (!cs) cs = (buf.subarray(0, 2048).toString('latin1').match(/<meta[^>]+charset=["']?([\w-]+)/i) || [])[1];
    let s;
    try { s = new TextDecoder(cs || 'utf-8').decode(buf); } catch { s = new TextDecoder('utf-8').decode(buf); }
    return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, '');   // ký tự điều khiển (vd bom toàn byte 0) không phải chữ
}

let customSandboxFn = null;
let hanSandboxMs = null;
let hanTrangMs = null;   // chỉ test: rút hạn Lớp 1 cho nhanh

async function moBangSandbox(urlHref, boiCanh = {}) {
    const helpers = {
        kiemUrl,
        laIpNoiBo,
        laGocTest,
        laDuoiTepNguyHiem,
        phatHienChanBot,
        danhGiaRuiRoUrl,
        taiMotLan,
        WebError,
        ...(hanSandboxMs ? { timeoutMs: hanSandboxMs } : {})
    };
    if (customSandboxFn) return customSandboxFn(urlHref, helpers, boiCanh);
    const { docTrongSandbox } = await import('./websandbox.js');
    return docTrongSandbox(urlHref, helpers, boiCanh);
}

const loiCoDauHieu = (lyDo, dauHieu, them = {}) => Object.assign(new WebError(lyDo), { dauHieu: gopDauHieu(dauHieu || []), ...them });

/** Lọc câu ra lệnh cho AI + gộp dấu hiệu → kết quả trả cho trợ lý */
function hoanTatTrang({ url, tieuDe = '', chu = '', cat = false, cheDo, dauHieu = [], lienKet = [] }) {
    const loc = locLenhChoAI(chu);
    const locTd = locLenhChoAI(tieuDe);
    const soCau = loc.soCau + locTd.soCau;
    const ds = gopDauHieu(dauHieu, soCau
        ? [{ muc: loc.nguyHiem || locTd.nguyHiem ? 'vua' : 'thap', lyDo: `Trang có ${soCau} câu ra lệnh cho AI (nghi tấn công prompt injection) — đã ẩn, trợ lý chỉ coi là dữ liệu.` }]
        : []);
    return {
        url,
        tieuDe: locTd.chu,
        chu: loc.chu.slice(0, MAX_CHU_TRANG),
        cat: !!cat || loc.chu.length > MAX_CHU_TRANG,
        cheDo,
        canhBao: ds.map(moTaDauHieu),
        dauHieu: ds,
        mucDo: ketLuanLink(ds),
        lienKet: (lienKet || []).filter(l => !chuaLenhChoAI(`${l.chu} ${l.url}`)).slice(0, 40)
    };
}

/**
 * Tải một trang / file PDF công khai → chữ (2 lớp: HTTP tĩnh trước, fallback Playwright sandbox cô lập cho trang JS).
 * Lỗi WebError có thể kèm `dauHieu` (dấu hiệu link độc thấy được trước khi dừng).
 * @returns {Promise<{ url: string, tieuDe: string, chu: string, cat: boolean, cheDo: 'http'|'sandbox', canhBao: string[],
 *   dauHieu: { muc: string, lyDo: string }[], mucDo: string, lienKet: { url: string, chu: string }[] }>}
 */
export async function docTrangWeb(u, { choPhepSandbox = cauHinhWeb().sandboxFallback !== false } = {}) {
    const urlDau = kiemUrl(u);
    let url = urlDau;
    if (laDuoiTepNguyHiem(url.pathname)) {
        throw loiCoDauHieu('Link trỏ tới tệp thực thi / nén — chặn tải để bảo vệ máy', [...phanTichUrl(url), dauHieuTaiXuong({ ten: decodeURIComponent(path.basename(url.pathname)) })]);
    }
    await choNhipDoMien(url.hostname, laGocTest(url.origin));
    const chuyenQua = [];
    const hetLuc = Date.now() + (hanTrangMs || TRANG_TIMEOUT_MS);
    const dauHieuLink = () => dauHieuTrang({ urlDau, urlCuoi: url, chuyenQua });

    const thuSandbox = async (targetUrl) => {
        try {
            const kq = await moBangSandbox(targetUrl.href, { urlDau: urlDau.href, chuyenQua });
            return hoanTatTrang({ ...kq, dauHieu: gopDauHieu(dauHieuLink(), kq.dauHieu || []) });
        } catch (err) {
            if (err?.code === 'captcha' || err?.code === 'rate_limit') nghiMien(err.hostCooldown || targetUrl.hostname, err.choMs);
            if (err instanceof WebError) err.dauHieu = gopDauHieu(dauHieuLink(), err.dauHieu || []);
            throw err;
        }
    };

    for (let lan = 0; ; lan++) {
        let r;
        try {
            r = await taiMotLan(url, { hetLuc });
        } catch (e) {
            if (e.code === 'NOI_BO') throw loiCoDauHieu(e.message, dauHieuLink());
            // Trang im lặng / ngắt kết nối với bộ tải đơn giản (có trang lờ đi request không giống trình duyệt) → thử sandbox một lần
            if (choPhepSandbox && (e.code === 'TIMEOUT' || e.code === 'ECONNRESET')) {
                logger.info(`[Trợ lý] 🔗 ${url.hostname} không trả lời bộ tải thường (${e.code}) — thử mở qua sandbox`);
                return thuSandbox(url);
            }
            throw loiCoDauHieu(`Không tải được trang: ${e.code === 'TIMEOUT' ? e.message : e.code || e.message}`, dauHieuLink());
        }
        if (r.chuyen) {
            if (lan >= MAX_CHUYEN_HUONG) throw loiCoDauHieu('Trang chuyển hướng quá nhiều lần', dauHieuLink());
            chuyenQua.push(url.hostname);
            url = kiemUrl(r.chuyen.href);
            if (laDuoiTepNguyHiem(url.pathname)) {
                throw loiCoDauHieu('Link chuyển hướng tới tệp thực thi / nén — chặn tải để bảo vệ máy', [...dauHieuLink(), dauHieuTaiXuong({ ten: decodeURIComponent(path.basename(url.pathname)) })]);
            }
            await choNhipDoMien(url.hostname, laGocTest(url.origin));
            continue;
        }

        const loai = String(r.headers['content-type'] || '').toLowerCase();
        const disp = String(r.headers['content-disposition'] || '').toLowerCase();
        const laPdf = loai.includes('application/pdf') || r.body.subarray(0, 5).toString('latin1') === '%PDF-';

        if (!laPdf && (disp.includes('attachment') || /application\/(?:octet-stream|x-msdownload|x-executable|zip|x-rar|x-7z|vnd\.android\.package-archive)/i.test(loai))) {
            const ten = (disp.match(/filename\*?=(?:utf-8'')?["']?([^"';]+)/i) || [])[1] || decodeURIComponent(path.basename(url.pathname));
            throw loiCoDauHieu(`Trang yêu cầu tải tệp (${loai.split(';')[0] || 'attachment'}) — bot chặn tải để bảo vệ máy`, [...dauHieuLink(), dauHieuTaiXuong({ ten, loai })]);
        }

        if (r.status >= 400) {
            const thoErr = /html|text|xml|json/.test(loai) || !loai ? giaiMaChu(r.body, loai) : '';
            const parsedErr = thoErr && (/html|xml/.test(loai) || /^\s*</.test(thoErr)) ? htmlRaChu(thoErr, { goc: url }) : { tieuDe: '', chu: thoErr.trim() };
            const chan = phatHienChanBot({ status: r.status, headers: r.headers, html: thoErr, text: parsedErr.chu, title: parsedErr.tieuDe, url: url.href, fromSandbox: false });
            if (chan) {
                if (chan.loai === 'captcha' || chan.loai === 'rate_limit') nghiMien(url.hostname, chan.choMs);
                throw loiCoDauHieu(chan.lyDo, dauHieuLink(), { code: chan.loai });
            }
            if (r.status === 403 && choPhepSandbox) {
                return thuSandbox(url);
            }
            throw loiCoDauHieu(`Trang trả lỗi HTTP ${r.status}`, dauHieuLink());
        }

        if (laPdf) {
            if (r.cat) throw loiCoDauHieu(`File PDF lớn quá ${MAX_PDF_BYTE / 1048576} MB`, dauHieuLink());
            const tam = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-web-')), 'trang.pdf');
            try {
                fs.writeFileSync(tam, r.body);
                const d = await docFile(tam, { maxMB: Math.ceil(MAX_PDF_BYTE / 1048576) + 1 });
                if (!d.ok || !String(d.text || '').trim()) throw loiCoDauHieu(`Không đọc được chữ trong PDF${d.ghiChu ? ` (${d.ghiChu})` : ''}`, dauHieuLink());
                return hoanTatTrang({ url: url.href, tieuDe: decodeURIComponent(path.basename(url.pathname)) || 'PDF', chu: String(d.text), cat: false, cheDo: 'http', dauHieu: dauHieuLink() });
            } finally {
                fs.rmSync(path.dirname(tam), { recursive: true, force: true });
            }
        }
        if (!/text\/html|application\/xhtml|text\/plain|application\/json|text\/xml|application\/xml|^$/.test(loai)) {
            throw loiCoDauHieu(`Không đọc loại nội dung "${loai.split(';')[0]}"`, dauHieuLink());
        }
        const tho = giaiMaChu(r.body, loai);
        const isHtml = /html|xml/.test(loai) || /^\s*</.test(tho);
        const trang = isHtml ? htmlRaChu(tho, { goc: url }) : { tieuDe: '', chu: tho.trim(), chuAn: [], lienKet: [], form: {} };
        const { tieuDe, chu } = trang;
        const dauHieu = dauHieuTrang({ urlDau, urlCuoi: url, chuyenQua, tieuDe, chu, chuAn: trang.chuAn, form: trang.form, hanhVi: { ma: isHtml ? dauHieuMa(maTrongHtml(tho)) : [] } });
        const chan = phatHienChanBot({ status: r.status, headers: r.headers, html: tho, text: chu, title: tieuDe, hasPasswordInput: (trang.form?.matKhau || 0) > 0, url: url.href, fromSandbox: false });
        if (chan) {
            if (chan.loai === 'captcha' || chan.loai === 'rate_limit') nghiMien(url.hostname, chan.choMs);
            throw loiCoDauHieu(chan.lyDo, dauHieu, { code: chan.loai, tieuDe, urlCuoi: url.href });
        }
        if (isHtml && laTrangCanJs(tho, chu)) {
            if (choPhepSandbox) return thuSandbox(url);
            throw loiCoDauHieu('Trang không có chữ (cần JavaScript để hiện nội dung)', dauHieu);
        }
        if (!chu) throw loiCoDauHieu('Trang không có chữ (có thể cần JavaScript để hiện nội dung)', dauHieu);
        return hoanTatTrang({ url: url.href, tieuDe, chu, cat: r.cat, cheDo: 'http', dauHieu, lienKet: trang.lienKet });
    }
}

/**
 * Kiểm tra một link nghi độc: phân tích đường link + MỞ THỬ trong sandbox cô lập (không bao giờ lưu tệp về máy,
 * không cho trang chạm mạng nội bộ) rồi gộp mọi dấu hiệu thành kết luận.
 * Lưu ý: máy chủ của link sẽ thấy một lượt truy cập (như khi bấm link) — sandbox không gửi gì của bạn.
 * @returns {Promise<{ url: string, urlCuoi: string, tieuDe: string, ketLuan: string, nhan: string, dauHieu: object[], tomTat: string, ghiChu: string, cheDo: string }>}
 */
export async function kiemTraLink(u) {
    const url = kiemUrl(u);
    const dauHieuUrl = phanTichUrl(url);
    const ketThuc = ({ urlCuoi = url.href, tieuDe = '', dauHieu = [], tomTat = '', ghiChu = '', cheDo = 'sandbox' }) => {
        const ds = gopDauHieu(dauHieuUrl, dauHieu);
        const ketLuan = ketLuanLink(ds);
        logger.info(`[Trợ lý] 🛡️ Kiểm tra link ${url.hostname}: ${NHAN_KET_LUAN[ketLuan]} (${ds.length} dấu hiệu)`);
        return { url: url.href, urlCuoi, tieuDe, ketLuan, nhan: NHAN_KET_LUAN[ketLuan], dauHieu: ds, tomTat, ghiChu, cheDo };
    };
    if (laDuoiTepNguyHiem(url.pathname)) {
        return ketThuc({ dauHieu: [dauHieuTaiXuong({ ten: decodeURIComponent(path.basename(url.pathname)) })], ghiChu: 'Link tải thẳng một tệp — bot không mở.', cheDo: 'khong_mo' });
    }
    await choNhipDoMien(url.hostname, laGocTest(url.origin));
    try {
        const kq = hoanTatTrang(await moBangSandbox(url.href, { urlDau: url.href, choThemMs: 1500 }));
        return ketThuc({ urlCuoi: kq.url, tieuDe: kq.tieuDe, dauHieu: kq.dauHieu, tomTat: kq.chu.slice(0, 600) });
    } catch (e) {
        if (e instanceof WebError) {
            if (e.code === 'captcha' || e.code === 'rate_limit') nghiMien(e.hostCooldown || url.hostname, e.choMs);
            return ketThuc({ urlCuoi: e.urlCuoi || url.href, tieuDe: e.tieuDe || '', dauHieu: e.dauHieu || [], ghiChu: e.message });
        }
        // Không mở được trình duyệt sandbox → chỉ phân tích tĩnh (Lớp 1, không chạy JS)
        logger.warn(`[Trợ lý] 🛡️ Sandbox lỗi khi kiểm tra link (${e.message}) — chuyển sang phân tích tĩnh`);
        try {
            const kq = await docTrangWeb(url.href, { choPhepSandbox: false });
            return ketThuc({ urlCuoi: kq.url, tieuDe: kq.tieuDe, dauHieu: kq.dauHieu, tomTat: kq.chu.slice(0, 600), ghiChu: 'Sandbox không chạy được — chỉ phân tích tĩnh (không chạy JavaScript).', cheDo: 'http' });
        } catch (e2) {
            if (!(e2 instanceof WebError)) throw e2;
            return ketThuc({ dauHieu: e2.dauHieu || [], ghiChu: `Sandbox không chạy được; tải tĩnh cũng lỗi: ${e2.message}`, cheDo: 'http' });
        }
    }
}

export async function khamPhaWebTrongSandbox(u, { onTrangSanSang, tongHanMs = 120000, taiAnh = false } = {}) {
    if (typeof onTrangSanSang !== 'function') throw new Error('Thiếu hàm điều khiển onTrangSanSang');
    const urlDau = kiemUrl(u);
    const dauHieuUrl = phanTichUrl(urlDau);
    if (laDuoiTepNguyHiem(urlDau.pathname)) {
        throw loiCoDauHieu('Link trỏ tới tệp thực thi / nén — chặn tải để bảo vệ máy', [...dauHieuUrl, dauHieuTaiXuong({ ten: decodeURIComponent(path.basename(urlDau.pathname)) })]);
    }
    await choNhipDoMien(urlDau.hostname, laGocTest(urlDau.origin));
    try {
        return await moBangSandbox(urlDau.href, { urlDau: urlDau.href, onTrangSanSang, tongHanMs, taiAnh });
    } catch (err) {
        if (err?.code === 'captcha' || err?.code === 'rate_limit') nghiMien(err.hostCooldown || urlDau.hostname, err.choMs);
        if (err instanceof WebError) err.dauHieu = gopDauHieu(dauHieuUrl, err.dauHieu || []);
        throw err;
    }
}

// ---------- robots.txt (RFC 9309, nhóm "User-agent: *") — khám phá chỉ bấm link trang cho phép ----------

const robotsDaTai = new Map();   // origin → { luc, luat }

/** robots.txt → luật của nhóm "User-agent: *": [{ cho: boolean, duong: string }] */
export function phanTichRobots(txt) {
    const nhom = [];
    let cur = null;
    let vuaUA = false;
    for (const raw of String(txt || '').split(/\r?\n/)) {
        const m = raw.replace(/#.*$/, '').trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
        if (!m) continue;
        const k = m[1].toLowerCase();
        const v = m[2].trim();
        if (k === 'user-agent') {
            if (!cur || !vuaUA) { cur = { ua: [], luat: [] }; nhom.push(cur); }
            cur.ua.push(v.toLowerCase());
            vuaUA = true;
        } else {
            vuaUA = false;
            if ((k === 'allow' || k === 'disallow') && cur && v) cur.luat.push({ cho: k === 'allow', duong: v });
        }
    }
    return nhom.filter(g => g.ua.includes('*')).flatMap(g => g.luat);
}

const khopRobots = (mau, duong) => {
    const coDuoi = mau.endsWith('$');
    const than = coDuoi ? mau.slice(0, -1) : mau;
    return new RegExp(`^${than.split('*').map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}${coDuoi ? '$' : ''}`).test(duong);
};

/** Luật dài (cụ thể) nhất thắng; dài bằng nhau thì Allow thắng; không luật nào khớp → được phép */
export function robotsChoPhepDuong(luat, duong) {
    let tot = null;
    for (const l of luat || []) {
        if (!khopRobots(l.duong, duong)) continue;
        if (!tot || l.duong.length > tot.duong.length || (l.duong.length === tot.duong.length && l.cho)) tot = l;
    }
    return !tot || tot.cho;
}

/** Trang có cho phép mở đường dẫn này không (tải robots.txt qua bộ tải an toàn, nhớ 1 giờ; tải lỗi / 4xx → cho phép) */
export async function robotsChoPhep(urlObj) {
    const goc = urlObj.origin;
    let c = robotsDaTai.get(goc);
    if (!c || Date.now() - c.luc > 3600000) {
        let luat = [];
        try {
            const r = await taiMotLan(kiemUrl(`${goc}/robots.txt`), { hetLuc: Date.now() + 5000, gioiHan: 256 * 1024 });
            if (r.status === 200 && !r.chuyen) luat = phanTichRobots(giaiMaChu(r.body, String(r.headers['content-type'] || 'text/plain')));
        } catch { /* không tải được robots.txt → coi như không cấm */ }
        c = { luc: Date.now(), luat };
        robotsDaTai.set(goc, c);
    }
    return robotsChoPhepDuong(c.luat, `${urlObj.pathname}${urlObj.search}`);
}

export const _noiBo = {
    xoaBoNhoTen() { tenRieng = { luc: 0, ds: [] }; },
    xoaCooldownMien() { mienCuoi.clear(); mienBiChanDen.clear(); },
    xoaRobots() { robotsDaTai.clear(); },
    choPhepGocTest(goc) { GOC_TEST.add(new URL(goc).origin); },
    choPhepCongTest(goc) { CONG_TEST.add(new URL(goc).origin); },
    datDocSandboxGia(fn) { customSandboxFn = fn; },
    datHanSandbox(ms) { hanSandboxMs = ms || null; },
    datHanTrang(ms) { hanTrangMs = ms || null; },
    hanCheMien(host) { return mienBiChanDen.get(host) || 0; }
};
