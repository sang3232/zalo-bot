import { logger } from './logger.js';
import { loadConfig } from './config.js';
import * as kho from './kho.js';
import { suaNoiDungTin, suaTinBiCatTheoChu } from './history.js';
import { coTheTuMo, choChanTu, ghiNhanKhongThayChan } from './andaxem.js';
import { chuanTenChat, biCamDoc } from './camdoc.js';
import { removeVietnameseTones } from './filter.js';
import { bus } from './bus.js';
import {
    trangZalo, xepHang, moChatTheoTen, moChatCuaToi, tieuDeDangMo, lanChamCuoi, conLuotTuMo, ghiLuotTuMo, soLuotTuMoConLai, choKhungChatSanSang
} from './autoplan.js';
import { docThanhBen, cuonChatToi } from './docbu.js';
import { thoiGianChoDong } from './ketnoimang.js';

/**
 * Đọc đủ tin bị cắt (Cài đặt → Ẩn "Đã xem" → "Đọc đủ tin bị cắt", config.anDaXem.docDuTinBiCat).
 * Tin ở đoạn chat đang đóng bot chỉ thấy qua dòng xem trước ở thanh bên — Zalo cắt còn ~40 ký tự + "…". Khi đã chặn
 * được "đã xem" (andaxem.js), bot mở đoạn chat đó trong cửa sổ của mình, đọc khung chat, thay bản bị cắt trong kho +
 * lịch sử bằng bản đủ rồi quay về chỗ cũ. Các tin bị cắt của cùng đoạn chat trong vài giây được gộp một lần mở.
 * pipeline.js chờ bản đủ (tối đa ~20 giây) rồi mới gửi AI xét khẩn / lên lịch; tin trùng từ khoá khẩn thì không chờ.
 */

const CHO_TOI_DA_MS = 20000;
const NGUOI_DUNG_MS = 90 * 1000;
const DUOI_CAT = /(?:…|\.\.\.)\s*$/;
const GOP_MAC_DINH_MS = 6000;
let gopTuyChinhMs = null;   // test đặt số ms cố định qua _noiBo.datGop
const layGopMs = () => gopTuyChinhMs != null ? gopTuyChinhMs : thoiGianChoDong(GOP_MAC_DINH_MS, { minMs: 2200, maxMs: 10000 });

const chuSoSanh = (s) => removeVietnameseTones(String(s || '')).replace(DUOI_CAT, '').replace(/\s+/g, ' ').trim();

/** Tin dòng xem trước (thanh bên) bị Zalo cắt "…" */
export const laTinBiCat = (msg) => !!msg && !msg.isTest && msg.kind === 'conv' && DUOI_CAT.test(String(msg.content || ''));

/** Bot có được mở chat để đọc đủ không (công tắc + đã chặn được "đã xem" + đang mở Zalo) */
export function coTheDocDu(cfg = loadConfig()) {
    if (cfg.anDaXem?.docDuTinBiCat === false) return { ok: false, lyDo: 'Công tắc "Đọc đủ tin bị cắt" đang tắt' };
    const kt = coTheTuMo(cfg);
    if (!kt.ok) return kt;
    if (!trangZalo()) return { ok: false, lyDo: 'Bot chưa mở Zalo' };
    return { ok: true, lyDo: '' };
}

const cho = new Map();   // khoá đoạn chat → { ten, timer, tin: [{ msg, maKho, recordId, luc, daThuHoi, xong }] }
const dangDoc = new Set();

function tinDaThuHoi(maKho) {
    if (!maKho) return false;
    try { return !!kho.layTin(maKho)?.thuHoiLuc; } catch { return false; }
}

// Tin bị cắt vừa bị thu hồi trong lúc đang chờ đọc đủ → trả null ngay cho pipeline, khỏi tốn lượt mở chat
bus.on('thu-hoi', ({ tin } = {}) => {
    const maSet = new Set((tin || []).map(x => Number(x?.ma)).filter(Boolean));
    if (!maSet.size) return;
    for (const [khoa, nhom] of [...cho.entries()]) {
        for (const t of nhom.tin) {
            if (t.maKho && maSet.has(Number(t.maKho))) {
                t.daThuHoi = true;
                t.xong(null);
            }
        }
        if (nhom.tin.length && nhom.tin.every(t => t.daThuHoi)) {
            clearTimeout(nhom.timer);
            cho.delete(khoa);
        }
    }
    for (const nhom of dangDoc) {
        for (const t of nhom.tin) {
            if (t.maKho && maSet.has(Number(t.maKho))) {
                t.daThuHoi = true;
                t.xong(null);
            }
        }
    }
});

/**
 * Xếp một tin bị cắt chờ đọc đủ.
 * `ngay = true` (dùng cho lệnh chủ động của Trợ lý `doc_du_tin`): bỏ qua chờ gom 6s.
 * @returns {Promise<string|null>} bản đủ (đã thay trong kho + lịch sử), hoặc null khi không đọc được / đã thu hồi / quá `choMs`.
 *   Hết `choMs` thì việc đọc vẫn chạy tiếp: có bản đủ muộn thì kho vẫn được sửa (trừ khi tin bị thu hồi).
 */
export function layBanDu(msg, { maKho = null, recordId = null, choMs, ngay = false } = {}) {
    const hanChoMs = choMs != null ? choMs : thoiGianChoDong(CHO_TOI_DA_MS, { minMs: 12000, maxMs: 36000 });
    if (!laTinBiCat(msg) || !coTheDocDu().ok || tinDaThuHoi(maKho)) return Promise.resolve(null);
    const ten = String(msg.groupName || msg.sender || '').trim();
    const khoa = chuanTenChat(ten);
    if (!khoa) return Promise.resolve(null);
    let nhom = cho.get(khoa);
    const kichHoat = () => {
        cho.delete(khoa);
        if (nhom.tin.every(t => t.daThuHoi || tinDaThuHoi(t.maKho))) {
            for (const t of nhom.tin) t.xong(null);
            return;
        }
        xepHang(() => docDuChat(nhom))
            .catch(e => logger.warn(`[Đọc đủ] Lỗi ở "${ten}": ${String(e.message).split('\n')[0]}`))
            .finally(() => { for (const t of nhom.tin) t.xong(null); });
    };
    if (!nhom) {
        nhom = { ten, tin: [], timer: null };
        cho.set(khoa, nhom);
        nhom.timer = setTimeout(kichHoat, ngay ? 0 : layGopMs());
        nhom.timer.unref?.();
    } else if (ngay) {
        clearTimeout(nhom.timer);
        nhom.timer = setTimeout(kichHoat, 0);
        nhom.timer.unref?.();
    }
    return new Promise((resolve) => {
        let daTra = false;
        const xong = (v) => { if (!daTra) { daTra = true; resolve(v); } };
        nhom.tin.push({ msg, maKho, recordId, luc: Number(msg.guiLuc) || Date.now(), daThuHoi: false, xong });
        setTimeout(() => xong(null), Math.max(0, hanChoMs)).unref?.();
    });
}

const SU_KIEN_BINH_CHON_RE = /tham gia cuoc binh|da tao cuoc binh|da chot cuoc binh|cuoc binh chon|binh chon/i;

/**
 * Tin trong khung chat là bản đủ của tin bị cắt `t`: cùng người gửi (hoặc bỏ qua nếu nguoi_gui bị gán nhầm bằng tên nhóm
 * ở thông báo hệ thống), có phần chữ bắt đầu bằng chữ còn lại, gửi gần lúc đó nhất.
 * Với thông báo bình chọn bị cắt ("X tham gia cuộc bình…"), nếu chữ trong khung hơi khác đôi chút (vd thêm "đã"), vẫn khớp mềm.
 */
export function timBanDu(khung, t) {
    const c = chuSoSanh(t.msg.content);
    if (c.length < 2) return null;
    const nguoi = chuanTenChat(t.msg.nguoiGui || '');
    const doanChat = chuanTenChat(t.msg.groupName || t.msg.sender || '');
    const boQuaNguoi = !nguoi || (!!doanChat && nguoi === doanChat);
    const laSuKien = SU_KIEN_BINH_CHON_RE.test(c) || boQuaNguoi;
    const ung = [];
    for (const k of khung || []) {
        if (!k || k.thuHoi || typeof k.content !== 'string') continue;
        if (!boQuaNguoi && !(t.msg.isSelf ? k.isSelf : kho.khopNguoiGui(k.nguoiGui || '', nguoi))) continue;
        const dong = k.content.split('\n');
        for (let i = 0; i < dong.length; i++) {
            const phan = i ? dong.slice(i).join('\n') : k.content;
            const x = chuSoSanh(phan);
            if (!(x.length > c.length && x.startsWith(c))) continue;
            if (i && !(c.length >= 8 && (!k.guiLuc || Math.abs((k.guiLuc || 0) - t.luc) <= 300000))) continue;
            ung.push(i ? { ...k, content: phan } : k);
            break;
        }
    }
    if (!ung.length && laSuKien && SU_KIEN_BINH_CHON_RE.test(c)) {
        // Khớp mềm cho thông báo bình chọn hệ thống (Zalo có thể viết "X đã tham gia cuộc bình chọn ...")
        const tu = c.split(' ').filter(w => w.length >= 2);
        const tenTu = [];
        for (const w of tu) {
            if (/^(tham|gia|cuoc|binh|da|tao|chot)$/.test(w)) break;
            tenTu.push(w);
        }
        for (const k of khung || []) {
            if (!k || k.thuHoi || typeof k.content !== 'string') continue;
            const x = chuSoSanh(k.content);
            if (x.length <= c.length) continue;
            const khopTen = !tenTu.length || tenTu.every(w => ` ${x} `.includes(` ${w} `));
            const khopPoll = /cuoc binh|binh chon/.test(x);
            if (khopTen && khopPoll) ung.push(k);
        }
    }
    if (!ung.length) return null;
    const dist = (k) => k.guiLuc ? Math.abs(k.guiLuc - t.luc) : Number.MAX_SAFE_INTEGER / 2;
    return ung.sort((a, b) => dist(a) - dist(b))[0];
}

function apDung(t, du) {
    if (t.daThuHoi || tinDaThuHoi(t.maKho)) {
        t.xong(null);
        return false;
    }
    try {
        if (t.maKho) kho.thayBanDu(t.maKho, { noiDung: du.content, msgId: du.msgId, guiLuc: du.guiLuc });
        if (t.maKho && du.traLoi) kho.ganTraLoi(t.maKho, du.traLoi);
    } catch (e) {
        logger.warn(`[Đọc đủ] Không sửa được tin trong kho: ${e.message}`);
    }
    if (t.recordId) suaNoiDungTin(t.recordId, du.content);
    t.xong(du.content);
    return true;
}

// Số lần đã mở chat mà không khớp được bản đủ của một tin (mã kho) — quá MAX_LAN_THU thì quét lại bỏ qua tin đó
const lanThu = new Map();
const MAX_LAN_THU = 2;
function ghiLanThu(ma) {
    lanThu.set(Number(ma), (lanThu.get(Number(ma)) || 0) + 1);
    if (lanThu.size > 2000) lanThu.delete(lanThu.keys().next().value);
}

// Tin đã vừa mở chat tìm nhưng không có bản đủ → nhớ ngắn hạn 25s để tránh mở lặp lại 1 nhóm nhiều lần liên tiếp
const vuaQuetKhongCo = new Map();
const pollTrongChatGanDay = new Map();
const CACHE_QUET_MS = 25000;

/** Đã mở chat thì sửa luôn các tin bị cắt KHÁC của chat đó có trong khung (không tốn thêm lượt mở) */
function suaKem(nhom, khung, daXet) {
    const lucKhung = (khung || []).map(k => Number(k.guiLuc) || 0).filter(Boolean);
    const lucTin = (nhom.tin || []).map(t => Number(t.luc) || 0).filter(Boolean);
    const mocMin = lucKhung.length ? Math.min(...lucKhung) : (lucTin.length ? Math.min(...lucTin) : Date.now());
    let n = 0;
    try {
        for (const r of kho.tinConBiCat({ doanChat: nhom.ten, tu: mocMin - 180000 })) {
            if (daXet.has(r.ma)) continue;
            const t = { msg: { content: r.noiDung, nguoiGui: r.nguoiGui, groupName: r.doanChat, isSelf: r.cuaToi }, luc: r.guiLuc || r.luc };
            const du = timBanDu(khung, t);
            if (!du) {
                ghiLanThu(r.ma);
                vuaQuetKhongCo.set(Number(r.ma), Date.now());
                continue;
            }
            if (!kho.thayBanDu(r.ma, { noiDung: du.content, msgId: du.msgId, guiLuc: du.guiLuc })) continue;
            if (du.traLoi) kho.ganTraLoi(r.ma, du.traLoi);
            suaTinBiCatTheoChu(r.doanChat, r.noiDung, du.content);
            n++;
        }
    } catch (e) {
        logger.warn(`[Đọc đủ] Không sửa kèm được: ${e.message}`);
    }
    return n;
}

const QUET_MS = 5 * 60000;
const QUET_TRONG_MS = 24 * 3600000;   // chỉ đọc lại tin bị cắt trong 24 giờ qua
const CHUA_LUOT = 3;                   // chừa lượt tự mở cho tin mới tới
let quetTimer = null;

/**
 * Quét lại: tin bị cắt chưa có bản đủ (lúc tới bot đang hết lượt mở / Chủ nhân đang dùng cửa sổ / khớp hỏng) → mỗi lần
 * quét mở MỘT đoạn chat có nhiều tin bị cắt nhất, sửa hết các tin của chat đó trong một lần mở. Chừa CHUA_LUOT lượt mở
 * mỗi giờ cho tin mới; tin đã thử MAX_LAN_THU lần không khớp thì thôi.
 * @returns {Promise<{ chat?: string, soTin?: number, lyDo?: string }>}
 */
export async function quetLaiTinBiCat({ bayGio = Date.now() } = {}) {
    const kt = coTheDocDu();
    if (!kt.ok) return { lyDo: kt.lyDo };
    if (cho.size || dangDoc.size) return { lyDo: 'đang đọc đủ tin khác' };
    if (soLuotTuMoConLai() <= CHUA_LUOT) return { lyDo: 'giữ lượt tự mở cho tin mới' };
    if (bayGio - await lanChamCuoi() < NGUOI_DUNG_MS) return { lyDo: 'Chủ nhân đang dùng cửa sổ Zalo của bot' };
    const cfg = loadConfig();
    const theoChat = new Map();
    for (const r of kho.tinConBiCat({ tu: bayGio - QUET_TRONG_MS })) {
        if ((lanThu.get(r.ma) || 0) >= MAX_LAN_THU || biCamDoc(r.doanChat, cfg)) continue;
        const k = chuanTenChat(r.doanChat);
        if (!theoChat.has(k)) theoChat.set(k, { ten: r.doanChat, tin: [] });
        theoChat.get(k).tin.push(r);
    }
    const chon = [...theoChat.values()].sort((a, b) => b.tin.length - a.tin.length)[0];
    if (!chon) return { lyDo: 'không còn tin bị cắt cần đọc lại' };
    const nhom = {
        ten: chon.ten,
        tin: chon.tin.map(r => ({
            msg: { content: r.noiDung, nguoiGui: r.nguoiGui, isSelf: r.cuaToi }, maKho: r.ma, recordId: null,
            luc: r.guiLuc || r.luc, daThuHoi: false,
            xong: (du) => { if (du) suaTinBiCatTheoChu(r.doanChat, r.noiDung, du); }
        }))
    };
    await xepHang(() => docDuChat(nhom));
    return { chat: chon.ten, soTin: chon.tin.length };
}

/** Bật vòng quét lại tin bị cắt (index.js gọi sau khi bot chạy) */
export function khoiDongQuetLai() {
    if (quetTimer) return;
    quetTimer = setInterval(() => {
        quetLaiTinBiCat().catch(e => logger.warn(`[Đọc đủ] Quét lại lỗi: ${String(e.message).split('\n')[0]}`));
    }, QUET_MS);
    quetTimer.unref?.();
}
export function dungQuetLai() {
    clearInterval(quetTimer);
    quetTimer = null;
}

async function docDuChat(nhom) {
    dangDoc.add(nhom);
    try {
        const con = nhom.tin.filter(t => !t.daThuHoi && !tinDaThuHoi(t.maKho));
        if (!con.length) return;
        const kt = coTheDocDu();
        if (!kt.ok) return;
        const trang = trangZalo();
        if (Date.now() - await lanChamCuoi() < NGUOI_DUNG_MS) {
            logger.info(`[Đọc đủ] Bạn đang dùng cửa sổ Zalo của bot — giữ bản bị cắt của ${con.length} tin ở "${nhom.ten}"`);
            return;
        }
        const truocDo = await tieuDeDangMo();
        const dangMo = !!truocDo && chuanTenChat(truocDo) === chuanTenChat(nhom.ten);
        if (!dangMo && !conLuotTuMo()) {
            logger.warn(`[Đọc đủ] Đã tự mở chat nhiều lần trong 1 giờ — giữ bản bị cắt ở "${nhom.ten}" (đổi giới hạn trong Cài đặt)`);
            return;
        }
        const hang = dangMo ? null : (await docThanhBen(trang).catch(() => [])).find(r => chuanTenChat(r.ten) === chuanTenChat(nhom.ten));
        const hien = await trang.evaluate(() => document.visibilityState === 'visible').catch(() => false);
        const moc = Date.now();   // trước khi bấm: Zalo có thể gửi "đã xem" ngay lúc mở
        try {
            if (!dangMo) {
                if (!await moChatTheoTen(nhom.ten)) return;
                ghiLuotTuMo(moc);
                await choKhungChatSanSang(trang);
            }
            await cuonChatToi(trang, Math.min(...con.map(t => t.luc)) - 120000, 300);
            const khung = await trang.evaluate(() => (window.__zaloBotDocKhungChat ? window.__zaloBotDocKhungChat({ gomHeThong: true }) : [])).catch(() => []);
            const dsPoll = khung.filter(k => k && !k.thuHoi && (k.kind === 'poll' || /^\[Bình chọn\]/.test(String(k.content || ''))))
                .map(k => String(k.content).slice(0, 600)).slice(-5);
            if (dsPoll.length) pollTrongChatGanDay.set(chuanTenChat(nhom.ten), { luc: Date.now(), ds: dsPoll });
            let soDu = 0;
            for (const t of con) {
                if (t.daThuHoi || tinDaThuHoi(t.maKho)) continue;
                const du = timBanDu(khung, t);
                if (du && apDung(t, du)) soDu++;
                else if (t.maKho) {
                    ghiLanThu(t.maKho);
                    vuaQuetKhongCo.set(Number(t.maKho), Date.now());
                }
            }
            const soKem = suaKem(nhom, khung, new Set(con.map(t => Number(t.maKho)).filter(Boolean)));
            logger.info(`[Đọc đủ] "${nhom.ten}": ${soDu}/${con.length} tin bị cắt đã có bản đủ${soKem ? ` + sửa kèm ${soKem} tin bị cắt trước đó` : ''}${dangMo ? '' : ' (mở chat, không báo "đã xem")'}`);
            if (!dangMo && !await choChanTu(moc, thoiGianChoDong(3000, { minMs: 2000, maxMs: 6500 })) && hien && hang?.chuaDoc) ghiNhanKhongThayChan(nhom.ten);
        } finally {
            // Quay về chỗ cũ (thường là My Documents)
            if (!dangMo && (!truocDo || await tieuDeDangMo() !== truocDo)) {
                if (!truocDo || !(await moChatTheoTen(truocDo).catch(() => false))) await moChatCuaToi({ im: true });
            }
        }
    } finally {
        dangDoc.delete(nhom);
    }
}

/**
 * Mở một đoạn chat trong cửa sổ bot (đã chặn "đã xem"), chạy `viec(trang)`, rồi quay về chỗ cũ. Chạy nối đuôi các việc
 * chuyển chat khác (xepHang). Dùng cho trợ lý (lệnh xem_anh_tin: lấy ảnh bot chưa tải).
 * @returns {Promise<{ ok: boolean, ketQua?: any, lyDo?: string }>}
 */
export function moChatRoiQuayVe(ten, viec) {
    return xepHang(async () => {
        const kt = coTheTuMo();
        const trang = trangZalo();
        if (!kt.ok) return { ok: false, lyDo: kt.lyDo };
        if (!trang) return { ok: false, lyDo: 'Bot chưa mở Zalo' };
        if (Date.now() - await lanChamCuoi() < NGUOI_DUNG_MS) return { ok: false, lyDo: 'Bạn đang dùng cửa sổ Zalo của bot — thử lại sau ít phút' };
        const truocDo = await tieuDeDangMo();
        const dangMo = !!truocDo && chuanTenChat(truocDo) === chuanTenChat(ten);
        if (!dangMo && !conLuotTuMo()) return { ok: false, lyDo: 'Đã tự mở chat nhiều lần trong 1 giờ (giới hạn trong Cài đặt)' };
        const moc = Date.now();
        try {
            if (!dangMo) {
                if (!await moChatTheoTen(ten)) return { ok: false, lyDo: `Không mở được đoạn chat "${ten}" (không thấy ở thanh bên, hoặc trùng tên)` };
                ghiLuotTuMo(moc);
                await choKhungChatSanSang(trang);
            }
            return { ok: true, ketQua: await viec(trang) };
        } finally {
            if (!dangMo && (!truocDo || await tieuDeDangMo() !== truocDo)) {
                if (!truocDo || !(await moChatTheoTen(truocDo).catch(() => false))) await moChatCuaToi({ im: true });
            }
        }
    });
}

/**
 * Trợ lý (lệnh doc_du_tin): lấy bản đủ của một tin trong kho đang bị cắt.
 * @returns {Promise<{ ok: boolean, noiDung?: string, binhChon?: string[], lyDo?: string }>}
 */
export async function docDuTinKho(ma, { choMs = 45000 } = {}) {
    const t = kho.layTin(ma);
    if (!t) return { ok: false, lyDo: `Không có tin T:${ma}` };
    if (t.thuHoiLuc) return { ok: false, daThuHoi: true, lyDo: 'Tin này đã bị người gửi thu hồi — không thể lấy bản đủ trên Zalo nữa, bot đang giữ phần xem trước lưu được trước khi thu hồi' };
    if (!DUOI_CAT.test(t.noiDung) && !t.biCat) return { ok: true, noiDung: t.noiDung, lyDo: 'Tin này không bị cắt' };
    const kt = coTheDocDu();
    if (!kt.ok) return { ok: false, lyDo: kt.lyDo };
    const khoaChat = chuanTenChat(t.doanChat);
    const cachePoll = pollTrongChatGanDay.get(khoaChat);
    const pollGanDay = cachePoll && (Date.now() - cachePoll.luc <= CACHE_QUET_MS) ? cachePoll.ds : [];
    const vuaThuLuc = vuaQuetKhongCo.get(Number(t.ma)) || 0;
    if (vuaThuLuc && (Date.now() - vuaThuLuc) <= CACHE_QUET_MS) {
        return {
            ok: false,
            ...(pollGanDay.length ? { binhChon: pollGanDay } : {}),
            lyDo: 'Vừa mở đoạn chat này nhưng Zalo không hiện bản đủ trong khung chat (tin hệ thống / bình chọn ẩn hoặc đã trôi)'
        };
    }
    const msg = {
        sender: t.doanChat, groupName: t.doanChat, isGroup: t.laNhom, nguoiGui: t.cuaToi ? '' : t.nguoiGui, isSelf: t.cuaToi,
        content: t.noiDung.trim(), kind: 'conv', guiLuc: t.guiLuc || t.luc
    };
    if (!DUOI_CAT.test(msg.content)) msg.content += '…';
    const du = await layBanDu(msg, { maKho: t.ma, choMs, ngay: true });
    if (kho.layTin(t.ma)?.thuHoiLuc) return { ok: false, daThuHoi: true, lyDo: 'Tin này vừa bị người gửi thu hồi trong lúc đang mở chat' };
    const sauPoll = pollTrongChatGanDay.get(khoaChat);
    const dsPoll = sauPoll && (Date.now() - sauPoll.luc <= CACHE_QUET_MS) ? sauPoll.ds : [];
    return du
        ? { ok: true, noiDung: du, ...(dsPoll.length ? { binhChon: dsPoll } : {}) }
        : { ok: false, ...(dsPoll.length ? { binhChon: dsPoll } : {}), lyDo: 'Không tìm thấy bản đủ trong đoạn chat (tin quá cũ, đã bị thu hồi, hoặc Zalo đổi giao diện)' };
}

/**
 * Đọc đủ nhiều tin bị cắt cùng lúc (gộp các tin cùng đoạn chat để chỉ mở Zalo 1 lần).
 */
export async function docDuNhieuTinKho(dsMa = [], { choMs = 45000 } = {}) {
    const danhSach = [...new Set((dsMa || []).map(Number).filter(n => Number.isInteger(n) && n > 0))];
    if (!danhSach.length) return [];
    // Nhóm các tin hợp lệ cùng đoạn chat vào 1 lần xepHang thay vì mở lần lượt từng tin
    const tinTheoMa = new Map();
    const theoChat = new Map();
    for (const ma of danhSach) {
        const t = kho.layTin(ma);
        if (!t || t.thuHoiLuc || (!DUOI_CAT.test(t.noiDung) && !t.biCat)) continue;
        const vuaThuLuc = vuaQuetKhongCo.get(ma) || 0;
        if (vuaThuLuc && (Date.now() - vuaThuLuc) <= CACHE_QUET_MS) continue;
        tinTheoMa.set(ma, t);
        const k = chuanTenChat(t.doanChat);
        if (!theoChat.has(k)) theoChat.set(k, []);
        theoChat.get(k).push(ma);
    }
    const promises = new Map();
    for (const mas of theoChat.values()) {
        for (const ma of mas) {
            const t = tinTheoMa.get(ma);
            if (!t) continue;
            const msg = {
                sender: t.doanChat, groupName: t.doanChat, isGroup: t.laNhom, nguoiGui: t.cuaToi ? '' : t.nguoiGui, isSelf: t.cuaToi,
                content: DUOI_CAT.test(t.noiDung.trim()) ? t.noiDung.trim() : `${t.noiDung.trim()}…`,
                kind: 'conv', guiLuc: t.guiLuc || t.luc
            };
            promises.set(ma, layBanDu(msg, { maKho: t.ma, choMs, ngay: true }));
        }
    }
    const kq = [];
    for (const ma of danhSach) {
        if (promises.has(ma)) await promises.get(ma);
        const r = await docDuTinKho(ma, { choMs });
        kq.push({ ma, ...r });
    }
    return kq;
}

export const _noiBo = { datGop(ms) { gopTuyChinhMs = ms; }, xoaNhoThu() { vuaQuetKhongCo.clear(); pollTrongChatGanDay.clear(); lanThu.clear(); } };
