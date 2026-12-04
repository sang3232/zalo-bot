import crypto from 'crypto';
import { logger } from './logger.js';
import { bus } from './bus.js';
import { loadConfig } from './config.js';
import { readJson, writeJson } from './store.js';
import { danhDauThuHoi } from './kho.js';
import { danhDauTinLichSu } from './history.js';
import { listTasks, updateTask } from './tasks.js';
import { removeVietnameseTones } from './filter.js';
import { chuanTenChat, biCamDoc } from './camdoc.js';

/**
 * Tin bị người gửi thu hồi (listener.js thấy dòng "Tin nhắn đã được thu hồi"):
 *  - đánh dấu bản chữ bot đã lưu lúc tin tới (kho + lịch sử giao diện) — chữ vẫn giữ, có nhãn "đã thu hồi";
 *  - việc / lịch bot đã tạo từ tin đó (chưa xong) → thêm ghi chú "tin gốc đã bị thu hồi" + báo Chủ nhân xem lại.
 * Người gửi đã chủ ý rút tin: bot chỉ lưu và đánh dấu, không báo động lại nội dung.
 */

const VIEC_GAN_MS = 7 * 86400000;
const CAM_DOC_FILE = 'thu_hoi_camdoc.json';
const MAX_CAM_DOC = 100;
const pad = n => String(n).padStart(2, '0');
const gio = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const chuan = (s) => removeVietnameseTones(String(s || '')).replace(/(?:…|\.\.\.)\s*$/, '').replace(/\s+/g, ' ').trim();
const trich = (s, n = 100) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

function docThuHoiCamDocRaw() {
    const data = readJson(CAM_DOC_FILE, []);
    return Array.isArray(data) ? data : [];
}

function luuThuHoiCamDoc(muc) {
    const ds = docThuHoiCamDocRaw();
    const khoaMoi = `${chuanTenChat(muc.chat)}|${muc.msgId || ''}|${chuan(muc.noiDung)}`;
    const trungGan = ds.some((x) => {
        if (muc.msgId && x.msgId && x.msgId === muc.msgId) return true;
        return `${chuanTenChat(x.chat)}|${x.msgId || ''}|${chuan(x.noiDung)}` === khoaMoi && Math.abs((muc.thuHoiLuc || 0) - (x.thuHoiLuc || 0)) < 15000;
    });
    if (trungGan) return null;
    const ban = {
        id: crypto.randomUUID().slice(0, 12),
        chat: muc.chat,
        nguoiGui: muc.nguoiGui || muc.chat,
        noiDung: String(muc.noiDung || '').slice(0, 4000),
        anh: Array.isArray(muc.anh) ? muc.anh.slice(0, 2) : [],
        thuHoiLuc: muc.thuHoiLuc || Date.now(),
        msgId: muc.msgId || ''
    };
    const next = [...ds, ban].slice(-MAX_CAM_DOC);
    writeJson(CAM_DOC_FILE, next);
    return ban;
}

/** Danh sách tin bị thu hồi của các đoạn chat Cấm đọc (cô lập khỏi AI/Kho, chỉ hiện khi bị thu hồi). */
export function layThuHoiCamDoc({ gioiHan = 50 } = {}) {
    const n = Math.max(1, Math.min(Number(gioiHan) || 50, MAX_CAM_DOC));
    return docThuHoiCamDocRaw().slice(-n).reverse();
}

/** Xoá danh sách tin thu hồi của đoạn chat Cấm đọc. */
export function xoaThuHoiCamDoc() {
    writeJson(CAM_DOC_FILE, []);
    return { ok: true };
}

/** Việc chưa xong mà bot tạo từ tin `t` (cùng đoạn chat, nội dung / trích dẫn khớp) */
export function viecTuTin(t, tasks = listTasks()) {
    const khoaChat = chuanTenChat(t.doanChat);
    const nd = chuan(t.noiDung);
    if (!nd) return [];
    const now = Date.now();
    return tasks.filter((task) => {
        const s = task.source || {};
        if (task.status === 'done' || !['zalo', 'alert', 'lich'].includes(s.type)) return false;
        if (chuanTenChat(s.chat || s.group || s.sender || '') !== khoaChat) return false;
        if (now - Date.parse(task.createdAt || 0) > VIEC_GAN_MS) return false;
        const goc = chuan(s.content);
        if (goc.length < 4) return false;
        // zalo / alert: content = chính tin (≤ 500 ký tự); lich: content = câu trích trong đoạn chat
        return goc === nd || goc.startsWith(nd.slice(0, 120)) || nd.startsWith(goc.slice(0, 120)) || (goc.length >= 8 && nd.includes(goc));
    });
}

/**
 * @param {{ chat: string, msgId?: string, nguoi?: string, xemTruoc?: string, live?: boolean }} ev
 * @returns {{ tin: object[], viec: object[] }}
 */
export function xuLyThuHoi(ev, { now = Date.now() } = {}) {
    const choCamDoc = loadConfig().anDaXem?.chongThuHoiCamDoc !== false;
    if (ev.chat && biCamDoc(ev.chat)) {
        if (!choCamDoc) return { tin: [], viec: [] };
        const anhs = Array.isArray(ev.anhDataUrls)
            ? ev.anhDataUrls.filter(s => typeof s === 'string' && s.startsWith('data:image/') && s.length <= 2 * 1024 * 1024).slice(0, 2)
            : [];
        const xemTruoc = String(ev.xemTruoc || '').trim();
        if (!ev.live || (!xemTruoc && !anhs.length)) {
            return { tin: [], viec: [], camDoc: true };
        }
        const saved = luuThuHoiCamDoc({
            chat: ev.chat,
            nguoiGui: ev.nguoi || ev.chat,
            noiDung: xemTruoc || '[Hình ảnh]',
            anh: anhs,
            thuHoiLuc: now,
            msgId: ev.msgId || ''
        });
        if (!saved) return { tin: [], viec: [], camDoc: true };
        logger.info(`[Thu hồi - Cấm đọc] ${saved.chat}: ${saved.nguoiGui} thu hồi “${trich(saved.noiDung, 80)}”`);
        bus.emit('notice', {
            kind: 'thu-hoi',
            title: '↩️ Tin vừa bị thu hồi (Cấm đọc)',
            body: `${saved.nguoiGui} (${saved.chat}): “${trich(saved.noiDung, 180)}”`,
            at: now
        });
        bus.emit('thu-hoi-camdoc', saved);
        return { tin: [saved], viec: [], camDoc: true };
    }
    let tin = [];
    try {
        tin = danhDauThuHoi({
            doanChat: ev.chat || '', msgId: ev.msgId || '', cliMsgId: ev.cliMsgId || '',
            nguoiGui: ev.nguoi || '', xemTruoc: ev.xemTruoc || '', luc: now
        });
    } catch (e) {
        logger.warn(`[Thu hồi] Không đánh dấu được trong kho: ${e.message}`);
    }
    tin = tin.filter(t => !biCamDoc(t.doanChat));
    if (!tin.length) {
        if (ev.live && ev.chat) logger.info(`[Thu hồi] ${ev.chat}: có tin vừa bị thu hồi — bot không có bản lưu của tin đó`);
        return { tin: [], viec: [] };
    }
    const viec = [];
    for (const t of tin) {
        try {
            danhDauTinLichSu(
                { doanChat: t.doanChat, noiDung: t.noiDung, guiLuc: t.guiLuc, maKho: t.ma, msgId: ev.msgId || '' },
                { thuHoi: now, ...(t.anh?.length ? { anh: t.anh } : {}) }
            );
        } catch { /* lịch sử chỉ để hiện */ }
        for (const task of viecTuTin(t)) {
            if (viec.some(v => v.id === task.id)) continue;
            const dong = `⚠️ ${gio(now)}: ${t.nguoiGui || 'người gửi'} đã thu hồi tin gốc của việc này — xem lại còn đúng không.`;
            try {
                viec.push(updateTask(task.id, { note: `${task.note ? `${task.note}\n` : ''}${dong}`.slice(-2000) }));
            } catch (e) {
                logger.warn(`[Thu hồi] Không ghi chú được vào việc "${task.title}": ${e.message}`);
            }
        }
        logger.info(`[Thu hồi] ${t.doanChat}: ${t.nguoiGui || '?'} thu hồi “${trich(t.noiDung, 80)}” — đã đánh dấu trong kho${viec.length ? `, ${viec.length} việc cần xem lại` : ''}`);
    }
    if (viec.length) {
        const t = tin[0];
        bus.emit('notice', {
            kind: 'thu-hoi',
            title: '↩️ Tin gốc của một việc vừa bị thu hồi',
            body: `${t.nguoiGui || 'Người gửi'} (${t.doanChat}) thu hồi “${trich(t.noiDung)}”. Xem lại: ${viec.map(v => `“${trich(v.title, 60)}”`).join(', ')}.`,
            at: now
        });
    }
    bus.emit('thu-hoi', { tin: tin.map(t => ({ ma: t.ma, doanChat: t.doanChat, thuHoiLuc: t.thuHoiLuc })) });
    return { tin, viec };
}
