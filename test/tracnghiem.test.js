// Kiểm thử: trắc nghiệm nhanh ("Tôi là ai" & tham gia sự kiện) — src/tracnghiem.js, API, lọc tổ/nhóm/sự kiện trong autoplan/reminders/bantin.
// Chạy trong thư mục tạm, OpenRouter giả lập cục bộ — không đụng dữ liệu thật, không gọi mạng.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-tracnghiem-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
process.env.YUYUKO_HOP_THU_DIR = path.join(tmp, 'yuyuko');
fs.mkdirSync(process.env.YUYUKO_HOP_THU_DIR, { recursive: true });
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.GLM_MODEL;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    ai: { ...realConfig.ai, enabled: false },
    autoSchedule: { ...(realConfig.autoSchedule || {}), enabled: false },
    reminders: { enabled: false },
    khoFile: { enabled: false },
    camDoc: ['Nhóm Bí Mật'],
    troLy: { enabled: true, model: 'test/tro-ly' },
    canPhanHoi: { enabled: true, gioCho: 1, tenCuaToi: ['Minh Anh'] }
}, null, 2));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

const mockRequests = [];
const mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    mockRequests.push(body);
    const answer = { ban_tin: 'Bản tin test.', cau_ngan: 'Ngắn gọn.' };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: body.model, provider: 'Giả', usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 }, choices: [{ message: { content: JSON.stringify(answer) } }] }));
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mock.address().port}`;

const { taoBoTest } = await import('./helper.js');
const { setSecret, flushPending } = await import('../src/store.js');
const { loadConfig } = await import('../src/config.js');
const kho = await import('../src/kho.js');
const { createDoc } = await import('../src/tailieu.js');
const { createTask, updateTask, listTasks } = await import('../src/tasks.js');
const { hoSoChoAI, listHoSo } = await import('../src/hoso.js');
const tn = await import('../src/tracnghiem.js');
const { layNhacDenHan } = await import('../src/reminders.js');
const autoplan = await import('../src/autoplan.js');
const bantin = await import('../src/bantin.js');
const { startServer } = await import('../src/server.js');
setSecret('openrouterApiKey', 'sk-or-v1-test-key-quiz-0123456789');

const { test, ketThuc } = taoBoTest('Trắc nghiệm nhanh (tracnghiem.js)');
const section = (t) => console.log(`\n── ${t}`);
const throwsStatus = (fn) => { try { fn(); return 0; } catch (e) { return e.status || 400; } };

const now = Date.now();
const homNay = new Date(now);
const mai = new Date(now + 86400000);
const kia = new Date(now + 2 * 86400000);
const baNgay = new Date(now + 3 * 86400000);

// ═══════════════════════════════════════════════════
section('Quét ứng viên cục bộ & tách biệt camDoc');
kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Cô Hạnh', content: 'Nhắc @BiBi, @Trần Hoài Nam ơi và @All: Tổ 1 và Tổ 2 lớp 12A chuẩn bị trại nhé', guiLuc: now - 50000 });
kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, isSelf: true, content: 'Dạ Tổ 2 nhận làm cổng trại ạ', guiLuc: now - 40000 });
kho.luuTin({ sender: 'CLB Kỹ Thuật', groupName: 'CLB Kỹ Thuật', isGroup: true, nguoiGui: 'Tuấn', content: 'Nhóm 4 phụ trách âm thanh CLB Kỹ Thuật nha', guiLuc: now - 30000 });
kho.luuTin({ sender: 'Nhóm Bí Mật', groupName: 'Nhóm Bí Mật', isGroup: true, nguoiGui: 'X', content: '@SecretUser Tổ 9 Lớp 11Z Nhóm 99 bí mật', guiLuc: now - 20000 });

createDoc({ ten: 'Danh sách lớp 12A', noiDung: 'Tổ 1: An\nTổ 2: Minh Anh\nTổ 3: Lan\nTổ 4: Hùng' });

const tCamp1 = createTask({ title: 'Nộp tiền Hội trại 20/11 (14/11 → 17/11)', due: dayKey(mai), dueEnd: dayKey(baNgay) }, { type: 'lich', chat: 'Lớp 12A', sender: 'Thủ quỹ' });
const tCamp2 = createTask({ title: 'Chuẩn bị trại Hội trại 20/11', due: dayKey(kia) }, { type: 'zalo', chat: 'Lớp 12A', sender: 'Lớp trưởng' });
const tCampManual = createTask({ title: 'Mang đồ cá nhân Hội trại 20/11', due: dayKey(mai) }, { type: 'manual' });
const tCampEdited = createTask({ title: 'Chuẩn bị dây dù Hội trại 20/11', due: dayKey(mai) }, { type: 'lich', chat: 'Lớp 12A', sender: 'Lớp trưởng' });
updateTask(tCampEdited.id, { title: 'Mang dây dù Hội trại 20/11 (đã sửa)' }, { boiNguoiDung: true });
createTask({ title: 'Sự kiện mật Tổ 9 Nhóm 99', due: dayKey(mai) }, { type: 'lich', chat: 'Nhóm Bí Mật', sender: 'X' });
createTask({ title: '❌ Huỷ: Chơi bóng', due: dayKey(mai) }, { type: 'lich', chat: 'Lớp 12A' });
createTask({ title: 'Mua đồ lặt vặt', due: dayKey(mai) }, { type: 'manual' });
createTask({ title: 'Lễ khai giảng năm học', due: dayKey(mai), status: 'done' }, { type: 'lich', chat: 'Lớp 12A' });

const st0 = tn.layTrangThaiTracNghiem();
const byId = (s, id) => s.cauHoi.find(q => q.id === id);
const vals = (q) => (q?.goiY || []).map(o => o.giaTri);

test('Schema v7 tạo bảng cau_hoi', kho.moKho().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cau_hoi'").get()?.name, 'cau_hoi');
test('4 câu hỏi cốt lõi được khởi tạo trạng thái chờ', ['toi:ten', 'toi:lop', 'toi:to', 'toi:nhom'].map(id => byId(st0, id)?.trangThai), ['cho', 'cho', 'cho', 'cho']);
test('toi:ten gợi ý tên cài đặt + @mention 1/nhiều từ, bỏ @All và camDoc',
    [vals(byId(st0, 'toi:ten')).includes('Minh Anh'), vals(byId(st0, 'toi:ten')).includes('Trần Hoài Nam'), vals(byId(st0, 'toi:ten')).includes('BiBi'), vals(byId(st0, 'toi:ten')).some(x => /all|SecretUser/i.test(x))],
    [true, true, true, false]);
test('toi:lop gợi ý Lớp 12A, không lộ Lớp 11Z từ camDoc',
    [vals(byId(st0, 'toi:lop')).includes('Lớp 12A'), vals(byId(st0, 'toi:lop')).some(x => x.includes('11Z'))],
    [true, false]);
test('toi:to gợi ý Tổ 2, không lộ Tổ 9 từ camDoc',
    [vals(byId(st0, 'toi:to')).includes('Tổ 2'), vals(byId(st0, 'toi:to')).includes('Tổ 9')],
    [true, false]);
test('toi:nhom gợi ý CLB Kỹ Thuật / Nhóm 4, không lộ Nhóm Bí Mật',
    [vals(byId(st0, 'toi:nhom')).some(x => /CLB Kỹ Thuật|Nhóm 4/.test(x)), vals(byId(st0, 'toi:nhom')).some(x => /Bí Mật|99/.test(x))],
    [true, false]);

const evCamp = byId(st0, 'su_kien:hoi-trai-20-11');
test('gom các khâu "Hội trại 20/11" thành 1 câu hỏi sự kiện, không đẻ câu cho camDoc/done/huỷ/việc vặt',
    [!!evCamp, evCamp?.ngay, st0.cauHoi.filter(q => q.nhom === 'su_kien').map(q => q.id)],
    [true, dayKey(mai), ['su_kien:hoi-trai-20-11']]);

// ═══════════════════════════════════════════════════
section('Kiểm tra đầu vào nhạy cảm & báo lỗi');
test('bỏ trống đáp án → 400', throwsStatus(() => tn.traLoiCauHoi('toi:ten', {})), 400);
test('câu hỏi không tồn tại → 404', throwsStatus(() => tn.traLoiCauHoi('khong:ton-tai', { tuNhap: 'abc' })), 404);
test('chặn thông tin nhạy cảm (OTP / CCCD / STK / mật khẩu)',
    [
        throwsStatus(() => tn.traLoiCauHoi('toi:ten', { tuNhap: 'OTP 482910' })),
        throwsStatus(() => tn.traLoiCauHoi('toi:lop', { tuNhap: '079200012345' })),
        throwsStatus(() => tn.traLoiCauHoi('toi:to', { tuNhap: 'STK 19035555123456' })),
        throwsStatus(() => tn.traLoiCauHoi('toi:nhom', { tuNhap: 'mat khau admin123' }))
    ],
    [400, 400, 400, 400]);
test('lựa chọn sự kiện sai enum → 400', throwsStatus(() => tn.traLoiCauHoi('su_kien:hoi-trai-20-11', { chon: 'khong_biet' })), 400);

// ═══════════════════════════════════════════════════
section('Đồng bộ 2 chiều (ho_so, config.canPhanHoi.tenCuaToi) & giữ đáp án khi quét lại');
tn.traLoiCauHoi('toi:ten', { tuNhap: 'BiBi, Minh Bé' });
tn.traLoiCauHoi('toi:lop', { chon: 'Lớp 12A' });
tn.traLoiCauHoi('toi:to', { chon: 'Tổ 2' });
tn.traLoiCauHoi('toi:nhom', { tuNhap: 'Nhóm 4, CLB Kỹ Thuật' });

const info = tn.thongTinBanThan();
test('thongTinBanThan trả đủ tên / lớp / tổ / nhóm đã xác nhận',
    [info.ten, info.lop, info.to, info.nhom],
    [['BiBi', 'Minh Bé'], 'Lớp 12A', 'Tổ 2', ['Nhóm 4', 'CLB Kỹ Thuật']]);
test('toi:ten đồng bộ vào config.canPhanHoi.tenCuaToi (không mất tên cũ)',
    loadConfig().canPhanHoi.tenCuaToi,
    ['Minh Anh', 'BiBi', 'Minh Bé']);

const hsText = hoSoChoAI();
test('hoSoChoAI tự động chứa thông tin bản thân đã chốt từ trắc nghiệm',
    ['BiBi, Minh Bé', 'Lớp 12A', 'Tổ 2', 'Nhóm 4, CLB Kỹ Thuật'].every(x => hsText.includes(x)),
    true);

// Bấm quét lại không được làm mất đáp án đã trả lời
createTask({ title: 'Chụp kỷ yếu lớp 12A', due: dayKey(kia) }, { type: 'lich', chat: 'Lớp 12A' });
const stAfterRefresh = tn.lamMoiCauHoi();
test('lamMoiCauHoi thêm câu sự kiện mới và giữ nguyên đáp án cũ',
    [byId(stAfterRefresh, 'toi:to')?.traLoi, byId(stAfterRefresh, 'toi:to')?.trangThai, !!byId(stAfterRefresh, 'su_kien:chup-ky-yeu')],
    ['Tổ 2', 'da_tra_loi', true]);

// ═══════════════════════════════════════════════════
section('Rule offline: laViecCuaToiTheoTo & suKienBiBoQua & tự đóng việc khi chọn "khong"');
test('laViecCuaToiTheoTo lọc đúng Tổ / Nhóm / Lớp',
    [
        tn.laViecCuaToiTheoTo('Tổ 1 dọn sân trường'),
        tn.laViecCuaToiTheoTo('Tổ 2 chuẩn bị bảng tin'),
        tn.laViecCuaToiTheoTo('Cả lớp 12A tập trung sân cờ'),
        tn.laViecCuaToiTheoTo('Nhóm 1 nộp báo cáo thực hành'),
        tn.laViecCuaToiTheoTo('Nhóm 4 chuẩn bị âm thanh'),
        tn.laViecCuaToiTheoTo('Lớp 12B kiểm tra Hóa')
    ],
    [false, true, true, false, true, false]);

const ansNo = tn.traLoiCauHoi('su_kien:hoi-trai-20-11', { chon: 'khong' });
const allAfterNo = listTasks();
const getT = (id) => allAfterNo.find(t => t.id === id);
test('chọn "khong" → tự đóng việc lich/zalo chưa sửa tay, giữ nguyên việc tạo tay và việc đã sửa tay',
    [
        ansNo.daDongViec.length,
        getT(tCamp1.id).status,
        getT(tCamp1.id).note.includes('Không tham gia (trả lời trắc nghiệm)'),
        getT(tCamp2.id).status,
        getT(tCampManual.id).status,
        getT(tCampEdited.id).status
    ],
    [2, 'done', true, 'done', 'todo', 'todo']);
test('suKienBiBoQua nhận đúng sự kiện vừa chọn không tham gia',
    [tn.suKienBiBoQua('Đóng tiền Hội trại 20/11'), tn.suKienBiBoQua('Chụp kỷ yếu lớp 12A')],
    [true, false]);

// Tích hợp reminders + autoplan + bantin
const cu = new Date(now - 3 * 86400000).toISOString();
const hanTrong30p = new Date(now + 30 * 60000);
const due30 = `${dayKey(hanTrong30p)}T${pad(hanTrong30p.getHours())}:${pad(hanTrong30p.getMinutes())}`;
const cfgNhac = { beforeMinutes: [1440, 60, 0], allDayEveningBefore: '20:00', allDayAt: '07:00' };
const tTo1 = { id: 'rem-to1', title: 'Tổ 1 trực nhật buổi sáng', due: due30, status: 'todo', createdAt: cu, updatedAt: cu, source: { type: 'lich' } };
const tTo2 = { id: 'rem-to2', title: 'Tổ 2 trực nhật buổi sáng', due: due30, status: 'todo', createdAt: cu, updatedAt: cu, source: { type: 'lich' } };
const tSkipRem = { id: 'rem-camp', title: 'Họp chuẩn bị Hội trại 20/11', due: due30, status: 'todo', createdAt: cu, updatedAt: cu, source: { type: 'lich' } };
const kqRem = layNhacDenHan([tTo1, tTo2, tSkipRem], new Map(), homNay, cfgNhac);
test('reminders.layNhacDenHan bỏ Tổ khác & sự kiện không tham gia, giữ Tổ của mình',
    kqRem.canNhac.map(x => x.task.id),
    ['rem-to2']);

const tBanTinTo1 = createTask({ title: 'Tổ 1 lau bảng chiều nay', due: dayKey(homNay) }, { type: 'lich', chat: 'Lớp 12A' });
const tBanTinTo2 = createTask({ title: 'Tổ 2 tưới cây chiều nay', due: dayKey(homNay) }, { type: 'lich', chat: 'Lớp 12A' });
mockRequests.length = 0;
await bantin.taoBanTin({ buoi: 'sang', now: homNay });
const btPrompt = String(mockRequests.at(-1)?.messages?.at(-1)?.content || '');
test('bantin.taoBanTin loại bỏ việc Tổ khác & sự kiện đã chọn không tham gia, giữ việc Tổ 2',
    [
        btPrompt.includes(`[V:${tBanTinTo1.id.slice(0, 6)}]`),
        btPrompt.includes(`[V:${tBanTinTo2.id.slice(0, 6)}]`),
        btPrompt.includes(`[V:${tCampManual.id.slice(0, 6)}]`)
    ],
    [false, true, false]);

const kqAuto = autoplan._noiBo.apDungKetQua({
    su_kien: [
        { tieu_de: 'Tổ 1 dọn phòng lab', ngay: dayKey(mai), gio: '15:00', gio_ket_thuc: '', dia_diem: '', ghi_chu: '', trich_dan: 'Tổ 1 dọn phòng lab', do_chac: 0.95, danh_cho_chu_nhan: true },
        { tieu_de: 'Khai mạc Hội trại 20/11', ngay: dayKey(mai), gio: '08:00', gio_ket_thuc: '', dia_diem: '', ghi_chu: '', trich_dan: 'Hội trại 20/11', do_chac: 0.95, danh_cho_chu_nhan: true },
        { tieu_de: 'Tổ 2 kê bàn ghế P.101', ngay: dayKey(mai), gio: '15:00', gio_ket_thuc: '', dia_diem: 'P.101', ghi_chu: '', trich_dan: 'Tổ 2 kê bàn ghế', do_chac: 0.95, danh_cho_chu_nhan: true }
    ]
}, { nguoi_gui: 'Cô Hạnh', nhom: 'Lớp 12A', doan_chat: 'Lớp 12A', la_nhom: true, loai: 'tin' }, { minConfidence: 0.6 });
test('autoplan._noiBo.apDungKetQua bỏ Tổ khác & sự kiện bỏ qua, chỉ tạo việc Tổ 2',
    [kqAuto.them.map(t => t.title), kqAuto.loi.some(l => l.includes('tổ/nhóm/lớp khác')), kqAuto.loi.some(l => l.includes('Trắc nghiệm'))],
    [['Tổ 2 kê bàn ghế P.101'], true, true]);

// Bỏ qua / hỏi lại xóa ho_so hệ thống và bật lại sự kiện
tn.traLoiCauHoi('su_kien:hoi-trai-20-11', { trangThai: 'bo_qua' });
test('chọn bo_qua xóa đáp án, xóa ho_so tương ứng và hết chặn sự kiện',
    [tn.suKienBiBoQua('Hội trại 20/11'), listHoSo().some(h => h.noiDung.includes('Không tham gia: Hội trại 20/11'))],
    [false, false]);
tn.traLoiCauHoi('su_kien:hoi-trai-20-11', { trangThai: 'cho' });
test('chọn trangThai "cho" → hỏi lại', byId(tn.layTrangThaiTracNghiem({ autoSeed: false }), 'su_kien:hoi-trai-20-11')?.trangThai, 'cho');

// ═══════════════════════════════════════════════════
section('API giao diện (/api/state, /api/quiz, /api/backup)');
const { server, port } = await startServer({ port: 0, getBotStatus: () => ({ state: 'ui-only' }), onTestMessage: () => ({}) });
function request({ method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: (() => { try { return JSON.parse(data); } catch { return null; } })() }));
        });
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}
const home = await request();
const ck = { Cookie: String(home.headers['set-cookie']?.[0] || '').split(';')[0] };
const js = { ...ck, 'Content-Type': 'application/json' };

const resState = await request({ path: '/api/state', headers: ck });
test('/api/state kèm trạng thái quiz', [resState.status, Array.isArray(resState.json?.quiz?.cauHoi), typeof resState.json?.quiz?.choTraLoi], [200, true, 'number']);

createTask({ title: 'Hội khỏe Phù Đổng 2026', due: dayKey(baNgay) }, { type: 'lich', chat: 'Lớp 12A' });
const resRefresh = await request({ method: 'POST', path: '/api/quiz/refresh', headers: js, body: {} });
test('POST /api/quiz/refresh quét thêm sự kiện mới',
    [resRefresh.status, resRefresh.json?.cauHoi?.some(q => q.id === 'su_kien:hoi-khoe-phu-dong-2026')],
    [200, true]);

const resAns = await request({ method: 'POST', path: '/api/quiz/toi%3Ato/answer', headers: js, body: { chon: 'Tổ 3' } });
test('POST /api/quiz/:id/answer cập nhật Tổ 3 (mã URL encoded)',
    [resAns.status, resAns.json?.cauHoi?.traLoi, tn.thongTinBanThan().to],
    [200, 'Tổ 3', 'Tổ 3']);

const resBad = await request({ method: 'POST', path: '/api/quiz/su_kien%3Achup-ky-yeu/answer', headers: js, body: { chon: 'sai_enum' } });
const resNotFound = await request({ method: 'POST', path: '/api/quiz/khong-co-id/answer', headers: js, body: { chon: 'a' } });
test('API /api/quiz trả 400 khi sai lựa chọn và 404 khi không có id', [resBad.status, resNotFound.status], [400, 404]);

const resQuizGet = await request({ path: '/api/quiz', headers: ck });
test('GET /api/quiz trả đúng Tổ 3 mới lưu', byId(resQuizGet.json, 'toi:to')?.traLoi, 'Tổ 3');

const resBackup = await request({ path: '/api/backup', headers: ck });
test('GET /api/backup bao gồm tracNghiem',
    [resBackup.status, Array.isArray(resBackup.json?.tracNghiem) && resBackup.json.tracNghiem.some(q => q.id === 'toi:to' && q.traLoi === 'Tổ 3')],
    [200, true]);

// ═══════════════════════════════════════════════════
section('Độ rõ ràng: NBSP, chống cắt cụt/gộp nhầm, gom khâu trùng, lọc nhiễu & trích dẫn ngữ cảnh');
const tNoise = now + 50000;
// 1) NBSP & tên nhóm dài không bị cắt thành "NHÓM TRAO" / "CLB TIN"
kho.luuTin({ sender: 'Nhóm\u00a0Ôn\u00a0Văn', groupName: 'Nhóm\u00a0Ôn\u00a0Văn', isGroup: true, nguoiGui: 'Thu Hà', content: 'HƯỚNG DẪN VIẾT…', guiLuc: tNoise - 3000 });
kho.luuTin({ sender: 'Nhóm\u00a0Ôn\u00a0Văn', groupName: 'Nhóm\u00a0Ôn\u00a0Văn', isGroup: true, nguoiGui: 'Thu Hà', content: 'Cả nhóm tải về in ra rồi học kỹ nha', guiLuc: tNoise - 1000 });
kho.luuTin({ sender: '[CLBTH2526]\u00a0NHÓM\u00a0TRAO\u00a0ĐỔI\u00a0THÔNG\u00a0TIN\u00a0CLB\u00a0TIN\u00a0HỌC', groupName: '[CLBTH2526]\u00a0NHÓM\u00a0TRAO\u00a0ĐỔI\u00a0THÔNG\u00a0TIN\u00a0CLB\u00a0TIN\u00a0HỌC', isGroup: true, nguoiGui: 'BTC', content: 'Thông báo lịch sinh hoạt', guiLuc: tNoise });
kho.luuTin({ sender: 'Lớp 10CT Mẫu', groupName: 'Lớp 10CT Mẫu', isGroup: true, nguoiGui: 'Tùng', content: '@Hoài Nam lmm đi', guiLuc: tNoise - 2500 });
kho.luuTin({ sender: 'Lớp 10CT Mẫu', groupName: 'Lớp 10CT Mẫu', isGroup: true, nguoiGui: 'Hải', content: '@All mai lớp mình nhảy văn nghệ, cả lớp xuống cổ vũ nhé', guiLuc: tNoise - 2000 });
kho.luuTin({ sender: 'Lớp 10CT Mẫu', groupName: 'Lớp 10CT Mẫu', isGroup: true, nguoiGui: 'Phát', content: 'Thứ 4 thi rồi đó, ráng ôn bài nha các bạn', guiLuc: tNoise - 1500 });

// Đóng bớt task cũ cho thử nghiệm cô lập
for (const oldT of listTasks()) {
    if (oldT.status !== 'done') updateTask(oldT.id, { status: 'done' });
}

createTask({ title: 'Xuống hết cổ vũ khi lớp 10CT Mẫu nhảy văn nghệ thứ 4 (Hải nhắn nhóm)', due: dayKey(mai) }, { type: 'zalo', chat: 'Lớp 10CT Mẫu', sender: 'Hải', luc: tNoise - 2000, content: '@All mai lớp mình nhảy văn nghệ, cả lớp xuống cổ vũ nhé' });
createTask({ title: 'Thi vào thứ 4 (lớp 10CT Mẫu) - chuẩn bị và ôn tập', due: dayKey(mai) }, { type: 'zalo', chat: 'Lớp 10CT Mẫu', sender: 'Phát', luc: tNoise - 1500, content: 'Thứ 4 thi rồi đó, ráng ôn bài nha các bạn' });
const tVan1 = createTask({ title: 'Nộp tờ in cho Hoàng Trần', due: dayKey(kia) }, { type: 'zalo', chat: 'Nhóm Ôn Văn', sender: 'Hoàng Trần', content: 'Mai nộp cái tờ in đk' });
const tVan2 = createTask({ title: 'In và nộp tờ bài tập môn Văn vào tiết Văn thứ 5 cho nhóm', due: dayKey(kia) }, { type: 'zalo', chat: 'Nhóm Ôn Văn', sender: 'Hoài Nam', content: 'Tuần này tiết văn thứ 5 nộp tờ bài tập nha' });
createTask({ title: "Tải về, in và học tài liệu 'HƯỚNG DẪN VIẾT…' do Thu Hà gửi trong nhóm Ôn Văn", due: dayKey(baNgay) }, { type: 'zalo', chat: 'Nhóm Ôn Văn', sender: 'Thu Hà', luc: tNoise - 1000, content: 'Cả nhóm tải về in ra rồi học kỹ nha' });
createTask({ title: 'Tập theo lịch mục 4 (t4) 4h30-5h30', due: dayKey(mai) + 'T16:30' }, { type: 'lich', chat: 'Lớp 10CT Mẫu', sender: 'Ngọc Mai', file: 'ảnh (GLM đọc ảnh)', content: '4. 4h30-5h30 t4' });
createTask({ title: 'Tập theo lịch mục 6 (T6) 4h30-6h30', due: dayKey(kia) + 'T16:30' }, { type: 'lich', chat: 'Lớp 10CT Mẫu', sender: 'Ngọc Mai', file: 'ảnh (GLM đọc ảnh)', content: '6. 4h30-6h30 T6' });
// Việc nhiễu / đùa / hỏi nhỏ phải bị lọc khỏi trắc nghiệm
createTask({ title: 'Làm việc được giao trong nhóm 10CT Mẫu (Tuấn nhắc)' }, { type: 'zalo', chat: 'Lớp 10CT Mẫu', sender: 'Tùng', luc: tNoise - 2500, content: '@Hoài Nam lmm đi' });
createTask({ title: 'Trả lời Phạm Minh Dương về giờ về ngày 20/11', due: dayKey(baNgay) }, { type: 'zalo', chat: 'Lớp 10CT Mẫu', sender: 'Dương', content: '20/11 về sáng hay chiều' });
createTask({ title: "Gửi clip nhảy của nhóm lên group (Bin rủ Ngọc Mai, đùa 'hứa không cười')" }, { type: 'zalo', chat: 'Lớp 10CT Mẫu', sender: 'Bin', content: 'hứa ko cười' });

const stClear = tn.lamMoiCauHoi();
const nhomVals = vals(byId(stClear, 'toi:nhom'));
test('toi:nhom loại bỏ NBSP, giữ đủ CLB TIN HỌC và không sinh mảnh cụt NHÓM TRAO / CLB TIN',
    [nhomVals.some(x => x.includes('CLB TIN HỌC')), nhomVals.some(x => /\u00a0/.test(x)), nhomVals.some(x => /^NHÓM TRAO$|^CLB TIN$/i.test(x))],
    [true, false, false]);

const pendingClear = stClear.cauHoi.filter(q => q.nhom === 'su_kien' && q.trangThai === 'cho');
const coVuQ = pendingClear.find(q => /cổ vũ/i.test(q.tieuDe));
const thiQ = pendingClear.find(q => /Thi vào thứ 4/i.test(q.tieuDe));
const vanQs = pendingClear.filter(q => /tờ in|tờ bài tập/i.test(q.tieuDe));
const taiLieuQ = pendingClear.find(q => /HƯỚNG DẪN VIẾT/i.test(q.tieuDe));
const lichTapQs = pendingClear.filter(q => /Lịch tập/i.test(q.tieuDe));

test('Không cắt cụt "Xuống hết cổ vũ khi", không gộp nhầm Thi với Cổ vũ, lọc bỏ việc nhiễu/đùa/hỏi nhỏ',
    [
        !!coVuQ && !/cổ vũ khi"? không/i.test(coVuQ.tieuDe) && coVuQ.tieuDe.includes('nhảy văn nghệ'),
        !!thiQ && thiQ.id !== coVuQ?.id,
        pendingClear.some(q => /Làm việc được giao|Phạm Minh Dương|hứa không cười/i.test(q.tieuDe)),
        pendingClear.some(q => /tờ in|tờ bài tập/i.test(q.tieuDe))
    ],
    [true, true, false, true]);

test('Gom việc "tờ in" trùng & chuỗi "Lịch tập 2 buổi" thành đúng 1 câu mỗi cụm kèm ngữ cảnh trích dẫn',
    [
        vanQs.length,
        vanQs[0]?.nguCanh?.kieu,
        vanQs[0]?.goiY?.some(o => /Không phải việc tôi/.test(o.nhan)),
        lichTapQs.length,
        lichTapQs[0]?.nguCanh?.viecLienQuan?.length,
        Boolean(coVuQ?.nguCanh?.maTin && coVuQ?.nguCanh?.trichDan?.includes('nhảy văn nghệ')),
        Boolean(taiLieuQ?.nguCanh?.trichDan?.includes('HƯỚNG DẪN VIẾT') && taiLieuQ.tieuDe.startsWith('Bạn có cần làm việc'))
    ],
    [1, 'cong_viec', true, 1, 2, true, true]);

const dongVan = tn.traLoiCauHoi(vanQs[0].id, { chon: 'khong' });
const tasksAfterDong = listTasks();
test('Chọn "khong" trên cụm việc gộp tự đóng cả 2 việc tờ in/bài tập liên quan',
    [dongVan.daDongViec.length >= 2, tasksAfterDong.find(t => t.id === tVan1.id)?.status, tasksAfterDong.find(t => t.id === tVan2.id)?.status],
    [true, 'done', 'done']);

const pQuizEvent = createTask({ title: 'Ngày hội STEM 2026', due: dayKey(baNgay) }, { type: 'lich', chat: 'Lớp 12A' });
const cQuizAuto = createTask({ title: 'Làm poster STEM 2026', parentId: pQuizEvent.id, due: dayKey(baNgay) }, { type: 'lich', chat: 'Lớp 12A' });
const cQuizManual = createTask({ title: 'Ghi chú tay về STEM 2026', parentId: pQuizEvent.id }, { type: 'manual' });
const stStem = tn.lamMoiCauHoi();
const qStem = stStem.cauHoi.find(q => q.nhom === 'su_kien' && q.tieuDe.includes('STEM'));
const resStemNo = qStem ? tn.traLoiCauHoi(qStem.id, { chon: 'khong' }) : null;
const tasksAfterStem = listTasks();
test('Chọn "khong" trên sự kiện lớn tự đóng việc lớn + việc con từ Zalo/Lịch, giữ nguyên việc con Chủ nhân tự ghi',
    [
        Boolean(resStemNo && resStemNo.daDongViec.some(t => t.id === pQuizEvent.id)),
        tasksAfterStem.find(t => t.id === pQuizEvent.id)?.status,
        tasksAfterStem.find(t => t.id === cQuizAuto.id)?.status,
        tasksAfterStem.find(t => t.id === cQuizManual.id)?.status
    ],
    [true, 'done', 'done', 'todo']);

// ═══════════════════════════════════════════════════
section('Cơ cấu học tập: Trường / Khối / Lớp / Hệ / Môn học & lọc đa khối');
const { createDoc: createDocTn } = await import('../src/tailieu.js');
const { taoTomTatCoCau } = tn;
tn.traLoiCauHoi('toi:lop', { tuNhap: 'lớp 10CT nhưng cần chú ý lớp bộ môn khác trừ lớp 9/4 vì đó là lớp cũ' });
createDocTn({ ten: 'TKB 10CT THPT Chuyên Thử Nghiệm', noiDung: 'Toán, Ngữ văn, Tiếng Anh, Tin học, Vật lý, Hoá học, Sinh học, Lịch sử, GDQP, Thể dục. Lớp 10CT Hệ Phổ thông.' }, { loai: 'van_ban' });
const stScope0 = tn.lamMoiCauHoi();
const qTH = byId(stScope0, 'toi:truong_he');
const qMH = byId(stScope0, 'toi:mon_hoc');
test('Khởi tạo câu hỏi toi:truong_he và toi:mon_hoc kèm gợi ý tự suy từ TKB & nhóm',
    [
        !!qTH && qTH.trangThai === 'cho',
        qTH?.goiY?.some(o => o.giaTri.includes('Thử Nghiệm') && o.giaTri.includes('Khối 10')),
        !!qMH && qMH.trangThai === 'cho',
        Array.isArray(qMH?.nguCanh?.monGoiY) && qMH.nguCanh.monGoiY.includes('Tin học')
    ],
    [true, true, true, true]);

tn.traLoiCauHoi('toi:truong_he', { tuNhap: 'THPT Chuyên Thử Nghiệm · Khối 10 · Chuyên Toán · Hệ Phổ thông' });
tn.traLoiCauHoi('toi:mon_hoc', { tuNhap: 'Học: Toán, Ngữ văn, Tiếng Anh, Tin học, Vật lý, Hoá học, Sinh học, Lịch sử | Không học: Địa lý, KTPL, Công nghệ, Âm nhạc, Mỹ thuật' });

const infoScope = tn.thongTinBanThan();
test('thongTinBanThan tách lớp loại trừ (9/4), suy Khối 10, Hệ Phổ thông và Môn không học',
    [
        infoScope.khoi,
        infoScope.he,
        infoScope.lopCodes.has('10ct'),
        infoScope.excludedLops.has('9/4'),
        infoScope.monKhongHoc.has('dia'),
        infoScope.monKhongHoc.has('ktpl'),
        taoTomTatCoCau().includes('Địa lý')
    ],
    ['10', 'pho_thong', true, true, true, true, true]);

test('laViecCuaToiTheoTo chặn đúng Khối khác / Lớp cũ / Lớp khác / Hệ Tích hợp / Môn không học',
    [
        tn.laViecCuaToiTheoTo('Kiểm tra cuối kỳ Địa lý - Khối 11'),
        tn.laViecCuaToiTheoTo('Kiểm tra Hóa học 12'),
        tn.laViecCuaToiTheoTo('Họp tổng kết lớp 9/4'),
        tn.laViecCuaToiTheoTo('Thi Hóa học 10H1 (Phòng B3)'),
        tn.laViecCuaToiTheoTo('Kiểm tra Tiếng Anh Tích hợp khối 10'),
        tn.laViecCuaToiTheoTo('Kiểm tra trong giờ học môn Địa lý'),
        tn.laViecCuaToiTheoTo('Kiểm tra cuối kỳ Địa lý khối 10'),
        tn.laViecCuaToiTheoTo('Kiểm tra cuối kỳ Hoá học Khối 10 (10CT)'),
        tn.laViecCuaToiTheoTo('Thi giữa kỳ Lịch sử khối 10')
    ],
    [false, false, false, false, false, false, false, true, true]);

server.close();
mock.close();
bantin.dungBanTin();
flushPending();
kho.dongKho();
await sleep(100);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows còn giữ file → bỏ qua */ }
ketThuc();
process.exit(0);
