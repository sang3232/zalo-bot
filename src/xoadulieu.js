import fs from 'fs';
import { chuanTenChat } from './camdoc.js';
import { xoaTinDoanChat } from './kho.js';
import { xoaTheoDoanChat } from './history.js';
import { listGhiNho, xoaGhiNho } from './ghinho.js';
import { logger, LOG_FILES } from './logger.js';

/**
 * Chủ nhân bấm "Xoá dữ liệu cũ" của một đoạn chat trong danh sách cấm đọc: xoá tin trong kho, lịch sử giao diện,
 * ghi nhớ đoạn chat, và các dòng log nhắc tới đoạn chat đó (dòng tin nhắn + dòng nối tiếp của tin nhiều dòng,
 * dòng hệ thống có tên đoạn chat, khối cảnh báo trong alerts.log). Công việc KHÔNG bị xoá (là việc của Chủ nhân).
 */

const DAU_DONG_LOG = /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] /;

/** Bỏ các dòng của đoạn chat khỏi app.log (ghi qua file tạm rồi đổi tên) */
function locAppLog(file, ten) {
    if (!fs.existsSync(file)) return 0;
    const dong = fs.readFileSync(file, 'utf-8').split(/\r?\n/);
    const k = chuanTenChat(ten);
    const giu = [];
    let boTiep = false;   // đang bỏ một tin nhiều dòng
    let bo = 0;
    for (const l of dong) {
        if (!DAU_DONG_LOG.test(l)) {
            if (boTiep) { bo++; continue; }
            giu.push(l);
            continue;
        }
        boTiep = false;
        const tin = l.match(/\[TIN NHẮN\] 💬 (.*?)(?: \[Nhóm: (.*?)\])?: /u);
        const oChat = tin && /^Tôi \(ở (.*)\)$/u.exec(tin[1]);
        const cuaChat = tin && (chuanTenChat(tin[2] || '') === k || chuanTenChat(tin[1]) === k || chuanTenChat(tin[1]).startsWith(`${k} (`)
            || (oChat && chuanTenChat(oChat[1]) === k));
        if (cuaChat || l.includes(ten)) {
            bo++;
            boTiep = !!cuaChat;
            continue;
        }
        giu.push(l);
    }
    if (bo) {
        fs.writeFileSync(`${file}.tmp`, giu.join('\n'), 'utf-8');
        fs.renameSync(`${file}.tmp`, file);
    }
    return bo;
}

/** Bỏ các khối cảnh báo của đoạn chat khỏi alerts.log (khối ngăn bằng dòng trống) */
function locAlertsLog(file, ten) {
    if (!fs.existsSync(file)) return 0;
    const khoi = fs.readFileSync(file, 'utf-8').split(/\r?\n\r?\n/);
    const k = chuanTenChat(ten);
    const giu = khoi.filter(b => {
        const m = b.match(/👤 Người gửi\s*:\s*(.*)/u);
        return !(m && chuanTenChat(m[1]) === k) && !b.includes(ten);
    });
    const bo = khoi.length - giu.length;
    if (bo) {
        fs.writeFileSync(`${file}.tmp`, giu.join('\n\n'), 'utf-8');
        fs.renameSync(`${file}.tmp`, file);
    }
    return bo;
}

/** @returns {{ kho: number, lichSu: number, ghiNho: number, dongLog: number, canhBao: number }} */
export function xoaDuLieuDoanChat(ten) {
    const s = String(ten ?? '').trim();
    if (!s) throw new Error('Thiếu tên đoạn chat');
    const k = chuanTenChat(s);
    const kq = { kho: 0, lichSu: 0, ghiNho: 0, dongLog: 0, canhBao: 0 };
    kq.kho = xoaTinDoanChat(s);
    kq.lichSu = xoaTheoDoanChat(x => chuanTenChat(x) === k);
    for (const g of listGhiNho().daCo) {
        if (chuanTenChat(g.chat) === k) {
            xoaGhiNho(g.chat);
            kq.ghiNho++;
        }
    }
    try {
        kq.dongLog = locAppLog(LOG_FILES.app, s);
        kq.canhBao = locAlertsLog(LOG_FILES.alerts, s);
    } catch (e) {
        logger.warn(`[Cấm đọc] Chưa lọc được log (file đang mở?): ${e.message}`);
    }
    // Không ghi tên đoạn chat vào log (vừa xoá xong)
    logger.info(`[Cấm đọc] Đã xoá dữ liệu cũ của một đoạn chat: ${kq.kho} tin trong kho, ${kq.lichSu} mục lịch sử, ${kq.ghiNho} ghi nhớ, ${kq.dongLog} dòng log, ${kq.canhBao} khối cảnh báo`);
    return kq;
}
