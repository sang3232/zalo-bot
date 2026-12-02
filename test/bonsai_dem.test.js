// Kiểm thử (29/11): vòng giám sát Bonsai KHÔNG tắt llama-server vì "khung giờ ngủ đêm" khi đang có lệnh bấm tay (Explorer /
// trợ lý) — trước đây tắt ngang lúc đang nạp → "llama-server thoát lúc nạp (4294967295)" kèm log thô mã màu ANSI; tóm tắt lỗi
// nạp dễ đọc; Explorer báo lỗi Bonsai đúng loại (không phải "tự thoát an toàn"). Máy chủ / máy giả, không nạp model thật.
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-bonsai-dem-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    ai: { ...realConfig.ai, enabled: false },
    autoSchedule: { enabled: false },
    reminders: { enabled: false },
    // Khung "ngủ đêm" phủ cả ngày → test chạy giờ nào cũng là ban đêm
    timeSettings: { ...(realConfig.timeSettings || {}), nightMode: { enabled: true, startHour: 0, endHour: 24 } },
    localAi: { ...realConfig.localAi, enabled: true, model: 'bonsai-test', tamDungThuCong: false, nguDemKhongChay: true, idleUnloadPhut: 0, hoiSauGameGiay: 0, hoiSauCamSacGiay: 0 }
}, null, 2));

const { taoBoTest } = await import('./helper.js');
const localai = await import('../src/localai.js');
const { khamPhaWebVoiBonsai } = await import('../src/troly/bonsai_explorer.js');
const { test, ketThuc } = taoBoTest('Bonsai ban đêm: lệnh bấm tay không bị tắt ngang + lỗi nạp dễ đọc');
const section = (t) => console.log(`\n── ${t}`);
const { _noiBo } = localai;

const mayOn = { acOnline: true, batteryPct: 100, energySaver: false, locked: false, micActive: false, camActive: false, gpuFreeMB: 20000, gpuTotalMB: 24000, gpuTempC: 50, processes: [], gpuProcs: [], gameProcesses: [], heavyGpuApps: [], error: '' };
let snap = { ...mayOn };
_noiBo.datProbeThu(async () => snap);
const daTat = [];
_noiBo.datServerGia({ start: async () => ({ pid: 777, port: 18085 }), kill: async (pid) => { daTat.push(pid); } });

// ═══════════════════════════════════════════════════
section('Vòng giám sát 12 giây lúc ban đêm');
_noiBo.resetTrangThai();
Object.assign(_noiBo.state, { serverPid: 777, serverReady: true, lastUsedAt: Date.now() });
await _noiBo.tickGiamSat();
test('Không có lệnh bấm tay → tắt Bonsai vì ngủ đêm (như cũ)', [daTat, _noiBo.state.dungGanNhat?.lyDo], [[777], 'Đang trong khung giờ ngủ đêm']);

daTat.length = 0;
_noiBo.resetTrangThai();
_noiBo.datChatGia(async () => ({ message: { role: 'assistant', content: '{}' }, finish: 'stop', usage: {}, model: 'bonsai-test' }));
const kq = await localai.goiLocalChat({ messages: [{ role: 'user', content: 'chào' }], interactive: true, loai: 'explorer' });
test('Lệnh bấm tay (Explorer) chạy được lúc ban đêm + giữ Bonsai thêm ~5 phút', [!!kq, _noiBo.state.tuongTacDen > Date.now() + 4 * 60000], [true, true]);
Object.assign(_noiBo.state, { serverPid: 777, serverReady: true, lastUsedAt: Date.now() });
await _noiBo.tickGiamSat();
await _noiBo.tickGiamSat();
test('Đang trong 5 phút sau lệnh bấm tay → vòng giám sát KHÔNG tắt Bonsai vì ngủ đêm (lỗi mã -1 trước đây)', [daTat, _noiBo.state.serverPid], [[], 777]);

snap = { ...mayOn, quns: 3 };
await _noiBo.tickGiamSat();
test('…nhưng điều kiện cứng (mở game toàn màn hình) vẫn tắt ngay', [daTat, /game/i.test(_noiBo.state.dungGanNhat?.lyDo || '')], [[777], true]);

snap = { ...mayOn };
daTat.length = 0;
Object.assign(_noiBo.state, { serverPid: 777, serverReady: true, tuongTacDen: Date.now() - 1000, lastGameAt: 0 });
await _noiBo.tickGiamSat();
test('Hết 5 phút giữ → tắt lại vì ngủ đêm (trả VRAM)', daTat, [777]);
const evNen = localai.danhGiaDieuKien(snap, undefined, _noiBo.state, Date.now());
test('Việc nền (xả hàng đợi, bản tin...) vẫn bị chặn ban đêm', [evNen.allowed, evNen.reasons.some(r => r.code === 'ngu_dem')], [false, true]);

// ═══════════════════════════════════════════════════
section('Lỗi nạp llama-server: bỏ mã màu, câu dễ hiểu');
const E = '\x1b';
const tailThat = `${E}[0m (see https://github.com/ggml-org/llama.cpp/pull/25655)${E}[0m ${E}[34m0.00.107.596${E}[0m ${E}[32mI ${E}[0msrv load_model: loading model 'C:\\models\\Bonsai.gguf' ${E}[34m0.03.485.627${E}[0m ${E}[32mI ${E}[0mcmn init: llama threadpool init, n_threads = 6`;
let t = localai.tomTatLoiLlama(tailThat, 4294967295);
test('Log mẫu llama-server (mã 4294967295): không còn mã màu, mã thoát hiện -1, không dán link PR',
    [/\x1b|\[0m|\[34m/.test(`${t.lyDo} ${t.chiTiet}`), t.lyDo, /github/.test(t.chiTiet)],
    [false, 'llama-server dừng khi đang nạp model (mã thoát -1)', false]);
t = localai.tomTatLoiLlama(`${E}[31mE${E}[0m ggml_backend_cuda_buffer_type_alloc_buffer: allocating 9216.00 MiB on device 0: cudaMalloc failed: out of memory`, 1);
test('Hết VRAM → nói rõ + dòng lỗi gốc', [/VRAM/.test(t.lyDo), /cudaMalloc failed/.test(t.chiTiet)], [true, true]);
t = localai.tomTatLoiLlama('error: invalid argument: --spec-type', 1);
test('Bản llama.cpp không nhận tham số → nói rõ', /tham số/.test(t.lyDo), true);
test('boMaMau bỏ được cả mã ESC[...m', localai.boMaMau(`${E}[32mI ${E}[0mxong`), 'I xong');

// ═══════════════════════════════════════════════════
section('Explorer: Bonsai lỗi → báo lỗi Bonsai, không phải "tự thoát an toàn"');
const phienGia = async (_url, { onTrangSanSang }) => onTrangSanSang({
    lanDau: { url: 'https://truong.example/', tieuDe: 'Trường', chu: 'Thông báo tuyển sinh lớp 10', ungVien: [], dauHieu: [], thongKe: {} },
    chupAnh: async () => null,
    bamTag: async () => { throw new Error('không dùng'); },
    cuon: async () => { throw new Error('không dùng'); },
    quayLai: async () => { throw new Error('không dùng'); }
});
const suKien = [];
const kqEx = await khamPhaWebVoiBonsai({
    url: 'https://truong.example/',
    moSandboxFn: phienGia,
    quyetDinhFn: async () => { throw new Error(`llama-server thoát lúc nạp (4294967295): ${E}[0m srv load_model`); },
    onSuKien: (e) => suKien.push(e)
});
const evThoat = suKien.find(e => e.loai === 'tu-thoat');
test('kết quả tuThoatLoai "bonsai", lý do không còn mã màu, sự kiện kieu "bonsai"',
    [kqEx.tuThoatLoai, /\x1b|\[0m/.test(kqEx.lyDoThoat), /^Bonsai không chạy được/.test(kqEx.lyDoThoat), evThoat?.kieu],
    ['bonsai', false, true, 'bonsai']);

try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows còn giữ file */ }
ketThuc();
process.exit(0);
