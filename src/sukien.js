import { listTasks, deleteTask } from './tasks.js';
import { khoangThoiGianViec, moTaKhoangDue, coNhanConKhacNhau } from './lich.js';
import { loadConfig } from './config.js';
import { bus } from './bus.js';
import { logger } from './logger.js';
import { guiYuyuko } from './yuyuko.js';
import { tuKhoa } from './tailieu.js';
import { chuanHoaVanBan } from './ngunghia.js';
import { chuanTenChat } from './camdoc.js';
import { khoaDoanChat } from './history.js';

/**
 * Quản lý vòng đời và tự động dọn dẹp / xoá sự kiện đã kết thúc:
 * 1. daKetThuc: Kiểm tra sự kiện đã kết thúc theo giờ/ngày kết thúc hoặc xác nhận hoàn thành
 * 2. quetVaXoaSuKienKetThuc: Quét và xoá toàn bộ sự kiện đã kết thúc
 * 3. xuLyTinNhanSuKienKetThuc: Nhận diện tin nhắn thông báo sự kiện đã kết thúc và tự động xoá
 * 4. khoiDongTuDongXoaSuKien: Chạy đồng hồ định kỳ tự động dọn dẹp sự kiện đã kết thúc
 */

const TICK_MS = 30 * 1000;
let dongHo = null;

export const KET_THUC_RE = /(?<![\p{L}\p{N}])(?:đã kết thúc|da ket thuc|kết thúc rồi|ket thuc roi|kết thúc xong|ket thuc xong|vừa kết thúc|vua ket thuc|chính thức kết thúc|chinh thuc ket thuc|bế mạc rồi|be mac roi|đã bế mạc|da be mac|tan họp rồi|tan hop roi|tan họp|tan hop|tan rồi|tan roi|đã diễn ra xong|da dien ra xong|diễn ra xong rồi|dien ra xong roi|kết thúc tốt đẹp|ket thuc tot dep|đã hoàn tất|da hoan tat|hoàn tất rồi|hoan tat roi)(?![\p{L}\p{N}])/iu;
export const PHU_DINH_KET_THUC_RE = /(?<![\p{L}\p{N}])(?:chưa|chua|không|khong|hoãn|hoan|chưa thể|chua the)\s+(?:kết thúc|ket thuc|bế mạc|be mac|tan|xong)/iu;

const pad = n => String(n).padStart(2, '0');
const moTaLuc = ms => {
    const d = new Date(ms);
    return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
};

/**
 * Kiểm tra xem một công việc / sự kiện đã kết thúc hay chưa
 * @param {object} task Công việc cần kiểm tra
 * @param {Date} [now=new Date()] Thời điểm hiện tại
 * @param {object} [cfg={}] Tuỳ chọn cấu hình tuDongXoaSuKienKetThuc
 * @returns {{ ketThuc: boolean, lyDo?: string, endMs?: number }}
 */
export function daKetThuc(task, now = new Date(), cfg = {}) {
    if (!task || !task.due) return { ketThuc: false };
    if (task.source?.isTest) return { ketThuc: false };
    if (task.source?.type === 'holiday' && !cfg.xoaNgayLe) return { ketThuc: false };

    const k = khoangThoiGianViec(task);
    if (!k) return { ketThuc: false };

    const nowMs = now.getTime();

    // 1. Nếu sự kiện đã được đánh dấu xong/hoàn thành và thời gian bắt đầu đã đến/qua
    if (task.status === 'done' && nowMs >= k.startMs) {
        return {
            ketThuc: true,
            lyDo: `Đã hoàn thành / đánh dấu xong (${moTaKhoangDue(task)})`,
            endMs: k.endMs || k.startMs
        };
    }

    // 2. Tính thời điểm kết thúc chính xác của sự kiện
    let eventEndMs;
    if (k.dueEnd) {
        // Có dải kết thúc rõ ràng
        eventEndMs = k.endMs;
    } else if (k.coGio) {
        // Có giờ bắt đầu nhưng không ghi giờ kết thúc
        // Áp dụng thời lượng mặc định (mặc định 60 phút)
        const thoiLuongPhut = Number(cfg.thoiLuongMacDinhPhut) || 60;
        eventEndMs = k.startMs + (thoiLuongPhut * 60000);
    } else {
        // Sự kiện cả ngày: kết thúc vào 23:59:59 của ngày đó
        eventEndMs = k.endMs;
    }

    // Đệm thời gian sau khi kết thúc mới xoá (mặc định 0 phút - xoá ngay khi kết thúc)
    const demQuaMs = (Number(cfg.demQuaPhut) || 0) * 60000;
    if (nowMs >= eventEndMs + demQuaMs) {
        return {
            ketThuc: true,
            lyDo: `Đã qua thời gian kết thúc lúc ${moTaLuc(eventEndMs)}`,
            endMs: eventEndMs
        };
    }

    return { ketThuc: false, endMs: eventEndMs };
}

/**
 * Xoá một sự kiện đã kết thúc và phát thông báo lên hệ thống
 */
export function xoaSuKienKetThuc(task, lyDo = 'Đã kết thúc', cfg = {}) {
    if (!task || !task.id) return null;
    const ten = task.title;
    const khi = moTaKhoangDue(task);
    try {
        const { deletedIds } = deleteTask(task.id, { xoaViecCon: true });
        logger.info(`[Sự kiện] 🗑️ Tự động xoá sự kiện đã kết thúc: "${ten}" (${khi}) — ${lyDo}`);
        bus.emit('notice', {
            kind: 'task-deleted',
            title: `🗑️ Tự động xoá sự kiện đã kết thúc: ${ten}`,
            body: `${khi}${lyDo ? ` — ${lyDo}` : ''}`,
            taskId: task.id,
            at: Date.now()
        });
        if (cfg.baoYuyuko !== false) {
            guiYuyuko('thong_bao', {
                noi_dung: `Chủ nhân ơi, sự kiện "${ten}" (${khi}) đã kết thúc nên Yuyuko đã tự động dọn dẹp xoá khỏi lịch rồi nha!`
            });
        }
        return { id: task.id, title: ten, deletedIds };
    } catch (e) {
        logger.error(`[Sự kiện] Không thể xoá sự kiện "${ten}":`, e.message);
        return null;
    }
}

/**
 * Quét toàn bộ công việc và xoá các sự kiện đã kết thúc theo thời gian
 */
export function quetVaXoaSuKienKetThuc(now = new Date(), config = loadConfig()) {
    const cfg = config.tuDongXoaSuKienKetThuc || {};
    if (cfg.enabled === false || cfg.xoaKhiQuaGio === false) {
        return { daXoa: [] };
    }

    const tasks = listTasks();
    const daXoa = [];

    for (const t of tasks) {
        const check = daKetThuc(t, now, cfg);
        if (check.ketThuc) {
            const res = xoaSuKienKetThuc(t, check.lyDo, cfg);
            if (res) daXoa.push(res);
        }
    }

    return { daXoa };
}

/**
 * Nhận diện tin nhắn thông báo sự kiện đã kết thúc và tự động xoá
 * @param {object} msg Tin nhắn Zalo
 * @param {Array} [tasks=listTasks()] Danh sách công việc
 * @param {object} [config=loadConfig()] Cấu hình
 * @returns {object|null} Thông tin sự kiện đã xoá hoặc null
 */
export function xuLyTinNhanSuKienKetThuc(msg, tasks = listTasks(), config = loadConfig()) {
    const cfg = config.tuDongXoaSuKienKetThuc || {};
    if (cfg.enabled === false || cfg.xoaKhiTinNhanBaoKetThuc === false) return null;
    if (!msg || !msg.content || msg.isSelf) return null;

    const raw = String(msg.content).trim();
    if (!raw || /\?\s*$/.test(raw)) return null; // Câu hỏi kết thúc chưa? -> không xoá
    if (PHU_DINH_KET_THUC_RE.test(raw)) return null; // Chưa kết thúc -> không xoá
    if (!KET_THUC_RE.test(raw)) return null;

    const msgTk = tuKhoa(raw);
    if (msgTk.size < 1) return null;

    const chatKey = chuanTenChat(khoaDoanChat(msg));
    const nguoi = String(msg.nguoiGui || msg.sender || '').trim();

    const candidates = tasks
        .filter(t => t.source?.type !== 'holiday' && !t.source?.isTest)
        .map(t => {
            const tTk = tuKhoa(t.title);
            if (!tTk.size) return null;
            if (coNhanConKhacNhau(t.title, raw)) return null;

            let hits = 0;
            for (const w of tTk) if (msgTk.has(w)) hits++;
            const ratio = hits / tTk.size;
            const tChat = chuanTenChat(t.source?.chat || t.source?.group || t.source?.sender || '');
            const sameChat = !chatKey || !tChat || tChat === chatKey;

            // Nếu cùng chat thì cần ít từ khoá hơn, khác chat thì cần khớp cao
            if (!sameChat && (ratio < 0.6 || hits < 3)) return null;
            if (hits < 1 || (tTk.size > 2 && hits < 2)) return null;

            const score = hits * 3 + ratio * 10 + (sameChat ? 2 : 0);
            return { t, score, hits, ratio };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

    const best = candidates[0]?.t;
    if (!best) return null;

    const lyDo = `Tin nhắn từ ${nguoi || khoaDoanChat(msg)} báo đã kết thúc: “${raw.slice(0, 120)}”`;
    const res = xoaSuKienKetThuc(best, lyDo, cfg);
    return res ? { ...res, task: best, lyDo } : null;
}

/**
 * Khởi động bộ quét tự động xoá sự kiện đã kết thúc
 */
export function khoiDongTuDongXoaSuKien(opts = {}) {
    if (dongHo) clearInterval(dongHo);

    const tick = () => {
        try {
            quetVaXoaSuKienKetThuc();
        } catch (e) {
            logger.error('[Sự kiện] Lỗi quét dọn dẹp sự kiện đã kết thúc:', e.message);
        }
    };

    // Chạy ngay khi khởi động
    tick();

    dongHo = setInterval(tick, opts.tickMs || TICK_MS);
    dongHo.unref?.();

    return {
        stop() {
            if (dongHo) {
                clearInterval(dongHo);
                dongHo = null;
            }
        }
    };
}
