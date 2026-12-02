import crypto from 'crypto';
import { loadConfig, classifyMessage, checkCooldown, markCooldown, isWithinAlertSchedule } from './filter.js';
import { analyzeMessage, getApiKey } from './ai.js';
import { raiseAlert } from './alerter.js';
import { createTask, listTasks, updateTask } from './tasks.js';
import { addMessage, annotateMessage, khoaDoanChat, tinTrongDoanChat } from './history.js';
import { ghiNhanTin, luuAnhNhanh, nangCapAnh } from './autoplan.js';
import { luuTin, danhDauDanhGia, layTin } from './kho.js';
import { biCamDoc, chuanTenChat, demBoQua } from './camdoc.js';
import { logger } from './logger.js';
import { xetTheoDoi } from './bantin.js';
import { kiemTraLuaDao } from './luadao.js';
import { laTinBiCat, layBanDu } from './docdu.js';
import { tuKhoa } from './tailieu.js';
import { chuanHoaVanBan } from './ngunghia.js';
import { coNhanConKhacNhau } from './lich.js';
import { phanTichTinHieuDua } from './tinhieudua.js';
import { listHoSo } from './hoso.js';
import { layGhiNho } from './ghinho.js';
import { xuLyTinNhanSuKienKetThuc } from './sukien.js';
import { bus } from './bus.js';
import { localAiDangBat, coDauHieuKhanMoRong, quyetDinhAiChoTin, themVaoHangDoiBu, dangKyXuLyTinBu } from './localai.js';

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

function laDaThuHoi(maKho) {
    if (!maKho) return false;
    try { return !!layTin(maKho)?.thuHoiLuc; } catch { return false; }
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

const XONG_RE = /\b(?:da xong|xong roi|xong hoan toan|da hoan thanh|hoan thanh roi|hoan thanh xong|da chot xong|chot xong roi|chot xong du|da nop du|da dong du|khong nhan them)\b/;
const CHUA_XONG_RE = /\b(?:chua xong|chua hoan thanh|chua chot|xong chua|chot chua|hoan thanh chua|du kien|sap xong|gan xong|se xong|se chot|con thieu|con sot)\b/;

/**
 * Rule offline: khi tin nhắn xác nhận rõ ràng một đầu việc / khâu đã xong ("... đã XONG hoàn toàn", "... đã CHỐT XONG")
 * → tự đóng công việc khớp nhất (không chờ AI / khi tắt AI). Không chạm việc hỏi ("xong chưa?"), dự kiến, hay đã xong rồi.
 */
export function thuDongViecHoanThanh(msg) {
    if (!msg || !msg.content || msg.isSelf || laChiTep(msg)) return null;
    const raw = String(msg.content).trim();
    if (!raw || /\?\s*$/.test(raw)) return null;
    const norm = chuanHoaVanBan(raw);
    if (!norm || CHUA_XONG_RE.test(norm) || !XONG_RE.test(norm)) return null;

    const msgTk = tuKhoa(raw);
    if (msgTk.size < 2) return null;
    const chatKey = chuanTenChat(khoaDoanChat(msg));
    const nguoi = String(msg.nguoiGui || msg.sender || '').trim();

    const scored = listTasks()
        .filter(t => t.status !== 'done' && !String(t.title).startsWith('❌'))
        .map(t => {
            const titleNorm = chuanHoaVanBan(t.title);
            const tTk = tuKhoa(t.title);
            if (!tTk.size) return null;
            if (coNhanConKhacNhau(t.title, raw)) return null;
            let hits = 0;
            for (const w of tTk) if (msgTk.has(w)) hits++;
            const ratio = hits / tTk.size;
            const tChat = chuanTenChat(t.source?.chat || t.source?.group || t.source?.sender || '');
            const sameChat = !chatKey || !tChat || tChat === chatKey;
            if (!sameChat && (ratio < 0.75 || hits < 4)) return null;
            if (hits < 3 || ratio < 0.55) return null;
            const primaryBonus = /^nhac\b/.test(titleNorm) ? 0 : 1.5;
            const score = hits * 2 + ratio * 10 + primaryBonus + (sameChat ? 1.5 : 0);
            return { t, score, hits, ratio };
        })
        .filter(Boolean)
        .sort((a, b) => b.score - a.score);

    const best = scored[0]?.t;
    if (!best) return null;
    const updated = updateTask(best.id, {
        status: 'done',
        note: `${best.note || ''}\n✅ Đã xong theo tin từ ${nguoi || khoaDoanChat(msg)}: “${raw.slice(0, 140)}”`.trim().slice(0, 2000)
    });
    bus.emit('notice', {
        kind: 'task-done',
        title: `✅ Tự đóng việc đã xong: ${updated.title}`,
        body: `${nguoi || khoaDoanChat(msg)}: ${raw.slice(0, 120)}`,
        taskId: updated.id,
        at: Date.now()
    });
    logger.info(`[Công việc] ✅ Tự đóng "${updated.title}" theo tin xác nhận từ ${nguoi || khoaDoanChat(msg)}`);
    return updated;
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
    if (maKho) record.maKho = maKho;
    if (maKho && record.traLoi) {
        try { record.traLoi.ma = layTin(maKho)?.traLoi?.ma ?? null; } catch { /* kho lỗi: chỉ thiếu liên kết */ }
    }
    // Chụp ảnh trong khung chat NGAY ở 0ms (trước AI / thu hồi / autoSchedule) rồi nâng cấp nét ở 2.5s nếu chưa bị thu hồi
    if (!msg.isTest && msg.kind === 'chat' && Number(msg.soAnh) > 0 && msg.msgId) {
        luuAnhNhanh(msg, { maKho, recordId: record.id })
            .then((saved) => {
                if (saved && !(config.autoSchedule?.enabled && config.autoSchedule?.ocrInlineImages)) {
                    const timer = setTimeout(() => {
                        nangCapAnh(msg, saved, { recordId: record.id }).catch(() => {});
                    }, 2500);
                    timer.unref?.();
                }
            })
            .catch(e => logger.warn(`[Ảnh] Lỗi chụp ảnh tức thì: ${e.message}`));
    }
    // Dòng xem trước bị Zalo cắt "…" → bot mở chat lấy bản đủ (src/docdu.js) rồi mới xét. Tin trùng từ khoá khẩn thì
    // không chờ (báo ngay bằng bản bị cắt); kho vẫn được sửa khi có bản đủ.
    let daThuHoiSom = false;
    if (laTinBiCat(msg)) {
        const khanSom = classifyMessage(msg, config).isUrgent;
        const cho = layBanDu(msg, { maKho, recordId: record.id, choMs: khanSom ? 0 : undefined });
        const du = khanSom ? null : await cho;
        if (du) msg = { ...msg, content: du, daDocDu: true };
        if (!khanSom && laDaThuHoi(maKho)) daThuHoiSom = true;
    }
    const nguoi = msg.nguoiGui && msg.nguoiGui !== msg.sender ? ` (${msg.nguoiGui})` : '';
    logger.message(`${msg.isTest ? '[THỬ] ' : ''}${msg.sender}${nguoi}`, msg.content, msg.isGroup, msg.groupName);
    if (daThuHoiSom) {
        const decision = { urgent: false, reason: 'Tin nhắn đã bị thu hồi trước khi đọc đủ', source: 'rule', task: null, alerted: false, coolingDown: false, outsideSchedule: false, recalled: true };
        ghiKetQua(record, maKho, decision);
        return decision;
    }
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
    const aiKhaDung = !!getApiKey() || localAiDangBat(config);
    const wantsAi = config.ai?.enabled && aiKhaDung && (config.ai.scope === 'all' || rule.isUrgent) && !vun;
    // Ngữ cảnh: các tin ngay trước tin này trong cùng đoạn chat (kể cả tin của mình), để AI hiểu đùa / thật
    const soTin = config.ai?.contextMessages ?? 6;
    const nguCanh = wantsAi && soTin > 0
        ? tinTrongDoanChat(khoaDoanChat(msg), { truocId: record.id, tuLuc: Date.now() - (config.ai.contextMinutes ?? 30) * 60000, toiDa: soTin })
        : [];
    const isUrgentHint = rule.isUrgent || !!luaDao || coDauHieuKhanMoRong(msg.content);
    let ai = null;
    if (wantsAi) {
        if (!localAiDangBat(config)) {
            ai = await analyzeMessage({ ...msg, nguCanh }, config);
        } else {
            const qd = await quyetDinhAiChoTin({ isUrgentHint }, config);
            if (qd.mode === 'queue') {
                themVaoHangDoiBu({ msg: { ...msg, recordId: record.id, maKho }, nguCanh });
                decision.deferredLocalAi = true;
                decision.reason = decision.reason
                    ? `${decision.reason} (⏳ xếp hàng chờ Bonsai: ${qd.reasons[0]?.label || 'tạm dừng'})`
                    : `⏳ Đã xếp hàng chờ Bonsai (${qd.reasons[0]?.label || 'tạm dừng'})`;
            } else {
                const liveCfg = loadConfig();
                if (liveCfg.ai?.enabled) {
                    ai = await analyzeMessage({ ...msg, nguCanh, _aiRoute: qd.mode, _isUrgentHint: isUrgentHint }, liveCfg);
                }
            }
        }
    }
    if (laDaThuHoi(maKho)) {
        decision.urgent = false;
        decision.alerted = false;
        decision.recalled = true;
        decision.reason = 'Tin nhắn đã bị thu hồi trong lúc đang phân tích';
        ghiKetQua(record, maKho, decision);
        return decision;
    }
    // Sau AI: việc AI tạo từ tin lẻ có trước, lịch tự động (ghép cả đoạn hội thoại) bỏ việc trùng với nó
    lichTuDong(msg);
    const daXoaSk = xuLyTinNhanSuKienKetThuc(msg);
    if (daXoaSk) decision.deletedTask = daXoaSk.task;
    const daDong = daXoaSk ? null : thuDongViecHoanThanh(msg);
    if (daDong) decision.closedTask = daDong;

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

    if (ai?.task) {
        const jokeFilter = config.autoSchedule?.jokeFilter || 'balanced';
        let boQuaTaskDua = false;
        if (jokeFilter !== 'off') {
            let hoSoList = [];
            try { hoSoList = listHoSo({ loai: 'nguoi' }); } catch { /* kho chưa mở */ }
            const gn = layGhiNho(khoaDoanChat(msg));
            const th = phanTichTinHieuDua(msg.content, {
                nguoiGui: msg.nguoiGui || msg.sender,
                doanChat: khoaDoanChat(msg),
                luc: msg.guiLuc || record.at,
                hoSoList,
                ghiNhoLuuY: gn?.luuY || ''
            });
            if (th.coNgayVoLy || (!th.coPivotingThat && th.mucDo === 'chac_chan')) {
                boQuaTaskDua = true;
                logger.info(`[Công việc] Bỏ qua task từ câu đùa/vô lý (${th.tomTat}): "${ai.task.title}"`);
            } else if (!msg.isTest && th.nenTranhTaoSom && config.autoSchedule?.enabled && config.autoSchedule?.scheduleFromText !== false) {
                // Nhường cho autoplan (đợi hội thoại ngớt 60s) để thấy các tin phản hồi / vạch trần đùa phía sau
                boQuaTaskDua = true;
                logger.info(`[Công việc] Tạm nhường autoplan xét cả hội thoại (${th.tomTat}): "${ai.task.title}"`);
            }
        }
        if (!boQuaTaskDua) decision.task = safeCreateTask(ai.task, { type: 'zalo', ...source });
    }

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

function taoSourceTuMsg(msg) {
    return {
        sender: String(msg.sender ?? '').slice(0, 200),
        chat: khoaDoanChat(msg).slice(0, 200),
        group: msg.isGroup ? String(msg.groupName || '').slice(0, 200) : '',
        nguoiGui: String(msg.nguoiGui || '').slice(0, 200),
        luc: msg.guiLuc || Date.now(),
        content: String(msg.content ?? '').slice(0, 500),
        dedupeKey: crypto.createHash('md5').update(`${msg.sender}:::${msg.content}`).digest('hex'),
        isTest: false
    };
}

function nenBoQuaTaskDua(msg, taskTitle, config) {
    const jokeFilter = config.autoSchedule?.jokeFilter || 'balanced';
    if (jokeFilter === 'off') return false;
    let hoSoList = [];
    try { hoSoList = listHoSo({ loai: 'nguoi' }); } catch { /* kho chưa mở */ }
    const gn = layGhiNho(khoaDoanChat(msg));
    const th = phanTichTinHieuDua(msg.content, {
        nguoiGui: msg.nguoiGui || msg.sender,
        doanChat: khoaDoanChat(msg),
        luc: msg.guiLuc || Date.now(),
        hoSoList,
        ghiNhoLuuY: gn?.luuY || ''
    });
    if (th.coNgayVoLy || (!th.coPivotingThat && th.mucDo === 'chac_chan')) {
        logger.info(`[Công việc] Bỏ qua task từ câu đùa/vô lý (${th.tomTat}): "${taskTitle}"`);
        return true;
    }
    return false;
}

dangKyXuLyTinBu(async (loItems) => {
    const cfg = loadConfig();
    if (!cfg.ai?.enabled || !localAiDangBat(cfg)) return { createdTasks: 0 };
    const kqList = await Promise.all(loItems.map(it =>
        analyzeMessage({ ...it.msg, nguCanh: it.nguCanh || [], _immediate: true, _aiRoute: 'local' }, cfg)
    ));
    let createdTasks = 0;
    for (let i = 0; i < loItems.length; i++) {
        const it = loItems[i];
        const ai = kqList[i];
        if (!ai) continue;
        const msg = it.msg;
        if (ai.task && !nenBoQuaTaskDua(msg, ai.task.title, cfg)) {
            const t = safeCreateTask(ai.task, { type: 'zalo', ...taoSourceTuMsg(msg) });
            if (t) createdTasks++;
        }
        if (ai.urgent) {
            bus.emit('notice', {
                kind: 'alert-catchup',
                title: `⚠️ Tin đáng chú ý (đọc bù): ${msg.sender}`,
                body: `🤖 ${ai.reason || String(msg.content || '').slice(0, 120)}`,
                at: Date.now()
            });
            if (cfg.autoTaskFromAlerts && !ai.task) {
                const t = safeCreateTask({
                    title: `Xử lý tin quan trọng từ ${msg.sender}`.slice(0, 200),
                    note: String(msg.content ?? '').slice(0, 2000),
                    due: nowAsDue(),
                    priority: 'high'
                }, { type: 'alert', ...taoSourceTuMsg(msg) });
                if (t) createdTasks++;
            }
        }
        const dec = {
            urgent: !!ai.urgent,
            reason: `🤖 ${ai.reason || 'Bonsai đọc bù'}`,
            source: 'ai-catchup',
            task: ai.task || null,
            alerted: false
        };
        if (msg.recordId) annotateMessage(msg.recordId, dec);
        if (msg.maKho) {
            try { danhDauDanhGia(msg.maKho, dec); } catch { /* ignore */ }
        }
    }
    return { createdTasks };
});
