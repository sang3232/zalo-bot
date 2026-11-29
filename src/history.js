import crypto from 'crypto';
import { readJson, debouncedWriter } from './store.js';
import { bus } from './bus.js';
import { chuanTenChat } from './camdoc.js';

/**
 * Lịch sử tin nhắn & cảnh báo gần đây (lưu ở data/history.json): cho giao diện, và làm NGỮ CẢNH đoạn chat
 * cho AI (các tin ngay trước một tin cần xét, đoạn hội thoại quanh một công việc). Còn sau khi bot khởi động lại.
 */
const MAX_MESSAGES = 800;
const MAX_ALERTS = 200;

const loaded = readJson('history.json', {}) || {};
const state = {
    messages: Array.isArray(loaded.messages) ? loaded.messages : [],
    alerts: Array.isArray(loaded.alerts) ? loaded.alerts : []
};
const writer = debouncedWriter('history.json', () => state);

function push(list, item, max) {
    list.push(item);
    if (list.length > max) list.splice(0, list.length - max);
    writer.schedule();
}

export function addMessage(msg) {
    const item = {
        id: crypto.randomUUID(),
        at: Date.now(),
        sender: String(msg.sender ?? ''),
        content: String(msg.content ?? ''),
        isGroup: !!msg.isGroup,
        groupName: String(msg.groupName ?? ''),
        nguoiGui: String(msg.nguoiGui ?? ''),
        guiLuc: Number.isFinite(msg.guiLuc) ? msg.guiLuc : null,   // giờ gửi thật (listener đọc từ Zalo)
        isSelf: !!msg.isSelf,
        isTest: !!msg.isTest,
        // Tin trả lời: người + chữ của tin được trích dẫn (ma = mã tin gốc trong kho, pipeline điền sau khi lưu kho)
        ...(msg.traLoi && (msg.traLoi.nguoi || msg.traLoi.chu)
            ? { traLoi: { nguoi: String(msg.traLoi.nguoi || '').slice(0, 200), chu: String(msg.traLoi.chu || '').slice(0, 500), ma: null } }
            : {})
    };
    push(state.messages, item, MAX_MESSAGES);
    bus.emit('chat', item);
    return item;
}

/** Tên đoạn chat của một tin (nhóm: tên nhóm; chat riêng: tên người) — cùng khoá với autoplan.js */
export const khoaDoanChat = m => String(m?.groupName || m?.sender || '');

/**
 * Các tin của một đoạn chat, cũ → mới: { sender, content, at }. sender là người gửi thật trong nhóm, "Tôi" với tin của mình.
 * truocId: chỉ lấy tin đến TRƯỚC tin có id này (ngữ cảnh của chính tin đó, không gồm nó).
 */
export function tinTrongDoanChat(khoa, { tuLuc = 0, truocId = null, toiDa = 30 } = {}) {
    if (!khoa) return [];
    let ds = state.messages;
    if (truocId) {
        const i = ds.findIndex(m => m.id === truocId);
        if (i >= 0) ds = ds.slice(0, i);
    }
    return ds
        .filter(m => khoaDoanChat(m) === khoa && (m.guiLuc || m.at) >= tuLuc)
        .slice(-toiDa)
        .map(m => ({ sender: m.isSelf ? 'Tôi' : (m.nguoiGui || m.sender), content: m.content, at: m.guiLuc || m.at }));
}

/**
 * Xoá tin + cảnh báo của một đoạn chat khỏi lịch sử (đoạn chat bị cấm đọc). `cungChat(ten)` cho biết một tên có phải
 * đoạn chat đó không (so sau khi chuẩn hoá — truyền từ ngoài để history.js không phụ thuộc camdoc.js).
 * @returns {number} số mục đã xoá
 */
export function xoaTheoDoanChat(cungChat) {
    const truoc = state.messages.length + state.alerts.length;
    state.messages = state.messages.filter(m => !cungChat(khoaDoanChat(m)));
    state.alerts = state.alerts.filter(a => !cungChat(a.sender));
    const xoa = truoc - state.messages.length - state.alerts.length;
    if (xoa) writer.schedule();
    return xoa;
}

/** Các đoạn chat có tin từ tuLuc: [{ chat, soTin, tinCuoiLuc }], mới nhất trước (bỏ tin thử) */
export function cacDoanChatGanDay(tuLuc = 0) {
    const map = new Map();
    for (const m of state.messages) {
        if (m.isTest || m.at < tuLuc) continue;
        const k = khoaDoanChat(m);
        const c = map.get(k) || { chat: k, soTin: 0, tinCuoiLuc: 0 };
        c.soTin++;
        c.tinCuoiLuc = Math.max(c.tinCuoiLuc, m.at);
        map.set(k, c);
    }
    return [...map.values()].sort((a, b) => b.tinCuoiLuc - a.tinCuoiLuc);
}

export function annotateMessage(id, decision) {
    const item = state.messages.find(m => m.id === id);
    if (!item) return;
    Object.assign(item, {
        urgent: !!decision.urgent,
        reason: decision.reason || '',
        source: decision.source || 'rule',
        alerted: !!decision.alerted
    });
    writer.schedule();
    bus.emit('chat-update', item);
}

/** Tin bị Zalo cắt "…" ở thanh bên → thay bằng bản đủ bot vừa đọc trong khung chat (src/docdu.js) */
export function suaNoiDungTin(id, content) {
    const item = state.messages.find(m => m.id === id);
    if (!item || !content) return null;
    item.content = String(content);
    item.daDocDu = true;
    writer.schedule();
    bus.emit('chat-update', item);
    return item;
}

/** Sửa tin bị cắt trong lịch sử khi chỉ biết đoạn chat + chữ bị cắt (đọc đủ kèm / quét lại — không có mã bản ghi) */
export function suaTinBiCatTheoChu(doanChat, chuCu, content) {
    const cu = String(chuCu || '').trim();
    if (!cu || !content) return null;
    for (let i = state.messages.length - 1; i >= 0; i--) {
        const m = state.messages[i];
        if (khoaDoanChat(m) === doanChat && !m.daDocDu && String(m.content || '').trim() === cu) return suaNoiDungTin(m.id, content);
    }
    return null;
}

export function addAlert(alert) {
    const item = {
        id: crypto.randomUUID(),
        at: Date.now(),
        sender: String(alert.sender ?? ''),
        content: String(alert.content ?? ''),
        reason: String(alert.reason ?? ''),
        source: alert.source || 'rule',
        isTest: !!alert.isTest
    };
    push(state.alerts, item, MAX_ALERTS);
    bus.emit('alert', item);
    return item;
}

export function getHistory() {
    return { messages: state.messages.slice(-150), alerts: state.alerts.slice(-100) };
}

const DUOI_CAT_RE = /(?:…|\.\.\.)\s*$/;
const boCat = (s) => String(s || '').normalize('NFC').replace(DUOI_CAT_RE, '').replace(/\s+/g, ' ').trim();

/**
 * Đánh dấu tin trong lịch sử giao diện (tin gần nhất cùng đoạn chat + cùng nội dung, chịu được trường hợp một bên
 * bị cắt "…" còn bên kia là bản đủ): `thuHoi` (người gửi thu hồi), `luaDao` (lý do nghi lừa đảo). Trả về tin đã sửa (hoặc null).
 */
export function danhDauTinLichSu({ doanChat, noiDung, guiLuc = null }, them) {
    const chat = chuanTenChat(doanChat);
    const nd = String(noiDung || '').trim();
    const b = boCat(nd);
    const ndCat = DUOI_CAT_RE.test(nd);
    for (let i = state.messages.length - 1; i >= 0; i--) {
        const m = state.messages[i];
        if (chuanTenChat(khoaDoanChat(m)) !== chat) continue;
        const mc = String(m.content || '').trim();
        let khop = mc === nd;
        if (!khop) {
            const a = boCat(mc);
            khop = !!a && !!b && (
                a === b ||
                ((ndCat || DUOI_CAT_RE.test(mc)) && Math.min(a.length, b.length) >= 2 && (a.startsWith(b) || b.startsWith(a)))
            );
        }
        if (!khop) continue;
        if (guiLuc && m.guiLuc && Math.abs(m.guiLuc - guiLuc) > 120000) continue;
        Object.assign(m, them);
        writer.schedule();
        bus.emit('chat-update', m);
        return m;
    }
    return null;
}
