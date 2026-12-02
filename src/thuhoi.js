import { logger } from './logger.js';
import { bus } from './bus.js';
import { danhDauThuHoi } from './kho.js';
import { danhDauTinLichSu } from './history.js';
import { listTasks, updateTask } from './tasks.js';
import { removeVietnameseTones } from './filter.js';
import { chuanTenChat } from './camdoc.js';

/**
 * Tin bị người gửi thu hồi (listener.js thấy dòng "Tin nhắn đã được thu hồi"):
 *  - đánh dấu bản chữ bot đã lưu lúc tin tới (kho + lịch sử giao diện) — chữ vẫn giữ, có nhãn "đã thu hồi";
 *  - việc / lịch bot đã tạo từ tin đó (chưa xong) → thêm ghi chú "tin gốc đã bị thu hồi" + báo Chủ nhân xem lại.
 * Người gửi đã chủ ý rút tin: bot chỉ lưu và đánh dấu, không báo động lại nội dung.
 */

const VIEC_GAN_MS = 7 * 86400000;
const pad = n => String(n).padStart(2, '0');
const gio = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const chuan = (s) => removeVietnameseTones(String(s || '')).replace(/(?:…|\.\.\.)\s*$/, '').replace(/\s+/g, ' ').trim();
const trich = (s, n = 100) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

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
    let tin = [];
    try {
        tin = danhDauThuHoi({ doanChat: ev.chat, msgId: ev.msgId || '', nguoiGui: ev.nguoi || '', xemTruoc: ev.xemTruoc || '', luc: now });
    } catch (e) {
        logger.warn(`[Thu hồi] Không đánh dấu được trong kho: ${e.message}`);
    }
    if (!tin.length) {
        if (ev.live) logger.info(`[Thu hồi] ${ev.chat}: có tin vừa bị thu hồi — bot không có bản lưu của tin đó`);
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
