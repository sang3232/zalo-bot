import crypto from 'crypto';
import { loadConfig, classifyMessage, checkCooldown, markCooldown, isWithinAlertSchedule } from './filter.js';
import { analyzeMessage, getApiKey } from './ai.js';
import { raiseAlert } from './alerter.js';
import { createTask } from './tasks.js';
import { addMessage, annotateMessage, khoaDoanChat, tinTrongDoanChat } from './history.js';
import { ghiNhanTin } from './autoplan.js';
import { luuTin, danhDauDanhGia } from './kho.js';
import { biCamDoc, demBoQua } from './camdoc.js';
import { logger } from './logger.js';
import { xetTheoDoi } from './bantin.js';
import { kiemTraLuaDao } from './luadao.js';

// Kho tin nhắn (src/kho.js) chỉ là phần thêm: lỗi kho không được làm hỏng luồng báo động
function luuKho(msg, record) {
    try {
        return luuTin(msg, { nhanLuc: record.at });
    } catch (e) {
        logger.warn(`[Kho] Không lưu được tin: ${e.message}`);
        return null;
    }
}

function ghiKetQua(record, maKho, decision) {
    annotateMessage(record.id, decision);
    try {
        danhDauDanhGia(maKho, decision);
    } catch (e) {
        logger.warn(`[Kho] Không ghi được kết quả xét tin: ${e.message}`);
    }
}

function nowAsDue() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Lịch tự động (file / ảnh / đoạn hội thoại có hẹn → GLM → công việc). Chạy nền, lỗi không làm hỏng luồng báo động.
function lichTuDong(msg) {
    try {
        ghiNhanTin(msg);
    } catch (e) {
        logger.error('[Lịch] Lỗi ghi nhận tin nhắn', e.message);
    }
}

const MEDIA_RE = /^\[?(?:hình ảnh|\d+ hình ảnh|ảnh|sticker|video|gif|file|tệp tin|link|liên kết|tin nhắn thoại|cuộc gọi[^\]]*)\]?$/i;

// Tin chỉ có ảnh / file, không kèm chữ (chữ xem trước của Zalo, hoặc tên + dung lượng file)
function laChiTep(msg) {
    const nd = String(msg.content || '').replace(/(\s*\n\s*\d{1,2}:\d{2})+\s*$/, '').trim();
    if (!nd) return !!(msg.soAnh || msg.file);
    if (MEDIA_RE.test(nd)) return true;
    if (msg.file) return !nd.replace(msg.file.ten || '', '').replace(msg.file.dungLuong || '', '').trim();
    return /^(?:\[(?:file|tệp)\]\s*)?[^\n]{1,200}\.(?:pdf|docx?|xlsx?|pptx?|txt|csv|zip|rar|7z|png|jpe?g|webp|mp4)$/iu.test(nd);
}

/**
 * Tin vụn: chỉ là ảnh / sticker / @nhắc tên, hoặc ≤ 2 chữ ngắn không có số ("ok", "haha", "dạ cô").
 * Không trùng từ khóa / VIP thì không gọi AI cho tin này (tiết kiệm lượt gọi).
 */
export function laTinVun(content) {
    const s = String(content || '').trim();
    if (!s || MEDIA_RE.test(s)) return true;
    const tu = s.split(/\s+/);
    if (tu.every(t => t.startsWith('@'))) return true;
    return tu.length <= 2 && s.length <= 12 && !/\d/.test(s);
}

function safeCreateTask(input, source) {
    try {
        return createTask(input, source);
    } catch (e) {
        logger.warn(`[Công việc] Không tạo được công việc: ${e.message}`);
        return null;
    }
}

/**
 * Xử lý một tin nhắn mới: lưu lịch sử → bộ lọc từ khóa/VIP → AI (nếu bật) → tạo công việc → báo động
 * @param {{ sender: string, content: string, isGroup?: boolean, groupName?: string, isSelf?: boolean, isTest?: boolean }} msg
 */
export async function handleMessage(msg) {
    const config = loadConfig();
    // Đoạn chat cấm đọc (src/camdoc.js): bỏ ngay — không log, không lịch sử / kho, không AI, không lịch, không báo động
    if (!msg.isTest && biCamDoc(khoaDoanChat(msg), config)) {
        demBoQua();
        return { urgent: false, reason: 'Đoạn chat nằm trong danh sách cấm đọc', source: 'rule', task: null, alerted: false, blocked: true };
    }
    const record = addMessage(msg);
    const maKho = luuKho(msg, record);
    const nguoi = msg.nguoiGui && msg.nguoiGui !== msg.sender ? ` (${msg.nguoiGui})` : '';
    logger.message(`${msg.isTest ? '[THỬ] ' : ''}${msg.sender}${nguoi}`, msg.content, msg.isGroup, msg.groupName);
    try {
        xetTheoDoi(msg, maKho);   // theo dõi chủ đề (bantin.js): tin khớp → báo ngay
    } catch (e) {
        logger.warn(`[Theo dõi] Lỗi: ${e.message}`);
    }
    let luaDao = null;
    try {
        luaDao = kiemTraLuaDao(msg, maKho);   // tin nghi lừa đảo / thông báo giải tán nhóm giả → báo (luadao.js)
    } catch (e) {
        logger.warn(`[Lừa đảo] Lỗi khi xét tin: ${e.message}`);
    }

    const decision = { urgent: false, reason: '', source: 'rule', task: null, alerted: false, coolingDown: false, outsideSchedule: false };
    if (luaDao) decision.luaDao = luaDao.lyDo;

    if (msg.isSelf && config.ignoreOwnMessages) {
        // Tin của mình không báo động, nhưng vẫn lên lịch được ("mai 9h khám răng" gửi vào My Documents)
        lichTuDong(msg);
        decision.reason = 'Tin do chính bạn gửi (đã bỏ qua)';
        ghiKetQua(record, maKho, decision);
        return decision;
    }

    // Ảnh / file gửi vào chat của chính mình (My Documents) là gửi cho bot đọc, không phải báo động (VIP chỉ áp cho chữ)
    if (msg.kenhCuaToi && !msg.isTest && laChiTep(msg)) {
        lichTuDong(msg);   // autoplan: lấy ảnh / tải file rồi đọc (kho file báo khi xong)
        decision.reason = 'Ảnh / file gửi vào chat của chính bạn — bot đọc nội dung, không báo động';
        ghiKetQua(record, maKho, decision);
        return decision;
    }

    const rule = classifyMessage(msg, config);
    decision.urgent = rule.isUrgent;
    decision.reason = rule.reason;

    // Phạm vi AI: "all" = mọi tin mới, "keywords" = chỉ tin đã trùng từ khóa / VIP
    const vun = !rule.isUrgent && config.ai?.skipTrivial !== false && laTinVun(msg.content);
    const wantsAi = config.ai?.enabled && getApiKey() && (config.ai.scope === 'all' || rule.isUrgent) && !vun;
    // Ngữ cảnh: các tin ngay trước tin này trong cùng đoạn chat (kể cả tin của mình), để AI hiểu đùa / thật
    const soTin = config.ai?.contextMessages ?? 6;
    const nguCanh = wantsAi && soTin > 0
        ? tinTrongDoanChat(khoaDoanChat(msg), { truocId: record.id, tuLuc: Date.now() - (config.ai.contextMinutes ?? 30) * 60000, toiDa: soTin })
        : [];
    const ai = wantsAi ? await analyzeMessage({ ...msg, nguCanh }, config) : null;
    // Sau AI: việc AI tạo từ tin lẻ có trước, lịch tự động (ghép cả đoạn hội thoại) bỏ việc trùng với nó
    lichTuDong(msg);

    // VIP luôn được báo động; còn lại AI quyết định (giảm báo nhầm kiểu "Alo các bạn ơi")
    if (ai && !rule.matchedVip) {
        decision.urgent = ai.urgent;
        decision.reason = `🤖 ${ai.reason || (ai.urgent ? 'AI đánh giá là khẩn cấp' : 'AI đánh giá là tin bình thường')}`;
        decision.source = 'ai';
    }

    // Nguồn của công việc: đoạn chat, người gửi thật, giờ gửi, tin gốc (soanviec.js đọc lại hội thoại quanh tin này)
    const source = {
        sender: String(msg.sender ?? '').slice(0, 200),
        chat: khoaDoanChat(msg).slice(0, 200),
        group: msg.isGroup ? String(msg.groupName || '').slice(0, 200) : '',
        nguoiGui: String(msg.nguoiGui || '').slice(0, 200),
        luc: msg.guiLuc || record.at,
        content: String(msg.content ?? '').slice(0, 500),
        dedupeKey: crypto.createHash('md5').update(`${msg.sender}:::${msg.content}`).digest('hex'),
        isTest: !!msg.isTest
    };

    if (ai?.task) decision.task = safeCreateTask(ai.task, { type: 'zalo', ...source });

    if (decision.urgent) {
        if (!isWithinAlertSchedule(config)) {
            decision.outsideSchedule = true;
            logger.info(`🌙 [Ngoài khung giờ cảnh báo] ${decision.reason}`);
        } else {
            const cooldown = checkCooldown(msg, config);
            if (cooldown.coolingDown) {
                decision.coolingDown = true;
                logger.info(`⏳ [Cooldown] ${decision.reason} (còn ${cooldown.remainingSeconds}s)`);
            } else {
                markCooldown(cooldown.key);
                raiseAlert({ sender: msg.sender, content: msg.content, reason: decision.reason, source: decision.source, isTest: !!msg.isTest });
                decision.alerted = true;

                if (config.autoTaskFromAlerts && !decision.task) {
                    decision.task = safeCreateTask({
                        title: `Xử lý tin khẩn từ ${msg.sender}`.slice(0, 200),
                        note: String(msg.content ?? '').slice(0, 2000),
                        due: nowAsDue(),
                        priority: 'high'
                    }, { type: 'alert', ...source });
                }
            }
        }
    }

    ghiKetQua(record, maKho, decision);
    return decision;
}
