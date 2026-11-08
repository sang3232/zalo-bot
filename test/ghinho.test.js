// Kiểm thử: sổ ghi nhớ từng đoạn chat (ghinho.js) và phát hiện việc trùng / liên quan khi soạn chi tiết
// (soanviec.js). OpenRouter giả lập, thư mục tạm — không đụng dữ liệu thật.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-ghinho-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.GLM_MODEL;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    urgentKeywords: ['khẩn cấp'],
    vipSenders: [],
    ai: { ...realConfig.ai, enabled: true, model: 'test/model', scope: 'all', batchWindowMs: 50 },
    taskDetails: { ...realConfig.taskDetails, enabled: true, mergeDuplicates: true, mergeMinConfidence: 0.8 },
    chatMemory: { ...realConfig.chatMemory, enabled: true, minMessages: 3, quietSeconds: 1, idleMinutes: 999 },
    autoSchedule: { enabled: false },
    reminders: { enabled: false }
}, null, 2));

const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const sau = (n) => dayKey(new Date(Date.now() + n * 86400000));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- OpenRouter giả lập ----------
const TEST_KEY = 'sk-or-v1-test-key-ghinho-0123456789';
const mockRequests = [];
let quanHe = { quan_he: 'moi', ma_viec_lien_quan: '', do_chac_quan_he: 0, ly_do_quan_he: '' };
let thoiGian = { ngay: '', gio: '', do_chac_thoi_gian: 0 };
const mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    mockRequests.push(body);
    const schema = body.response_format?.json_schema?.name;
    let answer;
    if (schema === 'ghi_nho_doan_chat') {
        answer = { tom_tat: 'Nhóm kế toán của công ty, chị Mai là trưởng nhóm.', dang_mo: ['Xử lý hoá đơn tháng 10 trước thứ 5'], luu_y: '' };
    } else if (schema === 'chi_tiet_viec') {
        answer = {
            tieu_de: 'Xử lý hoá đơn tháng 10', tom_tat: 'Chị Mai giao xử lý hoá đơn tháng 10.', viec_can_lam: ['Đối chiếu hoá đơn', 'Gửi chị Mai'],
            thoi_gian: '', dia_diem: '', nguoi_lien_quan: 'Chị Mai', can_chuan_bi: [], tu_tai_lieu: [], con_thieu: [], ...thoiGian, ...quanHe
        };
    } else {
        const ds = JSON.parse(body.messages?.at(-1)?.content).tin_nhan || [];
        answer = { ket_qua: ds.map(t => ({ id: t.id, urgent: false, reason: 'Tin thường', task: null })) };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: body.model, provider: 'Giả', usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 }, choices: [{ message: { content: JSON.stringify(answer) } }] }));
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mock.address().port}`;

const { taoBoTest } = await import('./helper.js');
const { setSecret } = await import('../src/store.js');
const { bus } = await import('../src/bus.js');
const { addMessage } = await import('../src/history.js');
const { createTask, deleteTask, listTasks } = await import('../src/tasks.js');
const gn = await import('../src/ghinho.js');
const { soanChiTiet, viecCoTheLienQuan } = await import('../src/soanviec.js');
const { handleMessage } = await import('../src/pipeline.js');
const { startServer } = await import('../src/server.js');
setSecret('openrouterApiKey', TEST_KEY);

const { test, ketThuc } = taoBoTest('Ghi nhớ đoạn chat, gộp việc trùng, nối việc liên quan');
const loiAsync = async (p) => { try { await p; return null; } catch (e) { return e.message; } };
const ganNhat = (schema) => mockRequests.filter(b => b.response_format?.json_schema?.name === schema).at(-1);
const timViec = id => listTasks().find(t => t.id === id);
const thongBao = [];
bus.on('notice', n => thongBao.push(n));

// ---------- Sổ ghi nhớ ----------
const kt = { sender: 'Nhóm Kế toán', groupName: 'Nhóm Kế toán', isGroup: true };
addMessage({ ...kt, nguoiGui: 'Chị Mai', content: 'Tuần này xử lý hoá đơn tháng 10 nhé' });
addMessage({ ...kt, nguoiGui: 'Chị Mai', content: 'Hạn thứ 5' });
let g = await gn.capNhatGhiNho('Nhóm Kế toán', { thuCong: true });
let user = ganNhat('ghi_nho_doan_chat').messages[1].content;
test('lần đầu: chưa có ghi nhớ cũ, gửi các tin gần đây', [user.includes('Chưa có ghi nhớ cũ'), user.includes('xử lý hoá đơn tháng 10'), user.includes('Hạn thứ 5')], [true, true, true]);
test('lần đầu: có bảng ngày để quy "thứ 5"', user.includes('CÁC NGÀY TỚI'), true);
test('lưu tóm tắt, việc đang mở, số lần, số tin', [g.tomTat.includes('Nhóm kế toán'), g.dangMo.length, g.soLan, g.soTin], [true, 1, 1, 2]);
test('ghi nhớ rút gọn cho lời dặn AI', gn.ghiNhoNgan('Nhóm Kế toán').startsWith('Nhóm kế toán của công ty'), true);

let truoc = mockRequests.length;
test('không có tin mới → không gọi AI, giữ ghi nhớ cũ', [(await gn.capNhatGhiNho('Nhóm Kế toán')).soLan, mockRequests.length - truoc], [1, 0]);
await sleep(5);
addMessage({ ...kt, nguoiGui: 'Anh Tú', content: 'Em nhận phần hoá đơn đầu vào' });
g = await gn.capNhatGhiNho('Nhóm Kế toán');
user = ganNhat('ghi_nho_doan_chat').messages[1].content;
test('lần sau: gửi GHI NHỚ CŨ + CHỈ tin mới', [user.includes('GHI NHỚ CŨ'), user.includes('Em nhận phần hoá đơn đầu vào'), user.includes('Hạn thứ 5')], [true, true, false]);
test('lần sau: cộng dồn số lần, số tin', [g.soLan, g.soTin], [2, 3]);
test('đoạn chat chưa thấy tin nào → báo lỗi khi bấm tay', await loiAsync(gn.capNhatGhiNho('Nhóm không tồn tại', { thuCong: true })), 'Bot chưa thấy tin nào của đoạn chat này trong 3 ngày qua');

// Tự cập nhật: đủ 3 tin mới + ngớt 1 giây (tin thử không tính)
gn.khoiDongGhiNho();
const ban = { sender: 'Hội bạn thân', groupName: 'Hội bạn thân', isGroup: true };
addMessage({ ...ban, nguoiGui: 'Lan', content: 'tối nay đi ăn không' });
addMessage({ ...ban, nguoiGui: 'Huy', content: 'ok 7h nhé' });
addMessage({ ...ban, nguoiGui: 'Huy', content: 'thử', isTest: true });
await sleep(1100);
gn._noiBo.chayDenHan();
test('2 tin mới (tin thử không tính) → chưa cập nhật', [gn._noiBo.cho.get('Hội bạn thân')?.soTinMoi, gn.layGhiNho('Hội bạn thân')], [2, null]);
addMessage({ ...ban, nguoiGui: 'Lan', content: 'quán cũ nha' });
gn._noiBo.chayDenHan();
test('đủ 3 tin nhưng chưa ngớt → chưa cập nhật', gn._noiBo.cho.has('Hội bạn thân'), true);
await sleep(1100);
gn._noiBo.chayDenHan();
for (let i = 0; i < 40 && !gn.layGhiNho('Hội bạn thân'); i++) await sleep(50);
test('đủ 3 tin + ngớt → tự cập nhật', [!!gn.layGhiNho('Hội bạn thân'), gn._noiBo.cho.has('Hội bạn thân')], [true, false]);

const ds = gn.listGhiNho();
addMessage({ sender: 'Chị Hoa', content: 'Em ơi mai qua lấy đồ nhé' });
test('danh sách: đã có ghi nhớ + đoạn chat chưa có', [ds.daCo.map(x => x.chat).sort(), gn.listGhiNho().chuaCo.map(x => x.chat)], [['Hội bạn thân', 'Nhóm Kế toán'], ['Chị Hoa']]);

// Ghi nhớ đi kèm khi AI xét tin khẩn
truoc = mockRequests.length;
await handleMessage({ ...kt, nguoiGui: 'Chị Mai', content: 'Mọi người nhớ deadline nhé' });
const xet = mockRequests.slice(truoc).find(b => !b.response_format?.json_schema);
test('AI xét tin nhận ghi nhớ của đoạn chat', JSON.parse(xet.messages[1].content).ghi_nho_doan_chat?.['Nhóm Kế toán']?.startsWith('Nhóm kế toán'), true);

// ---------- Việc trùng / liên quan ----------
const nguon = (o = {}) => ({ type: 'zalo', sender: 'Nhóm Kế toán', chat: 'Nhóm Kế toán', group: 'Nhóm Kế toán', nguoiGui: 'Chị Mai', ...o });
const cu = createTask({ title: 'Kiểm tra hoá đơn', note: '' }, nguon({ content: 'Kiểm tra hoá đơn giúp chị' }));
await sleep(5);
const lienQuanKhac = createTask({ title: 'Gửi báo cáo thuế' }, nguon({ content: 'Gửi báo cáo thuế' }));
await sleep(5);
const moi = createTask({ title: 'Xử lý hoá đơn vào thứ Năm', due: sau(3) }, nguon({ content: 'Xử lý hoá đơn vào thứ 5 nha em', luc: Date.now() }));
const noiVoiMoi = createTask({ title: 'In hoá đơn' }, nguon({ content: 'In hoá đơn' }));
// Việc ở đoạn chat khác trùng từ khoá → vẫn được đưa vào để so; việc đã xong từ hôm trước / đã huỷ thì không
const khacChat = createTask({ title: 'Nộp hoá đơn tháng 10' }, { type: 'zalo', sender: 'Chị Hoa', chat: 'Chị Hoa', content: 'nộp hoá đơn tháng 10' });
const daXong = createTask({ title: 'Xử lý hoá đơn tháng 9', due: sau(-3), status: 'done' }, nguon());
const daHuy = createTask({ title: '❌ Huỷ: Họp hoá đơn', due: sau(2), status: 'done' }, nguon());
const ungVien = viecCoTheLienQuan(timViec(moi.id)).map(t => t.title);
test('ứng viên: việc cùng đoạn chat (mới trước) + việc đoạn chat khác trùng từ', ungVien.includes('Kiểm tra hoá đơn') && ungVien.includes('Gửi báo cáo thuế') && ungVien.includes('Nộp hoá đơn tháng 10'), true);
test('ứng viên: bỏ việc đã xong quá hạn, việc đã huỷ, chính nó', [ungVien.includes(daXong.title), ungVien.includes(daHuy.title), ungVien.includes(moi.title)], [false, false, false]);
deleteTask(daXong.id);
deleteTask(daHuy.id);

// Nối "In hoá đơn" với việc mới để kiểm chuyển liên kết khi gộp
const { noiLienQuan } = await import('../src/tasks.js');
noiLienQuan(noiVoiMoi.id, moi.id);

// a) Trùng, đủ chắc → gộp việc MỚI vào việc CŨ
const ma = [...viecCoTheLienQuan(timViec(moi.id))].findIndex(t => t.id === cu.id) + 1;
quanHe = { quan_he: 'trung', ma_viec_lien_quan: `V${ma}`, do_chac_quan_he: 0.9, ly_do_quan_he: 'Cùng việc xử lý hoá đơn chị Mai giao' };
const gop = await soanChiTiet(moi.id);
user = ganNhat('chi_tiet_viec').messages[1].content;
test('lời dặn có VIỆC ĐANG CÓ và GHI NHỚ VỀ ĐOẠN CHAT', [user.includes('VIỆC ĐANG CÓ'), user.includes(`V${ma} | Kiểm tra hoá đơn`), user.includes('GHI NHỚ VỀ ĐOẠN CHAT')], [true, true, true]);
test('gộp: giữ việc cũ, xoá việc mới', [gop.id, !!timViec(moi.id)], [cu.id, false]);
test('gộp: bổ sung hạn chót việc cũ còn thiếu', gop.due, sau(3));
test('gộp: AI đặt tên cho việc gộp', gop.title, 'Xử lý hoá đơn tháng 10');
test('gộp: ghi lại lời nhắc của việc bị gộp', gop.note.includes('🔁 Gộp việc trùng') && gop.note.includes('“Xử lý hoá đơn vào thứ 5 nha em”'), true);
test('gộp: chi tiết ghi lý do gộp', gop.chiTiet.daDoi[0], 'Gộp việc trùng: "Xử lý hoá đơn vào thứ Năm" — Cùng việc xử lý hoá đơn chị Mai giao');
test('gộp: việc đang nối với việc bị xoá chuyển sang nối với việc giữ', [timViec(noiVoiMoi.id).lienQuan, timViec(cu.id).lienQuan], [[cu.id], [noiVoiMoi.id]]);
test('gộp: báo lên giao diện', thongBao.at(-1)?.kind, 'merged');

// b) Liên quan → nối hai chiều, không gộp
quanHe = { quan_he: 'lien_quan', ma_viec_lien_quan: 'V1', do_chac_quan_he: 0.9, ly_do_quan_he: 'Cùng đợt quyết toán' };
const truocLQ = viecCoTheLienQuan(timViec(lienQuanKhac.id))[0];
const lq = await soanChiTiet(lienQuanKhac.id);
test('liên quan: hai việc còn nguyên, nối hai chiều', [!!timViec(truocLQ.id), lq.lienQuan.includes(truocLQ.id), timViec(truocLQ.id).lienQuan.includes(lq.id)], [true, true, true]);
test('liên quan: ghi vào chi tiết', lq.chiTiet.daDoi.some(x => x.startsWith('Nối với việc liên quan')), true);

// c) Trùng nhưng AI chưa đủ chắc → chỉ nối, không xoá
const a1 = createTask({ title: 'Đối chiếu sổ quỹ' }, nguon());
await sleep(5);
const a2 = createTask({ title: 'Kiểm sổ quỹ' }, nguon());
quanHe = { quan_he: 'trung', ma_viec_lien_quan: `V${viecCoTheLienQuan(timViec(a2.id)).findIndex(t => t.id === a1.id) + 1}`, do_chac_quan_he: 0.6, ly_do_quan_he: 'Có thể cùng việc' };
await soanChiTiet(a2.id);
test('chưa đủ chắc → không gộp, chỉ nối', [!!timViec(a1.id), !!timViec(a2.id), timViec(a2.id).lienQuan.includes(a1.id)], [true, true, true]);

// d) Việc mới là việc Chủ nhân tạo tay → không bao giờ bị xoá
const tay = createTask({ title: 'Đối chiếu sổ quỹ (mình tự ghi)' }, { type: 'manual' });
quanHe = { quan_he: 'trung', ma_viec_lien_quan: `V${viecCoTheLienQuan(timViec(tay.id)).findIndex(t => t.id === a1.id) + 1}`, do_chac_quan_he: 0.95, ly_do_quan_he: 'Cùng việc' };
await soanChiTiet(tay.id, { thuCong: true });
test('việc tạo tay trùng → giữ cả hai, chỉ nối', [!!timViec(tay.id), !!timViec(a1.id), timViec(tay.id).lienQuan.includes(a1.id)], [true, true, true]);

// e) Mã việc AI trả không có trong danh sách → bỏ qua
quanHe = { quan_he: 'trung', ma_viec_lien_quan: 'V99', do_chac_quan_he: 0.99, ly_do_quan_he: '' };
const v99 = await soanChiTiet(khacChat.id);
test('mã không tồn tại → không gộp, không nối', [!!timViec(khacChat.id), v99.lienQuan ?? []], [true, []]);

// f) Xoá việc → gỡ khỏi danh sách liên quan của việc khác
deleteTask(a1.id);
test('xoá việc → gỡ liên kết ở việc khác', [timViec(a2.id).lienQuan, timViec(tay.id).lienQuan], [[], []]);

// g) Tắt gộp → không gửi VIỆC ĐANG CÓ
const cfg = JSON.parse(fs.readFileSync(process.env.ZALOBOT_CONFIG, 'utf-8'));
cfg.taskDetails.mergeDuplicates = false;
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify(cfg));
await sleep(20);
quanHe = { quan_he: 'moi', ma_viec_lien_quan: '', do_chac_quan_he: 0, ly_do_quan_he: '' };
await soanChiTiet(a2.id);
test('tắt gộp → AI không nhận danh sách việc đang có', ganNhat('chi_tiet_viec').messages[1].content.includes('VIỆC ĐANG CÓ'), false);

// ---------- API giao diện ----------
const { server, port } = await startServer({ port: 0, getBotStatus: () => ({ state: 'ui-only' }), onTestMessage: async () => ({}) });
const goc = await fetch(`http://127.0.0.1:${port}/`);
const cookie = goc.headers.get('set-cookie').split(';')[0];
const goiApi = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
        method,
        headers: { Cookie: cookie, ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
        body: method !== 'GET' ? JSON.stringify(body ?? {}) : undefined
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
};
test('GET /api/state có ghi nhớ', (await goiApi('GET', '/api/state')).data.memory?.daCo.length, 2);
const tao = await goiApi('POST', '/api/memory/refresh', { chat: 'Chị Hoa' });
test('POST /api/memory/refresh tạo ghi nhớ cho đoạn chat mới', [tao.status, tao.data.item?.soLan], [200, 1]);
test('GET /api/memory', (await goiApi('GET', '/api/memory')).data.memory?.daCo.map(x => x.chat).sort(), ['Chị Hoa', 'Hội bạn thân', 'Nhóm Kế toán']);
test('tên đoạn chat không hợp lệ → 400', (await goiApi('POST', '/api/memory/refresh', { chat: '' })).status, 400);
test('DELETE /api/memory', (await goiApi('DELETE', '/api/memory', { chat: 'Chị Hoa' })).status, 200);
test('xoá ghi nhớ không có → 404', (await goiApi('DELETE', '/api/memory', { chat: 'Chị Hoa' })).status, 404);
const luu = await goiApi('PUT', '/api/config', { taskDetails: { mergeDuplicates: true }, chatMemory: { enabled: false } });
test('lưu cài đặt gộp việc / ghi nhớ', [luu.data.config?.taskDetails.mergeDuplicates, luu.data.config?.chatMemory.enabled], [true, false]);

server.close();
mock.close();
ketThuc();
process.exit(0);
