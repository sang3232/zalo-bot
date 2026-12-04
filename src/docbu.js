import { logger } from './logger.js';
import { bus } from './bus.js';
import { loadConfig } from './config.js';
import * as kho from './kho.js';
import { coTheTuMo, choChanTu, ghiNhanKhongThayChan } from './andaxem.js';
import { chuanTenChat, biCamDoc } from './camdoc.js';
import { removeVietnameseTones } from './filter.js';
import {
    trangZalo, xepHang, moChatTheoTen, moChatCuaToi, tieuDeDangMo, lanChamCuoi, docAnhChatDangMo, taiFileChatDangMo, choKhungChatSanSang
} from './autoplan.js';
import { thoiGianChoDong, choDieuKien } from './ketnoimang.js';

/**
 * Đọc bù khoảng bot vắng (Cài đặt → Ẩn "Đã xem" & tự mở chat → "Đọc bù", config.anDaXem.docBu).
 * Bot tắt một lúc rồi chạy lại → tin trong khoảng đó chưa có trong kho. Nhờ đã chặn "đã xem" (andaxem.js), bot:
 *   1. cuộn thanh bên, lấy các đoạn chat có tin cuối SAU lúc bắt đầu vắng (nhãn giờ "5 phút", "Hôm qua", "T2", "15/10"...);
 *   2. mở từng đoạn (trừ cấm đọc / "không tự mở"), cuộn lên tới lúc bắt đầu vắng, chép tin trong khoảng vào kho
 *      (nguồn "doc_bu" — không báo động, không gửi AI xét khẩn); lấy vài ảnh / file trong khoảng như tin vừa tới;
 *   3. quay về My Documents, ghi lại lần đọc bù (kho.doc_bu) → trợ lý / bản tin biết khoảng đó đã có tin.
 * Chỉ chạy khi đã chặn được "đã xem" trên máy này; Chủ nhân đang bấm trong cửa sổ bot thì chờ.
 */

// Chặn vòng lặp chạy mãi khi trang Zalo lạ (không phải giới hạn đọc bù — giới hạn ở Cài đặt, mặc định không giới hạn)
const CUON_THANH_BEN_AN_TOAN = 400;
const CUON_CHAT_AN_TOAN = 2000;
const GOI_Y_NGAY_MS = 30 * 86400000;      // tìm khoảng vắng chưa đọc bù trong 30 ngày (khi không đặt số ngày)
const VANG_TOI_THIEU_MS = 30 * 60000;
/** Giới hạn mỗi lần đọc bù theo Cài đặt (anDaXem.docBuGioiHan); 0 / thiếu = không giới hạn (Infinity) */
export function gioiHanDocBu(cfg = loadConfig()) {
    const g = cfg.anDaXem?.docBuGioiHan || {};
    const so = (v) => (Number(v) > 0 ? Number(v) : Infinity);
    return { soNgay: so(g.soNgay), soChat: so(g.soChat), soTinMoiChat: so(g.soTinMoiChat), anhMoiChat: so(g.anhMoiChat), fileMoiChat: so(g.fileMoiChat) };
}
const NGUOI_DUNG_MS = 90 * 1000;
const CHO_NGUOI_DUNG_TOI_DA_MS = 10 * 60000;
const nghi = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const moTaLuc = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };

let dangChay = null;
let ketQuaCuoi = null;   // { tu, den, luc, soChat, soTin, chat: [...], dungVi }

/**
 * Nhãn giờ ở thanh bên → mốc MUỘN NHẤT tin cuối có thể đã gửi (ms). Không hiểu nhãn → Infinity (cứ mở để chắc).
 * "Vài giây", "5 phút", "2 giờ", "3 ngày", "Hôm qua", "T2".."T7" / "CN", "14:05", "15/10", "15/10/25"
 */
export function lucTuNhanGio(nhan, now = Date.now()) {
    const t = removeVietnameseTones(String(nhan || '')).replace(/\s+/g, ' ').trim();
    if (!t) return Infinity;
    const homNay = new Date(now);
    const cuoiNgay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999).getTime();
    if (/^(?:vai giay|vua xong|bay gio|just now|now)$/.test(t)) return now;
    let m = t.match(/^(\d+)\s*(phut|min|gio|hour|h|ngay|day|tuan|week)/);
    if (m) {
        const n = Number(m[1]);
        const don = { phut: 60000, min: 60000, gio: 3600000, hour: 3600000, h: 3600000, ngay: 86400000, day: 86400000, tuan: 7 * 86400000, week: 7 * 86400000 }[m[2]];
        return now - n * don;
    }
    if (/^(?:hom qua|yesterday)$/.test(t)) return cuoiNgay(new Date(now - 86400000));
    m = t.match(/^(?:t([2-7])|(cn))$/);
    if (m) {
        const thu = m[2] ? 0 : Number(m[1]) - 1;   // getDay(): CN = 0, T2 = 1
        const lui = ((homNay.getDay() - thu) + 7) % 7 || 7;
        return cuoiNgay(new Date(now - lui * 86400000));
    }
    m = t.match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
        const d = new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), Number(m[1]), Number(m[2]));
        return d.getTime() > now ? d.getTime() - 86400000 : d.getTime();
    }
    m = t.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
    if (m) {
        let nam = m[3] ? Number(m[3]) : homNay.getFullYear();
        if (nam < 100) nam += 2000;
        let d = new Date(nam, Number(m[2]) - 1, Number(m[1]));
        if (!m[3] && d.getTime() > now) d = new Date(nam - 1, Number(m[2]) - 1, Number(m[1]));
        return cuoiNgay(d);
    }
    return Infinity;
}

// Thanh bên: tên, nhãn giờ, ghim, chưa đọc (đoán), My Documents
export async function docThanhBen(trang) {
    return trang.evaluate(() => [...document.querySelectorAll('.msg-item')].map(m => ({
        ten: (m.querySelector('.conv-item-title__name')?.textContent || '').trim(),
        gio: (m.querySelector('.preview-time')?.textContent || '').replace(/\s+/g, ' ').trim(),
        ghim: m.classList.contains('pinned'),
        // (đoán) dòng có tin chưa đọc có huy hiệu số / chấm "unread"
        chuaDoc: !!m.querySelector('[class*="unread" i]'),
        rieng: m.matches('[data-id="div_TabMsg_ThrdChFileXFER"]')
    })).filter(x => x.ten));
}

async function cuonThanhBen(trang, len) {
    return trang.evaluate((len) => {
        const l = document.querySelector('#conversationList');
        if (!l) return false;
        const truoc = l.scrollTop;
        l.scrollTop = len === 'dau' ? 0 : l.scrollTop + l.clientHeight * 0.8;
        return l.scrollTop !== truoc;
    }, len).catch(() => false);
}

/** Các đoạn chat ở thanh bên có tin cuối sau `tu` (thanh bên xếp theo tin mới nhất; dòng ghim nằm trên cùng) */
async function chatCoTinSau(trang, tu, soChat = Infinity, now = Date.now()) {
    const thay = new Map();
    await cuonThanhBen(trang, 'dau');
    await nghi(thoiGianChoDong(300, { minMs: 140, maxMs: 700 }));
    for (let lan = 0; lan < CUON_THANH_BEN_AN_TOAN && thay.size < soChat * 2; lan++) {
        const ds = await docThanhBen(trang);
        for (const r of ds) if (!thay.has(r.ten)) thay.set(r.ten, { ...r, lucCuoi: lucTuNhanGio(r.gio, now) });
        const cuoi = ds.filter(r => !r.ghim).at(-1);
        if (cuoi && lucTuNhanGio(cuoi.gio, now) < tu) break;
        const truocCuon = ds.map(r => r.ten).join('|');
        if (!await cuonThanhBen(trang, 'xuong')) break;
        await choDieuKien(async () => {
            const sau = (await docThanhBen(trang).catch(() => [])).map(r => r.ten).join('|');
            return sau && sau !== truocCuon;
        }, { coSoMs: 500, minMs: 200, maxMs: 1200, toiThieuMs: 120, buocMs: 100 });
    }
    await cuonThanhBen(trang, 'dau');
    return [...thay.values()].filter(c => c.lucCuoi >= tu);
}

// Cuộn khung chat đang mở lên tới khi tin cũ nhất đang hiện gửi trước `tu` (Zalo tải thêm tin cũ khi cuộn lên đầu)
export async function cuonChatToi(trang, tu, soTinToiDa = Infinity) {
    let cuTruoc = Infinity;
    let dungYen = 0;
    for (let lan = 0; lan < CUON_CHAT_AN_TOAN; lan++) {
        const { cuNhat, soTin } = await trang.evaluate(() => {
            const ts = [...document.querySelectorAll('.chat-message[id^="bb_msg_id_"]')]
                .map(el => Number((el.id.match(/^bb_msg_id_(\d{13})/) || [])[1])).filter(Boolean);
            return { cuNhat: ts.length ? Math.min(...ts) : 0, soTin: ts.length };
        });
        if (!soTin || cuNhat <= tu || soTin >= soTinToiDa) return;
        if (cuNhat >= cuTruoc) { if (++dungYen >= 2) return; } else dungYen = 0;
        cuTruoc = cuNhat;
        await trang.evaluate(() => {
            const tin = document.querySelector('.chat-item');
            let el = tin?.parentElement;
            while (el && !(el.scrollHeight > el.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
            el = el || document.querySelector('#messageViewContainer');
            if (el) el.scrollTop = 0;
        });
        const daThem = await choDieuKien(async () => {
            return await trang.evaluate((mocCu) => {
                const ts = [...document.querySelectorAll('.chat-message[id^="bb_msg_id_"]')]
                    .map(el => Number((el.id.match(/^bb_msg_id_(\d{13})/) || [])[1])).filter(Boolean);
                return ts.length ? Math.min(...ts) < mocCu : false;
            }, cuTruoc).catch(() => false);
        }, { coSoMs: 1200, minMs: 500, maxMs: 3200, toiThieuMs: 160, buocMs: 110 });
        if (daThem) await nghi(120);
    }
}

// Chủ nhân đang bấm trong cửa sổ bot → chờ (tối đa 10 phút); vẫn bận thì thôi
async function choNguoiDung() {
    const het = Date.now() + CHO_NGUOI_DUNG_TOI_DA_MS;
    while (Date.now() - await lanChamCuoi() < NGUOI_DUNG_MS) {
        if (Date.now() > het) return false;
        await nghi(15000);
    }
    return true;
}

async function docBuMotChat(trang, c, { tu, den, gh }) {
    const moc = Date.now();   // trước khi bấm: Zalo có thể gửi "đã xem" ngay lúc mở
    const ok = c.rieng ? await moChatCuaToi({ im: true }) : await moChatTheoTen(c.ten);
    if (!ok) return null;
    await choKhungChatSanSang(trang);
    await cuonChatToi(trang, tu, gh.soTinMoiChat);
    const tin = await trang.evaluate(() => (window.__zaloBotDocKhungChat ? window.__zaloBotDocKhungChat() : [])).catch(() => []);
    let soTin = 0;
    let soSua = 0;
    const anhFile = [];
    const tinAnh = [];
    const LA_ANH_TEXT = /^\[?(?:\d+\s+)?(?:hình ảnh|ảnh|image|photo)\]?$/i;
    for (const t of tin) {
        if (!(t.guiLuc >= tu && t.guiLuc <= den) || t.thuHoi) continue;
        if (t.msgId && (Number(t.soAnh) > 0 || LA_ANH_TEXT.test(String(t.content || '').trim()))) tinAnh.push(t);
        try {
            // Kho đang giữ bản bị cắt "…" của tin này (thanh bên / log cũ) → thay bằng bản đủ
            const biCat = kho.timTinBiCat({ doanChat: t.groupName, noiDung: t.content, luc: t.guiLuc });
            if (biCat) {
                if (kho.thayBanDu(biCat, { noiDung: t.content, msgId: t.msgId, guiLuc: t.guiLuc })) soSua++;
                if (Number(t.soAnh) > 0) kho.boSungThongTinTin(biCat, { msgId: t.msgId, soAnh: t.soAnh, guiLuc: t.guiLuc });
                if (t.traLoi) kho.ganTraLoi(biCat, t.traLoi);
                continue;
            }
            const daCo = kho.timTinTuongTu({ doanChat: t.groupName, noiDung: t.content, luc: t.guiLuc, msgId: t.msgId });
            if (daCo) {
                if (t.msgId || Number(t.soAnh) > 0) kho.boSungThongTinTin(daCo, { msgId: t.msgId, soAnh: t.soAnh, guiLuc: t.guiLuc });
                if (t.traLoi) kho.ganTraLoi(daCo, t.traLoi);   // bản lưu từ thanh bên không biết là tin trả lời
                continue;
            }
            if (kho.luuTin({ ...t, kind: 'chat' }, { nguon: 'doc_bu' })) soTin++;
        } catch (e) {
            logger.warn(`[Đọc bù] Không lưu được tin: ${e.message}`);
        }
        if (t.file && (!t.isSelf || c.rieng)) anhFile.push(t);
    }
    const laNhom = tin.some(t => t.isGroup);
    let soAnh = 0;
    let soFile = 0;
    try {
        soAnh = await docAnhChatDangMo(c.ten, { tuLuc: tu, denLuc: den, toiDa: gh.anhMoiChat, laNhom, tinAnh, gomCuaToi: true, skipWait: true });
        for (const t of anhFile.slice(-gh.fileMoiChat)) {
            if (await taiFileChatDangMo(c.ten, t.file, { nguoiGui: t.nguoiGui, laNhom })) soFile++;
        }
    } catch (e) {
        logger.warn(`[Đọc bù] Lỗi khi lấy ảnh / file ở "${c.ten}": ${e.message}`);
    }
    // Đoạn chat có tin chưa đọc mà mở ra không thấy "đã xem" nào để chặn → có thể Zalo đổi cách gửi
    const thayChan = await choChanTu(moc, thoiGianChoDong(3000, { minMs: 2000, maxMs: 6500 }));
    if (!thayChan && c.chuaDoc && !c.rieng) ghiNhanKhongThayChan(c.ten);
    return { ten: c.ten, soTin, soSua, soAnh, soFile };
}

/**
 * Đọc bù khoảng [tu, den]. Chạy nối đuôi các việc chuyển đoạn chat khác (xepHang). Gọi lại khi đang chạy → trả việc đang chạy.
 * @returns {Promise<{ tu, den, soChat, soTin, chat: object[], dungVi: string }|null>}
 */
export function docBuKhoangVang({ tu, den, lyDo = 'tự động', toiThieuMs = VANG_TOI_THIEU_MS } = {}) {
    if (dangChay) return dangChay;
    dangChay = xepHang(() => chayDocBu({ tu: Number(tu), den: Number(den), lyDo, toiThieuMs }))
        .catch((e) => {
            logger.warn(`[Đọc bù] Lỗi: ${e.message}`);
            return null;
        })
        .finally(() => { dangChay = null; phat(); });
    phat();
    return dangChay;
}

async function chayDocBu({ tu, den, lyDo, toiThieuMs = VANG_TOI_THIEU_MS }) {
    const cfg = loadConfig();
    const ax = cfg.anDaXem || {};
    const kt = coTheTuMo(cfg);
    const trang = trangZalo();
    if (!(den - tu >= toiThieuMs)) return null;
    if (!kt.ok || !trang) {
        logger.info(`[Đọc bù] Chưa đọc bù ${moTaLuc(tu)} → ${moTaLuc(den)}: ${trang ? kt.lyDo : 'bot chưa mở Zalo'}`);
        return null;
    }
    const gh = gioiHanDocBu(cfg);
    const tuThat = Math.max(tu, den - gh.soNgay * 86400000);
    if (!await choNguoiDung()) {
        logger.info('[Đọc bù] Bạn đang dùng cửa sổ Zalo của bot — để lần sau (bấm "Đọc bù ngay" trong Cài đặt)');
        return null;
    }
    logger.info(`[Đọc bù] Bắt đầu (${lyDo}): khoảng ${moTaLuc(tuThat)} → ${moTaLuc(den)}`);
    const truocDo = await tieuDeDangMo();
    const khongMo = (Array.isArray(ax.khongTuMo) ? ax.khongTuMo : []).map(chuanTenChat);
    const uuTienChats = (cfg.khoFile?.uuTien?.doanChat || []).map(chuanTenChat).filter(Boolean);
    const laUuTienChat = (ten) => {
        const k = chuanTenChat(ten);
        return uuTienChats.some(c => k === c || (c.length >= 3 && k.includes(c)));
    };
    let ds = (await chatCoTinSau(trang, tuThat, gh.soChat))
        .filter(c => !biCamDoc(c.ten, cfg) && !khongMo.includes(chuanTenChat(c.ten)));
    if (Number.isFinite(gh.soChat) && ds.length > gh.soChat) {
        ds = [...ds].sort((a, b) => (laUuTienChat(b.ten) - laUuTienChat(a.ten)) || (!!b.chuaDoc - !!a.chuaDoc)).slice(0, gh.soChat);
    } else {
        ds = ds.slice(0, gh.soChat);
    }
    const kq = { tu: tuThat, den, luc: Date.now(), soChat: 0, soTin: 0, soSua: 0, soAnh: 0, soFile: 0, chat: [], dungVi: '' };
    try {
        for (const c of ds) {
            if (!coTheTuMo().ok) { kq.dungVi = coTheTuMo().lyDo; break; }
            if (!await choNguoiDung()) { kq.dungVi = 'Bạn đang dùng cửa sổ Zalo của bot'; break; }
            const r = await docBuMotChat(trang, c, { tu: tuThat, den, gh }).catch((e) => {
                logger.warn(`[Đọc bù] Lỗi ở "${c.ten}": ${String(e.message).split('\n')[0]}`);
                return null;
            });
            if (!r) continue;
            kq.chat.push(r);
            if (r.soTin || r.soAnh || r.soFile) kq.soChat++;
            kq.soTin += r.soTin;
            kq.soSua += r.soSua || 0;
            kq.soAnh += r.soAnh || 0;
            kq.soFile += r.soFile || 0;
        }
    } finally {
        // Quay về chỗ cũ (thường là My Documents)
        if (!truocDo || await tieuDeDangMo() !== truocDo) {
            if (!truocDo || !(await moChatTheoTen(truocDo).catch(() => false))) await moChatCuaToi({ im: true });
        }
    }
    try {
        kho.ghiDocBu({ tu: tuThat, den, soChat: kq.soChat, soTin: kq.soTin, ghiChu: kq.chat.filter(c => c.soTin || c.soAnh || c.soFile).map(c => `${c.ten}: ${c.soTin}${c.soAnh ? `, ${c.soAnh} ảnh` : ''}${c.soFile ? `, ${c.soFile} file` : ''}`).join('; ') });
    } catch (e) {
        logger.warn(`[Đọc bù] Không ghi được lần đọc bù: ${e.message}`);
    }
    ketQuaCuoi = kq;
    const chiTiet = kq.chat.filter(c => c.soTin || c.soAnh || c.soFile).map(c => `${c.ten} (${[c.soTin ? `${c.soTin} tin` : '', c.soAnh ? `${c.soAnh} ảnh` : '', c.soFile ? `${c.soFile} file` : ''].filter(Boolean).join(', ')})`).join(', ');
    logger.info(`[Đọc bù] Xong: ${kq.soTin} tin${kq.soAnh ? `, ${kq.soAnh} ảnh` : ''}${kq.soFile ? `, ${kq.soFile} file` : ''} từ ${kq.soChat}/${ds.length} đoạn chat${kq.soSua ? `, sửa ${kq.soSua} tin bị cắt thành bản đủ` : ''}${chiTiet ? ` — ${chiTiet}` : ''}${kq.dungVi ? ` — dừng sớm: ${kq.dungVi}` : ''}`);
    bus.emit('notice', {
        kind: 'doc-bu',
        title: `📥 Đã đọc bù ${kq.soTin} tin${kq.soAnh ? ` · ${kq.soAnh} ảnh` : ''}${kq.soFile ? ` · ${kq.soFile} file` : ''} bot bỏ lỡ`,
        body: `Khoảng ${moTaLuc(tuThat)} → ${moTaLuc(den)}: ${kq.soChat ? chiTiet : 'không có tin mới nào trong khoảng này'}.${kq.soSua ? ` Sửa ${kq.soSua} tin bị cắt "…" thành bản đủ.` : ''}${kq.dungVi ? ` Dừng sớm: ${kq.dungVi}.` : ''} Không gửi "đã xem" cho ai.`,
        at: Date.now()
    });
    return kq;
}

/** Bot vừa kết nối lại sau khoảng vắng `vang` → đọc bù nếu bật (gọi từ index.js) */
export function docBuSauKhiVang(vang, { treMs = 15000 } = {}) {
    if (!vang || loadConfig().anDaXem?.docBu === false) return;
    setTimeout(() => { docBuKhoangVang({ ...vang, lyDo: 'bot vừa chạy lại sau khi vắng' }); }, treMs).unref?.();
}



/** Khoảng vắng gần nhất trong 7 ngày chưa được đọc bù (gợi ý sẵn cho ô "Từ / Đến") */
export function khoangChuaDocBu(now = Date.now()) {
    const ngay = gioiHanDocBu().soNgay;
    const { vang } = kho.khoangVang(now - (Number.isFinite(ngay) ? ngay * 86400000 : GOI_Y_NGAY_MS), now);
    return vang.filter(v => !v.docBu).at(-1) || null;
}

export function trangThaiDocBu() {
    let chua = null;
    try { chua = khoangChuaDocBu(); } catch { /* kho chưa mở */ }
    return { dangChay: !!dangChay, ketQuaCuoi, khoangChuaDocBu: chua };
}

function phat() {
    bus.emit('doc-bu', trangThaiDocBu());
}
