import crypto from 'crypto';
import { logger } from './logger.js';
import { readJson, debouncedWriter } from './store.js';
import { biCamDoc, chuanTenChat, demBoQua } from './camdoc.js';
import { laTinThuHoi } from './filter.js';
import { chuanTraLoi } from './kho.js';
import { thoiGianChoDong } from './ketnoimang.js';
import { loadConfig } from './config.js';

export { laTinThuHoi };

/**
 * Module lắng nghe tin nhắn Zalo Web và lọc bỏ tin cũ.
 * Các lớp chống "tin cũ bị coi là tin mới" (nguyên nhân các lần báo động nhầm trong log):
 *  1. Giai đoạn khởi động: tin Zalo render ra chỉ được ghi nhớ (cache) cho tới khi danh sách ổn định
 *  2. Mở / chuyển đoạn chat, hoặc nhiều tin hiện ra cùng lúc → coi là lịch sử
 *  3. Danh sách hội thoại: nhãn giờ phải là "vừa xong" (Vài giây / 1-2 phút) mới là tin mới
 *  4. Khung chat: tin nằm dưới thanh ngày khác "Hôm nay" → tin cũ; giờ gửi (HH:mm) đã qua quá 3 phút → tin cũ
 *  5. Dấu vân tay tin đã thấy được lưu xuống đĩa 24 giờ → khởi động lại bot không báo lại tin cũ
 * Bộ chọn DOM soi trên Zalo Web thật ngày 01/10/2026 (tools/soi_zalo.mjs). Bộ chọn cũ là đoán: thanh bên
 * không khớp phần tử nào (bot không bắt được tin ở đoạn chat đang đóng), tên đoạn chat luôn là
 * "Đoạn chat hiện tại".
 */

const SEEN_FILE = 'seen-messages.json';
const SEEN_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SEEN = 5000;
const MAX_CONTENT_CHARS = 4000;
const FRESH_WINDOW_MIN = 3;
const READY_TIMEOUT_MS = 35000;
// Sau khi Zalo Web tự tải lại trang: chờ một chút rồi gắn lại observer (observer tự có giai đoạn khởi động)
const RELOAD_SETTLE_MS = 5000;
// Chữ giao diện không phải tin nhắn
// Chữ giao diện / thông báo hệ thống, không phải tin nhắn (log 20/10: "Tin nhắn đã được thu hồi" / bản cắt "…" ở thanh bên)
const UI_NOISE = /^(?:đang soạn tin|đang nhập|is typing|typing)$/i;

// hash → thời điểm thấy lần đầu (ms)
const seen = new Map();
for (const [hash, at] of Object.entries(readJson(SEEN_FILE, {}) || {})) {
    if (typeof at === 'number') seen.set(hash, at);
}
const seenWriter = debouncedWriter(SEEN_FILE, () => Object.fromEntries(seen), 3000);
pruneSeen();

function pruneSeen() {
    const cutoff = Date.now() - SEEN_TTL_MS;
    for (const [hash, at] of seen) if (at < cutoff) seen.delete(hash);
    while (seen.size > MAX_SEEN) seen.delete(seen.keys().next().value);
}

// Thanh bên chỉ ghi "Hình ảnh" cho mọi ảnh: ảnh gửi sau trong cùng đoạn chat vẫn là tin mới → chỉ chống trùng 2 phút
// (đủ cho Zalo vẽ lại dòng xem trước vài lần; lớp trong trang đã chặn render lại: dòng xem trước phải đổi và nhãn giờ
// phải là "Vài giây" / 1–2 phút)
let seenTtlAnhMs = 2 * 60 * 1000;
const LA_XEM_TRUOC_ANH = /^\[?(?:\d+\s+)?(?:hình ảnh|ảnh|image|photo)\]?$/i;

function hasSeen(hash, ttl = SEEN_TTL_MS) {
    const at = seen.get(hash);
    return at !== undefined && Date.now() - at < ttl;
}

function rememberHash(hash) {
    seen.set(hash, Date.now());
    if (seen.size > MAX_SEEN) pruneSeen();
    seenWriter.schedule();
}

export function cleanText(text) {
    if (!text || typeof text !== 'string') return '';
    return text
        .replace(/\/-[a-z0-9_]+/gi, '')
        .replace(/(:\>|:o|:-\(\(|:-h|:\)|:D|<3)/g, '')
        .replace(/\n?\d{1,2}:\d{2}(\n?(Đã gửi|Đã nhận|Đã có trên Cloud))?$/i, '')
        // FIX: Chỉ xoá các dòng giao diện đứng riêng. Trước đây xoá cả "hôm nay"/"phút" nằm trong
        //      nội dung → "họp hôm nay 14h" mất "hôm nay", bot lên lịch không biết là ngày nào.
        .replace(/^(?:Đồng bộ ngay|Phân loại|Hôm nay|Vài giây|\d+\s*phút)$/gim, '')
        .trim();
}

// msgId (id khung tin trong khung chat) giúp hai tin giống hệt nhau ("ok", "ok") vẫn là hai tin
function getMessageHash(sender, content, msgId = '') {
    const raw = `${sender.trim()}:::${content.trim()}${msgId ? `:::${msgId}` : ''}`;
    return crypto.createHash('md5').update(raw).digest('hex');
}

/**
 * FIX: Tin hiện lại trong khung chat (cuộn lịch sử, mở lại đoạn chat, Zalo render lại) mang giờ gửi cũ.
 * Zalo ghi giờ gửi "HH:mm" dưới bubble (chỉ ở tin cuối của một chuỗi tin liền nhau). Nếu có giờ gửi và
 * TẤT CẢ đều đã qua quá FRESH_WINDOW_MIN phút → tin cũ. Không có giờ → không kết luận.
 */
export function hasOnlyStaleTimes(rawText, now = new Date()) {
    const times = [...String(rawText).matchAll(/^\s*(\d{1,2}):(\d{2})\s*$/gm)]
        .map(m => Number(m[1]) * 60 + Number(m[2]))
        .filter(t => t < 24 * 60);
    if (times.length === 0) return false;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    return times.every(t => {
        const diff = (nowMin - t + 1440) % 1440;
        return diff > FRESH_WINDOW_MIN && diff < 1440 - FRESH_WINDOW_MIN;
    });
}

const cacheAnhMang = new Map();       // url → { url, b64, mime, dataUrl, at }
const daGanCacheAnh = new WeakSet();
const CACHE_ANH_MAX = 60;
const CACHE_ANH_TTL_MS = 5 * 60 * 1000;

function donCacheAnhMang() {
    const cutoff = Date.now() - CACHE_ANH_TTL_MS;
    for (const [u, v] of cacheAnhMang) if (v.at < cutoff) cacheAnhMang.delete(u);
    while (cacheAnhMang.size > CACHE_ANH_MAX) cacheAnhMang.delete(cacheAnhMang.keys().next().value);
}

/** Lấy lại ảnh đã tải qua mạng trong Chromium (trước khi bị xoá DOM hoặc bị CORS chặn fetch trong trang) */
export function layAnhTuCacheMang(urls = []) {
    donCacheAnhMang();
    const out = [];
    for (const raw of (Array.isArray(urls) ? urls : [urls])) {
        const u = String(raw || '').split('#')[0];
        if (!u) continue;
        let hit = cacheAnhMang.get(u);
        if (!hit && u.includes('?')) {
            const base = u.split('?')[0];
            for (const [k, v] of cacheAnhMang) {
                if (k.split('?')[0] === base) { hit = v; break; }
            }
        }
        if (hit) out.push(hit);
    }
    return out;
}

/**
 * Khởi động hệ thống lắng nghe tin nhắn trên trang Zalo Web
 * @param {import('playwright').Page} page
 * @param {Function} onMessageCallback - Callback khi có tin nhắn mới
 */
export async function startMessageListener(page, onMessageCallback, { onThuHoi = null } = {}) {
    logger.info('Đang khởi tạo bộ lắng nghe tin nhắn (tin cũ chỉ được ghi nhớ, không báo động)...');

    if (page && !daGanCacheAnh.has(page)) {
        daGanCacheAnh.add(page);
        page.on('response', async (res) => {
            try {
                const url = String(res.url?.() || '').split('#')[0];
                if (!/^https?:\/\//i.test(url) || res.status() !== 200) return;
                const reqType = res.request?.()?.resourceType?.() || '';
                const headers = res.headers?.() || {};
                const ct = String(headers['content-type'] || '').split(';')[0].trim().toLowerCase();
                if (reqType !== 'image' && !/^image\//i.test(ct)) return;
                const len = Number(headers['content-length'] || 0);
                if (len > 2 * 1024 * 1024) return;
                const buf = await res.body().catch(() => null);
                if (!buf || buf.length < 300 || buf.length > 1.5 * 1048576) return;
                const mime = ct.startsWith('image/') ? ct : 'image/jpeg';
                const b64 = buf.toString('base64');
                cacheAnhMang.set(url, { url, b64, mime, dataUrl: `data:${mime};base64,${b64}`, at: Date.now() });
                donCacheAnhMang();
            } catch { /* bỏ qua lỗi đọc body response */ }
        });
    }

    try {
        await page.exposeFunction('__zbLayAnhTuCacheMang', (urls) => layAnhTuCacheMang(urls).map(x => x.dataUrl));
    } catch (e) {
        if (!String(e.message).includes('has been already registered')) throw e;
    }

    // Tin bị thu hồi (src/thuhoi.js): { chat, msgId?, cliMsgId?, nguoi?, xemTruoc?, anhDataUrls?, live }
    try {
        await page.exposeFunction('__dispatchZaloThuHoi', (ev) => {
            if (!ev || !onThuHoi) return;
            const chat = typeof ev.chat === 'string' ? ev.chat.trim().slice(0, 200) : '';
            const msgId = typeof ev.msgId === 'string' ? ev.msgId.slice(0, 100) : '';
            const cliMsgId = typeof ev.cliMsgId === 'string' || typeof ev.cliMsgId === 'number'
                ? String(ev.cliMsgId).replace(/\D/g, '').slice(0, 20) : '';
            let choCamDoc = true;
            try { choCamDoc = loadConfig().anDaXem?.chongThuHoiCamDoc !== false; } catch { /* mặc định bật */ }
            if ((!chat && !msgId && !cliMsgId) || (chat && biCamDoc(chat) && !choCamDoc)) return;
            const anhDataUrls = Array.isArray(ev.anhDataUrls)
                ? ev.anhDataUrls.filter(s => typeof s === 'string' && s.startsWith('data:image/') && s.length <= 2 * 1024 * 1024).slice(0, 2)
                : [];
            Promise.resolve(onThuHoi({
                chat,
                msgId,
                cliMsgId,
                nguoi: String(ev.nguoi || '').slice(0, 200),
                xemTruoc: String(ev.xemTruoc || '').slice(0, MAX_CONTENT_CHARS),
                ...(anhDataUrls.length ? { anhDataUrls } : {}),
                live: !!ev.live,
                kind: String(ev.kind || 'chat')
            })).catch(err => logger.warn(`[Listener] Lỗi khi xử lý tin thu hồi: ${err?.message || err}`));
        });
    } catch (e) {
        if (!String(e.message).includes('has been already registered')) throw e;
    }

    // 1. Nhận tin nhắn từ Trình duyệt (dữ liệu từ trang web → luôn kiểm tra kiểu & giới hạn độ dài)
    try {
        await page.exposeFunction('__dispatchZaloMessage', (msg) => {
            if (!msg || typeof msg.content !== 'string') return;

            const sender = String(msg.sender || 'Tin nhắn Zalo').trim().slice(0, 200);
            // Đoạn chat cấm đọc: bỏ trước mọi thứ (không ghi nhớ, không ghi log, không chuyển tiếp) — src/camdoc.js
            if (biCamDoc(String(msg.groupName || sender))) {
                demBoQua();
                return;
            }
            const raw = msg.content.slice(0, MAX_CONTENT_CHARS);
            const cleaned = cleanText(raw);
            if (!cleaned || cleaned.length < 2 || UI_NOISE.test(cleaned) || laTinThuHoi(cleaned)) return;
            const msgId = typeof msg.msgId === 'string' ? msg.msgId.slice(0, 100) : '';

            const hash = getMessageHash(sender, cleaned, msgId);
            if (hasSeen(hash, !msgId && LA_XEM_TRUOC_ANH.test(cleaned) ? seenTtlAnhMs : SEEN_TTL_MS)) return;
            rememberHash(hash);

            // Tin cũ: đã ghi nhớ hash ở trên, không xử lý tiếp
            if (msg.isOld || !msg.isLiveEvent) return;

            if (msg.kind === 'chat' && hasOnlyStaleTimes(String(msg.gioGui || ''))) {
                logger.info(`[Listener] Bỏ qua tin cũ hiện lại trong khung chat (giờ gửi đã qua): ${sender}`);
                return;
            }

            const file = msg.file && typeof msg.file.ten === 'string'
                ? { ten: msg.file.ten.slice(0, 260), dungLuong: String(msg.file.dungLuong || '').slice(0, 30) }
                : null;
            Promise.resolve(onMessageCallback({
                sender,
                content: cleaned,
                isGroup: !!msg.isGroup,
                groupName: String(msg.groupName || sender).slice(0, 200),
                // Người gửi thật (trong nhóm: tên thành viên; tin của mình: "Tôi"); sender vẫn là tên đoạn chat
                nguoiGui: String(msg.nguoiGui || '').slice(0, 200),
                isSelf: !!msg.isSelf,
                file,                                        // { ten, dungLuong } — thẻ file
                soAnh: Number(msg.soAnh) || 0,
                tuHuy: !!msg.tuHuy,                          // (đoán) tin tự huỷ có đồng hồ đếm ngược
                isPinned: !!msg.isPinned,                    // Tin ghim / thông báo ghim
                ...(msg.poll ? { poll: msg.poll } : {}),     // Thẻ bình chọn (Poll)
                ...(chuanTraLoi(msg.traLoi) ? { traLoi: chuanTraLoi(msg.traLoi) } : {}),   // tin trả lời: { nguoi, chu, maZalo, luc } tin được trích
                msgId,
                guiLuc: Number(msg.guiLuc) || 0,                // lúc gửi thật (ms), 0 = không rõ
                kind: msg.kind || (msg.poll ? 'poll' : (msg.isPinned ? 'pin' : 'chat')), // 'chat' | 'conv' | 'pin' | 'poll'
                timestamp: new Date().toLocaleTimeString('vi-VN')
            })).catch(err => {
                logger.error('[Listener] Lỗi khi xử lý tin nhắn', err?.message || String(err));
            });
        });
    } catch (e) {
        // FIX: Nếu hàm đã được expose trước đó (page reload), bỏ qua lỗi
        if (e.message && e.message.includes('has been already registered')) {
            logger.info('[Listener] Hàm dispatch đã được đăng ký trước đó, tiếp tục...');
        } else {
            throw e;
        }
    }

    // 2. Cài đặt hook API/WS bắt tín hiệu thu hồi & Script quan sát DOM + giữ tin thu hồi trên Web
    await dongBoCauHinhTrang(page);
    await page.addInitScript(caiDatChanThuHoiApi).catch(() => {});
    await injectObserver(page);

    // FIX: Nếu Zalo Web tự tải lại trang, MutationObserver cũ mất theo → bot vẫn "sống" (heartbeat OK)
    //      nhưng không bắt được tin nào nữa. Gắn lại observer sau mỗi lần trang load.
    page.on('load', async () => {
        try {
            await page.waitForTimeout(thoiGianChoDong(RELOAD_SETTLE_MS, { minMs: 2000, maxMs: 9000 }));
            await dongBoCauHinhTrang(page);
            await injectObserver(page);
            logger.info('[Listener] Trang Zalo Web vừa tải lại → đã gắn lại bộ lắng nghe tin nhắn.');
        } catch (e) {
            logger.warn(`[Listener] Không gắn lại được bộ lắng nghe sau khi trang tải lại: ${e.message}`);
        }
    });

    // 3. Chờ hết giai đoạn khởi động (Zalo render xong danh sách → toàn bộ tin hiện có đã vào cache)
    const ready = await page.waitForFunction(() => window.__zaloBotReady === true, null, {
        timeout: thoiGianChoDong(READY_TIMEOUT_MS, { minMs: 20000, maxMs: 65000 })
    }).then(() => true, () => false);
    logger.info(ready
        ? '✅ Đã ghi nhớ tin nhắn cũ. Từ giờ chỉ tin MỚI mới được xử lý.'
        : '⚠️ Zalo Web render chậm, bộ lắng nghe vẫn chạy và tự sẵn sàng khi danh sách ổn định.');
}

export async function dongBoCauHinhTrang(page) {
    if (!page || page.isClosed?.()) return;
    let giu = true;
    let camDocThuHoi = true;
    let camDocList = [];
    try {
        const cfg = loadConfig();
        giu = cfg.anDaXem?.giuTinThuHoiTrenWeb !== false;
        camDocThuHoi = cfg.anDaXem?.chongThuHoiCamDoc !== false;
        camDocList = (Array.isArray(cfg.camDoc) ? cfg.camDoc : []).map(chuanTenChat).filter(Boolean);
    } catch { /* mặc định bật */ }
    await page.evaluate(({ giu, camDocThuHoi, camDocList }) => {
        window.__zbGiuTinThuHoiWeb = giu;
        window.__zbChongThuHoiCamDoc = camDocThuHoi;
        window.__zbCamDocList = camDocList;
    }, { giu, camDocThuHoi, camDocList }).catch(() => {});
}

/** Chặn đọc luồng API/HTTP/WebSocket: lưu trước tin mới và bắt ngay tín hiệu thu hồi theo msgId/cliMsgId */
function caiDatChanThuHoiApi() {
    if (window.__zbThuHoiApiHookDaGan) return;
    window.__zbThuHoiApiHookDaGan = true;

    const MAY_ZALO_RE = /(?:^|\.)(?:chat\.zalo\.me|zaloapp\.com)$/i;
    const URL_THU_HOI_RE = /\/api\/(?:message|group)\/(?:undo|recall)\b/i;
    const LA_THU_HOI_CHU_RE = /^(?:tin nhắn đã (?:được )?thu hồi|message (?:was |has been )?(?:recalled|unsent)|you (?:unsent|recalled))/i;
    const choPhepUrl = (urlStr) => {
        try {
            const u = new URL(String(urlStr || ''), location.href);
            if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return true;
            return (u.protocol === 'https:' || u.protocol === 'wss:') && MAY_ZALO_RE.test(u.hostname);
        } catch {
            return false;
        }
    };

    const layKho = () => {
        if (!(window.__zbKhoTinGoc instanceof Map)) window.__zbKhoTinGoc = new Map();
        return window.__zbKhoTinGoc;
    };

    const soiVaLuuTinMang = (obj) => {
        if (!obj || typeof obj !== 'object') return;
        const khoGoc = layKho();
        const q = [{ v: obj, d: 0 }];
        const seen = new Set();
        let steps = 0;
        while (q.length && steps++ < 120) {
            const { v, d } = q.shift();
            if (!v || typeof v !== 'object' || d > 5 || seen.has(v)) continue;
            seen.add(v);
            if (Array.isArray(v)) {
                for (const item of v.slice(0, 40)) q.push({ v: item, d: d + 1 });
                continue;
            }
            const msgType = String(v.msgType || v.action || v.cmd || v.type || '').toLowerCase();
            const laUndo = msgType === 'undo' || msgType === 'chat.undo' || msgType === 'recall';
            const cliId = String(v.cliMsgId || v.realMsgId || '').replace(/\D/g, '').slice(0, 20);
            const rawId = String(v.msgId || (cliId ? `bb_msg_id_${cliId}` : '') || '').slice(0, 100);
            const ndRaw = typeof v.content === 'string' ? v.content
                : (typeof v.msg === 'string' && !/^\s*\{/.test(v.msg) ? v.msg
                    : (typeof v.message === 'string' ? v.message
                        : (typeof v.content?.title === 'string' ? v.content.title : '')));
            const noiDung = String(ndRaw || '').trim().slice(0, 4000);
            if (!laUndo && (cliId || rawId) && noiDung && !LA_THU_HOI_CHU_RE.test(noiDung)) {
                const keyMain = rawId || `bb_msg_id_${cliId}`;
                const cu = khoGoc.get(keyMain) || (cliId ? khoGoc.get(cliId) : null);
                if (!cu || (!cu.noiDung && noiDung)) {
                    const snap = {
                        msgId: cu?.msgId || (cliId ? `bb_msg_id_${cliId}` : keyMain),
                        cliMsgId: cliId || cu?.cliMsgId || '',
                        chat: cu?.chat || String(v.chat || v.threadName || '').trim(),
                        nguoiGui: cu?.nguoiGui || String(v.dName || v.senderName || '').trim(),
                        cuaToi: cu?.cuaToi ?? false,
                        guiLuc: cu?.guiLuc || Number(v.ts || v.sendDttm || v.serverTime || 0) || 0,
                        noiDung: cu?.noiDung || noiDung,
                        anhDataUrls: cu?.anhDataUrls || [],
                        imgUrls: cu?.imgUrls || [],
                        anhDaChup: !!cu?.anhDaChup,
                        tuApi: true
                    };
                    for (const k of [snap.msgId, cliId, String(v.msgId || '').slice(0, 40), cliId ? `bb_msg_id_${cliId}` : ''].filter(Boolean)) {
                        khoGoc.set(k, snap);
                    }
                    while (khoGoc.size > 3000) khoGoc.delete(khoGoc.values().next().value);
                }
            }
            for (const k of Object.keys(v)) {
                if (v[k] && typeof v[k] === 'object') q.push({ v: v[k], d: d + 1 });
            }
        }
    };

    const soiVaBaoThuHoi = (obj, url = '') => {
        if (!obj || typeof obj !== 'object') return false;
        const khoGoc = layKho();
        const q = [{ v: obj, d: 0 }];
        const seen = new Set();
        let thay = false;
        let steps = 0;
        while (q.length && steps++ < 150) {
            const { v, d } = q.shift();
            if (!v || typeof v !== 'object' || d > 5 || seen.has(v)) continue;
            seen.add(v);
            if (Array.isArray(v)) {
                for (const item of v.slice(0, 40)) q.push({ v: item, d: d + 1 });
                continue;
            }
            const msgType = String(v.msgType || v.action || v.cmd || v.type || '').toLowerCase();
            const laUndo = msgType === 'undo' || msgType === 'chat.undo' || msgType === 'recall' || URL_THU_HOI_RE.test(url);
            const cliId = String(v.cliMsgId || v.realMsgId || '').replace(/\D/g, '').slice(0, 20);
            const rawId = String(v.msgId || v.id || (cliId ? `bb_msg_id_${cliId}` : '') || '').slice(0, 100);
            if (laUndo && (cliId || rawId)) {
                thay = true;
                // Chớp ngay DOM hiện tại trước khi Zalo React kịp đổi thành "Tin nhắn đã được thu hồi"
                try { window.__zbChupBubbleTheoId?.(rawId, cliId); } catch { /* bỏ */ }
                const goc = (khoGoc && (khoGoc.get(rawId) || khoGoc.get(cliId) || (cliId ? khoGoc.get(`bb_msg_id_${cliId}`) : null))) || null;
                try {
                    window.__dispatchZaloThuHoi?.({
                        kind: 'api',
                        chat: goc?.chat || String(v.chat || v.threadName || '').trim(),
                        msgId: goc?.msgId || rawId,
                        cliMsgId: cliId || goc?.cliMsgId || '',
                        nguoi: goc?.nguoiGui || String(v.dName || v.senderName || '').trim(),
                        xemTruoc: goc?.noiDung || String(v.originalContent || v.xemTruoc || '').trim(),
                        ...(goc?.anhDataUrls?.length ? { anhDataUrls: goc.anhDataUrls } : {}),
                        live: true
                    });
                    window.__zbGiuTinThuHoiTheoMa?.(rawId, cliId, goc);
                } catch { /* bỏ qua */ }
            }
            for (const k of Object.keys(v)) {
                if (v[k] && typeof v[k] === 'object') q.push({ v: v[k], d: d + 1 });
            }
        }
        return thay;
    };

    const quetChuoiMang = (raw, url = '') => {
        if (typeof raw !== 'string' || !raw || raw.length > 262144) return;
        try {
            const parsed = JSON.parse(raw);
            soiVaLuuTinMang(parsed);
            soiVaBaoThuHoi(parsed, url);
        } catch {
            if (URL_THU_HOI_RE.test(url)) {
                try {
                    const p = new URLSearchParams(raw);
                    const paramsStr = p.get('params') || '';
                    if (paramsStr.startsWith('{')) quetChuoiMang(paramsStr, url);
                    else {
                        const obj = Object.fromEntries(p.entries());
                        if (obj.cliMsgId || obj.msgId) soiVaBaoThuHoi(obj, url);
                    }
                } catch { /* bỏ */ }
            }
        }
    };

    if (typeof window.fetch === 'function') {
        const origFetch = window.fetch.bind(window);
        window.fetch = async function (...args) {
            const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
            try {
                if (choPhepUrl(reqUrl) && typeof args[1]?.body === 'string') {
                    quetChuoiMang(args[1].body, reqUrl);
                }
            } catch { /* bỏ */ }
            const res = await origFetch(...args);
            try {
                if (choPhepUrl(reqUrl)) {
                    const ct = res.headers?.get?.('content-type') || '';
                    if (/json|text/i.test(ct) || URL_THU_HOI_RE.test(reqUrl)) {
                        res.clone().text().then((raw) => quetChuoiMang(raw, reqUrl)).catch(() => {});
                    }
                }
            } catch { /* giữ nguyên luồng fetch gốc */ }
            return res;
        };
    }

    if (typeof window.XMLHttpRequest === 'function') {
        const origOpen = window.XMLHttpRequest.prototype.open;
        const origSend = window.XMLHttpRequest.prototype.send;
        window.XMLHttpRequest.prototype.open = function (method, url, ...rest) {
            this.__zbUrl = String(url || '');
            return origOpen.call(this, method, url, ...rest);
        };
        window.XMLHttpRequest.prototype.send = function (...args) {
            try {
                if (choPhepUrl(this.__zbUrl) && typeof args[0] === 'string') quetChuoiMang(args[0], this.__zbUrl);
            } catch { /* bỏ */ }
            this.addEventListener('load', function () {
                try {
                    const url = this.__zbUrl || this.responseURL || '';
                    if (!choPhepUrl(url)) return;
                    const txt = typeof this.responseText === 'string' ? this.responseText : '';
                    if (txt) quetChuoiMang(txt, url);
                } catch { /* bỏ */ }
            });
            return origSend.apply(this, args);
        };
    }

    if (typeof window.WebSocket === 'function') {
        const OrigWS = window.WebSocket;
        const WrappedWS = function (url, protocols) {
            const ws = protocols !== undefined ? new OrigWS(url, protocols) : new OrigWS(url);
            try {
                if (choPhepUrl(url)) {
                    const origSendWs = ws.send.bind(ws);
                    ws.send = function (data, ...rest) {
                        try {
                            if (typeof data === 'string' && /undo|recall/i.test(data)) quetChuoiMang(data, String(url || ''));
                        } catch { /* bỏ */ }
                        return origSendWs(data, ...rest);
                    };
                    ws.addEventListener('message', (ev) => {
                        try {
                            if (typeof ev.data !== 'string' || ev.data.length > 262144) return;
                            if (/undo|recall|cliMsgId|msgId/i.test(ev.data)) quetChuoiMang(ev.data, String(url || ''));
                        } catch { /* khung mã hóa hoặc không phải JSON */ }
                    });
                }
            } catch { /* giữ WebSocket gốc */ }
            return ws;
        };
        WrappedWS.prototype = OrigWS.prototype;
        Object.assign(WrappedWS, OrigWS);
        window.WebSocket = WrappedWS;
    }
}

/**
 * Inject Script quan sát DOM vào trang (gọi nhiều lần trên cùng một trang vẫn an toàn)
 * @param {import('playwright').Page} page
 */
async function injectObserver(page) {
    await page.evaluate(caiDatChanThuHoiApi);
    await page.evaluate(quanSatTrang);
}

/**
 * Chạy TRONG trang Zalo Web (page.evaluate) — không dùng được biến bên ngoài hàm này.
 */
function quanSatTrang() {
    // Không gắn 2 observer lên cùng một trang
    if (window.__zaloBotObserver) return;

    console.log('[ZaloBot] Nạp danh sách tin cũ vào bộ nhớ đệm...');

    // Bộ chọn soi trên Zalo Web thật ngày 01/10/2026. Dòng ghi "(đoán)" là chưa thấy trên trang thật.
    const SEL = {
        tieuDe: '#header .header-title, .threadChat__title .header-title',
        tinNhan: '.chat-item',                                   // một hàng tin; tin của mình có thêm .me
        laToi: '.message-wrapper--me',
        khungTin: '.chat-message[id]',                           // id = mã tin, giữ nguyên khi render lại
        khoiNgay: '.block-date',                                 // mỗi ngày một khối: [.chat-date][.chat-item...]
        thanhNgay: '.chat-date',
        gioGui: '.card-send-time__sendTime',
        theFile: '.file-message__container',
        tenFile: '.file-message__content-title',                 // thuộc tính title = tên file đầy đủ
        dungLuong: '.file-message__content-info-size',
        anh: 'img.zimg-el, .image-box__image img, .collage-wrapper img, .chat-message-picture img, .img-msg-v2 img, [class*="photo-message" i] img',   // ảnh trong tin (ảnh đại diện là img.a-child)
        nguoiGuiTrongNhom: '[class*="sender-name" i]',           // (đoán) tên thành viên trên tin trong nhóm
        thanhGhim: '.pin-bar, .pin-bar-v2, [data-id="div_PinBar"], .pin-board, .chat-pinned-message, [class*="pin-bar" i], [class*="pin-board" i]',
        noiDungGhim: '.pin-bar-content, .pin-content, [class*="pin-content" i], [class*="pin-text" i]',
        nguoiGhim: '.pin-bar-sender, [class*="pin-sender" i]',
        theBinhChon: '.poll-message, [data-id*="poll" i], [class*="poll-container" i], [class*="poll-card" i], [class*="vote-msg" i]',
        cauHoiBinhChon: '.poll-question, .poll-title, [class*="poll-title" i], [class*="question" i]',
        luaChonBinhChon: '.poll-option, .poll-item, [class*="poll-opt" i], [class*="vote-opt" i]',
        trangThaiBinhChon: '.poll-status, [class*="poll-status" i], [class*="poll-expire" i], [class*="poll-deadline" i], [class*="poll-closed" i]',
        hoiThoai: '.msg-item',                                   // một dòng ở thanh bên
        tenHoiThoai: '.conv-item-title__name',
        xemTruoc: '.z-conv-message__preview-message',
        nguoiGuiXemTruoc: '.z-conv-message__preview-sender-name', // "Bạn" / tên thành viên nhóm
        bieuTuongXemTruoc: '.z-conv-message__preview-icon',
        gioXemTruoc: '.preview-time',
        anhNhieuNguoi: '.zavatar-multi',                         // ảnh đại diện ghép nhiều người = nhóm
        // (đoán) tin tự huỷ có đồng hồ đếm ngược — chưa thấy trên trang thật
        tuHuy: '[class*="countdown" i], [class*="self-destruct" i], [class*="selfdestruct" i], [class*="auto-delete" i], [class*="autodelete" i]',
        // Chat với chính mình ("My Documents" / "Cloud của tôi"): dòng ghim ở thanh bên + dòng phụ dưới tiêu đề
        chatRieng: '.msg-item[data-id="div_TabMsg_ThrdChFileXFER"]',
        tieuDePhuChatRieng: '#header [data-translate-inner="STR_SEND2ME_STATUS_TEXT_CLOUD"]'
    };
    // Phần trong khung tin không phải nội dung: giờ gửi, trạng thái, cảm xúc, menu nổi, nhãn Cloud, khối giữ tin thu hồi...
    const BO_QUA = [
        '.message-reaction-container', '.emoji-list-wrapper', '.react-effect',
        '.message-content-send-time-wrapper', '.bubble-message-time-status', '.card-send-time',
        '.bubble-message-status', '.floating-menu-wrapper', '.cloud-status',
        '.file-message__content-info-preview-file', '.file-message__content-actions',
        '.image-box__preview-thumb', '.qu-ba', '[data-zb-antithuhoi]', '[data-zb-sidebar-giu]',
        SEL.nguoiGuiTrongNhom, 'script', 'style'
    ].join(', ');
    const KHOI = /^(DIV|P|LI|UL|OL|TR|TABLE|SECTION|ARTICLE|HEADER|FOOTER|BLOCKQUOTE|PRE|H[1-6])$/;

    // Khi mở / chuyển sang một đoạn chat, Zalo render cả lịch sử cùng lúc → không được coi là tin mới
    // Thời gian chờ tự co giãn theo window.__zbHeSoChoMang (do ketnoimang.js đồng bộ vào trang)
    const docHeSo = () => {
        const v = Number(window.__zbHeSoChoMang);
        if (Number.isFinite(v) && v > 0) return v;
        const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
        if (c?.effectiveType === 'slow-2g') return 1.9;
        if (c?.effectiveType === '2g') return 1.65;
        if (c?.effectiveType === '3g') return 1.25;
        return 1;
    };
    const choDong = (coSo, min, max) => Math.min(max, Math.max(min, Math.round(coSo * docHeSo())));
    const BURST_LIMIT = 6;    // Một lượt mutation thêm nhiều hơn số tin này → lịch sử
    const TIN_MOI_MS = 5 * 60 * 1000;   // gửi quá 5 phút trước (theo giờ gửi thật của tin) → tin cũ

    // FIX (tin cũ lúc khởi động / Zalo tải lại): chỉ sẵn sàng khi danh sách đã "yên" warmupQuiet;
    //      trong lúc chờ, mọi tin chỉ được ghi nhớ.
    const startedAt = Date.now();
    let lastActivity = Date.now();
    let isReady = false;
    window.__zaloBotReady = false;

    const nhomTheoTen = new Map();      // tên đoạn chat → là nhóm? (học từ thanh bên)
    const xemTruocCu = new Map();       // tên đoạn chat → nội dung xem trước lần quét trước
    const kyHieuTucThi = new Map();     // tên đoạn chat → chữ vừa thấy lúc 0ms (tránh kẹt khi 2 tin thu hồi liên tiếp <0.2s)
    const tinCuoi = new Map();          // tên đoạn chat → { nguoi, chu, luc } tin thật gần nhất đã báo
    const sidebarSnapTucThi = new Map(); // chụp tức thì ở 0ms khi DOM thanh bên đổi (không chạm tinCuoi/xemTruocCu của quetThanhBen)
    const THU_HOI_MAU = [
        ['tin nhắn đã được thu hồi', 13],
        ['tin nhắn đã thu hồi', 13],
        ['đã thu hồi một tin nhắn', 10],
        ['bạn đã thu hồi một tin nhắn', 12],
        ['bạn đã thu hồi tin nhắn', 12],
        ['message has been recalled', 13],
        ['message was recalled', 13],
        ['message has been unsent', 13],
        ['message was unsent', 13],
        ['you unsent a message', 10],
        ['you recalled a message', 12]
    ];
    const THU_HOI_DU = /^(?:tin nhắn đã (?:được )?thu hồi|đã thu hồi (?:một )?tin(?: nhắn)?|bạn đã thu hồi(?:\s+(?:một\s+)?tin(?:\s+nhắn)?)?|message (?:was |has been )?(?:recalled|unsent)|you (?:unsent|recalled)(?:\s+(?:a\s+)?message)?)\.?$/i;
    function laThuHoi(s) {
        const t = String(s || '').normalize('NFC').replace(/[\u00a0\u2007\u202f]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
        if (!t) return false;
        if (THU_HOI_DU.test(t)) return true;
        const cat = t.match(/^(.*?)(?:\.\.\.|…)$/);
        if (!cat) return false;
        const p = cat[1].trimEnd();
        return THU_HOI_MAU.some(([mau, minLen]) => p.length >= minLen && mau.startsWith(p));
    }
    const chuanXT = s => String(s || '').replace(/(?:\.\.\.|…)\s*$/, '').replace(/\s+/g, ' ').trim().toLowerCase();

    // Zalo sửa CHỮ của dòng xem trước cho cùng một tin: hiện tên người được @nhắc chậm ("chúc Cô @..." →
    // "nộp bài cho Cô @Lan ..."), ảnh / sticker tải xong... (log 20/10: một tin bị ghi 2 lần). Cùng người, trong 60
    // giây, chữ này là phần đầu của chữ kia → cùng một tin, không báo lại.
    function chiSuaChu(cu, h) {
        if (!cu || cu.nguoi !== h.nguoi || Date.now() - cu.luc > 60000) return false;
        const a = chuanXT(cu.chu), b = chuanXT(h.noiDung);
        if (Math.min(a.length, b.length) < 6) return a === b;
        return a.startsWith(b) || b.startsWith(a);
    }
    let tenChatRieng = '';              // tên chat với chính mình (học từ thanh bên)

    function getChatTitle() {
        const el = document.querySelector(SEL.tieuDe);
        return el ? el.textContent.trim() : 'Đoạn chat hiện tại';
    }

    // Tin trong chat với chính mình KHÔNG tính là "tin của tôi": Chủ nhân dùng nó để tự báo động
    // (VIP "My Documents" / "Cloud của tôi" trong config.json) và để ghi chú lịch.
    function laChatRieng(title) {
        return (!!tenChatRieng && title === tenChatRieng) || !!document.querySelector(SEL.tieuDePhuChatRieng);
    }

    // Chữ trong một phần tử, mỗi khối một dòng, bỏ phần giao diện (BO_QUA). Không dùng innerText vì
    // innerText kéo theo giờ gửi / số cảm xúc → thả tim vào tin cũ cũng thành "tin mới".
    function layChu(root, boQuaThem) {
        const parts = [];
        (function di(n) {
            if (n.nodeType === 3) { parts.push(n.nodeValue); return; }
            if (n.nodeType !== 1 || n === boQuaThem || (Array.isArray(boQuaThem) && boQuaThem.includes(n)) || n.matches(BO_QUA)) return;
            if (n.tagName === 'BR') { parts.push('\n'); return; }
            const khoi = KHOI.test(n.tagName);
            if (khoi) parts.push('\n');
            for (const c of n.childNodes) di(c);
            if (khoi) parts.push('\n');
        })(root);
        return parts.join('').replace(/[ \t ]+/g, ' ')
            .split('\n').map(s => s.trim()).filter(Boolean).join('\n');
    }

    // Dữ liệu gốc của tin mà Zalo giữ trong React (soi trang thật 20/10/2026): fiber cha cấp 2 của
    // .chat-message có props.data = { msgId, cliMsgId, sendDttm, serverTime, fromUid, dName, ... }
    function duLieuTin(khung) {
        if (!khung) return null;
        const fk = Object.keys(khung).find(k => k.startsWith('__reactFiber$'));
        let f = fk ? khung[fk] : null;
        for (let i = 0; f && i < 8; i++, f = f.return) {
            const d = f.memoizedProps?.data;
            if (d && typeof d === 'object' && ('sendDttm' in d || 'cliMsgId' in d)) return d;
        }
        return null;
    }

    // Tin trả lời (trích dẫn tin khác): dữ liệu React có `quote` (soi My Documents 20/10: props.data.quote);
    // khối trích dẫn trên bubble (đoán: class chứa "quote") — bỏ khỏi nội dung để AI không tưởng chữ trích là chữ tin.
    const thuJson = (v) => { if (typeof v !== 'string' || !/^\s*[{[]/.test(v)) return v; try { return JSON.parse(v); } catch { return v; } };
    function trichDan(khungTin, duLieu) {
        const q = thuJson(duLieu?.quote);
        const qd = q && typeof q === 'object' ? q : null;
        const el = khungTin ? khungTin.querySelector('[class*="quote" i]') : null;
        if (!qd && !el) return { traLoi: null, el: null };
        let nguoi = '', chu = '';
        if (qd) {
            nguoi = String(qd.fromD || qd.dName || qd.senderName || '').trim();
            let m = thuJson(qd.msg ?? qd.content ?? '');
            if (m && typeof m === 'object') m = m.title || m.description || m.msg || m.content || '';
            chu = typeof m === 'string' ? m.trim() : '';
            if (!chu && qd.attach) {
                const a = thuJson(qd.attach);
                chu = (a && typeof a === 'object' && (a.title || a.name || a.fileName)) || '[Hình ảnh / tệp]';
            }
        }
        if (el && (!nguoi || !chu)) {
            const dong = layChu(el).split('\n');
            if (!nguoi) nguoi = dong[0] || '';
            if (!chu) chu = dong.slice(1).join(' ');
        }
        nguoi = String(nguoi).replace(/\s+/g, ' ').trim();
        chu = String(chu).replace(/\s+/g, ' ').trim();
        if (!nguoi && !chu) return { traLoi: null, el };
        const ts = Number(qd?.ts);
        return {
            traLoi: { nguoi: nguoi.slice(0, 200), chu: chu.slice(0, 500), maZalo: String(qd?.cliMsgId || '').replace(/\D/g, '').slice(0, 20), luc: ts > 1e12 && ts < 1e13 ? ts : 0 },
            el
        };
    }
    // Không thấy khối trích dẫn trên bubble mà dữ liệu React có `quote` → chữ trích có thể nằm ở đầu nội dung: bỏ đi
    function boTrichDauNoiDung(content, traLoi) {
        const dong = String(content || '').split('\n');
        if (dong.length < 3 || !traLoi.nguoi || dong[0].trim() !== traLoi.nguoi) return content;
        const goc = traLoi.chu.replace(/\s+/g, ' ').trim();
        for (let k = 2; k < Math.min(dong.length, 14); k++) {
            if (dong.slice(1, k).join(' ').replace(/\s+/g, ' ').trim() === goc) return dong.slice(k).join('\n');
        }
        return content;
    }

    // Lúc gửi (ms). Ưu tiên giờ máy chủ; không đọc được dữ liệu React thì lấy từ id khung tin
    // "bb_msg_id_<13 chữ số>" — 13 chữ số đó là cliMsgId = lúc gửi (khớp giờ Zalo hiện ở cả 10 tin soi).
    function thoiDiemGui(khung, duLieu) {
        for (const v of [duLieu?.serverTime, duLieu?.sendDttm]) {
            const n = Number(v);
            if (n > 1e12 && n < 1e13) return n;
        }
        const m = String(khung?.id || '').match(/^bb_msg_id_(\d{13})/);
        return m ? Number(m[1]) : 0;
    }

    // Tin nằm trong khối ngày nào: thanh ngày "Hôm nay" (STR_TODAY) → mới; ngày khác → cũ
    function laTinCu(item) {
        const khoi = item.closest(SEL.khoiNgay);
        const thanh = khoi && [...khoi.children].find(c => c.matches(SEL.thanhNgay));
        if (!thanh) return false;
        const thamSo = thanh.querySelector('[data-translate-text-arguments]')?.getAttribute('data-translate-text-arguments') || '';
        if (thamSo.includes('STR_TODAY')) return false;
        const chu = thanh.textContent.trim().toLowerCase();
        return !!chu && !/hôm nay|today/.test(chu);
    }

    // Tin mới luôn được Zalo NỐI VÀO CUỐI khung chat. Tin chèn lên trên tin đã có sẵn = lịch sử Zalo tải
    // thêm khi cuộn lên — kể cả tin của hôm nay, ít tin, không ghi giờ gửi (các lớp khác không bắt được).
    function tinChenPhiaTren(items) {
        const tatCa = [...document.querySelectorAll(SEL.tinNhan)];
        let cuoiCu = -1;
        tatCa.forEach((el, i) => { if (!items.has(el)) cuoiCu = i; });
        return new Set(tatCa.filter((el, i) => items.has(el) && i < cuoiCu));
    }

    // Trong nhóm, Zalo chỉ ghi tên ở tin đầu của một chuỗi tin liền nhau → lần ngược lên tìm
    function timNguoiGui(item) {
        let p = item;
        for (let i = 0; p && i < 30; i++, p = p.previousElementSibling) {
            if (!p.matches(SEL.tinNhan)) continue;
            if (p !== item && (p.matches('.me') || p.querySelector(SEL.laToi))) return '';
            const ten = p.querySelector(SEL.nguoiGuiTrongNhom);
            if (ten && ten.textContent.trim()) return ten.textContent.trim();
        }
        return '';
    }

    // Tin nhắn trong khung chat đang mở (item = .chat-item)
    function describeChatNode(item) {
        const title = getChatTitle();
        const rieng = laChatRieng(title);
        const isSelf = !rieng && (item.matches('.me') || !!item.querySelector(SEL.laToi));
        const khungTin = item.querySelector(SEL.khungTin);
        const duLieu = duLieuTin(khungTin);
        // Tên người gửi: dName trong dữ liệu tin (chắc chắn); không có thì tìm khối tên trên bubble (đoán)
        const nguoi = isSelf || rieng ? '' : (String(duLieu?.dName || '').trim() || timNguoiGui(item));

        let file = null;
        const the = item.querySelector(SEL.theFile);
        if (the) {
            const tenEl = the.querySelector(SEL.tenFile);
            const ten = (tenEl?.getAttribute('title') || tenEl?.textContent || '').replace(/\s*\n\s*/g, '').trim();
            const dungLuong = (the.querySelector(SEL.dungLuong)?.textContent || '').trim();
            if (ten) file = { ten, dungLuong };
        }
        const anhEls = [...item.querySelectorAll(SEL.anh)]
            .filter(img => !img.closest('.file-message__container, .image-box__preview-thumb, [class*="quote" i], .emoji-list-wrapper, .zavatar'));
        const soAnh = new Set(anhEls).size || (item.querySelector('.image-box__preview-thumb') && !item.querySelector(SEL.theFile) ? 1 : 0);

        // Bắt bình chọn (Poll) — nếu cấu trúc class Zalo đổi làm thiếu tiêu đề/phương án thì vẫn lấy toàn bộ chữ trong thẻ
        let poll = null;
        const thePoll = item.querySelector(SEL.theBinhChon);
        if (thePoll) {
            const chEl = thePoll.querySelector(SEL.cauHoiBinhChon);
            let cauHoi = (chEl?.textContent || '').trim();
            let luaChon = [...thePoll.querySelectorAll(SEL.luaChonBinhChon)].map(o => o.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean);
            const ttEl = thePoll.querySelector(SEL.trangThaiBinhChon);
            const trangThai = (ttEl?.textContent || '').trim();
            if (!chEl && !luaChon.length) {
                const dongPoll = layChu(thePoll).split('\n').map(s => s.trim()).filter(Boolean);
                if (dongPoll.length) {
                    cauHoi = dongPoll[0];
                    luaChon = dongPoll.slice(1);
                }
            }
            if ((!cauHoi || cauHoi === 'Bình chọn') && !luaChon.length && duLieu?.msg) {
                const dm = thuJson(duLieu.msg);
                if (dm && typeof dm === 'object') {
                    cauHoi = String(dm.question || dm.title || dm.topic || dm.params?.question || dm.params?.title || cauHoi || '').trim();
                    const rawOpts = dm.options || dm.params?.options || dm.choices || [];
                    if (Array.isArray(rawOpts) && rawOpts.length) {
                        luaChon = rawOpts.map(o => typeof o === 'string' ? o : (o?.content || o?.title || o?.text || '')).filter(Boolean);
                    }
                }
            }
            const daChot = /đã khoá|đã chốt|kết thúc|closed|locked/i.test(trangThai) || luaChon.some(l => /đã chốt|thắng|winner/i.test(l));
            poll = { cauHoi: cauHoi || 'Bình chọn', luaChon, trangThai, daChot };
        }

        const { traLoi, el: khoiTrich } = trichDan(khungTin, duLieu);
        let content = layChu(item, [the, thePoll, khoiTrich].filter(Boolean));
        if (traLoi && !khoiTrich) content = boTrichDauNoiDung(content, traLoi);
        if (poll) {
            const phanPoll = `[Bình chọn] ${poll.cauHoi}${poll.luaChon.length ? '\n' + poll.luaChon.map(l => `- ${l}`).join('\n') : ''}${poll.trangThai ? `\nTrạng thái: ${poll.trangThai}` : ''}`;
            content = content ? `${content}\n${phanPoll}` : phanPoll;
        }
        if (file) content = [content, file.ten, file.dungLuong].filter(Boolean).join('\n');
        if (!content && soAnh) content = soAnh > 1 ? `[${soAnh} hình ảnh]` : '[Hình ảnh]';

        // Bắt tin ghim trong khung chat (thông báo "đã ghim" hoặc bubble có icon pin)
        const isPinned = !!item.querySelector('[class*="pinned" i], [class*="pin-icon" i], [class*="is-pinned" i]')
            || /đã ghim (?:một )?tin nhắn|pinned a message/i.test(content);

        const isGroup = !rieng && (nhomTheoTen.has(title) ? nhomTheoTen.get(title) : (!!nguoi || title.includes('Nhóm')));
        const info = {
            kind: poll ? 'poll' : (isPinned ? 'pin' : 'chat'),
            sender: isSelf ? `Tôi (ở ${title})` : title,
            nguoiGui: isSelf || rieng ? 'Tôi' : (nguoi || (isGroup ? '' : title)),
            content,
            isGroup,
            groupName: title,
            isSelf,
            kenhCuaToi: rieng,                                   // chat với chính mình ("My Documents")
            file,
            soAnh,
            isPinned,
            ...(poll ? { poll } : {}),
            ...(traLoi ? { traLoi } : {}),
            tuHuy: !!item.querySelector(SEL.tuHuy),
            msgId: khungTin?.id || '',
            cliMsgId: duLieu?.cliMsgId ? String(duLieu.cliMsgId).replace(/\D/g, '').slice(0, 20) : '',
            guiLuc: thoiDiemGui(khungTin, duLieu),
            gioGui: [...item.querySelectorAll(SEL.gioGui)].map(e => e.textContent.trim()).join('\n')
        };
        luuTinGoc(khungTin, duLieu, info, anhEls);
        return info;
    }

    const chuanTenWeb = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd').replace(/Đ/g, 'D').replace(/[\u00a0\u2007\u202f]/g, ' ')
        .replace(/\s+/g, ' ').trim().toLowerCase();
    const laCamDocWeb = (chat) => {
        const ds = Array.isArray(window.__zbCamDocList) ? window.__zbCamDocList : [];
        const k = chuanTenWeb(chat);
        return !!k && ds.includes(k);
    };
    const duocGiuWeb = (chat) => window.__zbGiuTinThuHoiWeb !== false && (window.__zbChongThuHoiCamDoc !== false || !laCamDocWeb(chat));

    const LS_THUHOI_KEY = '__zb_thuhoi_web_v1';
    const MAX_LS_THUHOI = 60;
    const tinGocTheoMa = window.__zbKhoTinGoc instanceof Map ? window.__zbKhoTinGoc : new Map();
    window.__zbKhoTinGoc = tinGocTheoMa;
    const anhDangChup = new Set();

    function taiTuBoNhoWeb() {
        try {
            const raw = window.localStorage?.getItem?.(LS_THUHOI_KEY);
            if (!raw) return;
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return;
            for (const x of arr) {
                if (!x || (!x.msgId && !x.cliMsgId)) continue;
                const snap = {
                    msgId: x.msgId || (x.cliMsgId ? `bb_msg_id_${x.cliMsgId}` : ''),
                    cliMsgId: x.cliMsgId || '',
                    chat: x.chat || '',
                    nguoiGui: x.nguoiGui || '',
                    cuaToi: !!x.cuaToi,
                    guiLuc: x.guiLuc || 0,
                    noiDung: x.noiDung || '',
                    anhDataUrls: Array.isArray(x.anhDataUrls) ? x.anhDataUrls : [],
                    imgUrls: [],
                    anhDaChup: true
                };
                for (const k of [snap.msgId, snap.cliMsgId, snap.cliMsgId ? `bb_msg_id_${snap.cliMsgId}` : ''].filter(Boolean)) {
                    if (!tinGocTheoMa.has(k)) tinGocTheoMa.set(k, snap);
                }
            }
        } catch { /* bỏ qua nếu trang không hỗ trợ localStorage */ }
    }
    taiTuBoNhoWeb();

    function luuVaoBoNhoWeb(snap) {
        if (!snap || (!snap.msgId && !snap.cliMsgId) || (!snap.noiDung && !(snap.anhDataUrls?.length))) return;
        try {
            const raw = window.localStorage?.getItem?.(LS_THUHOI_KEY);
            const cu = raw ? JSON.parse(raw) : [];
            const list = Array.isArray(cu) ? cu.filter(x => x && x.msgId !== snap.msgId && (!snap.cliMsgId || x.cliMsgId !== snap.cliMsgId)) : [];
            const anhGiu = (snap.anhDataUrls || []).filter(s => typeof s === 'string' && s.length <= 140000).slice(0, 1);
            list.push({
                msgId: snap.msgId || '',
                cliMsgId: snap.cliMsgId || '',
                chat: snap.chat || '',
                nguoiGui: snap.nguoiGui || '',
                cuaToi: !!snap.cuaToi,
                guiLuc: snap.guiLuc || 0,
                noiDung: String(snap.noiDung || '').slice(0, 1200),
                anhDataUrls: anhGiu
            });
            window.localStorage?.setItem?.(LS_THUHOI_KEY, JSON.stringify(list.slice(-MAX_LS_THUHOI)));
        } catch { /* bỏ qua nếu tràn quota */ }
    }

    function boSungAnhVaoHopDom(snap) {
        if (!snap?.msgId || !Array.isArray(snap.anhDataUrls) || !snap.anhDataUrls.length) return;
        const khung = document.getElementById(snap.msgId);
        const box = khung?.querySelector?.('[data-zb-antithuhoi="1"]');
        if (!box || box.querySelector('img')) return;
        const wrap = document.createElement('div');
        wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;';
        for (const src of snap.anhDataUrls) {
            const img = document.createElement('img');
            img.src = src;
            img.alt = 'Ảnh đã thu hồi';
            img.style.cssText = 'max-width:220px;max-height:220px;border-radius:6px;object-fit:contain;border:1px solid rgba(0,0,0,0.12);';
            wrap.appendChild(img);
        }
        box.appendChild(wrap);
        if (duocGiuWeb(snap.chat)) luuVaoBoNhoWeb(snap);
    }

    function chupAnhBubble(anhEls, snap) {
        if (!anhEls?.length || !snap) return;
        const imgUrls = [...new Set(anhEls.map(i => i?.src || '').filter(Boolean))].slice(0, 4);
        if (imgUrls.length) snap.imgUrls = imgUrls;
        if (snap.anhDaChup || anhDangChup.has(snap.msgId)) return;
        anhDangChup.add(snap.msgId);
        (async () => {
            const urls = [];
            const thieuCache = [];
            for (const src of imgUrls.slice(0, 2)) {
                try {
                    if (src.startsWith('data:image/')) {
                        if (src.length <= 2 * 1024 * 1024) urls.push(src);
                        continue;
                    }
                    const blob = await (await fetch(src)).blob();
                    if (blob.type.startsWith('image/') && blob.size <= 1.5 * 1024 * 1024) {
                        const dataUrl = await new Promise((ok, loi) => {
                            const r = new FileReader();
                            r.onload = () => ok(String(r.result || ''));
                            r.onerror = () => loi(r.error);
                            r.readAsDataURL(blob);
                        });
                        if (dataUrl) { urls.push(dataUrl); continue; }
                    }
                } catch { /* thử fallback cache mạng Chromium */ }
                if (/^https?:\/\//i.test(src)) thieuCache.push(src);
            }
            if (thieuCache.length && typeof window.__zbLayAnhTuCacheMang === 'function') {
                try {
                    const tuCache = await window.__zbLayAnhTuCacheMang(thieuCache);
                    if (Array.isArray(tuCache)) {
                        for (const u of tuCache) if (typeof u === 'string' && u.startsWith('data:image/')) urls.push(u);
                    }
                } catch { /* bỏ */ }
            }
            if (urls.length) {
                snap.anhDataUrls = urls.slice(0, 2);
                boSungAnhVaoHopDom(snap);
            }
            snap.anhDaChup = true;
        })().catch(() => {}).finally(() => { anhDangChup.delete(snap.msgId); });
    }

    function luuTinGoc(khungTin, duLieu, info, anhEls) {
        if (!info || !info.content || laThuHoi(info.content)) return;
        const msgId = khungTin?.id || '';
        const cliId = duLieu?.cliMsgId ? String(duLieu.cliMsgId).replace(/\D/g, '').slice(0, 20) : '';
        const realId = duLieu?.realMsgId ? String(duLieu.realMsgId).slice(0, 40) : '';
        const mId = duLieu?.msgId ? String(duLieu.msgId).slice(0, 40) : '';
        const keys = [msgId, cliId, realId, mId].filter(Boolean);
        if (!keys.length) return;
        const cu = tinGocTheoMa.get(msgId) || (cliId ? tinGocTheoMa.get(cliId) : null);
        const snap = {
            msgId: msgId || (cliId ? `bb_msg_id_${cliId}` : ''),
            cliMsgId: cliId,
            chat: info.groupName || cu?.chat || '',
            nguoiGui: info.nguoiGui || cu?.nguoiGui || '',
            cuaToi: !!info.isSelf,
            guiLuc: info.guiLuc || cu?.guiLuc || 0,
            noiDung: info.content || cu?.noiDung || '',
            anhDataUrls: cu?.anhDataUrls || [],
            imgUrls: cu?.imgUrls || [],
            anhDaChup: !!cu?.anhDaChup
        };
        for (const k of keys) {
            tinGocTheoMa.set(k, snap);
        }
        while (tinGocTheoMa.size > 3000) {
            tinGocTheoMa.delete(tinGocTheoMa.values().next().value);
        }
        if (info.soAnh > 0 && anhEls?.length && !snap.anhDataUrls.length) {
            chupAnhBubble(anhEls, snap);
        }
    }

    function timKhungTheoMa(rawId, cliId) {
        if (rawId) {
            const el = document.getElementById(rawId);
            if (el) return el;
        }
        if (cliId) return document.querySelector(`[id^="bb_msg_id_${cliId}"]`);
        return null;
    }

    function timTinGoc(khung, duLieu) {
        const keys = [
            khung?.id || '',
            duLieu?.cliMsgId ? String(duLieu.cliMsgId).replace(/\D/g, '').slice(0, 20) : '',
            duLieu?.realMsgId ? String(duLieu.realMsgId).slice(0, 40) : '',
            duLieu?.msgId ? String(duLieu.msgId).slice(0, 40) : ''
        ].filter(Boolean);
        for (const k of keys) {
            const v = tinGocTheoMa.get(k);
            if (v) return v;
        }
        return null;
    }

    function giuTinThuHoiTrenDom(khung, goc) {
        const chatTitle = goc?.chat || getChatTitle();
        if (!khung || !goc || !duocGiuWeb(chatTitle)) return;
        if (khung.querySelector('[data-zb-antithuhoi="1"]')) return;
        if (!goc.noiDung && !(goc.anhDataUrls?.length)) return;
        luuVaoBoNhoWeb(goc);
        const box = document.createElement('div');
        box.setAttribute('data-zb-antithuhoi', '1');
        box.style.cssText = 'margin-top:6px;padding:6px 10px;border-left:3px solid #f59e0b;background:rgba(245,158,11,0.12);border-radius:6px;font-size:12.5px;line-height:1.45;color:inherit;';
        const head = document.createElement('div');
        head.style.cssText = 'font-weight:600;color:#b45309;margin-bottom:3px;font-size:11.5px;';
        head.textContent = '↩️ Đã bị thu hồi — ZaloBot giữ lại nội dung gốc:';
        box.appendChild(head);
        const laChiNhanAnh = /^\[?(?:\d+\s+)?(?:hình ảnh|ảnh|image|photo)\]?$/i.test(String(goc.noiDung || '').trim());
        if (goc.noiDung && (!laChiNhanAnh || !goc.anhDataUrls?.length)) {
            const txt = document.createElement('div');
            txt.style.cssText = 'white-space:pre-wrap;word-break:break-word;';
            txt.textContent = goc.noiDung;
            box.appendChild(txt);
        }
        if (Array.isArray(goc.anhDataUrls) && goc.anhDataUrls.length) {
            const wrap = document.createElement('div');
            wrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-top:4px;';
            for (const src of goc.anhDataUrls) {
                const img = document.createElement('img');
                img.src = src;
                img.alt = 'Ảnh đã thu hồi';
                img.style.cssText = 'max-width:220px;max-height:220px;border-radius:6px;object-fit:contain;border:1px solid rgba(0,0,0,0.12);';
                wrap.appendChild(img);
            }
            box.appendChild(wrap);
        }
        khung.appendChild(box);
    }

    function giuSidebarThuHoi(muc, cuoi, tenChat = '') {
        if (!muc || !cuoi?.chu || !duocGiuWeb(tenChat)) return;
        const xt = muc.querySelector(SEL.xemTruoc);
        if (!xt) return;
        let tag = xt.querySelector('[data-zb-sidebar-giu="1"]');
        if (!tag) {
            tag = document.createElement('span');
            tag.setAttribute('data-zb-sidebar-giu', '1');
            tag.style.cssText = 'margin-left:4px;color:#b45309;font-size:11px;font-weight:500;';
            xt.appendChild(tag);
        }
        tag.textContent = ` · Gốc: ${cuoi.chu.slice(0, 50)}`;
    }

    window.__zbChupBubbleTheoId = (rawId, cliId) => {
        const khung = timKhungTheoMa(rawId, cliId);
        if (!khung || laThuHoi(layChu(khung).replace(/\n/g, ' ').trim())) return;
        const item = khung.closest(SEL.tinNhan);
        if (item) describeChatNode(item);
    };
    window.__zbGiuTinThuHoiTheoMa = (rawId, cliId, gocFallback) => {
        const khung = timKhungTheoMa(rawId, cliId);
        if (!khung || !laThuHoi(layChu(khung).replace(/\n/g, ' ').trim())) return;
        const goc = timTinGoc(khung, duLieuTin(khung)) || gocFallback;
        giuTinThuHoiTrenDom(khung, goc);
    };

    // FIX: Ở danh sách hội thoại, tin MỚI luôn mang nhãn "Vài giây" / "1 phút"...
    //      Nhãn "2 giờ", "Hôm qua", "T2", "15/07" = tin cũ được render lại.
    function laVuaGui(gioEl) {
        if (!gioEl) return false;
        const khoa = gioEl.querySelector('[data-translate-inner]')?.getAttribute('data-translate-inner') || '';
        const chu = gioEl.textContent.trim().toLowerCase();
        if (khoa === 'STR_FEW_SECONDS' || khoa === 'STR_JUST_NOW' || /vài giây|vừa xong|bây giờ|just now|^now$/.test(chu)) return true;
        let m = chu.match(/^(\d+)\s*(phút|min)/);
        if (khoa === 'STR_MINS' || m) return Number(m?.[1] ?? parseInt(chu, 10)) <= 2;
        m = chu.match(/^(\d{1,2}):(\d{2})$/);
        if (m) {
            const now = new Date();
            const diff = ((now.getHours() * 60 + now.getMinutes()) - (Number(m[1]) * 60 + Number(m[2])) + 1440) % 1440;
            return diff <= 3 || diff >= 1437;
        }
        return false;
    }

    const LA_SU_KIEN_NHOM = /(?:tham gia cuộc bình|cuộc bình chọn|đã tạo cuộc bình|đã chốt cuộc bình|đã ghim (?:một )?tin|đã bỏ ghim|đã thêm .+ vào nhóm|đã rời(?: khỏi)? nhóm|đổi tên nhóm)/i;

    // Một dòng hội thoại ở thanh bên trái
    function docHoiThoai(muc) {
        const tenEl = muc.querySelector(SEL.tenHoiThoai);
        const xt = muc.querySelector(SEL.xemTruoc);
        if (!tenEl || !xt) return null;
        const ten = tenEl.textContent.trim();
        const ngEl = xt.querySelector(SEL.nguoiGuiXemTruoc);
        const nguoi = (ngEl?.textContent || '').trim().replace(/\s*:\s*$/, '');
        const rieng = muc.matches(SEL.chatRieng);
        const laToi = !rieng && /^(bạn|you)$/i.test(nguoi);
        const noiDung = layChu(xt, ngEl).replace(/\n/g, ' ').replace(/\s*(?:\.\.\.|…)\s*$/, '…').trim();
        // (đoán) xem trước của file: biểu tượng file + tên file
        const bieuTuong = xt.querySelector(`${SEL.bieuTuongXemTruoc} i`)?.className || '';
        const file = /file|attach/i.test(bieuTuong) && /\.[a-z0-9]{1,5}$/i.test(noiDung) ? { ten: noiDung, dungLuong: '' } : null;
        return {
            ten, nguoi, laToi, rieng, noiDung, file,
            vuaGui: laVuaGui(muc.querySelector(SEL.gioXemTruoc)),
            laNhom: !rieng && (!!muc.querySelector(SEL.anhNhieuNguoi) || (!!nguoi && !laToi) || LA_SU_KIEN_NHOM.test(noiDung))
        };
    }

    // isLive = false → chỉ đưa vào cache, không báo động
    function dispatch(info, isLive) {
        if (!info || !info.content) return;
        window.__dispatchZaloMessage({ ...info, isLiveEvent: isLive, isOld: !isLive });
    }

    // Tin bị thu hồi → node đánh dấu bản đã lưu (src/thuhoi.js). Mỗi khung tin chỉ báo một lần.
    const daBaoThuHoi = new Set();
    function baoThuHoi(ev) {
        if (ev.msgId) {
            if (daBaoThuHoi.has(ev.msgId)) return;
            daBaoThuHoi.add(ev.msgId);
            if (daBaoThuHoi.size > 2000) daBaoThuHoi.delete(daBaoThuHoi.values().next().value);
        }
        try { window.__dispatchZaloThuHoi?.(ev); } catch (e) { /* bản node cũ chưa có hàm này */ }
    }

    // Khung tin (trong khung chat đang mở) hiện "Tin nhắn đã được thu hồi"? Tin của mình thì bỏ.
    function xetKhungThuHoi(khung, live) {
        if (!khung || !khung.id || !khung.id.startsWith('bb_msg_id_')) return false;
        const item = khung.closest(SEL.tinNhan);
        if (item && (item.matches('.me') || item.querySelector(SEL.laToi))) return false;
        if (!laThuHoi(layChu(khung).replace(/\n/g, ' ').trim())) return false;
        const duLieu = duLieuTin(khung);
        const goc = timTinGoc(khung, duLieu);
        const title = getChatTitle();
        if (!laChatRieng(title)) {
            baoThuHoi({
                kind: 'chat',
                chat: title,
                msgId: khung.id,
                cliMsgId: goc?.cliMsgId || (duLieu?.cliMsgId ? String(duLieu.cliMsgId).replace(/\D/g, '').slice(0, 20) : ''),
                nguoi: goc?.nguoiGui || '',
                xemTruoc: goc?.noiDung || '',
                ...(goc?.anhDataUrls?.length ? { anhDataUrls: goc.anhDataUrls } : {}),
                live
            });
        }
        giuTinThuHoiTrenDom(khung, goc);
        return true;
    }

    function capNhatKhungTinGoc(khung) {
        if (!khung || !khung.isConnected) return;
        const item = khung.closest(SEL.tinNhan);
        if (item) describeChatNode(item);
    }

    // Đọc bù (src/docbu.js) & đọc đủ (src/docdu.js): mọi tin đang hiện trong khung chat đang mở, kể cả tin cũ.
    // Khi gomHeThong = true (docdu.js): giữ cả tin sự kiện / thẻ bình chọn không mang bb_msg_id_* để khớp bản đủ.
    window.__zaloBotDocKhungChat = ({ gomHeThong = false } = {}) => {
        const ds = [...document.querySelectorAll(SEL.tinNhan)]
            .map(el => {
                const info = describeChatNode(el);
                info.thuHoi = laThuHoi(String(info.content || '').replace(/\n/g, ' ').trim());
                return info;
            })
            .filter(x => x.content && (gomHeThong || x.msgId));
        if (!gomHeThong) return ds;
        const title = getChatTitle();
        const daCo = new Set(ds.map(x => `${x.msgId}|${x.content.slice(0, 80)}`));
        const phanTuPhu = document.querySelectorAll('[class*="event-message" i], [class*="sys-msg" i], [class*="system-msg" i], [class*="poll" i]');
        for (const el of phanTuPhu) {
            if (el.closest(SEL.tinNhan)) continue;
            if (el.parentElement?.closest('[class*="event-message" i], [class*="sys-msg" i], [class*="system-msg" i], [class*="poll" i]')) continue;
            const text = layChu(el);
            if (!text || text.length < 3 || laThuHoi(text)) continue;
            const laPoll = /poll|vote/i.test(`${el.className || ''} ${el.getAttribute('data-id') || ''}`);
            const content = laPoll && !text.startsWith('[Bình chọn]') ? `[Bình chọn] ${text}` : text;
            const key = `${el.id || ''}|${content.slice(0, 80)}`;
            if (daCo.has(key)) continue;
            daCo.add(key);
            ds.push({
                kind: laPoll ? 'poll' : 'event',
                sender: title,
                nguoiGui: '',
                content,
                isGroup: true,
                groupName: title,
                isSelf: false,
                kenhCuaToi: false,
                file: null,
                soAnh: 0,
                isPinned: false,
                tuHuy: false,
                msgId: el.id || '',
                guiLuc: 0,
                gioGui: '',
                thuHoi: false
            });
        }
        return ds;
    };

    // Chụp ngay tại 0ms từng dòng thanh bên vừa đổi trong MutationObserver (tránh mất khi thu hồi sau 0.1-0.8s)
    function batThanhBenTucThi(mucSet) {
        if (!mucSet?.size) return;
        const dangMo = getChatTitle();
        for (const muc of mucSet) {
            if (!muc || !muc.isConnected) continue;
            const h = docHoiThoai(muc);
            if (!h || !h.noiDung) continue;
            if (h.rieng) tenChatRieng = h.ten;
            const laNhom = h.laNhom || (!!nhomTheoTen.get(h.ten) && !h.rieng);
            nhomTheoTen.set(h.ten, laNhom);
            const kyHieu = `${h.nguoi}|${h.noiDung}`;
            const kyHieuTruoc = kyHieuTucThi.get(h.ten) ?? xemTruocCu.get(h.ten);
            if (kyHieuTruoc === kyHieu) continue;
            kyHieuTucThi.set(h.ten, kyHieu);
            if (laThuHoi(h.noiDung)) {
                xemTruocCu.set(h.ten, kyHieu);
                const cuoi = sidebarSnapTucThi.get(h.ten) || tinCuoi.get(h.ten);
                if (isReady && (kyHieuTruoc !== undefined || cuoi) && cuoi && cuoi.chu && !h.laToi && !h.rieng && !laThuHoi(cuoi.chu)) {
                    const tinDaGui = tinCuoi.get(h.ten);
                    const daGuiBanNay = !!(tinDaGui && tinDaGui.daDispatch && tinDaGui.nguoi === cuoi.nguoi && tinDaGui.chu === cuoi.chu);
                    if (!daGuiBanNay && !cuoi.daDispatch && (cuoi.vuaGui || Date.now() - cuoi.luc < 5000)) {
                        cuoi.daDispatch = true;
                        tinCuoi.set(h.ten, { ...cuoi, daDispatch: true });
                        dispatch({
                            kind: 'conv',
                            sender: h.ten,
                            nguoiGui: cuoi.rieng ? 'Tôi' : (cuoi.laNhom ? cuoi.nguoi : h.ten),
                            content: cuoi.chu,
                            isGroup: cuoi.laNhom,
                            groupName: h.ten,
                            isSelf: false,
                            kenhCuaToi: !!cuoi.rieng,
                            file: cuoi.file
                        }, !!cuoi.vuaGui && h.ten !== dangMo);
                    }
                    baoThuHoi({ kind: 'conv', chat: h.ten, nguoi: laNhom ? cuoi.nguoi : h.ten, xemTruoc: cuoi.chu, live: true });
                    giuSidebarThuHoi(muc, cuoi, h.ten);
                }
                continue;
            }
            const cuSu = muc.querySelector('[data-zb-sidebar-giu="1"]');
            if (cuSu) cuSu.remove();
            const cu = sidebarSnapTucThi.get(h.ten);
            if (cu && cu.nguoi === h.nguoi && cu.chu === h.noiDung) {
                cu.vuaGui = cu.vuaGui || h.vuaGui;
                cu.luc = Date.now();
            } else {
                sidebarSnapTucThi.set(h.ten, {
                    nguoi: h.nguoi, chu: h.noiDung, vuaGui: h.vuaGui, rieng: h.rieng,
                    laNhom, file: h.file, daDispatch: false, luc: Date.now()
                });
            }
            if (xemTruocCu.get(h.ten) !== kyHieu) lastActivity = Date.now();
        }
    }

    // Thanh bên là danh sách React ảo: tin mới đến thì CHỮ trong dòng có sẵn đổi, không có phần tử mới
    // → so nội dung xem trước của từng đoạn chat với lần quét trước.
    function quetThanhBen() {
        const dangMo = getChatTitle();
        let doi = false;
        document.querySelectorAll(SEL.hoiThoai).forEach(muc => {
            const h = docHoiThoai(muc);
            if (!h || !h.noiDung) return;
            if (h.rieng) tenChatRieng = h.ten;
            const laNhom = h.laNhom || (!!nhomTheoTen.get(h.ten) && !h.rieng);
            nhomTheoTen.set(h.ten, laNhom);
            const kyHieu = `${h.nguoi}|${h.noiDung}`;
            const kyHieuTruoc = xemTruocCu.get(h.ten);
            if (kyHieuTruoc === kyHieu) return;
            xemTruocCu.set(h.ten, kyHieu);
            kyHieuTucThi.set(h.ten, kyHieu);
            doi = true;
            if (laThuHoi(h.noiDung)) {                             // thu hồi tin: không phải tin mới
                // Dòng xem trước vừa đổi từ một tin thật sang "đã thu hồi" → chính tin đó bị thu hồi. Chưa thấy dòng
                // trước đó (dòng mới cuộn tới, mới tải trang) thì không biết tin nào → bỏ. Tin của mình thì thôi.
                const cuoi = sidebarSnapTucThi.get(h.ten) || tinCuoi.get(h.ten);
                if (isReady && (kyHieuTruoc !== undefined || cuoi) && cuoi && cuoi.chu && !h.laToi && !h.rieng && !laThuHoi(cuoi.chu)) {
                    baoThuHoi({ kind: 'conv', chat: h.ten, nguoi: laNhom ? cuoi.nguoi : h.ten, xemTruoc: cuoi.chu, live: true });
                    giuSidebarThuHoi(muc, cuoi, h.ten);
                }
                return;
            }
            const cuSu = muc.querySelector('[data-zb-sidebar-giu="1"]');
            if (cuSu) cuSu.remove();
            const cu = tinCuoi.get(h.ten);
            const suaChu = chiSuaChu(cu, h);
            const cuoiMoi = { nguoi: h.nguoi, chu: h.noiDung, vuaGui: h.vuaGui, rieng: h.rieng, laNhom, file: h.file, daDispatch: true, luc: Date.now() };
            tinCuoi.set(h.ten, cuoiMoi);
            sidebarSnapTucThi.set(h.ten, cuoiMoi);
            if (suaChu) return;                        // cùng một tin, Zalo chỉ sửa chữ ("chúc Cô @..." → "...@Lan")
            // Đoạn chat đang mở thì khung chat báo tin đầy đủ hơn — thanh bên chỉ đưa vào cache
            const live = isReady && h.vuaGui && h.ten !== dangMo;
            dispatch({
                kind: 'conv',
                sender: h.laToi ? `Tôi (ở ${h.ten})` : h.ten,
                nguoiGui: h.laToi || h.rieng ? 'Tôi' : (laNhom ? h.nguoi : h.ten),
                content: h.noiDung,
                isGroup: laNhom,
                groupName: h.ten,
                isSelf: h.laToi,
                kenhCuaToi: !!h.rieng,
                file: h.file
            }, live);
        });
        if (doi) lastActivity = Date.now();
    }

    // Quét thanh ghim đầu nhóm (Pin bar)
    const daGhimTheoNhom = new Map();
    function quetThanhGhim() {
        const bar = document.querySelector(SEL.thanhGhim);
        if (!bar) return;
        const title = getChatTitle();
        if (!title || laChatRieng(title)) return;
        const ndEl = bar.querySelector(SEL.noiDungGhim);
        const ngEl = bar.querySelector(SEL.nguoiGhim);
        const chu = (ndEl?.textContent || bar.textContent || '').replace(/\s+/g, ' ').trim();
        const nguoi = (ngEl?.textContent || '').trim().replace(/\s*:\s*$/, '');
        if (!chu || chu.length < 2) return;
        const cu = daGhimTheoNhom.get(title);
        if (cu === chu) return;
        daGhimTheoNhom.set(title, chu);
        const live = isReady && Date.now() >= settleUntil;
        dispatch({
            kind: 'pin',
            sender: title,
            nguoiGui: nguoi || title,
            content: `📌 [Tin ghim] ${chu}`,
            isGroup: true,
            groupName: title,
            isPinned: true
        }, live);
    }

    // Quét toàn bộ tin cũ ban đầu để đưa vào cache
    function initialCacheScan() {
        quetThanhBen();
        try { quetThanhGhim(); } catch (e) {}
        document.querySelectorAll(SEL.tinNhan).forEach(el => dispatch(describeChatNode(el), false));
    }

    initialCacheScan();

    const readyTimer = setInterval(() => {
        const now = Date.now();
        const warmupQuiet = choDong(2500, 1100, 4500);
        const warmupMin = choDong(5000, 2200, 9000);
        const warmupMax = choDong(30000, 15000, 55000);
        const quiet = now - lastActivity >= warmupQuiet;
        if ((now - startedAt >= warmupMin && quiet) || now - startedAt >= warmupMax) {
            clearInterval(readyTimer);
            isReady = true;
            window.__zaloBotReady = true;
            console.log('[ZaloBot] Đã sẵn sàng bắt tin nhắn mới!');
        }
    }, 500);

    let lastTitle = getChatTitle();
    let settleUntil = 0;
    let henQuet = null;

    // Theo dõi tin mới thêm vào khung chat + chữ thay đổi tại chỗ trong danh sách hội thoại
    const observer = new MutationObserver((mutations) => {
        // Đổi đoạn chat → lịch sử sắp được render, coi như tin cũ trong một khoảng ngắn
        const title = getChatTitle();
        if (title !== lastTitle) {
            lastTitle = title;
            settleUntil = Date.now() + choDong(2500, 1200, 4500);
            try { quetThanhGhim(); } catch (e) {}
        }

        const items = new Set();
        const khungDoi = new Set();   // khung tin có sẵn đổi chữ/ảnh tại chỗ (hoặc đổi thành "Tin nhắn đã được thu hồi")
        const thanhBenDoi = new Set();
        let coDoiGhim = false;
        for (const mutation of mutations) {
            const targetEl = mutation.target?.nodeType === 1 ? mutation.target : mutation.target?.parentElement;
            if (targetEl?.closest?.('[data-zb-antithuhoi], [data-zb-sidebar-giu]')) continue;
            if (mutation.type === 'attributes') {
                if (targetEl?.matches?.(SEL.anh) && !targetEl.closest?.('.zavatar, .file-message__container, .image-box__preview-thumb')) {
                    const khungAnh = targetEl.closest?.(SEL.khungTin);
                    if (khungAnh) khungDoi.add(khungAnh);
                }
                continue;
            }
            mutation.addedNodes.forEach(node => {
                if (node.nodeType !== 1 || !node.matches) return;
                if (node.matches('[data-zb-antithuhoi], [data-zb-sidebar-giu]') || node.closest?.('[data-zb-antithuhoi], [data-zb-sidebar-giu]')) return;
                if (node.matches(SEL.tinNhan)) items.add(node);
                else node.querySelectorAll(SEL.tinNhan).forEach(n => items.add(n));
                if (node.matches(SEL.hoiThoai)) thanhBenDoi.add(node);
                else node.querySelectorAll?.(SEL.hoiThoai)?.forEach(n => thanhBenDoi.add(n));
                if (!coDoiGhim && (node.matches(SEL.thanhGhim) || node.querySelector?.(SEL.thanhGhim))) coDoiGhim = true;
            });
            const goc = targetEl;
            const khung = goc?.closest?.(SEL.khungTin);
            if (khung) khungDoi.add(khung);
            const row = goc?.closest?.(SEL.hoiThoai);
            if (row) thanhBenDoi.add(row);
            if (!coDoiGhim && goc && (goc.matches?.(SEL.thanhGhim) || goc.closest?.(SEL.thanhGhim))) coDoiGhim = true;
        }

        if (coDoiGhim) {
            try { quetThanhGhim(); } catch (e) {}
        }
        if (thanhBenDoi.size) {
            try { batThanhBenTucThi(thanhBenDoi); } catch (e) {}
        }

        // 1. Tin nhắn trong khung chat (tin cũ / lịch sử vẫn được đưa vào cache)
        if (items.size) {
            lastActivity = Date.now();
            const isHistoryRender = !isReady || Date.now() < settleUntil || items.size > BURST_LIMIT;
            const chenTren = isHistoryRender ? null : tinChenPhiaTren(items);
            items.forEach(item => {
                if (!item.isConnected) return;
                const khung = item.querySelector(SEL.khungTin);
                if (khung) khungDoi.delete(khung);
                // Tin hiện ra đã ở dạng "đã thu hồi" (Zalo vẽ lại, hoặc lịch sử khi mở chat) → đánh dấu, không phải tin mới
                if (xetKhungThuHoi(khung, !isHistoryRender)) return;
                const info = describeChatNode(item);
                const guiDaLau = info.guiLuc > 0 && Date.now() - info.guiLuc > TIN_MOI_MS;
                dispatch(info, !isHistoryRender && !chenTren.has(item) && !laTinCu(item) && !guiDaLau);
            });
        }
        // Khung tin có sẵn vừa đổi chữ hoặc nạp xong ảnh tại chỗ
        khungDoi.forEach(khung => {
            if (!khung.isConnected) return;
            if (!xetKhungThuHoi(khung, isReady && Date.now() >= settleUntil)) {
                capNhatKhungTinGoc(khung);
            }
        });

        // 2. Thanh bên: gom các thay đổi nhẹ để chốt dispatch chuẩn @mention (nhưng snapshot + thu hồi đã chạy 0ms ở trên)
        if (!henQuet) {
            henQuet = setTimeout(() => {
                henQuet = null;
                try { quetThanhBen(); } catch (e) { console.warn('[ZaloBot] Lỗi quét thanh bên', e); }
            }, choDong(140, 80, 300));
        }
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['src']
    });
    window.__zaloBotObserver = observer;
}

// Cho test: rút ngắn thời gian chống trùng dòng "Hình ảnh" ở thanh bên
export const _noiBo = { datChongTrungAnh(ms) { seenTtlAnhMs = ms; } };
