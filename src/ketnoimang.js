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
    doTreTbMs: null,
    mangTrinhDuyet: null,
    lyDo: 'Đang kiểm tra kết nối Internet',
    chiTiet: '',
    lanLoi: 0,
    daBao: false,
    lanNhac: 0,
    nhacCuoi: 0
});

/**
 * Quy đổi độ trễ thực tế + thông tin kết nối trình duyệt thành mức tốc độ mạng & hệ số co giãn thời gian chờ.
 * Hệ số < 1 khi mạng nhanh (rút ngắn thời gian chờ cứng), > 1 khi mạng chậm/chập chờn (tăng đệm an toàn).
 */
export function tinhNhipMang(nguon = null) {
    const s = nguon || { trangThai: 'checking', doTreMs: null, doTreTbMs: null, mangTrinhDuyet: null };
    if (s.trangThai === 'offline' || s.trangThai === 'zalo_down') {
        return { muc: 'mat_mang', nhan: 'Mất kết nối', heSo: 2, rttMs: null };
    }
    const ms = typeof s.doTreMs === 'number' && Number.isFinite(s.doTreMs) ? Math.max(0, Math.round(s.doTreMs)) : null;
    const tb = typeof s.doTreTbMs === 'number' && Number.isFinite(s.doTreTbMs) ? Math.max(0, Math.round(s.doTreTbMs)) : null;
    let rttProbe = null;
    if (tb != null && ms != null) {
        rttProbe = (ms > tb * 1.8 && ms > 250) ? Math.round(tb * 0.4 + ms * 0.6) : Math.round(tb * 0.65 + ms * 0.35);
    } else {
        rttProbe = tb ?? ms;
    }

    const conn = s.mangTrinhDuyet;
    const floorTheoLoai = conn?.effectiveType === 'slow-2g' ? 950
        : (conn?.effectiveType === '2g' ? 680 : (conn?.effectiveType === '3g' ? 320 : null));
    const browserRtt = conn && typeof conn.rtt === 'number' && conn.rtt >= 250 ? conn.rtt : null;
    const floorTrinhDuyet = floorTheoLoai != null && browserRtt != null
        ? Math.max(floorTheoLoai, browserRtt)
        : (floorTheoLoai ?? browserRtt);
    const rttMs = rttProbe != null
        ? (floorTrinhDuyet != null ? Math.max(rttProbe, floorTrinhDuyet) : rttProbe)
        : floorTrinhDuyet;

    if (rttMs == null) return { muc: 'chua_ro', nhan: 'Chưa đo', heSo: 1, rttMs: null };

    let muc = 'binh_thuong';
    let nhan = 'Ổn định';
    let heSo = 1;
    if (rttMs <= 60) {
        muc = 'rat_nhanh';
        nhan = 'Rất nhanh';
        heSo = 0.45;
    } else if (rttMs <= 120) {
        muc = 'nhanh';
        nhan = 'Nhanh';
        heSo = 0.45 + ((rttMs - 60) / 60) * 0.25;
    } else if (rttMs <= 280) {
        muc = 'binh_thuong';
        nhan = 'Ổn định';
        heSo = 0.70 + ((rttMs - 120) / 160) * 0.30;
    } else if (rttMs <= 650) {
        muc = 'cham';
        nhan = 'Hơi chậm';
        heSo = 1.00 + ((rttMs - 280) / 370) * 0.55;
    } else {
        muc = 'rat_cham';
        nhan = 'Chậm';
        heSo = Math.min(2.2, 1.55 + ((rttMs - 650) / 900) * 0.65);
    }
    return { muc, nhan, heSo: Math.round(heSo * 100) / 100, rttMs };
}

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
    doTreTbMs: s.doTreTbMs ?? null,
    nhipCho: tinhNhipMang(s),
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

    if (mau.mangTrinhDuyet !== undefined) s.mangTrinhDuyet = mau.mangTrinhDuyet || null;

    // 1. Có Internet & Zalo OK (và trình duyệt không báo mất mạng hoàn toàn)
    if (zaloOk === true && brOnline !== false) {
        const truocMat = s.trangThai === 'offline' || s.trangThai === 'zalo_down' || s.daBao;
        const tuLuc = s.matTuLuc;
        const tuTrangThai = s.trangThai;
        s.trangThai = 'online';
        s.coInternet = true;
        s.ketNoiZalo = true;
        if (typeof mau.doTreMs === 'number' && Number.isFinite(mau.doTreMs)) {
            const rawMs = Math.max(0, Math.round(mau.doTreMs));
            s.doTreMs = rawMs;
            if (s.doTreTbMs == null) {
                s.doTreTbMs = rawMs;
            } else {
                const alpha = (rawMs > s.doTreTbMs * 1.8 && rawMs > 250) ? 0.65 : 0.4;
                s.doTreTbMs = Math.round(s.doTreTbMs * (1 - alpha) + rawMs * alpha);
            }
        }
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
    s.doTreTbMs = null;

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

async function docKetNoiTrinhDuyet(page) {
    if (!page || page.isClosed?.()) return null;
    try {
        return await Promise.race([
            page.evaluate(() => {
                const c = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
                if (!c) return null;
                return {
                    effectiveType: typeof c.effectiveType === 'string' ? c.effectiveType : '',
                    rtt: typeof c.rtt === 'number' && Number.isFinite(c.rtt) ? Math.round(c.rtt) : null,
                    downlink: typeof c.downlink === 'number' && Number.isFinite(c.downlink) ? Math.round(c.downlink * 10) / 10 : null
                };
            }),
            new Promise(ok => setTimeout(() => ok(null), 1500))
        ]);
    } catch {
        return null;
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
    coChuKyRieng: false,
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
    || a.hoiPhucCuoi !== b.hoiPhucCuoi
    || tinhNhipMang(a).muc !== tinhNhipMang(b).muc
    || Math.abs((a.doTreMs ?? -1) - (b.doTreMs ?? -1)) >= 40;

function dongBoHeSoTrang() {
    if (!trang || trang.isClosed?.()) return;
    let batDong = true;
    let giuThuHoiWeb = true;
    try {
        const ax = loadConfig().anDaXem || {};
        batDong = ax.thoiGianChoDong !== false;
        giuThuHoiWeb = ax.giuTinThuHoiTrenWeb !== false;
    } catch { /* mặc định bật */ }
    const hs = batDong ? tinhNhipMang(trangThai).heSo : 1;
    trang.evaluate(({ h, giu }) => {
        window.__zbHeSoChoMang = h;
        window.__zbGiuTinThuHoiWeb = giu;
    }, { h: hs, giu: giuThuHoiWeb }).catch(() => {});
}

function phatTrangThai() {
    const snap = layTrangThaiMang();
    dongBoHeSoTrang();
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
    const nhip = tinhNhipMang(trangThai);
    let ms = dangMatInternet() ? (tuyChon.chuKyMatMs || CHU_KY_MAT_MANG_MS) : (tuyChon.chuKyMs || CHU_KY_BINH_THUONG_MS);
    if (!tuyChon.coChuKyRieng && !dangMatInternet() && (nhip.muc === 'cham' || nhip.muc === 'rat_cham')) {
        ms = Math.min(ms, 12000);
    }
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
        const [zaloProbe, pgObs, connObs] = await Promise.all([
            Promise.resolve().then(() => thamDo.zalo()).catch(e => ({ ok: false, ms: null, loi: e?.message || 'Lỗi kiểm tra' })),
            p ? quanSatMangTrang(p) : Promise.resolve({ trinhDuyetOnline: null, zaloBaoMatMang: false }),
            p ? docKetNoiTrinhDuyet(p) : Promise.resolve(null)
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
            mangTrinhDuyet: connObs,
            loi: zaloProbe.loi || internetProbe.loi || ''
        });
        trangThai = kq.trangThai;
        dongBoHeSoTrang();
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

    page.on('load', () => {
        if (trang === page) {
            ganBrowserHook();
            dongBoHeSoTrang();
        }
    });
    await ganBrowserHook();
    dongBoHeSoTrang();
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

/**
 * Quy đổi khoảng chờ cơ sở (ms) theo tốc độ mạng hiện tại (bật qua config.anDaXem.thoiGianChoDong).
 * @param {number} coSoMs
 * @param {{ minMs?: number, maxMs?: number, heSo?: number, bat?: boolean }} [opts]
 */
export function thoiGianChoDong(coSoMs, { minMs, maxMs, heSo, bat } = {}) {
    const coSo = Math.max(0, Number(coSoMs) || 0);
    if (!coSo) return 0;
    let dangBat = true;
    if (typeof bat === 'boolean') {
        dangBat = bat;
    } else {
        try { dangBat = loadConfig().anDaXem?.thoiGianChoDong !== false; } catch { dangBat = true; }
    }
    if (!dangBat) return coSo;
    const hs = typeof heSo === 'number' && Number.isFinite(heSo) ? heSo : tinhNhipMang(trangThai).heSo;
    const thap = minMs != null ? Math.max(0, minMs) : Math.round(coSo * 0.45);
    const cao = maxMs != null ? Math.max(thap, maxMs) : Math.round(coSo * 2.2);
    return Math.min(cao, Math.max(thap, Math.round(coSo * hs)));
}

/**
 * Chờ điều kiện DOM / tác vụ đạt sớm (thoát ngay khi `kiemTraFn()` trả về giá trị truthy), với hạn tối đa tự co giãn theo mạng.
 * @template T
 * @param {() => Promise<T>|T} kiemTraFn
 * @param {{ coSoMs?: number, minMs?: number, maxMs?: number, toiThieuMs?: number, buocMs?: number, heSo?: number }} [opts]
 * @returns {Promise<T|false>}
 */
export async function choDieuKien(kiemTraFn, { coSoMs = 1500, minMs, maxMs, toiThieuMs = 0, buocMs = 120, heSo } = {}) {
    const toiDa = thoiGianChoDong(coSoMs, { minMs, maxMs, heSo });
    const ngu = (ms) => new Promise(r => setTimeout(r, ms));
    const t0 = Date.now();
    if (toiThieuMs > 0) {
        const choDau = Math.min(toiDa, thoiGianChoDong(toiThieuMs, {
            minMs: Math.min(toiDa, Math.round(toiThieuMs * 0.45)),
            maxMs: Math.min(toiDa, Math.round(toiThieuMs * 1.8)),
            heSo
        }));
        if (choDau > 0) await ngu(choDau);
    }
    while (true) {
        let kq = false;
        try { kq = await kiemTraFn(); } catch { kq = false; }
        if (kq) return kq;
        const conLai = toiDa - (Date.now() - t0);
        if (conLai <= 0) return false;
        await ngu(Math.min(buocMs, conLai));
    }
}

export function khoiDongGiamSatMang(opts = {}) {
    dungGiamSatMang();
    tuyChon = {
        chuKyMs: opts.chuKyMs || CHU_KY_BINH_THUONG_MS,
        chuKyMatMs: opts.chuKyMatMs || CHU_KY_MAT_MANG_MS,
        coChuKyRieng: !!opts.chuKyMs,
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
