import fs from 'fs';
import path from 'path';
import { logger } from './logger.js';
import { loadConfig } from './config.js';
import { DATA_DIR } from './store.js';
import { bus } from './bus.js';

/**
 * Ẩn "Đã xem" trong cửa sổ Zalo của bot (Cài đặt → Ẩn "Đã xem" & tự mở chat, config.anDaXem).
 *
 * Khi một đoạn chat có tin chưa đọc được mở, Zalo Web báo "đã xem" cho người gửi bằng một yêu cầu riêng:
 *   POST https://<máy chủ>.chat.zalo.me/api/message/seenv2   (chat 1-1)
 *   POST https://<máy chủ>.chat.zalo.me/api/group/seenv2     (nhóm)
 * (cùng hai đường đó trên zaloapp.com). Tiện ích ZaDark ẩn "Đã xem" trên Zalo Web bằng cách chặn đúng bốn đường
 * này (src/web/rules/rules_block_seen.json trong mã nguồn ZaDark). Bot làm y như vậy ở tầng trình duyệt — CDP
 * Fetch chỉ dừng các yêu cầu khớp mẫu (page.route của Playwright thì dừng MỌI yêu cầu và tắt bộ nhớ đệm).
 * Người gửi chỉ thấy "Đã nhận". "Đã nhận", "đang soạn tin" và mọi thứ khác giữ nguyên.
 * Chỉ áp dụng cho cửa sổ trình duyệt của bot; Zalo trên điện thoại / Zalo PC không đổi.
 *
 * Bot chỉ TỰ MỞ đoạn chat khác (autoplan.js) khi đã thấy chặn được ít nhất một lần trên máy này, và tự dừng nếu
 * mở chat mà không thấy yêu cầu "đã xem" nào để chặn (có thể Zalo đã đổi cách gửi).
 */

const MAY_ZALO = /(^|\.)(chat\.zalo\.me|zaloapp\.com)$/i;
const DUONG_DA_XEM = /^\/api\/(?:message|group)\/seen/i;
// "Đang soạn tin": Zalo Web gửi khi gõ trong ô soạn tin (ZaDark: src/web/rules/rules_block_typing.json)
const DUONG_SOAN_TIN = /^\/api\/(?:message|group)\/typing/i;
// Mẫu cho trình duyệt (dấu * = chuỗi bất kỳ); khớp mẫu rồi vẫn kiểm lại bằng laYeuCauDaXem / laYeuCauSoanTin
const MAU = [
    '*chat.zalo.me/api/message/seen*', '*chat.zalo.me/api/group/seen*', '*zaloapp.com/api/message/seen*', '*zaloapp.com/api/group/seen*',
    '*chat.zalo.me/api/message/typing*', '*chat.zalo.me/api/group/typing*', '*zaloapp.com/api/message/typing*', '*zaloapp.com/api/group/typing*'
];
const FILE = path.join(DATA_DIR, 'an_da_xem.json');
const KHONG_THAY_TOI_DA = 2;   // tự mở chat bao nhiêu lần liền mà không thấy "đã xem" để chặn thì tạm dừng tự mở

/** URL này có phải yêu cầu báo "đã xem" của Zalo Web không */
export function laYeuCauDaXem(url) {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    return u.protocol === 'https:' && MAY_ZALO.test(u.hostname) && DUONG_DA_XEM.test(u.pathname);
}

/** URL này có phải yêu cầu báo "đang soạn tin" của Zalo Web không */
export function laYeuCauSoanTin(url) {
    let u;
    try { u = new URL(String(url)); } catch { return false; }
    return u.protocol === 'https:' && MAY_ZALO.test(u.hostname) && DUONG_SOAN_TIN.test(u.pathname);
}

export const anDaXemBat = (cfg = loadConfig()) => cfg.anDaXem?.enabled !== false;
export const anSoanTinBat = (cfg = loadConfig()) => cfg.anDaXem?.anSoanTin !== false;

function docLuu() {
    try {
        const d = JSON.parse(fs.readFileSync(FILE, 'utf-8'));
        return {
            daXacNhan: d.daXacNhan === true,
            tong: Number(d.tong) || 0,
            lanDau: Number(d.lanDau) || 0,
            lanCuoi: Number(d.lanCuoi) || 0,
            tamDung: d.tamDung && typeof d.tamDung === 'object' ? { luc: Number(d.tamDung.luc) || 0, lyDo: String(d.tamDung.lyDo || '') } : null
        };
    } catch {
        return { daXacNhan: false, tong: 0, lanDau: 0, lanCuoi: 0, tamDung: null };
    }
}

function ghiLuu() {
    try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(`${FILE}.tmp`, JSON.stringify(luu, null, 2), 'utf-8');
        fs.renameSync(`${FILE}.tmp`, FILE);
    } catch (e) {
        logger.warn(`[Ẩn đã xem] Không ghi được ${FILE}: ${e.message}`);
    }
}

const luu = docLuu();
const phien = { gan: 0, loi: '', chan: 0, lanCuoi: 0, khongThay: 0, soanTin: 0 };   // lần chạy này
const choChan = new Set();

function phat() {
    bus.emit('an-da-xem', trangThaiAnDaXem());
}

/**
 * Gắn bộ chặn vào một tab của trình duyệt bot — gọi TRƯỚC khi mở chat.zalo.me (Zalo có thể tự mở lại đoạn chat cũ).
 * Gắn một lần cho mỗi tab; Zalo tải lại trang vẫn giữ. Lỗi thì chỉ ghi log (bot vẫn chạy, nhưng không tự mở chat).
 * @returns {Promise<boolean>}
 */
export async function ganAnDaXem(page) {
    try {
        const cdp = await page.context().newCDPSession(page);
        cdp.on('Fetch.requestPaused', (e) => { xuLyYeuCau(cdp, e); });
        await cdp.send('Fetch.enable', { patterns: MAU.map(urlPattern => ({ urlPattern, requestStage: 'Request' })) });
        phien.gan++;
        phien.loi = '';
        if (phien.gan === 1) {
            logger.info(`[Ẩn đã xem] Đã gắn bộ chặn vào cửa sổ Zalo của bot (${anDaXemBat() ? 'đang bật' : 'đang tắt trong Cài đặt'})${luu.daXacNhan ? ` — đã chặn ${luu.tong} lần trên máy này` : ' — chưa chặn lần nào trên máy này'}`);
        }
        return true;
    } catch (e) {
        phien.loi = String(e?.message || e).split('\n')[0].slice(0, 200);
        logger.warn(`[Ẩn đã xem] Không gắn được bộ chặn "đã xem": ${phien.loi} — bot sẽ không tự mở đoạn chat nào`);
        return false;
    }
}

async function xuLyYeuCau(cdp, e) {
    const url = e?.request?.url || '';
    const cfg = loadConfig();
    const daXem = laYeuCauDaXem(url) && anDaXemBat(cfg);
    const soanTin = !daXem && laYeuCauSoanTin(url) && anSoanTinBat(cfg);
    try {
        if (daXem || soanTin) await cdp.send('Fetch.failRequest', { requestId: e.requestId, errorReason: 'BlockedByClient' });
        else await cdp.send('Fetch.continueRequest', { requestId: e.requestId });
    } catch {
        return;   // tab đã đóng / tải lại giữa chừng
    }
    if (daXem) ghiNhanChan(url);
    if (soanTin) phien.soanTin++;   // không tính vào việc xác nhận chặn "đã xem"
}

function ghiNhanChan(url) {
    const now = Date.now();
    phien.chan++;
    phien.lanCuoi = now;
    phien.khongThay = 0;
    const lanDau = !luu.daXacNhan;
    const heTamDung = !!luu.tamDung;
    luu.tong++;
    luu.lanCuoi = now;
    if (lanDau) { luu.daXacNhan = true; luu.lanDau = now; }
    luu.tamDung = null;
    ghiLuu();
    for (const xong of [...choChan]) xong(true);
    if (phien.chan === 1 || heTamDung) {
        let duong = '';
        try { duong = new URL(url).pathname; } catch { /* bỏ qua */ }
        logger.info(`[Ẩn đã xem] Đã chặn báo "đã xem" (${duong})${lanDau ? ' — lần đầu trên máy này, bot được phép tự mở chat' : ''}${heTamDung ? ' — bỏ tạm dừng tự mở chat' : ''}`);
    }
    phat();
}

/** Có chặn được yêu cầu "đã xem" nào từ lúc `moc` không — chờ thêm tối đa `ms` */
export function choChanTu(moc, ms = 4000) {
    if (phien.lanCuoi >= moc) return Promise.resolve(true);
    return new Promise((ok) => {
        const xong = (v) => { clearTimeout(hen); choChan.delete(xong); ok(v); };
        const hen = setTimeout(() => xong(false), ms);
        choChan.add(xong);
    });
}

/**
 * Bot tự mở đoạn chat `ten` mà không thấy yêu cầu "đã xem" nào để chặn (lúc cửa sổ bot đang hiện). Một lần có thể do
 * tin đã được đọc trên điện thoại; nhiều lần liền thì có thể Zalo đổi cách gửi → tạm dừng tự mở chat cho tới khi lại
 * thấy chặn được (Chủ nhân mở tay một đoạn chat có tin chưa đọc trong cửa sổ bot).
 */
export function ghiNhanKhongThayChan(ten) {
    phien.khongThay++;
    if (phien.khongThay < KHONG_THAY_TOI_DA || luu.tamDung) return;
    luu.tamDung = {
        luc: Date.now(),
        lyDo: `${phien.khongThay} lần tự mở chat liền nhau (gần nhất: "${String(ten).slice(0, 80)}") mà không thấy yêu cầu "đã xem" nào để chặn — có thể Zalo đã đổi cách gửi`
    };
    ghiLuu();
    logger.warn(`[Ẩn đã xem] Tạm dừng tự mở chat: ${luu.tamDung.lyDo}`);
    bus.emit('notice', {
        kind: 'an-da-xem',
        title: '⏸️ Bot tạm dừng tự mở chat',
        body: 'Mở chat mà không thấy yêu cầu "đã xem" nào để chặn — có thể Zalo đã đổi cách gửi. Bot chỉ tự mở lại sau khi chặn được lần nữa (mở tay một đoạn chat có tin chưa đọc trong cửa sổ Zalo của bot để kiểm tra).',
        at: Date.now()
    });
    phat();
}

/** Bot có được tự mở đoạn chat khác không (ngoài công tắc tuMoChat) */
export function coTheTuMo(cfg = loadConfig()) {
    if (!anDaXemBat(cfg)) return { ok: false, lyDo: 'Ẩn "Đã xem" đang tắt' };
    if (!phien.gan) return { ok: false, lyDo: phien.loi ? `Chưa gắn được bộ chặn "đã xem" (${phien.loi})` : 'Bot chưa mở Zalo' };
    if (!luu.daXacNhan) return { ok: false, lyDo: 'Chưa xác nhận chặn được "đã xem" trên máy này — mở tay một đoạn chat có tin chưa đọc trong cửa sổ Zalo của bot để bot kiểm tra' };
    if (luu.tamDung) return { ok: false, lyDo: `Tạm dừng: ${luu.tamDung.lyDo}` };
    return { ok: true, lyDo: '' };
}

export function trangThaiAnDaXem(cfg = loadConfig()) {
    return {
        bat: anDaXemBat(cfg),
        anSoanTin: anSoanTinBat(cfg),
        soanTinDaChan: phien.soanTin,
        tuMoChat: !!cfg.anDaXem?.tuMoChat,
        daGan: phien.gan > 0,
        loi: phien.loi,
        daXacNhan: luu.daXacNhan,
        tong: luu.tong,
        phienNay: phien.chan,
        lanCuoi: luu.lanCuoi,
        tamDung: luu.tamDung,
        khongThayLienTiep: phien.khongThay,
        tuMo: coTheTuMo(cfg)
    };
}

// Cho test
export const _noiBo = {
    datLai() {
        Object.assign(luu, { daXacNhan: false, tong: 0, lanDau: 0, lanCuoi: 0, tamDung: null });
        Object.assign(phien, { gan: 0, loi: '', chan: 0, lanCuoi: 0, khongThay: 0, soanTin: 0 });
        try { fs.rmSync(FILE, { force: true }); } catch { /* bỏ qua */ }
    },
    FILE
};
