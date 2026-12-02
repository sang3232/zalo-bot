import { exec } from 'child_process';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { loadConfig } from './config.js';
import { guiYuyuko } from './yuyuko.js';

/**
 * Giám sát kết nối Internet cho ZaloBot:
 *  - Kết hợp nhiều tín hiệu để tránh báo nhầm khi mạng chập chờn 1-2 giây hoặc do vành đai chặn "Đã xem":
 *    1) Thăm dò chủ động từ Node tới Zalo (https://chat.zalo.me/) và kiểm tra mạng tổng quát khi Zalo không tới được.
 *    2) Tín hiệu ngay trên tab Zalo Web: `navigator.onLine`, sự kiện `online`/`offline`, banner "Mất kết nối / Không có kết nối Internet"
 *       (chỉ đọc đúng vùng banner/status của Zalo, KHÔNG đọc nhầm nội dung tin nhắn bạn bè), và lỗi mạng ở `requestfailed`.
 *    3) Tự động loại trừ `ERR_BLOCKED_BY_CLIENT` / `ERR_ABORTED` để không nhầm việc `andaxem.js` chặn request `seenv2`/`typing` là mất mạng.
 *  - Khi xác nhận mất Internet / mất kết nối tới Zalo:
 *    - Đổi trạng thái ngay trên dashboard + hiện banner đỏ + còi/Yuyuko nhắc cục bộ (tối đa 3 lần, giãn 30 phút).
 *    - Khi có Internet trở lại sau ≥ 1 phút: báo khôi phục và kích hoạt callback đọc bù khoảng bị lỡ.
 */

export const CHU_KY_BINH_THUONG_MS = 25000;
export const CHU_KY_MAT_MANG_MS = 10000;
export const XAC_NHAN_NHANH_MS = 2500;
export const PROBE_TIMEOUT_MS = 4000;
export const DOC_BU_TOI_THIEU_MS = 60000;
export const NHAC_LAI_MS = 30 * 60000;
export const TOI_DA_LAN_KEU = 3;

const RE_LOI_BO_QUA = /ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/i;
const RE_LOI_MANG = /ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_NETWORK_IO_SUSPENDED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_(?:RESET|REFUSED|TIMED_OUT|CLOSED|ABORTED)|ERR_TIMED_OUT|ERR_PROXY_CONNECTION_FAILED|ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH/i;
const RE_URL_ZALO = /^https:\/\/(?:[^/]+\.)?(?:zalo\.me|zaloapp\.com)(?:[/?#:]|$)/i;

const trangThaiNoiBoMoi = () => ({
    trangThai: 'checking',     // 'checking' | 'online' | 'offline' | 'zalo_down'
    coInternet: null,
    ketNoiZalo: null,
    trinhDuyetOnline: null,
    zaloBaoMatMang: false,
    matTuLuc: null,
    hoiPhucCuoi: null,
    kiemTraCuoi: null,
    doTreMs: null,
    lyDo: 'Đang kiểm tra kết nối Internet',
    chiTiet: '',
    lanLoi: 0,
    daBao: false,
    lanNhac: 0,
    nhacCuoi: 0
});

const rutGonTrangThai = (s) => ({
    trangThai: s.trangThai,
    coInternet: s.coInternet,
    ketNoiZalo: s.ketNoiZalo,
    trinhDuyetOnline: s.trinhDuyetOnline,
    zaloBaoMatMang: !!s.zaloBaoMatMang,
    matTuLuc: s.matTuLuc,
    hoiPhucCuoi: s.hoiPhucCuoi,
    kiemTraCuoi: s.kiemTraCuoi,
    doTreMs: s.doTreMs,
    lyDo: s.lyDo,
    chiTiet: s.chiTiet
});

/**
 * Xét một mẫu quan sát mạng (hàm thuần, dùng cho cả thực tế và unit test).
 * @param {ReturnType<typeof trangThaiNoiBoMoi>} truoc
 * @param {{ zaloOk: boolean|null, internetOk?: boolean|null, trinhDuyetOnline?: boolean|null, zaloBaoMatMang?: boolean, doTreMs?: number|null, loi?: string }} mau
 * @param {number} [now]
 */
export function xetKetNoi(truoc, mau = {}, now = Date.now()) {
    const s = { ...trangThaiNoiBoMoi(), ...(truoc || {}) };
    const viec = [];
    const zaloOk = mau.zaloOk;
    const internetOk = mau.internetOk ?? null;
    const brOnline = mau.trinhDuyetOnline ?? null;
    const bannerOffline = !!mau.zaloBaoMatMang;
    const loiText = String(mau.loi || '').trim();

    s.kiemTraCuoi = now;
    if (brOnline !== null) s.trinhDuyetOnline = brOnline;
    s.zaloBaoMatMang = bannerOffline;

    // 1. Có Internet & Zalo OK (và trình duyệt không báo mất mạng hoàn toàn)
    if (zaloOk === true && brOnline !== false) {
        const truocMat = s.trangThai === 'offline' || s.trangThai === 'zalo_down' || s.daBao;
        const tuLuc = s.matTuLuc;
        const tuTrangThai = s.trangThai;
        s.trangThai = 'online';
        s.coInternet = true;
        s.ketNoiZalo = true;
        s.doTreMs = typeof mau.doTreMs === 'number' ? Math.max(0, Math.round(mau.doTreMs)) : s.doTreMs;
        s.lyDo = bannerOffline ? 'Zalo Web đang hiện cảnh báo mất kết nối' : 'Kết nối Internet ổn định';
        s.chiTiet = loiText;
        s.lanLoi = 0;

        if (truocMat && tuLuc) {
            const sauMs = Math.max(0, now - tuLuc);
            s.hoiPhucCuoi = now;
            s.matTuLuc = null;
            s.daBao = false;
            s.lanNhac = 0;
            s.nhacCuoi = 0;
            viec.push({
                loai: 'co_mang_lai',
                tu: tuLuc,
                den: now,
                sauMs,
                phut: Math.round(sauMs / 60000),
                tuTrangThai,
                zaloBaoMatMang: bannerOffline
            });
        } else {
            s.daBao = false;
            s.lanNhac = 0;
            s.nhacCuoi = 0;
        }
        return { trangThai: s, viec };
    }

    // 2. Xác định mức độ sự cố khi zaloOk === false hoặc trình duyệt offline
    const loiMoi = s.lanLoi + 1;
    const matHanNgay = brOnline === false && (zaloOk === false || bannerOffline);
    s.lanLoi = matHanNgay ? Math.max(2, loiMoi) : loiMoi;
    s.doTreMs = null;

    const chiZaloLoi = zaloOk === false && internetOk === true && brOnline !== false;
    const trangThaiLoi = chiZaloLoi ? 'zalo_down' : 'offline';

    // Nếu chưa đủ 2 lần kiểm tra liên tiếp (và không phải offline cứng từ OS/browser) → nghi ngờ, yêu cầu xác minh lại nhanh
    if (s.lanLoi < 2 && s.trangThai !== 'offline' && s.trangThai !== 'zalo_down') {
        s.chiTiet = loiText || 'Đang xác minh lại kết nối…';
        viec.push({ loai: 'nghi_ngo', trangThai: trangThaiLoi, chiTiet: s.chiTiet });
        return { trangThai: s, viec };
    }

    // 3. Đã xác nhận mất Internet hoặc mất kết nối tới máy chủ Zalo
    const vuaChuyenMat = !s.daBao;
    s.trangThai = trangThaiLoi;
    s.ketNoiZalo = false;
    s.coInternet = chiZaloLoi ? true : false;
    if (!s.matTuLuc) s.matTuLuc = now;

    if (chiZaloLoi) {
        s.lyDo = 'Máy vẫn có Internet nhưng không kết nối được tới máy chủ Zalo';
    } else if (brOnline === false) {
        s.lyDo = 'Mất kết nối Internet (trình duyệt báo offline)';
    } else {
        s.lyDo = 'Mất kết nối Internet — bot tạm không nhận được tin nhắn mới';
    }
    s.chiTiet = loiText || s.chiTiet;

    if (vuaChuyenMat) {
        s.daBao = true;
        s.lanNhac = 1;
        s.nhacCuoi = now;
        viec.push({
            loai: chiZaloLoi ? 'mat_zalo' : 'mat_mang',
            lanNhac: 1,
            lyDo: s.lyDo,
            chiTiet: s.chiTiet
        });
    } else if (s.lanNhac < TOI_DA_LAN_KEU && now - s.nhacCuoi >= NHAC_LAI_MS) {
        s.lanNhac += 1;
        s.nhacCuoi = now;
        viec.push({
            loai: 'nhac_mat_mang',
            trangThai: s.trangThai,
            lanNhac: s.lanNhac,
            phut: Math.max(1, Math.round((now - s.matTuLuc) / 60000)),
            lyDo: s.lyDo
        });
    }
    return { trangThai: s, viec };
}

// ---------- Thăm dò thực tế (thay thế được trong test qua _noiBo.datThamDo) ----------

async function fetchHead(url, timeoutMs = PROBE_TIMEOUT_MS) {
    const t0 = Date.now();
    try {
        const res = await fetch(url, {
            method: 'HEAD',
            redirect: 'manual',
            signal: AbortSignal.timeout(timeoutMs)
        });
        return { ok: res.status > 0, status: res.status, ms: Date.now() - t0, loi: '' };
    } catch (e) {
        return { ok: false, status: 0, ms: Date.now() - t0, loi: e?.cause?.code || e?.code || e?.message || 'Lỗi mạng' };
    }
}

async function probeGeneralMacDinh() {
    const r1 = await fetchHead('https://www.gstatic.com/generate_204', 3500);
    if (r1.ok) return r1;
    const r2 = await fetchHead('https://1.1.1.1/cdn-cgi/trace', 3500);
    return r2.ok ? r2 : r1;
}

let thamDo = {
    zalo: () => fetchHead('https://chat.zalo.me/', PROBE_TIMEOUT_MS),
    internet: () => probeGeneralMacDinh(),
    keu: keuMayTinh,
    thongBao: (n) => bus.emit('notice', { ...n, at: Date.now() }),
    yuyuko: (noiDung) => guiYuyuko('nhac', { noi_dung: noiDung })
};

function keuMayTinh() {
    if (loadConfig().enableSoundAlert === false) return;
    try {
        exec('powershell -NoProfile -c "[console]::beep(740,350); Start-Sleep -Milliseconds 120; [console]::beep(520,550)"', { timeout: 5000 });
    } catch { /* máy không có loa / PowerShell */ }
}

/**
 * Đọc trạng thái online/offline ngay từ tab Zalo Web (an toàn tuyệt đối, giới hạn timeout 3s).
 * Chỉ tìm cảnh báo mất mạng ở đúng phần tử banner/status/alert của Zalo, bỏ qua nội dung khung chat.
 */
export async function quanSatMangTrang(page) {
    if (!page || page.isClosed?.()) return { trinhDuyetOnline: null, zaloBaoMatMang: false };
    try {
        return await Promise.race([
            page.evaluate(() => {
                const trinhDuyetOnline = typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
                    ? navigator.onLine : null;
                let zaloBaoMatMang = false;
                const reBanner = /(?:mất kết nối(?:\s+internet|\s+mạng)?|không có kết nối(?:\s+internet|\s+mạng)?|đang kết nối lại|no internet(?: connection)?|waiting for network|disconnected)/i;
                const sels = [
                    '#offline-banner',
                    '[id*="offline" i]',
                    '[class*="offline-banner" i]',
                    '[class*="network-status" i]',
                    '[class*="disconnect" i]',
                    '[data-translate-inner*="NO_INTERNET" i]',
                    '[data-translate-inner*="DISCONNECT" i]',
                    '[data-translate-inner*="RECONNECT" i]',
                    '[role="alert"]',
                    '[role="status"]'
                ];
                const seen = new Set();
                for (const sel of sels) {
                    let els = [];
                    try { els = document.querySelectorAll(sel); } catch { continue; }
                    for (const el of els) {
                        if (seen.has(el)) continue;
                        seen.add(el);
                        if (el.closest?.('.chat-message, #messageViewScroll, .message-view')) continue;
                        const st = window.getComputedStyle?.(el);
                        if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) continue;
                        const txt = String(el.textContent || '').trim();
                        if (txt && txt.length <= 220 && reBanner.test(txt)) {
                            zaloBaoMatMang = true;
                            break;
                        }
                    }
                    if (zaloBaoMatMang) break;
                }
                return { trinhDuyetOnline, zaloBaoMatMang };
            }),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Network DOM check timeout')), 3000))
        ]);
    } catch {
        return { trinhDuyetOnline: null, zaloBaoMatMang: false };
    }
}

// ---------- Vòng đời bộ giám sát ----------

let trang = null;
const daGanTrang = new WeakSet();
let trangThai = trangThaiNoiBoMoi();
let chuKyTimer = null;
let henNhanhTimer = null;
let dangKiem = null;
let lanKiemThuCongCuoi = 0;
let tuyChon = {
    chuKyMs: CHU_KY_BINH_THUONG_MS,
    chuKyMatMs: CHU_KY_MAT_MANG_MS,
    onTrangThaiDoi: null,
    onHoiPhucSauMatMang: null
};

const trangThaiKhac = (a, b) => a.trangThai !== b.trangThai
    || a.coInternet !== b.coInternet
    || a.ketNoiZalo !== b.ketNoiZalo
    || a.trinhDuyetOnline !== b.trinhDuyetOnline
    || !!a.zaloBaoMatMang !== !!b.zaloBaoMatMang
    || a.lyDo !== b.lyDo
    || a.matTuLuc !== b.matTuLuc
    || a.hoiPhucCuoi !== b.hoiPhucCuoi;

function phatTrangThai() {
    const snap = layTrangThaiMang();
    bus.emit('mang', snap);
    try { tuyChon.onTrangThaiDoi?.(snap); } catch { /* bỏ */ }
}

function henKiemTra(ms) {
    if (henNhanhTimer) clearTimeout(henNhanhTimer);
    henNhanhTimer = setTimeout(() => {
        henNhanhTimer = null;
        kiemTraMangNgay().catch(() => {});
    }, ms);
    henNhanhTimer.unref?.();
}

function lenLichTiepTheo() {
    if (!chuKyTimer) return;
    const ms = dangMatInternet() ? (tuyChon.chuKyMatMs || CHU_KY_MAT_MANG_MS) : (tuyChon.chuKyMs || CHU_KY_BINH_THUONG_MS);
    clearTimeout(chuKyTimer);
    chuKyTimer = setTimeout(async () => {
        await kiemTraMangNgay().catch(() => {});
        if (chuKyTimer) lenLichTiepTheo();
    }, ms);
    chuKyTimer.unref?.();
}

function xuLyViec(viec) {
    for (const v of viec) {
        if (v.loai === 'nghi_ngo') {
            henKiemTra(XAC_NHAN_NHANH_MS);
            continue;
        }
        if (v.loai === 'mat_mang' || v.loai === 'mat_zalo') {
            const chiZalo = v.loai === 'mat_zalo';
            const title = chiZalo ? '🟠 Không kết nối được tới máy chủ Zalo' : '🔴 Mất kết nối Internet';
            const body = chiZalo
                ? 'Máy vẫn có mạng nhưng không tới được Zalo — bot tạm không nhận được tin mới.'
                : 'Zalo Web đang tạm ngưng nhận tin nhắn. Bot sẽ tự phát hiện khi có mạng lại và đọc bù tin bị lỡ.';
            logger.error(`[Mất Internet] ${title}: ${v.chiTiet || v.lyDo}`);
            thamDo.keu();
            thamDo.thongBao({ kind: 'mat-mang', title, body, mang: layTrangThaiMang() });
            thamDo.yuyuko(chiZalo
                ? 'Hình như không kết nối được tới Zalo rồi, bạn kiểm tra giúp mình nha!'
                : 'Máy đang bị mất Internet rồi! Zalo bot tạm không nhận được tin mới đó.');
        } else if (v.loai === 'nhac_mat_mang') {
            const title = `🔴 Vẫn đang mất ${v.trangThai === 'zalo_down' ? 'kết nối tới Zalo' : 'Internet'} (${v.phut} phút)`;
            logger.warn(`[Mất Internet] ${title}`);
            thamDo.thongBao({ kind: 'mat-mang', title, body: 'Bot vẫn đang chờ kết nối phục hồi.', mang: layTrangThaiMang() });
        } else if (v.loai === 'co_mang_lai') {
            const sauMoTa = v.sauMs >= 60000 ? `sau ${v.phut} phút` : `sau ${Math.max(1, Math.round(v.sauMs / 1000))} giây`;
            const title = `✅ Kết nối Internet đã khôi phục (${sauMoTa})`;
            const seDocBu = v.sauMs >= DOC_BU_TOI_THIEU_MS;
            const body = seDocBu
                ? 'Bot sẽ kiểm tra lại Zalo Web và đọc bù tin nhắn bị lỡ trong lúc mất mạng.'
                : 'Zalo Web đang tiếp tục giám sát bình thường.';
            logger.info(`[Mất Internet] ${title}`);
            thamDo.thongBao({ kind: 'co-mang', title, body, mang: layTrangThaiMang() });
            if (seDocBu) {
                try { tuyChon.onHoiPhucSauMatMang?.(v); } catch (e) { logger.warn(`[Mất Internet] Lỗi hậu hồi phục: ${e.message}`); }
            }
        }
    }
}

export async function kiemTraMangNgay({ buoc = false } = {}) {
    if (dangKiem) return dangKiem;
    const now = Date.now();
    if (!buoc && now - lanKiemThuCongCuoi < 300) return layTrangThaiMang();
    lanKiemThuCongCuoi = now;

    dangKiem = (async () => {
        const p = trang && !trang.isClosed?.() ? trang : null;
        const [zaloProbe, pgObs] = await Promise.all([
            Promise.resolve().then(() => thamDo.zalo()).catch(e => ({ ok: false, ms: null, loi: e?.message || 'Lỗi kiểm tra' })),
            p ? quanSatMangTrang(p) : Promise.resolve({ trinhDuyetOnline: null, zaloBaoMatMang: false })
        ]);

        let internetProbe = { ok: null, loi: '' };
        if (!zaloProbe.ok) {
            internetProbe = await Promise.resolve().then(() => thamDo.internet()).catch(e => ({ ok: false, loi: e?.message || '' }));
        }

        const truoc = trangThai;
        const kq = xetKetNoi(truoc, {
            zaloOk: !!zaloProbe.ok,
            internetOk: zaloProbe.ok ? true : !!internetProbe.ok,
            trinhDuyetOnline: pgObs.trinhDuyetOnline,
            zaloBaoMatMang: pgObs.zaloBaoMatMang,
            doTreMs: zaloProbe.ok ? zaloProbe.ms : null,
            loi: zaloProbe.loi || internetProbe.loi || ''
        });
        trangThai = kq.trangThai;
        if (kq.viec.length || trangThaiKhac(truoc, trangThai)) {
            phatTrangThai();
        }
        xuLyViec(kq.viec);
        return layTrangThaiMang();
    })().finally(() => {
        dangKiem = null;
    });
    return dangKiem;
}

/** Ghi nhận tín hiệu trình duyệt vừa phát sinh lỗi mạng thật khi gọi request tới Zalo hoặc browser báo offline */
export function ghiNhanLoiRequestTrang({ url = '', failure = '' } = {}) {
    if (!failure || RE_LOI_BO_QUA.test(failure)) return false;
    if (url && !RE_URL_ZALO.test(url)) return false;
    if (!RE_LOI_MANG.test(failure)) return false;
    if (!dangMatInternet()) henKiemTra(600);
    return true;
}

/**
 * Gắn bộ nghe sự kiện mạng lên trang Zalo Web đang mở. An toàn khi gọi lại sau reconnect/reload.
 * @param {import('playwright').Page} page
 */
export async function ganTrangMang(page) {
    trang = page || null;
    if (!page || page.isClosed?.() || daGanTrang.has(page)) return;
    daGanTrang.add(page);

    page.on('requestfailed', (req) => {
        try {
            const url = req.url?.() || '';
            const failure = req.failure?.()?.errorText || '';
            ghiNhanLoiRequestTrang({ url, failure });
        } catch { /* bỏ */ }
    });

    page.on('response', (res) => {
        try {
            if (!dangMatInternet()) return;
            const url = res.url?.() || '';
            if (RE_URL_ZALO.test(url) && res.status?.() > 0) {
                henKiemTra(400);
            }
        } catch { /* bỏ */ }
    });

    try {
        await page.exposeFunction('__zbSuKienMang', (online) => {
            if (online === false) {
                const truoc = trangThai;
                const kq = xetKetNoi(truoc, { zaloOk: false, internetOk: false, trinhDuyetOnline: false, loi: 'Trình duyệt báo mất kết nối' });
                trangThai = kq.trangThai;
                if (kq.viec.length || trangThaiKhac(truoc, trangThai)) phatTrangThai();
                xuLyViec(kq.viec);
                henKiemTra(1500);
            } else {
                henKiemTra(500);
            }
        });
    } catch { /* đã đăng ký trên page */ }

    const ganBrowserHook = () => page.evaluate(() => {
        if (window.__zbMangDaGan) return;
        window.__zbMangDaGan = true;
        window.addEventListener('offline', () => window.__zbSuKienMang?.(false));
        window.addEventListener('online', () => window.__zbSuKienMang?.(true));
    }).catch(() => {});

    page.on('load', () => { if (trang === page) ganBrowserHook(); });
    await ganBrowserHook();
    kiemTraMangNgay({ buoc: true }).catch(() => {});
}

export function goTrangMang() {
    trang = null;
}

/** Gọi từ `index.js` khi không mở được Zalo Web do lỗi mạng (reconnecting vì mất mạng) */
export function baoDangMatKetNoi(chiTiet = 'Không kết nối được tới Zalo Web') {
    const truoc = trangThai;
    const kq = xetKetNoi({ ...truoc, lanLoi: Math.max(1, truoc.lanLoi) }, {
        zaloOk: false,
        internetOk: false,
        trinhDuyetOnline: trang ? truoc.trinhDuyetOnline : false,
        loi: chiTiet
    });
    trangThai = kq.trangThai;
    if (kq.viec.length || trangThaiKhac(truoc, trangThai)) phatTrangThai();
    xuLyViec(kq.viec);
}

/** Gọi từ `index.js` ngay khi kết nối lại Zalo Web thành công */
export function baoDaKetNoiZalo() {
    const truoc = trangThai;
    const kq = xetKetNoi(truoc, { zaloOk: true, internetOk: true, trinhDuyetOnline: true });
    trangThai = kq.trangThai;
    if (kq.viec.length || trangThaiKhac(truoc, trangThai)) phatTrangThai();
    xuLyViec(kq.viec);
}

export function layTrangThaiMang() {
    return rutGonTrangThai(trangThai);
}

export function dangMatInternet() {
    return trangThai.trangThai === 'offline' || trangThai.trangThai === 'zalo_down';
}

export function khoiDongGiamSatMang(opts = {}) {
    dungGiamSatMang();
    tuyChon = {
        chuKyMs: opts.chuKyMs || CHU_KY_BINH_THUONG_MS,
        chuKyMatMs: opts.chuKyMatMs || CHU_KY_MAT_MANG_MS,
        onTrangThaiDoi: opts.onTrangThaiDoi || null,
        onHoiPhucSauMatMang: opts.onHoiPhucSauMatMang || null
    };
    chuKyTimer = setTimeout(async () => {
        await kiemTraMangNgay({ buoc: true }).catch(() => {});
        if (chuKyTimer) lenLichTiepTheo();
    }, 300);
    chuKyTimer.unref?.();
}

export function dungGiamSatMang() {
    if (chuKyTimer) clearTimeout(chuKyTimer);
    if (henNhanhTimer) clearTimeout(henNhanhTimer);
    chuKyTimer = null;
    henNhanhTimer = null;
}

export const _noiBo = {
    datThamDo(fn) { thamDo = { ...thamDo, ...fn }; },
    datTrangThai(s) { trangThai = { ...trangThaiNoiBoMoi(), ...(s || {}) }; },
    trangThaiNoiBo: () => ({ ...trangThai }),
    datLai() {
        dungGiamSatMang();
        trang = null;
        dangKiem = null;
        lanKiemThuCongCuoi = 0;
        trangThai = trangThaiNoiBoMoi();
    },
    RE_LOI_BO_QUA,
    RE_LOI_MANG
};
