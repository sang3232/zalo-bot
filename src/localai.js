import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { loadConfig } from './config.js';
import { readJson, debouncedWriter } from './store.js';
import { logger, LOG_FILES } from './logger.js';
import { bus } from './bus.js';
import { ghiAiUsage } from './aiusage.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GUARD_SCRIPT = path.resolve(__dirname, '../tools/localai-guard.ps1');
const QUEUE_FILE = 'local_ai_queue.json';
const MAX_QUEUE_ITEMS = 200;
const MAX_QUEUE_AGE_MS = 24 * 3600000;
const PROBE_CACHE_MS = 10000;
const TICK_MS = 12000;
const SERVER_START_TIMEOUT_MS = 90000;
const LOCAL_CHAT_TIMEOUT_MS = 180000;

// Các tiến trình hệ thống / trình duyệt / bot được loại trừ khi quét "app khác ăn nhiều VRAM"
const GPU_WHITELIST = new Set([
    'llama-server', 'ollama', 'ollama_llama_server', 'ollama app',
    'dwm', 'explorer', 'csrss', 'winlogon', 'svchost', 'sihost', 'shellexperiencehost',
    'startmenuexperiencehost', 'searchhost', 'textinputhost', 'applicationframehost',
    'msedge', 'msedgewebview2', 'chrome', 'firefox', 'opera', 'brave',
    'node', 'powershell', 'pwsh', 'conhost', 'cmd', 'windowsterminal',
    'antigravity', 'code', 'cloudflare warp', 'nvdisplay.container', 'nvcontainer',
    'zalo', 'zalocall', 'zalocap', 'lockapp'
]);

const KHAN_MO_RONG_RE = /(?<![\p{L}\p{N}])(?:tai\s*nạn|tai\s*nan|cấp\s*cứu|cap\s*cuu|nhập\s*viện|nhap\s*vien|bệnh\s*viện|benh\s*vien|đụng\s*xe|dung\s*xe|bất\s*tỉnh|bat\s*tinh|ngất|ngat|hỏa\s*hoạn|hoa\s*hoan|cháy\s*nổ|chay\s*no|server\s*sập|sap\s*server|down\s*hệ\s*thống|mất\s*tiền|mat\s*tien|chuyển\s*nhầm|chuyen\s*nham|bị\s*hack|lộ\s*mật\s*khẩu|nộp\s*gấp|nop\s*gap|hạn\s*chót\s*hôm\s*nay|deadline\s*hôm\s*nay|ngay\s*lập\s*tức|nguy\s*kịch)(?![\p{L}\p{N}])/iu;

export class LocalAiBlockedError extends Error {
    constructor(reasons = [], detail = '') {
        const msg = detail || reasons.map(r => r.label).join('; ') || 'AI cục bộ đang tạm dừng';
        super(msg);
        this.name = 'LocalAiBlockedError';
        this.blocked = true;
        this.reasons = reasons;
    }
}

export class LocalAiUnsupportedError extends Error {
    constructor(message) {
        super(message);
        this.name = 'LocalAiUnsupportedError';
        this.unsupported = true;
    }
}

export const cauHinhLocalAi = (cfg = loadConfig()) => cfg.localAi || {};

/** Tin nhận diện khẩn mở rộng khi Bonsai đang tạm dừng (dù chưa trùng exact urgentKeywords) */
export function coDauHieuKhanMoRong(text) {
    const s = String(text || '').trim();
    return !!s && KHAN_MO_RONG_RE.test(s);
}

/** Chỉ dùng local AI khi bật trong config, không bị ép tắt qua env và không bị test mock OPENROUTER_BASE_URL ghi đè */
export function localAiDangBat(cfg = loadConfig()) {
    if (!cfg?.localAi?.enabled) return false;
    if (process.env.ZALOBOT_DISABLE_LOCAL_AI === '1') return false;
    if (process.env.OPENROUTER_BASE_URL && !allowWithMockOpenRouter) return false;
    return true;
}

const normProc = (s) => String(s || '').trim().toLowerCase().replace(/\.exe$/i, '');

function isNightWindow(cfg, now = Date.now()) {
    const nm = cfg?.timeSettings?.nightMode;
    if (!nm || !nm.enabled) return false;
    const h = new Date(now).getHours();
    const s = Number(nm.startHour ?? 22);
    const e = Number(nm.endHour ?? 7);
    return s > e ? (h >= s || h < e) : (h >= s && h < e);
}

function trongCuaSoBanTinSang(cfg, now = Date.now()) {
    if (!cfg?.banTin?.enabled || !cfg.banTin.sang) return false;
    const [hh, mm] = String(cfg.banTin.sang).split(':').map(Number);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return false;
    const d = new Date(now);
    const moc = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm).getTime();
    const diff = now - moc;
    return diff >= -120000 && diff <= 25 * 60000;
}

const state = {
    started: false,
    serverPid: null,
    serverReady: false,
    startingPromise: null,
    lastUsedAt: 0,
    lastGameAt: 0,
    lastGameDetail: '',
    lastUnpluggedAt: 0,
    thermalLocked: false,
    lastSnap: null,
    lastSnapAt: 0,
    lastAllowed: null,
    lastPrimaryReason: '',
    draining: false,
    activeInferCount: 0,
    tuongTacDen: 0,      // còn "đang dùng tay" (Explorer / trợ lý) tới lúc này: vòng giám sát không tắt Bonsai vì luật của việc nền
    dungGanNhat: null    // { pid, lyDo, luc } — lần bot TỰ tắt llama-server gần nhất (phân biệt "bị tắt" với "tự sập lúc nạp")
};
const GIU_TUONG_TAC_MS = 5 * 60000;

let guardProc = null;
let guardReady = false;
let guardQueue = Promise.resolve();
let customProbeFn = null;
let serverSpawnerFn = null;
let customChatFn = null;
let allowWithMockOpenRouter = false;
let tickTimer = null;
let mutexChain = Promise.resolve();

// Hàng đợi tin thường chạy bù khi Bonsai tạm dừng (lưu bền trên đĩa)
let hangDoiTinBu = (() => {
    const raw = readJson(QUEUE_FILE, []);
    return Array.isArray(raw) ? raw : [];
})();
const luuHangDoi = debouncedWriter(QUEUE_FILE, () => hangDoiTinBu, 100);

const drainHandlers = new Map();
let xuLyTinBuFn = null;

export function dangKyXaHangDoi(ten, fn) {
    if (ten && typeof fn === 'function') drainHandlers.set(ten, fn);
}

export function dangKyXuLyTinBu(fn) {
    xuLyTinBuFn = typeof fn === 'function' ? fn : null;
}

function catGonHangDoi(now = Date.now()) {
    hangDoiTinBu = hangDoiTinBu.filter(x => x && (now - (x.queuedAt || 0)) <= MAX_QUEUE_AGE_MS);
    if (hangDoiTinBu.length > MAX_QUEUE_ITEMS) {
        hangDoiTinBu.splice(0, hangDoiTinBu.length - MAX_QUEUE_ITEMS);
    }
}

export function themVaoHangDoiBu(item) {
    const now = Date.now();
    catGonHangDoi(now);
    const key = `${item?.msg?.sender || ''}::${item?.msg?.guiLuc || ''}::${String(item?.msg?.content || '').slice(0, 120)}`;
    if (hangDoiTinBu.some(x => x.key === key)) return false;
    hangDoiTinBu.push({
        id: `${now}-${Math.random().toString(36).slice(2, 7)}`,
        key,
        msg: item.msg,
        nguCanh: item.nguCanh || [],
        queuedAt: now
    });
    catGonHangDoi(now);
    luuHangDoi.schedule();
    phatTrangThai();
    return true;
}

export function laySoHangDoiBu() {
    catGonHangDoi();
    return hangDoiTinBu.length;
}

function apDungDoUuTienThap(cfg = loadConfig()) {
    try {
        const prio = cfg.localAi?.priority === 'idle'
            ? os.constants.priority.PRIORITY_IDLE
            : os.constants.priority.PRIORITY_BELOW_NORMAL;
        os.setPriority(process.pid, prio);
    } catch { /* bỏ qua trên hệ thống không hỗ trợ */ }
}

function phatTrangThai() {
    try { bus.emit('local-ai', trangThaiLocalAi()); } catch { /* ignore */ }
}

// ---------- Persistent Windows Probe & JobObject Supervisor ----------

const pendingLines = [];
let stdoutBuf = '';

function ensureGuardWorker() {
    if (process.platform !== 'win32' || customProbeFn) return Promise.resolve(null);
    if (guardProc && guardProc.exitCode === null && guardReady) return Promise.resolve(guardProc);
    return new Promise((resolve) => {
        if (guardProc && guardProc.exitCode === null) {
            const w = setInterval(() => {
                if (guardReady || guardProc?.exitCode !== null) { clearInterval(w); resolve(guardReady ? guardProc : null); }
            }, 50);
            setTimeout(() => { clearInterval(w); resolve(null); }, 4000);
            return;
        }
        guardReady = false;
        stdoutBuf = '';
        const child = spawn('powershell.exe', [
            '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', GUARD_SCRIPT, '-ParentPid', String(process.pid)
        ], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        guardProc = child;

        const failWaiter = (msg) => {
            while (pendingLines.length) pendingLines.shift().reject(new Error(msg));
        };

        child.stdout.on('data', (chunk) => {
            stdoutBuf += chunk.toString('utf-8');
            let idx;
            while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
                const line = stdoutBuf.slice(0, idx).replace(/\r$/, '').trim();
                stdoutBuf = stdoutBuf.slice(idx + 1);
                if (!line) continue;
                try {
                    const obj = JSON.parse(line);
                    if (obj?.ready && !guardReady) {
                        guardReady = true;
                        resolve(child);
                        continue;
                    }
                    const p = pendingLines.shift();
                    if (p) p.resolve(obj);
                } catch {
                    const p = pendingLines.shift();
                    if (p) p.resolve(null);
                }
            }
        });
        child.stderr.on('data', (d) => {
            const t = d.toString('utf-8').trim();
            if (t) logger.warn(`[LocalAI Guard] ${t.slice(0, 200)}`);
        });
        child.on('exit', () => {
            guardReady = false;
            guardProc = null;
            failWaiter('Guard worker exited');
            resolve(null);
        });
        setTimeout(() => { if (!guardReady) resolve(null); }, 4000);
    });
}

function sendGuardCmd(cmd, timeoutMs = 4000) {
    const run = async () => {
        const g = await ensureGuardWorker();
        if (!g || g.exitCode !== null || !g.stdin.writable) return null;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const i = pendingLines.findIndex(x => x.reject === reject);
                if (i >= 0) pendingLines.splice(i, 1);
                resolve(null);
            }, timeoutMs);
            pendingLines.push({
                resolve: (v) => { clearTimeout(timer); resolve(v); },
                reject: () => { clearTimeout(timer); resolve(null); }
            });
            g.stdin.write(`${cmd}\n`);
        });
    };
    const next = guardQueue.then(run, run);
    guardQueue = next.catch(() => null);
    return next;
}

export async function probeHeThong(force = false) {
    const now = Date.now();
    if (!force && state.lastSnap && (now - state.lastSnapAt) < PROBE_CACHE_MS) {
        return state.lastSnap;
    }
    let snap = null;
    if (customProbeFn) {
        snap = await customProbeFn();
    } else if (process.platform === 'win32') {
        snap = await sendGuardCmd('PROBE', 4500);
    }
    if (snap && typeof snap === 'object') {
        state.lastSnap = snap;
        state.lastSnapAt = Date.now();
    }
    return state.lastSnap;
}

// ---------- Bộ đánh giá điều kiện chạy thuần (Pure Evaluator) ----------

/**
 * Đánh giá toàn bộ 9 mốc điều kiện chạy Local AI (3 mốc chính + 6 mốc bảo vệ mở rộng).
 * @returns {{ allowed: boolean, reasons: { code: string, label: string, detail?: string }[], primaryReason: string, snap: object|null }}
 */
export function danhGiaDieuKien(snap, cfg = loadConfig(), st = state, now = Date.now(), { loai = 'chung', interactive = false } = {}) {
    const la = cauHinhLocalAi(cfg);
    if (!la.enabled) {
        return { allowed: false, reasons: [{ code: 'tat_local', label: 'AI cục bộ đang tắt' }], primaryReason: 'AI cục bộ đang tắt', snap };
    }
    const reasons = [];
    const serverRunning = !!(st.serverPid && st.serverReady);

    if (la.tamDungThuCong) {
        reasons.push({ code: 'tam_dung_thu_cong', label: 'Đang tạm dừng thủ công' });
    }

    if (snap) {
        // 1. Mất sạc / dùng pin
        if (la.chanKhiMatSac !== false && snap.acOnline === false) {
            st.lastUnpluggedAt = now;
            reasons.push({ code: 'mat_sac', label: `Máy không cắm sạc (pin ${snap.batteryPct ?? '?'}%)` });
        } else if (la.chanKhiMatSac !== false && st.lastUnpluggedAt && snap.acOnline === true) {
            const hoiSacMs = (Number(la.hoiSauCamSacGiay) || 0) * 1000;
            if (hoiSacMs > 0 && (now - st.lastUnpluggedAt) < hoiSacMs) {
                const con = Math.ceil((hoiSacMs - (now - st.lastUnpluggedAt)) / 1000);
                reasons.push({ code: 'cho_sac_on_dinh', label: `Vừa cắm sạc lại, chờ ổn định (${con}s)` });
            } else if (now - st.lastUnpluggedAt >= hoiSacMs) {
                st.lastUnpluggedAt = 0;
            }
        }

        // 2. Tiết kiệm pin Windows / pin yếu
        const minPct = Number(la.pinToiThieuPct ?? 20);
        if (la.chanKhiTietKiemPin !== false) {
            if (snap.energySaver) {
                reasons.push({ code: 'tiet_kiem_pin', label: 'Windows đang bật Trình tiết kiệm pin' });
            } else if (snap.hasBattery && Number.isFinite(snap.batteryPct) && snap.batteryPct < minPct && (!snap.acOnline || snap.batteryPct < 10)) {
                reasons.push({ code: 'pin_yeu', label: `Pin yếu (${snap.batteryPct}% < ${minPct}%)` });
            }
        }

        const procSet = new Set((snap.processes || []).map(normProc));
        const gameList = (la.gameProcesses || []).map(normProc).filter(Boolean);
        const heavyList = (la.heavyApps || []).map(normProc).filter(Boolean);

        // Tìm tiến trình ngoài bot đang ăn nhiều VRAM
        const thresholdMB = Number(la.nguongGpuAppMB ?? 1500);
        const gpuHogs = (snap.gpuProcs || []).filter(gp => {
            if (!gp || Number(gp.mb) < thresholdMB) return false;
            const n = normProc(gp.name);
            if (!n || GPU_WHITELIST.has(n)) return false;
            return true;
        });

        // 3. Chơi game (+ hysteresis chờ sau thoát game)
        if (la.chanKhiChoiGame !== false) {
            let gameMatch = '';
            if (snap.quns === 3) gameMatch = 'Ứng dụng D3D toàn màn hình';
            if (!gameMatch) {
                const hit = gameList.find(g => procSet.has(g));
                if (hit) gameMatch = `Game: ${hit}`;
            }
            if (!gameMatch) {
                const hog = gpuHogs.find(gp => !heavyList.includes(normProc(gp.name)));
                if (hog) gameMatch = `Tiến trình 3D (${hog.name || `PID ${hog.pid}`}: ${hog.mb} MB VRAM)`;
            }
            if (gameMatch) {
                st.lastGameAt = now;
                st.lastGameDetail = gameMatch;
                reasons.push({ code: 'choi_game', label: 'Đang chơi game', detail: gameMatch });
            } else if (st.lastGameAt) {
                const hoiGameMs = (Number(la.hoiSauGameGiay) || 0) * 1000;
                if (hoiGameMs > 0 && (now - st.lastGameAt) < hoiGameMs) {
                    const con = Math.ceil((hoiGameMs - (now - st.lastGameAt)) / 1000);
                    reasons.push({ code: 'cho_sau_game', label: `Vừa thoát game, chờ hạ nhiệt (${con}s)`, detail: st.lastGameDetail });
                } else {
                    st.lastGameAt = 0;
                    st.lastGameDetail = '';
                }
            }
        }

        // 4. Phần mềm đồ họa/AI nặng khác hoặc thiếu VRAM trống
        if (la.chanKhiAppNang !== false) {
            const heavyHit = heavyList.find(h => procSet.has(h)) || gpuHogs.find(gp => heavyList.includes(normProc(gp.name)))?.name;
            if (heavyHit) {
                reasons.push({ code: 'app_nang', label: `Đang mở phần mềm nặng (${heavyHit})` });
            } else if (!serverRunning && Number.isFinite(snap.gpuFreeMB) && snap.gpuFreeMB > 0) {
                const minVram = Number(la.vramTrongToiThieuMB ?? 11000);
                if (snap.gpuFreeMB < minVram) {
                    reasons.push({ code: 'thieu_vram', label: `VRAM trống thấp (${snap.gpuFreeMB} MB < ${minVram} MB)` });
                }
            }
        }

        // 5. Họp video / Mic / Camera / Thuyết trình
        if (la.chanKhiHopVideo !== false) {
            if (snap.quns === 4 || snap.micActive || snap.camActive) {
                const chiTiet = [...(snap.micApps || []), ...(snap.camApps || [])].slice(0, 3).join(', ') || (snap.quns === 4 ? 'Chế độ thuyết trình' : '');
                reasons.push({ code: 'hop_video', label: 'Đang họp video / dùng mic hoặc camera', detail: chiTiet });
            }
        }

        // 6. Quá nhiệt GPU (Hysteresis nhietDoGpuToiDa -> nhietDoHoiPhuc)
        const maxT = Number(la.nhietDoGpuToiDa ?? 83);
        const recT = Number(la.nhietDoHoiPhuc ?? 73);
        if (maxT > 0 && Number.isFinite(snap.gpuTempC)) {
            if (snap.gpuTempC >= maxT) st.thermalLocked = true;
            else if (st.thermalLocked && snap.gpuTempC <= recT) st.thermalLocked = false;
            if (st.thermalLocked) {
                reasons.push({ code: 'qua_nong', label: `GPU đang nóng (${snap.gpuTempC}°C, chờ hạ ≤ ${recT}°C)` });
            }
        }

        // 7. Khóa màn hình / Không có mặt
        if (la.chanKhiKhoaManHinh !== false && (snap.locked || snap.quns === 1)) {
            reasons.push({ code: 'khoa_man_hinh', label: 'Màn hình đang khóa' });
        }
    }

    // 8. Ngủ đêm (chặn việc nền & nạp mới lúc nightMode, trừ khi là tương tác tay hoặc sát giờ bản tin sáng)
    if (la.nguDemKhongChay !== false && !interactive && isNightWindow(cfg, now)) {
        const choBanTinSang = loai === 'ban_tin' && trongCuaSoBanTinSang(cfg, now);
        if (!choBanTinSang) {
            reasons.push({ code: 'ngu_dem', label: 'Đang trong khung giờ ngủ đêm' });
        }
    }

    return {
        allowed: reasons.length === 0,
        reasons,
        primaryReason: reasons[0]?.label || '',
        snap
    };
}

// ---------- Lỗi nạp llama-server: tóm tắt dễ đọc (log thô có mã màu ANSI) + ghi đủ vào logs/llama-server-loi.log ----------

const MA_MAU_ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export const boMaMau = (s) => String(s ?? '').replace(MA_MAU_ANSI, '').replace(/\r/g, '');
const maThoat = (code) => (Number(code) > 0x7fffffff ? Number(code) - 0x100000000 : code);

/** stderr của llama-server lúc chết khi nạp → { lyDo: câu tiếng Việt, chiTiet: dòng lỗi gốc (đã bỏ mã màu) } */
export function tomTatLoiLlama(tail, code) {
    const sach = boMaMau(tail);
    const dong = sach.split('\n').map(s => s.replace(/^\s*[\d.]+\s+[A-Z]\s+/, '').trim()).filter(Boolean);
    let lyDo = '';
    if (/out of memory|cudaMalloc failed|failed to allocate|ErrorOutOfDeviceMemory|not enough memory/i.test(sach)) lyDo = 'không đủ VRAM để nạp model (đóng bớt app dùng GPU, hoặc giảm ctxSize trong Cài đặt)';
    else if (/unknown model architecture|invalid magic|unknown (?:ggml )?type|unsupported.*(?:type|tensor|quant)|tensor .* has wrong|wrong number of tensors|failed to read/i.test(sach)) lyDo = 'bản llama-server không đọc được file model này (cần bản llama.cpp hỗ trợ kiểu lượng tử của model)';
    else if (/invalid argument|unknown argument|error while handling argument|unrecognized/i.test(sach)) lyDo = 'llama-server không nhận một tham số dòng lệnh (bản llama.cpp khác với cấu hình bot)';
    else if (/address already in use|couldn't bind|bind.*failed/i.test(sach)) lyDo = 'cổng của Bonsai đang bị chương trình khác chiếm';
    const dongLoi = [...dong].reverse().find(d => /\b(?:error|failed|fatal|abort|exception)\b/i.test(d) && !/see https?:\/\//i.test(d));
    return { lyDo: lyDo || `llama-server dừng khi đang nạp model (mã thoát ${maThoat(code)})`, chiTiet: dongLoi ? dongLoi.slice(0, 180) : '' };
}

function ghiLoiLlama(code, tail, args) {
    try {
        const tep = path.join(path.dirname(LOG_FILES.app), 'llama-server-loi.log');
        fs.appendFileSync(tep, `===== ${new Date().toISOString()} — mã thoát ${maThoat(code)} =====\nlệnh: llama-server ${args.join(' ')}\n${boMaMau(tail)}\n\n`, 'utf-8');
    } catch { /* không ghi được log phụ */ }
}

// ---------- Vòng đời llama-server (Start / Attach Job / Unload / Stop) ----------

function laCongLocalDangChay(port) {
    return fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(700) })
        .then(r => r.ok)
        .catch(() => false);
}

export async function dungServer(lyDo = 'tạm dừng') {
    const pid = state.serverPid;
    state.serverReady = false;
    state.serverPid = null;
    if (!pid) return false;
    state.dungGanNhat = { pid, lyDo, luc: Date.now() };
    logger.info(`[LocalAI] Tắt llama-server (PID ${pid}) — ${lyDo}`);
    if (serverSpawnerFn?.kill) {
        try { await serverSpawnerFn.kill(pid); } catch {}
    } else {
        if (guardProc && guardProc.exitCode === null) await sendGuardCmd(`KILL ${pid}`, 2500);
        try { process.kill(pid); } catch { /* đã tắt */ }
    }
    phatTrangThai();
    return true;
}

async function donServerMoCoi(port) {
    if (process.platform !== 'win32' || customProbeFn || serverSpawnerFn) return;
    // Chỉ dọn tiến trình tên llama-server đang chiếm đúng cổng local của ZaloBot (không đụng app khác)
    const ps = `Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $p = Get-Process -Id $_.OwningProcess -ErrorAction SilentlyContinue; if ($p -and $p.ProcessName -eq 'llama-server') { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; $p.Id } }`;
    await new Promise(resolve => {
        const c = spawn('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true });
        c.on('exit', resolve);
        setTimeout(resolve, 2500);
    });
}

async function ensureServerRunning({ interactive = false, loai = 'chung' } = {}) {
    const cfg = loadConfig();
    const la = cauHinhLocalAi(cfg);
    const snap = await probeHeThong(true);
    const evalRes = danhGiaDieuKien(snap, cfg, state, Date.now(), { loai, interactive });
    if (!evalRes.allowed) {
        await dungServer(evalRes.primaryReason);
        throw new LocalAiBlockedError(evalRes.reasons, evalRes.primaryReason);
    }

    if (state.serverPid && state.serverReady) {
        if (await laCongLocalDangChay(la.port || 18085)) return la.port || 18085;
        state.serverReady = false;
        state.serverPid = null;
    }

    if (state.startingPromise) return state.startingPromise;

    state.startingPromise = (async () => {
        if (serverSpawnerFn) {
            const p = await serverSpawnerFn.start(la);
            state.serverPid = p.pid;
            state.serverReady = true;
            state.lastUsedAt = Date.now();
            phatTrangThai();
            return p.port || la.port || 18085;
        }

        if (!la.binPath || !fs.existsSync(la.binPath)) {
            throw new Error(`Không tìm thấy llama-server tại: ${la.binPath || '(trống)'}`);
        }
        if (!la.modelPath || !fs.existsSync(la.modelPath)) {
            throw new Error(`Không tìm thấy model GGUF tại: ${la.modelPath || '(trống)'}`);
        }

        const port = Number(la.port) || 18085;
        await donServerMoCoi(port);

        const args = [
            '-m', la.modelPath,
            '-a', la.model || 'bonsai-2.5-27b',
            '--host', '127.0.0.1',
            '--port', String(port),
            '-ngl', '99',
            '-fa', 'on',
            '-c', String(la.ctxSize || 32768),
            '-np', '1',
            '-t', String(la.threads || 6),
            '--jinja',
            '--reasoning', 'on',
            '--reasoning-format', 'deepseek',
            '--reasoning-effort', la.reasoningEffort || 'medium',
            '--temp', '1.0',
            '--top-p', '0.95',
            '--top-k', '20',
            '--min-p', '0',
            '--presence-penalty', '0.0',
            '--repeat-penalty', '1.0'
        ];
        if (la.mtp !== false) {
            args.push('--spec-type', 'draft-mtp', '--spec-draft-n-min', '0', '--spec-draft-n-max', '3', '--spec-draft-p-min', '0.1');
        }
        if (la.mmprojPath && fs.existsSync(la.mmprojPath)) {
            args.push('--mmproj', la.mmprojPath);
        }

        logger.info(`[LocalAI] Đang nạp ${la.model || 'Bonsai 2.5'} (c=${la.ctxSize || 32768}, effort=${la.reasoningEffort || 'medium'}, priority=${la.priority || 'below_normal'})...`);
        const t0 = Date.now();
        const srv = spawn(la.binPath, args, {
            cwd: path.dirname(la.binPath),
            windowsHide: true,
            stdio: ['ignore', 'ignore', 'pipe']
        });

        let tailErr = '';
        srv.stderr.on('data', d => {
            tailErr = (tailErr + d.toString('utf-8')).slice(-1200);
        });
        srv.on('exit', (code) => {
            if (state.serverPid === srv.pid) {
                state.serverPid = null;
                state.serverReady = false;
                if (code && code !== 0) logger.warn(`[LocalAI] llama-server dừng (mã ${code})`);
                phatTrangThai();
            }
        });

        state.serverPid = srv.pid;
        // Gắn Windows JobObject + hạ mức ưu tiên ngay lập tức để không xung đột app khác
        if (process.platform === 'win32') {
            await sendGuardCmd(`ATTACH ${srv.pid} ${la.priority === 'idle' ? 'idle' : 'below_normal'}`, 3000);
        }

        const deadline = Date.now() + SERVER_START_TIMEOUT_MS;
        let ok = false;
        while (Date.now() < deadline) {
            if (srv.exitCode !== null) {
                state.serverPid = null;
                const biTat = state.dungGanNhat?.pid === srv.pid;
                if (!biTat) ghiLoiLlama(srv.exitCode, tailErr, args);
                throw new Error(biTat
                    ? `Bonsai bị tắt giữa lúc nạp: ${state.dungGanNhat.lyDo}`
                    : (() => { const t = tomTatLoiLlama(tailErr, srv.exitCode); const loiLog = path.join(path.dirname(LOG_FILES.app), 'llama-server-loi.log'); return `Bonsai không nạp được: ${t.lyDo}${t.chiTiet ? ` — “${t.chiTiet}”` : ''} (chi tiết: ${loiLog})`; })());
            }
            try {
                const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
                if (r.ok) {
                    const j = await r.json().catch(() => ({}));
                    if (j.status === 'ok' || j.status === undefined) { ok = true; break; }
                }
            } catch { /* đang nạp model */ }
            await new Promise(r => setTimeout(r, 350));
        }
        if (!ok) {
            await dungServer('quá thời gian khởi động');
            throw new Error(`llama-server không sẵn sàng sau ${SERVER_START_TIMEOUT_MS / 1000}s`);
        }

        state.serverReady = true;
        state.lastUsedAt = Date.now();
        logger.info(`[LocalAI] ✅ Sẵn sàng trong ${((Date.now() - t0) / 1000).toFixed(1)}s tại 127.0.0.1:${port} (PID ${srv.pid})`);
        phatTrangThai();
        return port;
    })();

    try {
        return await state.startingPromise;
    } finally {
        state.startingPromise = null;
    }
}

// ---------- Hàng đợi tuần tự 1-luồng (Mutex) & Gọi API Local ----------

function chayTuanTu(task) {
    const p = mutexChain.then(task, task);
    mutexChain = p.catch(() => {});
    return p;
}

function chuanHoaMessages(messages) {
    return (messages || []).map(m => {
        if (!m || m.content == null) return m;
        if (typeof m.content === 'string') return m;
        if (Array.isArray(m.content)) {
            return { ...m, content: m.content };
        }
        return { ...m, content: String(m.content) };
    });
}

function buildLocalBody({ messages, tools, toolChoice, responseFormat, maxTokens, stream, cfg }) {
    const la = cauHinhLocalAi(cfg);
    const hasTools = Array.isArray(tools) && tools.length > 0;
    return {
        model: la.model || 'bonsai-2.5-27b',
        messages: chuanHoaMessages(messages),
        temperature: 1.0,
        top_p: 0.95,
        top_k: 20,
        min_p: 0.0,
        presence_penalty: 0.0,
        repeat_penalty: 1.0,
        max_tokens: Math.min(16384, Math.max(Number(maxTokens) || 0, 8192)),
        stream: !!stream,
        ...(stream ? { stream_options: { include_usage: true } } : {}),
        ...(hasTools ? { tools, tool_choice: toolChoice || 'auto' } : {}),
        ...(responseFormat ? { response_format: responseFormat } : {})
    };
}

/**
 * Gọi Bonsai local (non-stream hoặc stream với docLuongFn).
 * Tự động kiểm tra điều kiện phần cứng, nạp model, xếp hàng tuần tự và giải phóng khi bị chặn.
 */
export async function goiLocalChat({
    messages, tools, toolChoice, responseFormat, maxTokens = 8000,
    stream = false, onChu = null, onNghi = null, signal = null, docLuongFn = null,
    images = [], tag = 'LocalAI', interactive = false, loai = 'chung'
}) {
    const cfg = loadConfig();
    const la = cauHinhLocalAi(cfg);
    if (!localAiDangBat(cfg)) throw new Error('Local AI chưa bật');

    if (Array.isArray(images) && images.length > 0) {
        if (!la.mmprojPath || !fs.existsSync(la.mmprojPath)) {
            throw new LocalAiUnsupportedError('Bonsai local chưa gắn file mmproj để đọc ảnh');
        }
    }
    const hasImgInMsg = (messages || []).some(m => Array.isArray(m?.content) && m.content.some(p => p?.type === 'image_url'));
    if (hasImgInMsg && (!la.mmprojPath || !fs.existsSync(la.mmprojPath))) {
        throw new LocalAiUnsupportedError('Bonsai local chưa gắn file mmproj để đọc ảnh');
    }
    // Lệnh bấm tay (Explorer, trợ lý): giữ Bonsai trước luật của việc nền (ngủ đêm) thêm 5 phút sau lần gọi cuối.
    // Trước 29/11 vòng giám sát 12 giây tắt llama-server ngay giữa lúc nạp cho Explorer → "llama-server thoát lúc nạp (-1)".
    if (interactive) state.tuongTacDen = Math.max(state.tuongTacDen || 0, Date.now() + GIU_TUONG_TAC_MS);

    if (customChatFn) {
        const snap = await probeHeThong(true);
        const evalRes = danhGiaDieuKien(snap, cfg, state, Date.now(), { loai, interactive });
        if (!evalRes.allowed) throw new LocalAiBlockedError(evalRes.reasons, evalRes.primaryReason);
        return chayTuanTu(async () => {
            state.activeInferCount++;
            state.lastUsedAt = Date.now();
            try {
                return await customChatFn({ messages, tools, toolChoice, responseFormat, maxTokens, stream, onChu, onNghi, tag, interactive, loai });
            } finally {
                state.activeInferCount = Math.max(0, state.activeInferCount - 1);
                state.lastUsedAt = Date.now();
            }
        });
    }

    return chayTuanTu(async () => {
        if (signal?.aborted) throw new Error('Đã dừng');
        const port = await ensureServerRunning({ interactive, loai });
        const body = buildLocalBody({ messages, tools, toolChoice, responseFormat, maxTokens, stream, cfg });
        const hetGio = AbortSignal.timeout(LOCAL_CHAT_TIMEOUT_MS);
        const combinedSignal = signal ? AbortSignal.any([signal, hetGio]) : hetGio;
        const t0 = Date.now();

        state.activeInferCount++;
        state.lastUsedAt = Date.now();
        try {
            const res = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
                signal: combinedSignal
            });

            if (!res.ok) {
                const errJson = await res.json().catch(() => null);
                throw new Error(errJson?.error?.message || `HTTP ${res.status}`);
            }

            if (stream) {
                if (typeof docLuongFn !== 'function') throw new Error('Thiếu hàm đọc luồng SSE');
                const kq = await docLuongFn(res.body, { onChu, onNghi });
                const u = kq.usage || {};
                const latencyMs = Date.now() - t0;
                const usedModel = kq.model || la.model || 'bonsai-2.5-27b';
                logger.info(`[${tag}] ${usedModel} @Local — ${u.prompt_tokens ?? '?'}→${u.completion_tokens ?? '?'} token, $0.00000, ${(latencyMs / 1000).toFixed(1)}s (luồng)`);
                ghiAiUsage({
                    tag, model: usedModel, provider: 'Bonsai-Local',
                    promptTokens: u.prompt_tokens || 0, completionTokens: u.completion_tokens || 0,
                    cost: 0, latencyMs, ok: true
                });
                return { message: kq.message, finish: kq.finish, usage: { ...u, cost: 0 }, model: usedModel, provider: 'Bonsai-Local' };
            }

            const data = await res.json().catch(() => null);
            if (!data || data.error) throw new Error(data?.error?.message || 'Phản hồi Local AI không hợp lệ');
            const choice = data.choices?.[0];
            const message = choice?.message || {};
            const text = typeof message.content === 'string' ? message.content : '';
            const u = data.usage || {};
            const latencyMs = Date.now() - t0;
            const usedModel = data.model || la.model || 'bonsai-2.5-27b';
            logger.info(`[${tag}] ${usedModel} @Local — ${u.prompt_tokens ?? '?'}→${u.completion_tokens ?? '?'} token, $0.00000, ${(latencyMs / 1000).toFixed(1)}s`);
            ghiAiUsage({
                tag, model: usedModel, provider: 'Bonsai-Local',
                promptTokens: u.prompt_tokens || 0, completionTokens: u.completion_tokens || 0,
                cost: 0, latencyMs, ok: true
            });
            return { text, message, finish: choice?.finish_reason || 'stop', usage: { ...u, cost: 0 }, model: usedModel, provider: 'Bonsai-Local' };
        } catch (err) {
            ghiAiUsage({ tag, model: la.model || 'bonsai-2.5-27b', provider: 'Bonsai-Local', latencyMs: Date.now() - t0, cost: 0, ok: false, error: err.message });
            throw err;
        } finally {
            state.activeInferCount = Math.max(0, state.activeInferCount - 1);
            state.lastUsedAt = Date.now();
            if (interactive) state.tuongTacDen = Date.now() + GIU_TUONG_TAC_MS;
        }
    });
}

// ---------- Chính sách định tuyến & Xả hàng đợi chạy bù ----------

export async function quyetDinhAiChoTin({ isUrgentHint = false } = {}, cfg = loadConfig()) {
    if (!localAiDangBat(cfg)) return { mode: 'openrouter', reasons: [] };
    const snap = await probeHeThong(false);
    const ev = danhGiaDieuKien(snap, cfg, state, Date.now(), { loai: 'tin_nhan' });
    if (ev.allowed) return { mode: 'local', reasons: [] };

    const policy = cauHinhLocalAi(cfg).openrouterKhiDung || 'khan_cap';
    if (policy === 'tat_ca') return { mode: 'openrouter', reasons: ev.reasons };
    if (policy === 'khan_cap' && isUrgentHint) return { mode: 'openrouter', reasons: ev.reasons };
    return { mode: 'queue', reasons: ev.reasons };
}

export function nenTamHoanNen(loai = 'chung', cfg = loadConfig()) {
    if (!localAiDangBat(cfg)) return false;
    const ev = danhGiaDieuKien(state.lastSnap, cfg, state, Date.now(), { loai });
    return !ev.allowed;
}

export async function xaTatCaHangDoi(force = false) {
    if (state.draining) return { ran: 0, deferred: laySoHangDoiBu(), skipped: 'đang xả hàng đợi' };
    const cfg = loadConfig();
    if (!localAiDangBat(cfg)) return { ran: 0, deferred: 0 };

    const snap = await probeHeThong(force);
    const ev = danhGiaDieuKien(snap, cfg, state, Date.now(), { loai: 'chay_bu' });
    if (!ev.allowed) return { ran: 0, deferred: laySoHangDoiBu(), blockedBy: ev.primaryReason };

    state.draining = true;
    phatTrangThai();
    let daChayTin = 0;
    let taoViec = 0;
    const delayMs = Math.max(0, Number(cauHinhLocalAi(cfg).delayGiuaLuotBuMs ?? 1500));

    try {
        // 1. Chạy bù các tin thường đã xếp hàng trong lúc Bonsai tạm dừng
        if (xuLyTinBuFn && hangDoiTinBu.length > 0) {
            catGonHangDoi();
            const batchMax = Math.max(1, Math.min(Number(cfg.ai?.batchMax) || 5, 5));
            while (hangDoiTinBu.length > 0) {
                const checkSnap = await probeHeThong(true);
                const checkEv = danhGiaDieuKien(checkSnap, loadConfig(), state, Date.now(), { loai: 'chay_bu' });
                if (!checkEv.allowed) {
                    logger.info(`[LocalAI] Tạm dừng xả hàng đợi chạy bù (${checkEv.primaryReason}) — còn ${hangDoiTinBu.length} tin`);
                    break;
                }
                const lo = hangDoiTinBu.slice(0, batchMax);
                try {
                    const kq = await xuLyTinBuFn(lo);
                    hangDoiTinBu.splice(0, lo.length);
                    luuHangDoi.schedule();
                    daChayTin += lo.length;
                    taoViec += Number(kq?.createdTasks || 0);
                } catch (e) {
                    if (e instanceof LocalAiBlockedError) break;
                    logger.warn(`[LocalAI] Lỗi chạy bù ${lo.length} tin: ${e.message}`);
                    // Bỏ qua lô lỗi cấu trúc để không tắc vĩnh viễn phần còn lại
                    hangDoiTinBu.splice(0, lo.length);
                    luuHangDoi.schedule();
                }
                if (hangDoiTinBu.length > 0 && delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
            }
            if (daChayTin > 0) {
                const body = `Bonsai vừa đọc bù ${daChayTin} tin thường xếp hàng lúc tạm dừng${taoViec ? ` và ghi ${taoViec} công việc` : ''}.`;
                logger.info(`[LocalAI] 📥 ${body}`);
                bus.emit('notice', { kind: 'local-ai-catchup', title: '🤖 Đã đọc bù tin thường bằng Bonsai', body, at: Date.now() });
            }
        }

        // 2. Kích hoạt lại các hàng đợi nền khác (autoplan, soanviec, ghinho, khofile, bantin)
        for (const [ten, fn] of drainHandlers) {
            const checkEv = danhGiaDieuKien(await probeHeThong(false), loadConfig(), state, Date.now(), { loai: ten });
            if (!checkEv.allowed) break;
            try {
                await fn();
            } catch (e) {
                logger.warn(`[LocalAI] Lỗi xả hàng đợi ${ten}: ${e.message}`);
            }
        }
    } finally {
        state.draining = false;
        phatTrangThai();
    }
    return { ran: daChayTin, createdTasks: taoViec, remaining: laySoHangDoiBu() };
}

// ---------- Vòng giám sát nền 12s & Điều khiển từ UI ----------

async function tickGiamSat() {
    const cfg = loadConfig();
    if (!localAiDangBat(cfg)) {
        if (state.serverPid) await dungServer('Local AI đã tắt trong cài đặt');
        return;
    }
    const snap = await probeHeThong(true);
    const now = Date.now();
    const ev = danhGiaDieuKien(snap, cfg, state, now);   // điều kiện cho việc NỀN (xả hàng đợi, trạng thái)

    // Nếu đang chạy mà chạm mốc cấm → tắt ngay trả VRAM cho app / game / pin.
    // Đang có lệnh bấm tay (Explorer / trợ lý) trong 5 phút qua: chỉ tắt khi điều kiện CỨNG chặn (game, pin, nóng, họp...),
    // không tắt vì luật của việc nền (khung giờ ngủ đêm) — trước đây tắt ngang lúc đang nạp → lỗi mã -1.
    const dangDungTay = now < (state.tuongTacDen || 0) || (state.startingPromise && state.activeInferCount > 0);
    const evTat = dangDungTay ? danhGiaDieuKien(snap, cfg, state, now, { interactive: true }) : ev;
    if (state.serverPid && !evTat.allowed) {
        await dungServer(evTat.primaryReason);
    }

    // Ngủ đông khi nhàn rỗi (chỉ tắt khi đang không xử lý request nào)
    const idleMin = Number(cauHinhLocalAi(cfg).idleUnloadPhut ?? 12);
    if (state.serverPid && state.activeInferCount === 0 && idleMin > 0 && state.lastUsedAt > 0) {
        const idleMs = now - state.lastUsedAt;
        if (idleMs >= idleMin * 60000) {
            await dungServer(`nhàn rỗi > ${idleMin} phút (trả VRAM)`);
        }
    }

    const changed = state.lastAllowed !== ev.allowed || state.lastPrimaryReason !== ev.primaryReason;
    state.lastAllowed = ev.allowed;
    state.lastPrimaryReason = ev.primaryReason;

    if (!ev.allowed && changed) {
        logger.info(`[LocalAI] ⏸️ Tạm dừng Bonsai: ${ev.primaryReason}`);
    }
    if (ev.allowed && changed) {
        logger.info(`[LocalAI] ▶️ Điều kiện thuận lợi — Bonsai sẵn sàng hoạt động lại`);
    }
    if (ev.allowed && !state.draining && (hangDoiTinBu.length > 0 || changed)) {
        xaTatCaHangDoi(false).catch(() => {});
    }
    if (changed) phatTrangThai();
}

export async function khoiDongLocalAi() {
    if (state.started) return;
    state.started = true;
    const cfg = loadConfig();
    if (cfg.localAi?.enabled) apDungDoUuTienThap(cfg);
    if (localAiDangBat(cfg)) {
        await probeHeThong(true);
        const ev = danhGiaDieuKien(state.lastSnap, cfg, state, Date.now());
        state.lastAllowed = ev.allowed;
        state.lastPrimaryReason = ev.primaryReason;
        logger.info(`🧠 Local AI (Bonsai): BẬT (${cauHinhLocalAi(cfg).model}, ưu tiên ${cauHinhLocalAi(cfg).priority || 'below_normal'}) — ${ev.allowed ? 'Sẵn sàng' : `Đang chờ (${ev.primaryReason})`}`);
    }
    tickTimer = setInterval(() => { tickGiamSat().catch(() => {}); }, TICK_MS);
    tickTimer.unref?.();
    phatTrangThai();
}

export async function dungLocalAi() {
    clearInterval(tickTimer);
    tickTimer = null;
    state.started = false;
    luuHangDoi.flush?.();
    await dungServer('ZaloBot dừng');
    if (guardProc && guardProc.exitCode === null) {
        try { guardProc.stdin.write('QUIT\n'); } catch {}
        await new Promise(r => setTimeout(r, 250));
        if (guardProc && guardProc.exitCode === null) {
            try { guardProc.kill(); } catch {}
        }
    }
    guardProc = null;
    guardReady = false;
}

export async function epTatServer() {
    return dungServer('tắt thủ công từ giao diện');
}

export async function epXaHangDoiBu() {
    return xaTatCaHangDoi(true);
}

export async function apDungCauHinhMoi() {
    const cfg = loadConfig();
    if (cfg.localAi?.enabled) apDungDoUuTienThap(cfg);
    await tickGiamSat();
    phatTrangThai();
    return trangThaiLocalAi(cfg);
}

export function trangThaiLocalAi(cfg = loadConfig()) {
    const la = cauHinhLocalAi(cfg);
    const active = localAiDangBat(cfg);
    const ev = active
        ? danhGiaDieuKien(state.lastSnap, cfg, state, Date.now())
        : { allowed: false, reasons: [{ code: 'tat', label: la.enabled ? 'Đang dùng OPENROUTER_BASE_URL ngoài' : 'Chưa bật' }], primaryReason: '' };
    // Lệnh bấm tay (Explorer / trợ lý) được chạy cả trong khung giờ ngủ đêm → màn giám sát cần biết riêng trạng thái này
    const evTay = active
        ? danhGiaDieuKien(state.lastSnap, cfg, state, Date.now(), { interactive: true, loai: 'explorer' })
        : ev;
    return {
        enabled: !!la.enabled,
        active,
        model: la.model || 'bonsai-2.5-27b',
        serverRunning: !!(state.serverPid && state.serverReady),
        serverPid: state.serverPid,
        allowed: ev.allowed,
        primaryReason: ev.primaryReason,
        reasons: ev.reasons,
        choLenhTay: { allowed: !!evTay.allowed, primaryReason: evTay.allowed ? '' : (evTay.primaryReason || evTay.reasons?.[0]?.label || '') },
        queuedMessages: laySoHangDoiBu(),
        draining: state.draining,
        manualPaused: !!la.tamDungThuCong,
        priority: la.priority || 'below_normal',
        snap: state.lastSnap ? {
            acOnline: state.lastSnap.acOnline,
            batteryPct: state.lastSnap.batteryPct,
            energySaver: state.lastSnap.energySaver,
            locked: state.lastSnap.locked,
            micActive: state.lastSnap.micActive,
            camActive: state.lastSnap.camActive,
            gpuFreeMB: state.lastSnap.gpuFreeMB,
            gpuTotalMB: state.lastSnap.gpuTotalMB,
            gpuTempC: state.lastSnap.gpuTempC
        } : null
    };
}

export const _noiBo = {
    state,
    hangDoiTinBu: () => hangDoiTinBu,
    xoaHangDoiBu() { hangDoiTinBu.length = 0; luuHangDoi.flush?.(); },
    datProbeThu(fn) { customProbeFn = fn; state.lastSnap = null; state.lastSnapAt = 0; },
    datServerGia(spawner) { serverSpawnerFn = spawner; },
    datChatGia(fn) { customChatFn = fn; },
    datChoPhepVoiMockOpenRouter(v) { allowWithMockOpenRouter = !!v; },
    resetTrangThai() {
        state.serverPid = null;
        state.serverReady = false;
        state.startingPromise = null;
        state.lastUsedAt = 0;
        state.lastGameAt = 0;
        state.lastGameDetail = '';
        state.lastUnpluggedAt = 0;
        state.thermalLocked = false;
        state.lastSnap = null;
        state.lastSnapAt = 0;
        state.lastAllowed = null;
        state.lastPrimaryReason = '';
        state.draining = false;
        state.activeInferCount = 0;
        state.tuongTacDen = 0;
        state.dungGanNhat = null;
    },
    tickGiamSat
};
