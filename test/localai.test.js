// Kiểm thử: Local AI (Bonsai 2.5 27B) — 9 mốc bảo vệ, tắt llama-server khi vi phạm / nhàn rỗi,
// tin khẩn sang OpenRouter khi dừng, tin thường xếp hàng & chạy bù tự động, LLM fallback & API giao diện.
// Chạy trong thư mục tạm, không chạm config thật hay tiến trình GPU thật.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-localai-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
delete process.env.ZALOBOT_DISABLE_LOCAL_AI;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    urgentKeywords: ['sập', 'gấp', 'khẩn'],
    vipSenders: ['Sếp'],
    cooldownMinutes: 0,
    enableSoundAlert: false,
    autoTaskFromAlerts: false,
    ignoreOwnMessages: true,
    timeSettings: {
        ...realConfig.timeSettings,
        nightMode: { enabled: true, startHour: 22, endHour: 7 }
    },
    ai: { ...realConfig.ai, enabled: true, model: 'test/openrouter', scope: 'all', batchWindowMs: 40, batchMax: 5, skipTrivial: true },
    autoSchedule: { enabled: false },
    taskDetails: { enabled: false },
    chatMemory: { enabled: false },
    reminders: { enabled: false },
    ngayLe: { enabled: false },
    banTin: { enabled: true, sang: '06:30', toi: '21:30' },
    localAi: {
        ...realConfig.localAi,
        enabled: true,
        model: 'bonsai-2.5-27b',
        port: 18999,
        ctxSize: 32768,
        threads: 6,
        reasoningEffort: 'medium',
        priority: 'below_normal',
        openrouterKhiDung: 'khan_cap',
        troLyOpenRouterFallback: true,
        idleUnloadPhut: 12,
        delayGiuaLuotBuMs: 20,
        hoiSauGameGiay: 90,
        hoiSauCamSacGiay: 15,
        pinToiThieuPct: 20,
        vramTrongToiThieuMB: 11000,
        nguongGpuAppMB: 1500,
        nhietDoGpuToiDa: 83,
        nhietDoHoiPhuc: 73
    }
}, null, 2));

const TEST_KEY = 'sk-or-v1-test-localai-0123456789abcdef';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const throws = (fn) => { try { fn(); return false; } catch { return true; } };
const throwsAsync = async (p) => { try { await p; return false; } catch { return true; } };

// ---------- Mock OpenRouter Cloud ----------
const openrouterReqs = [];
const mockOpenRouter = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    openrouterReqs.push(body);
    let content;
    const lastContent = body.messages?.at(-1)?.content;
    if (lastContent === 'ping') {
        content = '{"ok": true}';
    } else if (body.response_format?.json_schema?.name === 'phan_tich_tin') {
        const ds = JSON.parse(lastContent).tin_nhan || [];
        content = JSON.stringify({
            ket_qua: ds.map(t => ({
                id: t.id,
                urgent: /tai nạn|gấp|sập/i.test(t.noi_dung),
                reason: 'OpenRouter cứu trợ khi Bonsai dừng',
                task: /nộp|báo cáo|mang/i.test(t.noi_dung) ? { title: `Cloud: ${t.noi_dung.slice(0, 40)}`, due: null, priority: 'high' } : null
            }))
        });
    } else if (body.tools?.length) {
        content = 'Trả lời qua OpenRouter tool fallback';
    } else {
        content = JSON.stringify({ ok: true, nguon: 'openrouter' });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        model: body.model,
        provider: 'OpenRouter-Mock',
        usage: { prompt_tokens: 20, completion_tokens: 10, cost: 0.0005 },
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }]
    }));
});
await new Promise(resolve => mockOpenRouter.listen(0, '127.0.0.1', resolve));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mockOpenRouter.address().port}`;

// ---------- Mock Local Bonsai Server (llama-server.exe giả lập) ----------
const localReqs = [];
const killedPids = [];
let startedCount = 0;
const mockLlama = http.createServer(async (req, res) => {
    if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end('{"status":"ok"}');
    }
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}');
    localReqs.push(body);
    const lastContent = body.messages?.at(-1)?.content;
    let content;
    if (lastContent === 'ping') {
        content = '{"ok": true}';
    } else if (body.response_format?.json_schema?.name === 'phan_tich_tin') {
        const ds = JSON.parse(lastContent).tin_nhan || [];
        content = JSON.stringify({
            ket_qua: ds.map(t => ({
                id: t.id,
                urgent: /sập|khẩn/i.test(t.noi_dung),
                reason: 'Phân tích bởi Bonsai local',
                task: /nộp|báo cáo|mang|đóng tiền/i.test(t.noi_dung)
                    ? { title: `Bonsai: ${t.noi_dung.slice(0, 45)}`, due: null, priority: 'medium' }
                    : null
            }))
        });
    } else if (body.tools?.length) {
        content = 'Trả lời từ Bonsai Local tool';
    } else {
        content = JSON.stringify({ ket_luat: 'bonsai-ok' });
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        model: body.model || 'bonsai-2.5-27b',
        usage: { prompt_tokens: 15, completion_tokens: 12 },
        choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }]
    }));
});
await new Promise(resolve => mockLlama.listen(0, '127.0.0.1', resolve));
const llamaPort = mockLlama.address().port;

const { taoBoTest } = await import('./helper.js');
const { setSecret } = await import('../src/store.js');
const { loadConfig, saveConfig } = await import('../src/config.js');
const { listTasks } = await import('../src/tasks.js');
const { testConnection } = await import('../src/ai.js');
const { askJson, goiCongCu } = await import('../src/llm.js');
const { handleMessage } = await import('../src/pipeline.js');
const { startServer } = await import('../src/server.js');
const localai = await import('../src/localai.js');

const { danhGiaDieuKien, laySoHangDoiBu, nenTamHoanNen, _noiBo } = localai;

setSecret('openrouterApiKey', TEST_KEY);
_noiBo.datChoPhepVoiMockOpenRouter(true);

const healthySnap = (extra = {}) => ({
    acOnline: true,
    hasBattery: true,
    batteryPct: 85,
    energySaver: false,
    locked: false,
    quns: 2,
    micActive: false,
    camActive: false,
    micApps: [],
    camApps: [],
    gpuFreeMB: 14500,
    gpuTotalMB: 16384,
    gpuTempC: 52,
    processes: ['explorer', 'zalocall', 'msedge', 'steam', 'dwm'],
    gpuProcs: [
        { name: 'dwm', pid: 100, mb: 400 },
        { name: 'msedge', pid: 102, mb: 900 }
    ],
    ...extra
});

let currentSnap = healthySnap();
_noiBo.datProbeThu(async () => currentSnap);
_noiBo.datServerGia({
    start: async () => {
        startedCount++;
        return { pid: 99000 + startedCount, port: llamaPort };
    },
    kill: async (pid) => {
        killedPids.push(pid);
    }
});

const { test, ketThuc } = taoBoTest('Local AI (Ternary Bonsai 2.5 27B)');
const section = (t) => console.log(`\n${t}`);

// ═══════════════════════════════════════════════════
section('🛡️ Đánh giá 9 mốc điều kiện & chống nhận nhầm nền');
const dayNow = new Date(2026, 10, 27, 14, 0, 0).getTime(); // 14:00 (ban ngày)
const nightNow = new Date(2026, 10, 27, 23, 30, 0).getTime(); // 23:30 (ban đêm)
const sangDigestNow = new Date(2026, 10, 28, 6, 32, 0).getTime(); // Sát bản tin sáng 06:30

{
    const cfg = loadConfig();
    const st = { serverPid: null, serverReady: false, lastGameAt: 0, lastUnpluggedAt: 0, thermalLocked: false };
    test('máy cắm sạc, rảnh, idle Steam/ZaloCall/Edge → được phép chạy Bonsai',
        danhGiaDieuKien(healthySnap(), cfg, st, dayNow).allowed, true);

    // Mốc 1: Chơi game (D3D fullscreen / tên game / VRAM hog + cooldown sau game)
    test('D3D fullscreen (quns=3) → chặn chơi game',
        danhGiaDieuKien(healthySnap({ quns: 3 }), cfg, { ...st }, dayNow).reasons[0]?.code, 'choi_game');
    test('tiến trình game (Valorant.exe) → chặn chơi game',
        danhGiaDieuKien(healthySnap({ processes: ['VALORANT.exe'] }), cfg, { ...st }, dayNow).reasons[0]?.code, 'choi_game');
    const stGame = { ...st };
    const rHog = danhGiaDieuKien(healthySnap({ gpuProcs: [{ name: 'Random3DGame', pid: 555, mb: 4200 }] }), cfg, stGame, dayNow);
    test('tiến trình 3D ăn >=1500 MB VRAM → chặn chơi game', [rHog.allowed, rHog.reasons[0]?.code], [false, 'choi_game']);
    test('vừa thoát game 10s (chưa hết 90s hạ nhiệt) → vẫn chờ',
        danhGiaDieuKien(healthySnap(), cfg, stGame, dayNow + 10000).reasons[0]?.code, 'cho_sau_game');
    test('sau thoát game 95s → được chạy lại',
        danhGiaDieuKien(healthySnap(), cfg, stGame, dayNow + 95000).allowed, true);

    // Mốc 2: Mất sạc & hồi sạc
    const stSac = { ...st };
    test('rút sạc (acOnline=false) → chặn mat_sac',
        danhGiaDieuKien(healthySnap({ acOnline: false }), cfg, stSac, dayNow).reasons[0]?.code, 'mat_sac');
    test('vừa cắm sạc lại 5s (chưa hết 15s ổn định) → chờ',
        danhGiaDieuKien(healthySnap({ acOnline: true }), cfg, stSac, dayNow + 5000).reasons[0]?.code, 'cho_sac_on_dinh');
    test('cắm sạc đủ 16s → được chạy lại',
        danhGiaDieuKien(healthySnap({ acOnline: true }), cfg, stSac, dayNow + 16000).allowed, true);

    // Mốc 3: Phần mềm nặng & thiếu VRAM
    test('mở Blender → chặn app_nang',
        danhGiaDieuKien(healthySnap({ processes: ['blender.exe'] }), cfg, { ...st }, dayNow).reasons[0]?.code, 'app_nang');
    test('VRAM trống thấp khi server chưa nạp → chặn thieu_vram',
        danhGiaDieuKien(healthySnap({ gpuFreeMB: 5200 }), cfg, { ...st, serverPid: null, serverReady: false }, dayNow).reasons[0]?.code, 'thieu_vram');
    test('VRAM trống thấp khi chính Bonsai đang nạp VRAM → không tự chặn mình',
        danhGiaDieuKien(healthySnap({ gpuFreeMB: 3000 }), cfg, { ...st, serverPid: 123, serverReady: true }, dayNow).allowed, true);

    // Mốc 4: Họp video / Mic / Camera / Thuyết trình
    test('bật microphone / webcam → chặn hop_video',
        [
            danhGiaDieuKien(healthySnap({ micActive: true, micApps: ['zalo.exe'] }), cfg, { ...st }, dayNow).reasons[0]?.code,
            danhGiaDieuKien(healthySnap({ camActive: true }), cfg, { ...st }, dayNow).reasons[0]?.code,
            danhGiaDieuKien(healthySnap({ quns: 4 }), cfg, { ...st }, dayNow).reasons[0]?.code
        ],
        ['hop_video', 'hop_video', 'hop_video']);

    // Mốc 5: Quá nhiệt GPU + Hysteresis 83°C -> 73°C
    const stTemp = { ...st };
    test('GPU chạm 84°C → khóa nhiệt',
        danhGiaDieuKien(healthySnap({ gpuTempC: 84 }), cfg, stTemp, dayNow).reasons[0]?.code, 'qua_nong');
    test('GPU hạ còn 77°C (trên 73°C) → vẫn giữ khóa nhiệt tránh bật tắt liên tục',
        danhGiaDieuKien(healthySnap({ gpuTempC: 77 }), cfg, stTemp, dayNow + 5000).reasons[0]?.code, 'qua_nong');
    test('GPU hạ xuống 72°C → mở khóa nhiệt',
        danhGiaDieuKien(healthySnap({ gpuTempC: 72 }), cfg, stTemp, dayNow + 10000).allowed, true);

    // Mốc 6: Khóa màn hình
    test('màn hình khóa → chặn khoa_man_hinh',
        danhGiaDieuKien(healthySnap({ locked: true }), cfg, { ...st }, dayNow).reasons[0]?.code, 'khoa_man_hinh');

    // Mốc 7: Ngủ đêm & ngoại lệ tương tác / bản tin sáng
    test('23:30 việc nền → chặn ngu_dem; hỏi Trợ lý tay → cho chạy; sát giờ bản tin sáng → cho chạy',
        [
            danhGiaDieuKien(healthySnap(), cfg, { ...st }, nightNow).reasons[0]?.code,
            danhGiaDieuKien(healthySnap(), cfg, { ...st }, nightNow, { interactive: true }).allowed,
            danhGiaDieuKien(healthySnap(), cfg, { ...st }, sangDigestNow, { loai: 'ban_tin' }).allowed
        ],
        ['ngu_dem', true, true]);

    // Mốc 8 & 9: Tiết kiệm pin + Tạm dừng thủ công
    test('Windows Battery Saver → chặn tiet_kiem_pin',
        danhGiaDieuKien(healthySnap({ energySaver: true }), cfg, { ...st }, dayNow).reasons[0]?.code, 'tiet_kiem_pin');
    test('tạm dừng thủ công → chặn tam_dung_thu_cong',
        danhGiaDieuKien(healthySnap(), { ...cfg, localAi: { ...cfg.localAi, tamDungThuCong: true } }, { ...st }, dayNow).reasons[0]?.code, 'tam_dung_thu_cong');
}

// ═══════════════════════════════════════════════════
section('🔄 Định tuyến: Khỏe → Bonsai | Đang dừng: Khẩn → OpenRouter, Thường → Xếp hàng & Chạy bù');
// Dùng cấu hình ổn định (tắt nguDem trong phần test live nếu chạy giờ tối thật, không làm lệch test)
saveConfig({ localAi: { nguDemKhongChay: false, hoiSauGameGiay: 0, hoiSauCamSacGiay: 0 } });
_noiBo.resetTrangThai();
_noiBo.xoaHangDoiBu();
await localai.khoiDongLocalAi();

// 1. Khi máy khỏe: tin thường chạy thẳng Bonsai local
let dNormal = await handleMessage({ sender: 'Bạn An', content: 'Nhớ nộp báo cáo thực hành trước thứ 6 nhé' });
test('máy khỏe → xử lý bằng Bonsai local, không tốn OpenRouter',
    [dNormal.source, localReqs.length >= 1, openrouterReqs.length, listTasks().some(t => t.title.includes('Bonsai:'))],
    ['ai', true, 0, true]);

// Đảm bảo llama-server mock đang "chạy" với PID thật, rồi giả lập vào game -> phải kill ngay
test('llama-server giả lập đã được nạp PID', Boolean(_noiBo.state.serverPid && _noiBo.state.serverReady), true);
const activePidBeforeGame = _noiBo.state.serverPid;

currentSnap = healthySnap({ quns: 3 }); // Bật game toàn màn hình
await _noiBo.tickGiamSat();
test('vừa vào game → tắt ngay llama-server trả VRAM',
    [killedPids.includes(activePidBeforeGame), _noiBo.state.serverPid, nenTamHoanNen('lich')],
    [true, null, true]);

// 2. Trong lúc đang chơi game:
// 2a. Tin có dấu hiệu khẩn -> chuyển ngay sang OpenRouter
const orBeforeUrgent = openrouterReqs.length;
const localBeforeUrgent = localReqs.length;
const dUrgent = await handleMessage({ sender: 'Mẹ', content: 'Gấp lắm rồi, bị tai nạn ở ngã tư!' });
test('đang chơi game + tin khẩn → OpenRouter xử lý ngay, bật cảnh báo khẩn',
    [openrouterReqs.length - orBeforeUrgent >= 1, localReqs.length - localBeforeUrgent, dUrgent.alerted],
    [true, 0, true]);

// 2b. Tin thường -> không gọi OpenRouter, xếp hàng vào hangDoiTinBu
const orBeforeQueue = openrouterReqs.length;
const dQ1 = await handleMessage({ sender: 'Lớp trưởng', content: 'Thầy dặn mai mang vở bài tập toán nhé' });
const dQ2 = await handleMessage({ sender: 'Thủ quỹ', content: 'Tuần sau nhớ đóng tiền tài liệu 50k' });
test('đang chơi game + tin thường → không tốn OpenRouter, xếp vào hàng đợi chạy bù',
    [openrouterReqs.length - orBeforeQueue, dQ1.deferredLocalAi, dQ2.deferredLocalAi, laySoHangDoiBu()],
    [0, true, true, 2]);
await sleep(150);
test('hàng đợi chạy bù được ghi ra đĩa data/local_ai_queue.json',
    fs.existsSync(path.join(process.env.ZALOBOT_DATA_DIR, 'local_ai_queue.json')), true);

// 3. Thoát game -> tickGiamSat tự xả hàng đợi bằng Bonsai & tạo việc bỏ lỡ
let catchupNotice = null;
const { bus } = await import('../src/bus.js');
bus.on('notice', (n) => { if (n.kind === 'local-ai-catchup') catchupNotice = n; });

const orBeforeDrain = openrouterReqs.length;
const localBeforeDrain = localReqs.length;
currentSnap = healthySnap();
await _noiBo.tickGiamSat();
for (let i = 0; i < 30 && (laySoHangDoiBu() > 0 || _noiBo.state.draining); i++) await sleep(30);

test('thoát game → Bonsai tự xả hết hàng đợi chạy bù & không gọi OpenRouter',
    [laySoHangDoiBu(), openrouterReqs.length - orBeforeDrain, localReqs.length > localBeforeDrain, !!catchupNotice],
    [0, 0, true, true]);
test('việc từ tin thường xếp hàng đã được tạo sau khi chạy bù',
    listTasks().some(t => t.title.includes('Bonsai: Thầy dặn mai mang vở bài tập')), true);

// 4. Kiểm tra tự ngủ đông khi nhàn rỗi > idleUnloadPhut
const pidForIdle = _noiBo.state.serverPid;
_noiBo.state.lastUsedAt = Date.now() - 15 * 60000;
await _noiBo.tickGiamSat();
test('nhàn rỗi > 12 phút → tự tắt llama-server giải phóng VRAM',
    [killedPids.includes(pidForIdle), _noiBo.state.serverPid],
    [true, null]);

// ═══════════════════════════════════════════════════
section('🧩 Fallback của llm.js & Kiểm tra config / API /api/local-ai*');
// Khi đang rút sạc: nenTamHoanNen = true; askJson mặc định không fallback trừ khi allowOpenRouterFallback=true
currentSnap = healthySnap({ acOnline: false });
await _noiBo.tickGiamSat();
test('nền tạm hoãn khi mất sạc & askJson giữ cho hàng đợi (ném LocalAiBlockedError)',
    [
        nenTamHoanNen('soan_viec'),
        await throwsAsync(askJson({ system: 's', user: 'u', schemaName: 'test', schema: { type: 'object', properties: {} } }))
    ],
    [true, true]);

const orBeforeFallback = openrouterReqs.length;
const fbRes = await askJson({
    system: 's', user: 'u', schemaName: 'test', schema: { type: 'object', properties: {} },
    interactive: true, allowOpenRouterFallback: true
});
const toolRes = await goiCongCu({
    messages: [{ role: 'user', content: 'Hỏi' }],
    tools: [{ type: 'function', function: { name: 'tra', parameters: { type: 'object', properties: {} } } }],
    interactive: true, allowOpenRouterFallback: true
});
test('việc tương tác (Trợ lý / bấm tay) khi Bonsai dừng → fallback sang OpenRouter',
    [fbRes.data?.nguon, toolRes.data?.message?.content, openrouterReqs.length - orBeforeFallback],
    ['openrouter', 'Trả lời qua OpenRouter tool fallback', 2]);

currentSnap = healthySnap();
await _noiBo.tickGiamSat();

test('saveConfig kiểm tra hợp lệ các trường localAi',
    [
        throws(() => saveConfig({ localAi: { port: 80 } })),
        throws(() => saveConfig({ localAi: { ctxSize: 1000 } })),
        throws(() => saveConfig({ localAi: { priority: 'high' } })),
        throws(() => saveConfig({ localAi: { nhietDoGpuToiDa: 150 } })),
        saveConfig({ localAi: { priority: 'idle' } }).localAi.priority
    ],
    [true, true, true, true, 'idle']);
saveConfig({ localAi: { priority: 'below_normal' } });

// HTTP API endpoints
const { server, port } = await startServer({
    port: 0,
    getBotStatus: () => ({ state: 'ui-only' }),
    onTestMessage: (m) => handleMessage({ ...m, isTest: true })
});
const request = ({ method = 'GET', path: urlPath = '/', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
});
const home = await request();
const cookie = (home.headers['set-cookie']?.[0] || '').split(';')[0];
const jsonHdr = { 'Content-Type': 'application/json', Cookie: cookie };

const stApi = JSON.parse((await request({ path: '/api/state', headers: { Cookie: cookie } })).body);
test('/api/state trả về trạng thái localAi đầy đủ',
    [Boolean(stApi.localAi?.enabled), stApi.localAi?.model, typeof stApi.localAi?.queuedMessages],
    [true, 'bonsai-2.5-27b', 'number']);

const testLocalRes = JSON.parse((await request({ method: 'POST', path: '/api/local-ai/test', headers: jsonHdr, body: {} })).body);
test('POST /api/local-ai/test gọi thẳng Bonsai local',
    [testLocalRes.ok, testLocalRes.model],
    [true, 'bonsai-2.5-27b']);

const pauseRes = JSON.parse((await request({ method: 'POST', path: '/api/local-ai/pause', headers: jsonHdr, body: { paused: true } })).body);
test('POST /api/local-ai/pause tạm dừng & tự tắt llama-server ngay',
    [pauseRes.localAi?.manualPaused, pauseRes.localAi?.allowed, pauseRes.localAi?.serverRunning],
    [true, false, false]);

const resumeRes = JSON.parse((await request({ method: 'POST', path: '/api/local-ai/pause', headers: jsonHdr, body: { paused: false } })).body);
test('POST /api/local-ai/pause (paused=false) mở lại ngay',
    [resumeRes.localAi?.manualPaused, resumeRes.localAi?.allowed],
    [false, true]);

const unloadRes = JSON.parse((await request({ method: 'POST', path: '/api/local-ai/unload', headers: jsonHdr, body: {} })).body);
test('POST /api/local-ai/unload hợp lệ', typeof unloadRes.unloaded, 'boolean');

await localai.dungLocalAi();
await new Promise(resolve => server.close(resolve));
await new Promise(resolve => mockLlama.close(resolve));
await new Promise(resolve => mockOpenRouter.close(resolve));
try {
    fs.rmSync(tmp, { recursive: true, force: true });
} catch { /* Windows có thể giữ handle SQLite/log tới khi tiến trình thoát */ }

ketThuc();
