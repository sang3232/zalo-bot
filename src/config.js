import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { APP_ROOT, getConfigPath } from './paths.js';

const configPath = getConfigPath();
const examplePath = path.join(APP_ROOT, 'config', 'config.example.json');

// Lần đầu chạy (hoặc mới dùng ZALOBOT_HOME): tạo config.json từ bản mẫu. config.json lưu trong ZALOBOT_HOME,
// không đưa lên GitHub vì giao diện lưu từ khóa, người gửi VIP... của từng người vào đó.
if (!process.env.ZALOBOT_CONFIG?.trim() && !fs.existsSync(configPath) && fs.existsSync(examplePath)) {
    try {
        fs.mkdirSync(path.dirname(configPath), { recursive: true });
        fs.copyFileSync(examplePath, configPath);
    } catch (e) { console.error('[Config] Không tạo được config.json từ bản mẫu:', e.message); }
}

export const DEFAULT_MODEL = 'z-ai/glm-5.3-flash';

const DEFAULT_CONFIG = {
    urgentKeywords: ['sập', 'gấp', 'khẩn cấp', 'lỗi', 'cháy', 'cứu'],
    vipSenders: [],
    cooldownMinutes: 3,
    enableSoundAlert: true,
    autoTaskFromAlerts: true,
    ignoreOwnMessages: true,
    timeSettings: {
        nightMode: { enabled: true, startHour: 22, endHour: 7 },
        alertSchedule: { enabled: false, activeHours: '00:00-23:59' }
    },
    // batchWindowMs / batchMax: gom tin vào một lượt gọi AI; skipTrivial: tin vụn ("ok", "Hình ảnh", "@All"...)
    // không trùng từ khóa / VIP thì không gọi AI. contextMessages / contextMinutes: gửi kèm các tin ngay trước đó
    // của cùng đoạn chat để AI hiểu ngữ cảnh ("cứu tao" lúc đang chơi game ≠ kêu cứu thật)
        ai: {
        enabled: true, model: DEFAULT_MODEL, scope: 'all', maxCallsPerMinute: 20, batchWindowMs: 3000, batchMax: 10, skipTrivial: true,
        contextMessages: 6, contextMinutes: 30,
        // Ngân sách tối đa mỗi ngày / mỗi tháng (USD, 0 = không giới hạn)
        budget: { dailyUsd: 0.5, monthlyUsd: 5 },
        // Nhà cung cấp trên OpenRouter (mọi lượt gọi AI của bot): rẻ nhất trước; chỉ nhà cung cấp không lưu dữ liệu (ZDR).
        // Lúc nào cũng: không cho nhà cung cấp thu thập dữ liệu để huấn luyện (data_collection: deny)
        uuTienRe: true, khongLuuDuLieu: true
    },
    // Soạn chi tiết cho công việc tạo từ Zalo (src/soanviec.js): chờ đoạn chat ngớt rồi đọc lại cả hội thoại +
    // tài liệu của Chủ nhân → việc cần làm, thời gian, địa điểm, cần chuẩn bị, còn thiếu gì
    // mergeDuplicates: cùng lượt soạn, AI so việc mới với việc đang có → trùng thì gộp vào việc cũ (khi đủ chắc
    // mergeMinConfidence), liên quan thì nối hai việc
    taskDetails: {
        enabled: true,
        quietSeconds: 45,
        maxWaitSeconds: 180,
        windowMinutes: 120,
        maxMessages: 30,
        maxDocChars: 12000,
        maxPerHour: 40,
        mergeDuplicates: true,
        mergeMinConfidence: 0.8,
        defaultSubtaskMode: 'auto'
    },
    // Sổ ghi nhớ từng đoạn chat (src/ghinho.js): sau minMessages tin mới + ngớt quietSeconds (hoặc ≥ 3 tin rồi im
    // idleMinutes) → AI cập nhật tóm tắt: nhóm gì, ai là ai, việc đang mở, lưu ý khi xét tin khẩn
    chatMemory: {
        enabled: true,
        minMessages: 10,
        quietSeconds: 90,
        idleMinutes: 30,
        maxMessages: 60,
        maxPerHour: 30,
        maxChats: 100
    },
    // Kho tin nhắn lâu dài data/kho.sqlite (src/kho.js): giữ tin bao nhiêu ngày (0 = giữ mãi)
    kho: { giuNgay: 365 },
    // Đoạn chat cấm đọc (src/camdoc.js): tên nhóm / tên người chat riêng — bot bỏ hẳn tin của các đoạn chat này
    camDoc: [],
    // Tên trường viết tắt / không dấu → tên đầy đủ (src/tracnghiem.js dùng để gợi ý "Trường / Khối / Hệ"),
    // VD { "abc": "THPT Chuyên ABC" }. Chỉ ghi trong config.json riêng của máy, không ghi cứng trong code.
    vietTatTruong: {},
    // Trợ lý gọi lệnh (src/troly): giới hạn số bước, tiền và thời gian cho mỗi câu hỏi
    // web: trợ lý tự tìm web khi cần (src/troly/web.js) — engine của OpenRouter, tối đa toiDaMoiNgay lần / ngày
    troLy: {
        enabled: true, model: DEFAULT_MODEL, maxBuoc: 8, maxChiPhiMoiCau: 0.03, thoiGianToiDaGiay: 120,
        web: { enabled: true, engine: 'parallel', toiDaMoiNgay: 30, maxKetQua: 5, sandboxFallback: true }
    },
    // Kho file (src/khofile.js): chỉ mục + tóm tắt file của bot (data/files, data/tai_lieu) + danh sách ưu tiên
    khoFile: {
        enabled: true, docAnhBangGLM: true, maxPerHour: 30, maxMB: 20,
        uuTien: { doanChat: [], nguoiGui: [], tuKhoa: [], uuTienVip: true }
    },
    // Bản tin sáng / tối (src/bantin.js)
    banTin: { enabled: true, sang: '07:00', toi: '21:30' },
    // "Cần bạn phản hồi": @nhắc tên mình, câu hỏi trong chat riêng chưa trả lời sau gioCho giờ
    canPhanHoi: { enabled: true, gioCho: 3, tenCuaToi: [] },
    // Theo dõi chủ đề: [{ id, doanChat, tuKhoa, bat }] — tin khớp thì báo lên giao diện
    theoDoi: [],
    // Ẩn "Đã xem" trong cửa sổ Zalo của bot (src/andaxem.js) + bot tự mở đoạn chat có ảnh / file mới để đọc
    // (src/autoplan.js; chỉ khi đã chặn được "đã xem"), tối đa maxMoiGio lần mỗi giờ, trừ các đoạn chat khongTuMo
    // anSoanTin: không gửi "đang soạn tin" khi gõ trong cửa sổ bot; docBu: bot vắng rồi chạy lại → mở các đoạn chat có tin
    // trong khoảng vắng, cuộn lên đọc bù vào kho (src/docbu.js; cũng chỉ khi đã chặn được "đã xem")
    // docBuGioiHan: giới hạn mỗi lần đọc bù, 0 = không giới hạn
    // docDuTinBiCat: tin ở đoạn chat đang đóng chỉ có dòng xem trước bị Zalo cắt "…" → mở chat lấy bản đủ (src/docdu.js)
    // thoiGianChoDong: tự co giãn thời gian chờ kéo / đọc chat / nạp ảnh theo độ trễ mạng (src/ketnoimang.js)
    // giuTinThuHoiTrenWeb: bắt tín hiệu thu hồi & giữ lại nội dung/ảnh gốc ngay trên cửa sổ Zalo Web (src/listener.js)
    // chongThuHoiCamDoc: vẫn áp dụng giữ/báo tin bị thu hồi cho người/nhóm trong camDoc (không lưu tin thường cho AI)
    anDaXem: {
        enabled: true, anSoanTin: true, tuMoChat: false, docBu: true, docDuTinBiCat: true, thoiGianChoDong: true, giuTinThuHoiTrenWeb: true, chongThuHoiCamDoc: true, maxMoiGio: 20, khongTuMo: [],
        docBuGioiHan: { soNgay: 0, soChat: 0, soTinMoiChat: 0, anhMoiChat: 0, fileMoiChat: 0 }
    },
    // Cảnh báo tin nghi lừa đảo / thông báo giải tán nhóm giả (src/luadao.js); yuyuko: mức cao thì Yuyuko nhắc
    canhBaoLuaDao: { enabled: true, yuyuko: true },
    // Tiết kiệm tài nguyên trình duyệt bot (src/tietkiem.js): tắt GPU (~400 MB RAM), tải lại trang Zalo khi phình to vào giờ vắng
    tietKiem: { tatGpu: true, taiLaiTrang: true, taiLaiKhiMB: 500, taiLaiSauGio: 20, gioVang: [2, 5] },
    // Lên lịch từ file / ảnh / tin nhắn Zalo bằng GLM (src/autoplan.js)
    autoSchedule: {
        enabled: true,
        model: 'z-ai/glm-5.3-flash',
        contextWaitSeconds: 90,
        messagesBefore: 6,
        messagesAfter: 6,
        maxFileMB: 20,
        maxMediaMB: 5,          // video / âm thanh tự tải tối đa (MB) — tốn wifi, bot không đọc được
        maxFileChars: 60000,
        minConfidence: 0.6,
        scheduleFromText: true,
        maxTextCallsPerHour: 30,
        // Ghép lịch theo đoạn hội thoại: chờ ngớt N giây (tối đa M giây), gửi các tin trong X phút gần nhất
        conversationQuietSeconds: 60,
        conversationMaxWaitSeconds: 600,
        conversationWindowMinutes: 180,
        conversationMaxMessages: 25,
        ocrInlineImages: true,
        maxImagesPerHour: 60,
        ocrLang: 'vi',
        // OCR cục bộ tắt hoặc lỗi → gửi ảnh thẳng cho GLM (model đọc được ảnh). Ảnh trong khung chat
        // chỉ được gửi khi tin nhắn kèm có dấu hiệu lịch; file ảnh tải về / thả tay thì luôn được gửi.
        visionFallback: true,
        // Lọc sự kiện đùa giỡn / giả định: 'balanced' | 'strict' | 'off'
        jokeFilter: 'balanced'
    },
    // Nhắc giờ cho mọi công việc có hạn chót (src/reminders.js) → giao diện + Yuyuko
    reminders: {
        enabled: true,
        beforeMinutes: [1440, 60, 0],
        allDayEveningBefore: '20:00',
        allDayAt: '07:00',
        yuyuko: true
    },
    // Ngày lễ & kỳ nghỉ trong năm theo vị trí người dùng (src/ngayle.js)
    ngayLe: {
        enabled: true,
        quocGia: 'VN',
        tinhThanh: '',
        tuDongThem: true,
        nhomLe: ['chinh_thuc', 'truyen_thong']
    },
    // Tự động xoá sự kiện khi đã kết thúc (src/sukien.js)
    tuDongXoaSuKienKetThuc: {
        enabled: true,
        demQuaPhut: 0,
        thoiLuongMacDinhPhut: 60,
        xoaKhiTinNhanBaoKetThuc: true,
        xoaKhiQuaGio: true,
        baoYuyuko: true,
        xoaNgayLe: false
    },
    // AI cục bộ chạy kèm bot (src/localai.js — mặc định tắt trong bản mẫu; bật lên khi đã tải Bonsai 2.5 27B)
    localAi: {
        enabled: false,
        model: 'bonsai-2.5-27b',
        binPath: '',
        modelPath: '',
        mmprojPath: '',
        port: 18085,
        ctxSize: 32768,
        threads: 6,
        reasoningEffort: 'medium',
        mtp: true,
        priority: 'below_normal',
        idleUnloadPhut: 12,
        delayGiuaLuotBuMs: 1500,
        openrouterKhiDung: 'khan_cap',
        troLyOpenRouterFallback: true,
        chanKhiChoiGame: true,
        hoiSauGameGiay: 75,
        chanKhiMatSac: true,
        hoiSauCamSacGiay: 20,
        chanKhiTietKiemPin: true,
        pinToiThieuPct: 20,
        chanKhiAppNang: true,
        vramTrongToiThieuMB: 11000,
        nguongGpuAppMB: 1500,
        chanKhiHopVideo: true,
        nhietDoGpuToiDa: 83,
        nhietDoHoiPhuc: 73,
        nguDemKhongChay: true,
        chanKhiKhoaManHinh: true,
        tamDungThuCong: false,
        gameProcesses: [
            'valorant', 'cs2', 'league of legends', 'riotclientservices',
            'genshinimpact', 'starrail', 'zenlesszonezero', 'client-win64-shipping',
            'robloxplayerbeta', 'minecraft', 'gta5', 'cyberpunk2077',
            'eldenring', 'b1-win64-shipping', 'tslgame', 'dota2', 'r5apex',
            'overwatch', 'fortniteclient-win64-shipping', 'naraka'
        ],
        heavyApps: [
            'adobe premiere pro', 'afterfx', 'resolve', 'blender',
            'unreal', 'unity', 'obs64', 'comfyui', 'sd-webui'
        ]
    }
};

export class ConfigError extends Error {}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MODEL_ID = /^[A-Za-z0-9._\-:/~]{1,120}$/;
const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
// Chỉ để bỏ trùng tên đoạn chat cấm đọc (camdoc.js có bản đầy đủ; import nó từ đây sẽ thành vòng import)
const chuanTen = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[\s   ]+/g, ' ').trim();

let cached = null;
let cachedMtime = 0;

function withDefaults(raw) {
    const ts = isObject(raw.timeSettings) ? raw.timeSettings : {};
    return {
        ...structuredClone(DEFAULT_CONFIG),
        ...raw,
        timeSettings: {
            ...ts,
            nightMode: { ...DEFAULT_CONFIG.timeSettings.nightMode, ...ts.nightMode },
            alertSchedule: { ...DEFAULT_CONFIG.timeSettings.alertSchedule, ...ts.alertSchedule }
        },
        ai: {
            ...DEFAULT_CONFIG.ai,
            ...(isObject(raw.ai) ? raw.ai : {}),
            budget: { ...DEFAULT_CONFIG.ai.budget, ...(isObject(raw.ai?.budget) ? raw.ai.budget : {}) }
        },
        taskDetails: { ...DEFAULT_CONFIG.taskDetails, ...(isObject(raw.taskDetails) ? raw.taskDetails : {}) },
        chatMemory: { ...DEFAULT_CONFIG.chatMemory, ...(isObject(raw.chatMemory) ? raw.chatMemory : {}) },
        kho: { ...DEFAULT_CONFIG.kho, ...(isObject(raw.kho) ? raw.kho : {}) },
        camDoc: Array.isArray(raw.camDoc) ? raw.camDoc.filter(x => typeof x === 'string' && x.trim()) : [],
        troLy: {
            ...DEFAULT_CONFIG.troLy, ...(isObject(raw.troLy) ? raw.troLy : {}),
            web: { ...DEFAULT_CONFIG.troLy.web, ...(isObject(raw.troLy?.web) ? raw.troLy.web : {}) }
        },
        khoFile: {
            ...DEFAULT_CONFIG.khoFile,
            ...(isObject(raw.khoFile) ? raw.khoFile : {}),
            uuTien: { ...DEFAULT_CONFIG.khoFile.uuTien, ...(isObject(raw.khoFile?.uuTien) ? raw.khoFile.uuTien : {}) }
        },
        banTin: { ...DEFAULT_CONFIG.banTin, ...(isObject(raw.banTin) ? raw.banTin : {}) },
        canPhanHoi: { ...DEFAULT_CONFIG.canPhanHoi, ...(isObject(raw.canPhanHoi) ? raw.canPhanHoi : {}) },
        theoDoi: Array.isArray(raw.theoDoi) ? raw.theoDoi.filter(isObject) : [],
        anDaXem: {
            ...DEFAULT_CONFIG.anDaXem, ...(isObject(raw.anDaXem) ? raw.anDaXem : {}),
            docBuGioiHan: { ...DEFAULT_CONFIG.anDaXem.docBuGioiHan, ...(isObject(raw.anDaXem?.docBuGioiHan) ? raw.anDaXem.docBuGioiHan : {}) }
        },
        canhBaoLuaDao: { ...DEFAULT_CONFIG.canhBaoLuaDao, ...(isObject(raw.canhBaoLuaDao) ? raw.canhBaoLuaDao : {}) },
        tietKiem: { ...DEFAULT_CONFIG.tietKiem, ...(isObject(raw.tietKiem) ? raw.tietKiem : {}) },
        autoSchedule: { ...DEFAULT_CONFIG.autoSchedule, ...(isObject(raw.autoSchedule) ? raw.autoSchedule : {}) },
        reminders: { ...DEFAULT_CONFIG.reminders, ...(isObject(raw.reminders) ? raw.reminders : {}) },
        ngayLe: { ...DEFAULT_CONFIG.ngayLe, ...(isObject(raw.ngayLe) ? raw.ngayLe : {}) },
        tuDongXoaSuKienKetThuc: { ...DEFAULT_CONFIG.tuDongXoaSuKienKetThuc, ...(isObject(raw.tuDongXoaSuKienKetThuc) ? raw.tuDongXoaSuKienKetThuc : {}) },
        localAi: { ...DEFAULT_CONFIG.localAi, ...(isObject(raw.localAi) ? raw.localAi : {}) }
    };
}

// Đọc config (gộp với giá trị mặc định để file cũ thiếu trường mới vẫn chạy).
// Cache theo thời điểm sửa file → sửa config.json (bằng tay hoặc qua giao diện) là áp dụng ngay.
export function loadConfig() {
    try {
        const { mtimeMs } = fs.statSync(configPath);
        if (cached && mtimeMs === cachedMtime) return cached;
        const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        if (!isObject(raw)) throw new Error('config.json phải là một object');
        cached = withDefaults(raw);
        cachedMtime = mtimeMs;
        return cached;
    } catch (e) {
        console.error('[Config] Không thể đọc config.json, dùng cấu hình mặc định:', e.message);
        return structuredClone(DEFAULT_CONFIG);
    }
}

function list(value, label) {
    if (!Array.isArray(value)) throw new ConfigError(`${label} phải là danh sách`);
    const out = [];
    for (const item of value) {
        if (typeof item !== 'string') continue;
        const s = item.trim();
        if (!s) continue;
        if (s.length > 60) throw new ConfigError(`${label} "${s.slice(0, 20)}…" quá dài (tối đa 60 ký tự)`);
        if (!out.some(x => x.toLowerCase() === s.toLowerCase())) out.push(s);
    }
    if (out.length > 200) throw new ConfigError(`${label}: tối đa 200 mục`);
    return out;
}

function int(value, min, max, label) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${label} phải là số nguyên từ ${min} đến ${max}`);
    return n;
}

function bool(value, label) {
    if (typeof value !== 'boolean') throw new ConfigError(`${label} phải là bật/tắt`);
    return value;
}

function num(value, min, max, label, decimals = 4) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < min || n > max) throw new ConfigError(`${label} phải từ ${min} đến ${max}`);
    const factor = 10 ** decimals;
    return Math.round(n * factor) / factor;
}

// Danh sách tên đoạn chat: tên Zalo có thể dài, có dấu câu → giới hạn 200 ký tự, bỏ trùng sau khi bỏ dấu
function danhSachDoanChat(value, label) {
    if (!Array.isArray(value)) throw new ConfigError(`${label} phải là danh sách`);
    const ds = [];
    for (const x of value) {
        const s = typeof x === 'string' ? x.trim() : '';
        if (!s) continue;
        if (s.length > 200) throw new ConfigError(`Tên đoạn chat "${s.slice(0, 20)}…" quá dài`);
        if (!ds.some(y => chuanTen(y) === chuanTen(s))) ds.push(s);
    }
    if (ds.length > 100) throw new ConfigError(`${label}: tối đa 100 đoạn chat`);
    return ds;
}

/**
 * Tuỳ chọn định tuyến nhà cung cấp OpenRouter cho MỌI lượt gọi AI (ai.js, llm.js): chỉ nhà cung cấp hỗ trợ đủ tham số
 * và không thu thập dữ liệu; tuỳ cài đặt thì rẻ nhất trước (sort: price) và chỉ nhà cung cấp không lưu dữ liệu (zdr).
 * @param {object} them tuỳ chọn thêm (vd autoSchedule.provider: { ignore: [...] })
 */
export function tuyChonNhaCungCap(them = {}, cfg = loadConfig()) {
    const ai = cfg.ai || {};
    return {
        require_parameters: true,
        data_collection: 'deny',
        ...(ai.uuTienRe !== false ? { sort: 'price' } : {}),
        ...(ai.khongLuuDuLieu !== false ? { zdr: true } : {}),
        ...(isObject(them) ? them : {})
    };
}

/**
 * Lưu cài đặt từ giao diện: chỉ nhận các trường đã biết, kiểm tra kiểu & giới hạn,
 * giữ nguyên các trường khác đang có trong file (VD: monitoredGroups).
 */
export function saveConfig(patch) {
    if (!isObject(patch)) throw new ConfigError('Dữ liệu cài đặt không hợp lệ');

    let current = {};
    try { current = JSON.parse(fs.readFileSync(configPath, 'utf-8')); } catch { /* chưa có file hoặc file hỏng → dùng mặc định */ }
    const next = withDefaults(isObject(current) ? current : {});

    if ('urgentKeywords' in patch) next.urgentKeywords = list(patch.urgentKeywords, 'Từ khóa khẩn cấp');
    if ('vipSenders' in patch) next.vipSenders = list(patch.vipSenders, 'Người gửi VIP');
    if ('cooldownMinutes' in patch) next.cooldownMinutes = int(patch.cooldownMinutes, 0, 1440, 'Thời gian giãn cách');
    for (const [key, label] of [['enableSoundAlert', 'Còi báo động'], ['autoTaskFromAlerts', 'Tự tạo công việc'], ['ignoreOwnMessages', 'Bỏ qua tin của tôi']]) {
        if (key in patch) next[key] = bool(patch[key], label);
    }

    const night = patch.timeSettings?.nightMode;
    if (isObject(night)) {
        if ('enabled' in night) next.timeSettings.nightMode.enabled = bool(night.enabled, 'Chế độ ban đêm');
        if ('startHour' in night) next.timeSettings.nightMode.startHour = int(night.startHour, 0, 23, 'Giờ bắt đầu ban đêm');
        if ('endHour' in night) next.timeSettings.nightMode.endHour = int(night.endHour, 0, 23, 'Giờ kết thúc ban đêm');
    }

    const schedule = patch.timeSettings?.alertSchedule;
    if (isObject(schedule)) {
        if ('enabled' in schedule) next.timeSettings.alertSchedule.enabled = bool(schedule.enabled, 'Khung giờ cảnh báo');
        if ('activeHours' in schedule) {
            const [from, to] = String(schedule.activeHours).split('-');
            if (!HHMM.test(from || '') || !HHMM.test(to || '')) throw new ConfigError('Khung giờ cảnh báo phải có dạng HH:MM-HH:MM');
            next.timeSettings.alertSchedule.activeHours = `${from}-${to}`;
        }
    }

    const ai = patch.ai;
    if (isObject(ai)) {
        if ('enabled' in ai) next.ai.enabled = bool(ai.enabled, 'Phân tích AI');
        if ('model' in ai) {
            const model = String(ai.model ?? '').trim();
            if (!MODEL_ID.test(model)) throw new ConfigError('Tên model không hợp lệ (VD: z-ai/glm-5.3-flash)');
            next.ai.model = model;
        }
        if ('scope' in ai) {
            if (!['all', 'keywords'].includes(ai.scope)) throw new ConfigError('Phạm vi AI không hợp lệ');
            next.ai.scope = ai.scope;
        }
        if ('maxCallsPerMinute' in ai) next.ai.maxCallsPerMinute = int(ai.maxCallsPerMinute, 1, 120, 'Số lượt gọi AI mỗi phút');
        if ('batchWindowMs' in ai) next.ai.batchWindowMs = int(ai.batchWindowMs, 0, 30000, 'Thời gian gom lô AI (ms)');
        if ('skipTrivial' in ai) next.ai.skipTrivial = bool(ai.skipTrivial, 'Bỏ qua tin vụn');
        if ('contextMessages' in ai) next.ai.contextMessages = int(ai.contextMessages, 0, 20, 'Số tin ngữ cảnh gửi kèm');
        if ('uuTienRe' in ai) next.ai.uuTienRe = bool(ai.uuTienRe, 'Ưu tiên nhà cung cấp rẻ nhất');
        if ('khongLuuDuLieu' in ai) next.ai.khongLuuDuLieu = bool(ai.khongLuuDuLieu, 'Chỉ dùng nhà cung cấp không lưu dữ liệu');
        const bg = ai.budget;
        if (isObject(bg)) {
            next.ai.budget = { ...next.ai.budget };
            if ('dailyUsd' in bg) next.ai.budget.dailyUsd = num(bg.dailyUsd, 0, 100, 'Ngân sách AI mỗi ngày (USD)');
            if ('monthlyUsd' in bg) next.ai.budget.monthlyUsd = num(bg.monthlyUsd, 0, 1000, 'Ngân sách AI mỗi tháng (USD)');
        }
    }

    if ('camDoc' in patch) next.camDoc = danhSachDoanChat(patch.camDoc, 'Danh sách cấm đọc');
    const ax = patch.anDaXem;
    if (isObject(ax)) {
        if ('enabled' in ax) next.anDaXem.enabled = bool(ax.enabled, 'Ẩn "Đã xem"');
        if ('anSoanTin' in ax) next.anDaXem.anSoanTin = bool(ax.anSoanTin, 'Ẩn "đang soạn tin"');
        if ('tuMoChat' in ax) next.anDaXem.tuMoChat = bool(ax.tuMoChat, 'Tự mở đoạn chat có ảnh / file mới');
        if ('docBu' in ax) next.anDaXem.docBu = bool(ax.docBu, 'Đọc bù khoảng bot vắng');
        if ('docDuTinBiCat' in ax) next.anDaXem.docDuTinBiCat = bool(ax.docDuTinBiCat, 'Đọc đủ tin bị cắt');
        if ('thoiGianChoDong' in ax) next.anDaXem.thoiGianChoDong = bool(ax.thoiGianChoDong, 'Thời gian chờ động theo tốc độ mạng');
        if ('giuTinThuHoiTrenWeb' in ax) next.anDaXem.giuTinThuHoiTrenWeb = bool(ax.giuTinThuHoiTrenWeb, 'Giữ tin bị thu hồi ngay trên bản Zalo Web');
        if ('chongThuHoiCamDoc' in ax) next.anDaXem.chongThuHoiCamDoc = bool(ax.chongThuHoiCamDoc, 'Chống thu hồi cả với đoạn chat Cấm đọc');
        if ('maxMoiGio' in ax) next.anDaXem.maxMoiGio = int(ax.maxMoiGio, 1, 120, 'Số lần tự mở chat mỗi giờ');
        if ('khongTuMo' in ax) next.anDaXem.khongTuMo = danhSachDoanChat(ax.khongTuMo, 'Danh sách không tự mở');
        const gh = ax.docBuGioiHan;
        if (isObject(gh)) {
            const GIOI = { soNgay: [365, 'Số ngày đọc bù tối đa'], soChat: [1000, 'Số đoạn chat mỗi lần đọc bù'], soTinMoiChat: [100000, 'Số tin mỗi đoạn chat'], anhMoiChat: [500, 'Số tin có ảnh mỗi đoạn chat'], fileMoiChat: [200, 'Số file mỗi đoạn chat'] };
            for (const [k, [max, label]] of Object.entries(GIOI)) if (k in gh) next.anDaXem.docBuGioiHan[k] = int(gh[k], 0, max, `${label} (0 = không giới hạn)`);
        }
    }
    const ld = patch.canhBaoLuaDao;
    if (isObject(ld)) {
        if ('enabled' in ld) next.canhBaoLuaDao.enabled = bool(ld.enabled, 'Cảnh báo lừa đảo');
        if ('yuyuko' in ld) next.canhBaoLuaDao.yuyuko = bool(ld.yuyuko, 'Yuyuko nhắc tin nghi lừa đảo');
    }
    if (isObject(patch.kho) && 'giuNgay' in patch.kho) next.kho.giuNgay = int(patch.kho.giuNgay, 0, 3650, 'Số ngày giữ tin');
    const tl = patch.troLy;
    if (isObject(tl)) {
        if ('enabled' in tl) next.troLy.enabled = bool(tl.enabled, 'Trợ lý');
        if ('model' in tl) {
            const model = String(tl.model ?? '').trim();
            if (!MODEL_ID.test(model)) throw new ConfigError('Tên model của trợ lý không hợp lệ (VD: z-ai/glm-5.3-flash)');
            next.troLy.model = model;
        }
        if ('maxBuoc' in tl) next.troLy.maxBuoc = int(tl.maxBuoc, 2, 20, 'Số lượt tra tối đa mỗi câu hỏi');
        if ('thoiGianToiDaGiay' in tl) next.troLy.thoiGianToiDaGiay = int(tl.thoiGianToiDaGiay, 30, 600, 'Thời gian tối đa mỗi câu hỏi (giây)');
        if ('maxChiPhiMoiCau' in tl) {
            const v = Number(tl.maxChiPhiMoiCau);
            if (!Number.isFinite(v) || v < 0.001 || v > 0.5) throw new ConfigError('Chi phí tối đa mỗi câu hỏi phải từ $0,001 đến $0,5');
            next.troLy.maxChiPhiMoiCau = Math.round(v * 10000) / 10000;
        }
        const w = tl.web;
        if (isObject(w)) {
            next.troLy.web = { ...next.troLy.web };
            if ('enabled' in w) next.troLy.web.enabled = bool(w.enabled, 'Trợ lý tìm web');
            if ('toiDaMoiNgay' in w) next.troLy.web.toiDaMoiNgay = int(w.toiDaMoiNgay, 0, 500, 'Số lần tìm web mỗi ngày');
            if ('maxKetQua' in w) next.troLy.web.maxKetQua = int(w.maxKetQua, 1, 10, 'Số kết quả mỗi lần tìm');
            if ('sandboxFallback' in w) next.troLy.web.sandboxFallback = bool(w.sandboxFallback, 'Mở trang JS trong sandbox');
            if ('engine' in w) {
                if (!['parallel', 'exa', 'perplexity', 'native', 'auto'].includes(w.engine)) throw new ConfigError('Công cụ tìm web không hợp lệ');
                next.troLy.web.engine = w.engine;
            }
        }
    }
    const kf = patch.khoFile;
    if (isObject(kf)) {
        if ('enabled' in kf) next.khoFile.enabled = bool(kf.enabled, 'Kho file');
        if ('docAnhBangGLM' in kf) next.khoFile.docAnhBangGLM = bool(kf.docAnhBangGLM, 'Đọc ảnh bằng AI');
        if ('maxPerHour' in kf) next.khoFile.maxPerHour = int(kf.maxPerHour, 0, 500, 'Số file AI đọc tối đa mỗi giờ');
        if ('maxMB' in kf) next.khoFile.maxMB = int(kf.maxMB, 1, 200, 'Dung lượng file tối đa (MB)');
        const ut = kf.uuTien;
        if (isObject(ut)) {
            next.khoFile.uuTien = { ...next.khoFile.uuTien };
            if ('doanChat' in ut) next.khoFile.uuTien.doanChat = danhSachDoanChat(ut.doanChat, 'Đoạn chat ưu tiên cho file');
            if ('nguoiGui' in ut) next.khoFile.uuTien.nguoiGui = list(ut.nguoiGui, 'Người gửi ưu tiên cho file');
            if ('tuKhoa' in ut) next.khoFile.uuTien.tuKhoa = list(ut.tuKhoa, 'Từ khóa tên file ưu tiên');
            if ('uuTienVip' in ut) next.khoFile.uuTien.uuTienVip = bool(ut.uuTienVip, 'Tự ưu tiên người gửi VIP & file tự thêm');
        }
    }
    const tk = patch.tietKiem;
    if (isObject(tk)) {
        if ('tatGpu' in tk) next.tietKiem.tatGpu = bool(tk.tatGpu, 'Tắt GPU cho trình duyệt bot');
        if ('taiLaiTrang' in tk) next.tietKiem.taiLaiTrang = bool(tk.taiLaiTrang, 'Tự tải lại trang Zalo khi phình to');
        if ('taiLaiKhiMB' in tk) next.tietKiem.taiLaiKhiMB = int(tk.taiLaiKhiMB, 150, 4000, 'Ngưỡng bộ nhớ trang Zalo (MB)');
    }
    const as = patch.autoSchedule;
    if (isObject(as)) {
        if ('enabled' in as) next.autoSchedule.enabled = bool(as.enabled, 'Tự lên lịch từ tin nhắn / ảnh / file');
        if ('minConfidence' in as) next.autoSchedule.minConfidence = num(as.minConfidence, 0.1, 1, 'Độ tin cậy tối thiểu lên lịch', 2);
        if ('maxImagesPerHour' in as) next.autoSchedule.maxImagesPerHour = int(as.maxImagesPerHour, 0, 500, 'Ảnh OCR tối đa mỗi giờ');
        if ('maxFileMB' in as) next.autoSchedule.maxFileMB = int(as.maxFileMB, 1, 200, 'Tự tải file tối đa (MB)');
        if ('maxMediaMB' in as) next.autoSchedule.maxMediaMB = int(as.maxMediaMB, 0, 200, 'Tự tải video / âm thanh tối đa (MB)');
        if ('ocrLang' in as) {
            const lang = String(as.ocrLang ?? '').trim().toLowerCase();
            if (!['vi', 'en', 'ch'].includes(lang)) throw new ConfigError('Ngôn ngữ OCR không hợp lệ (vi, en, ch)');
            next.autoSchedule.ocrLang = lang;
        }
        if ('visionFallback' in as) next.autoSchedule.visionFallback = bool(as.visionFallback, 'Dùng AI đọc ảnh khi OCR tắt / lỗi');
        if ('jokeFilter' in as) {
            const jf = String(as.jokeFilter ?? '').trim().toLowerCase();
            if (!['balanced', 'strict', 'off'].includes(jf)) throw new ConfigError('Chế độ lọc tin đùa phải là balanced, strict hoặc off');
            next.autoSchedule.jokeFilter = jf;
        }
    }
    const bt = patch.banTin;
    if (isObject(bt)) {
        if ('enabled' in bt) next.banTin.enabled = bool(bt.enabled, 'Bản tin');
        for (const k of ['sang', 'toi']) {
            if (!(k in bt)) continue;
            if (!HHMM.test(String(bt[k]))) throw new ConfigError(`Giờ bản tin ${k === 'sang' ? 'sáng' : 'tối'} phải có dạng HH:MM`);
            next.banTin[k] = String(bt[k]);
        }
    }
    const cph = patch.canPhanHoi;
    if (isObject(cph)) {
        if ('enabled' in cph) next.canPhanHoi.enabled = bool(cph.enabled, 'Cần bạn phản hồi');
        if ('gioCho' in cph) next.canPhanHoi.gioCho = int(cph.gioCho, 1, 72, 'Số giờ chờ phản hồi');
        if ('tenCuaToi' in cph) next.canPhanHoi.tenCuaToi = list(cph.tenCuaToi, 'Tên Zalo của tôi');
    }
    if ('theoDoi' in patch) {
        if (!Array.isArray(patch.theoDoi)) throw new ConfigError('Danh sách theo dõi phải là danh sách');
        if (patch.theoDoi.length > 50) throw new ConfigError('Theo dõi: tối đa 50 quy tắc');
        next.theoDoi = patch.theoDoi.map((r, i) => {
            if (!isObject(r)) throw new ConfigError(`Quy tắc theo dõi #${i + 1} không hợp lệ`);
            const tuKhoa = String(r.tuKhoa ?? '').trim();
            const doanChat = String(r.doanChat ?? '').trim();
            if (!tuKhoa) throw new ConfigError(`Quy tắc theo dõi #${i + 1} thiếu từ khoá`);
            if (tuKhoa.length > 100 || doanChat.length > 200) throw new ConfigError(`Quy tắc theo dõi #${i + 1} quá dài`);
            const id = typeof r.id === 'string' && /^[\w-]{1,40}$/.test(r.id) ? r.id : crypto.randomUUID();
            return { id, doanChat, tuKhoa, bat: r.bat !== false };
        });
    }

    const td = patch.taskDetails;
    if (isObject(td) && 'enabled' in td) next.taskDetails.enabled = bool(td.enabled, 'Tự soạn chi tiết công việc');
    if (isObject(td) && 'mergeDuplicates' in td) next.taskDetails.mergeDuplicates = bool(td.mergeDuplicates, 'Gộp việc trùng');
    if (isObject(td) && 'defaultSubtaskMode' in td) {
        const mode = String(td.defaultSubtaskMode ?? '').trim().toLowerCase();
        if (!['auto', 'manual'].includes(mode)) throw new ConfigError('Chế độ công việc con mặc định phải là auto hoặc manual');
        next.taskDetails.defaultSubtaskMode = mode;
    }
    const cm = patch.chatMemory;
    if (isObject(cm) && 'enabled' in cm) next.chatMemory.enabled = bool(cm.enabled, 'Ghi nhớ từng đoạn chat');

    const nl = patch.ngayLe;
    if (isObject(nl)) {
        if (!next.ngayLe) next.ngayLe = { ...DEFAULT_CONFIG.ngayLe };
        if ('enabled' in nl) next.ngayLe.enabled = bool(nl.enabled, 'Bật tính năng ngày lễ');
        if ('tuDongThem' in nl) next.ngayLe.tuDongThem = bool(nl.tuDongThem, 'Tự thêm ngày lễ vào lịch');
        if ('quocGia' in nl) next.ngayLe.quocGia = String(nl.quocGia || 'VN').trim().slice(0, 10).toUpperCase();
        if ('tinhThanh' in nl) next.ngayLe.tinhThanh = String(nl.tinhThanh || '').trim().slice(0, 50);
    }

    const dx = patch.tuDongXoaSuKienKetThuc;
    if (isObject(dx)) {
        if (!next.tuDongXoaSuKienKetThuc) next.tuDongXoaSuKienKetThuc = { ...DEFAULT_CONFIG.tuDongXoaSuKienKetThuc };
        if ('enabled' in dx) next.tuDongXoaSuKienKetThuc.enabled = bool(dx.enabled, 'Tự động xoá sự kiện khi kết thúc');
        if ('demQuaPhut' in dx) next.tuDongXoaSuKienKetThuc.demQuaPhut = int(dx.demQuaPhut, 0, 1440, 'Số phút chờ sau khi kết thúc mới xoá');
        if ('thoiLuongMacDinhPhut' in dx) next.tuDongXoaSuKienKetThuc.thoiLuongMacDinhPhut = int(dx.thoiLuongMacDinhPhut, 15, 720, 'Thời lượng mặc định của sự kiện');
        if ('xoaKhiTinNhanBaoKetThuc' in dx) next.tuDongXoaSuKienKetThuc.xoaKhiTinNhanBaoKetThuc = bool(dx.xoaKhiTinNhanBaoKetThuc, 'Xoá khi tin nhắn báo đã kết thúc');
        if ('xoaKhiQuaGio' in dx) next.tuDongXoaSuKienKetThuc.xoaKhiQuaGio = bool(dx.xoaKhiQuaGio, 'Xoá khi qua giờ kết thúc');
        if ('xoaNgayLe' in dx) next.tuDongXoaSuKienKetThuc.xoaNgayLe = bool(dx.xoaNgayLe, 'Xoá cả ngày lễ khi kết thúc');
        if ('baoYuyuko' in dx) next.tuDongXoaSuKienKetThuc.baoYuyuko = bool(dx.baoYuyuko, 'Báo Yuyuko khi tự xoá sự kiện');
    }

    const la = patch.localAi;
    if (isObject(la)) {
        if (!next.localAi) next.localAi = { ...DEFAULT_CONFIG.localAi };
        const strPath = (v, lbl) => {
            const s = String(v ?? '').trim();
            if (s.length > 400) throw new ConfigError(`${lbl} quá dài (tối đa 400 ký tự)`);
            return s;
        };
        if ('enabled' in la) next.localAi.enabled = bool(la.enabled, 'Bật AI cục bộ');
        if ('model' in la) {
            const model = String(la.model ?? '').trim();
            if (!MODEL_ID.test(model)) throw new ConfigError('Tên model AI cục bộ không hợp lệ');
            next.localAi.model = model;
        }
        if ('binPath' in la) next.localAi.binPath = strPath(la.binPath, 'Đường dẫn llama-server');
        if ('modelPath' in la) next.localAi.modelPath = strPath(la.modelPath, 'Đường dẫn model GGUF');
        if ('mmprojPath' in la) next.localAi.mmprojPath = strPath(la.mmprojPath, 'Đường dẫn mmproj');
        if ('port' in la) next.localAi.port = int(la.port, 1024, 65535, 'Cổng AI cục bộ');
        if ('ctxSize' in la) next.localAi.ctxSize = int(la.ctxSize, 4096, 131072, 'Độ dài ngữ cảnh cục bộ');
        if ('threads' in la) next.localAi.threads = int(la.threads, 1, 64, 'Số luồng CPU AI cục bộ');
        if ('reasoningEffort' in la) {
            const re = String(la.reasoningEffort ?? '').trim().toLowerCase();
            if (!['medium', 'xhigh'].includes(re)) throw new ConfigError('Mức suy nghĩ phải là medium hoặc xhigh');
            next.localAi.reasoningEffort = re;
        }
        if ('priority' in la) {
            const pr = String(la.priority ?? '').trim().toLowerCase();
            if (!['below_normal', 'idle'].includes(pr)) throw new ConfigError('Mức ưu tiên tiến trình phải là below_normal hoặc idle');
            next.localAi.priority = pr;
        }
        if ('openrouterKhiDung' in la) {
            const okd = String(la.openrouterKhiDung ?? '').trim().toLowerCase();
            if (!['khan_cap', 'tat_ca', 'khong'].includes(okd)) throw new ConfigError('Chế độ OpenRouter khi dừng không hợp lệ');
            next.localAi.openrouterKhiDung = okd;
        }
        for (const [k, lbl] of [
            ['mtp', 'Bật suy đoán MTP'], ['troLyOpenRouterFallback', 'Trợ lý dùng tạm OpenRouter khi dừng'],
            ['chanKhiChoiGame', 'Ngừng khi chơi game'], ['chanKhiMatSac', 'Ngừng khi không cắm sạc'],
            ['chanKhiTietKiemPin', 'Ngừng khi tiết kiệm pin'], ['chanKhiAppNang', 'Ngừng khi mở phần mềm nặng / thiếu VRAM'],
            ['chanKhiHopVideo', 'Ngừng khi họp video / dùng mic & camera'], ['nguDemKhongChay', 'Nghỉ ban đêm'],
            ['chanKhiKhoaManHinh', 'Ngừng khi khóa màn hình'], ['tamDungThuCong', 'Tạm dừng thủ công']
        ]) {
            if (k in la) next.localAi[k] = bool(la[k], lbl);
        }
        if ('idleUnloadPhut' in la) next.localAi.idleUnloadPhut = int(la.idleUnloadPhut, 0, 1440, 'Thời gian nhàn rỗi trước khi giải phóng VRAM (phút)');
        if ('delayGiuaLuotBuMs' in la) next.localAi.delayGiuaLuotBuMs = int(la.delayGiuaLuotBuMs, 0, 30000, 'Giãn cách giữa các lượt chạy bù (ms)');
        if ('hoiSauGameGiay' in la) next.localAi.hoiSauGameGiay = int(la.hoiSauGameGiay, 0, 600, 'Thời gian chờ sau khi thoát game (giây)');
        if ('hoiSauCamSacGiay' in la) next.localAi.hoiSauCamSacGiay = int(la.hoiSauCamSacGiay, 0, 300, 'Thời gian chờ sau khi cắm sạc (giây)');
        if ('pinToiThieuPct' in la) next.localAi.pinToiThieuPct = int(la.pinToiThieuPct, 5, 90, 'Mức pin tối thiểu (%)');
        if ('vramTrongToiThieuMB' in la) next.localAi.vramTrongToiThieuMB = int(la.vramTrongToiThieuMB, 2000, 64000, 'VRAM trống tối thiểu (MB)');
        if ('nguongGpuAppMB' in la) next.localAi.nguongGpuAppMB = int(la.nguongGpuAppMB, 300, 16000, 'Ngưỡng VRAM app khác để nhận diện tải nặng (MB)');
        if ('nhietDoGpuToiDa' in la) next.localAi.nhietDoGpuToiDa = int(la.nhietDoGpuToiDa, 0, 105, 'Nhiệt độ GPU tối đa (°C)');
        if ('nhietDoHoiPhuc' in la) next.localAi.nhietDoHoiPhuc = int(la.nhietDoHoiPhuc, 40, 95, 'Nhiệt độ GPU phục hồi (°C)');
        if ('gameProcesses' in la) next.localAi.gameProcesses = list(la.gameProcesses, 'Danh sách tiến trình game');
        if ('heavyApps' in la) next.localAi.heavyApps = list(la.heavyApps, 'Danh sách phần mềm nặng');
    }

    const tmp = `${configPath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', 'utf-8');
    fs.renameSync(tmp, configPath);
    cached = null;
    return loadConfig();
}
