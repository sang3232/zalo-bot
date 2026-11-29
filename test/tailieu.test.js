// Kiểm thử: tài liệu cho AI (tailieu.js), ngữ cảnh đoạn chat khi xét tin khẩn (ai.js), soạn chi tiết công việc
// (soanviec.js) và API giao diện cho hai phần này. OpenRouter giả lập, thư mục tạm — không đụng dữ liệu thật.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-tailieu-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
process.env.OCR_ENGINE = 'off';   // Tắt OCR cục bộ trong test này → ảnh dùng fallback GLM chép chữ
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.GLM_MODEL;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    urgentKeywords: ['cứu', 'khẩn cấp'],
    vipSenders: [],
    cooldownMinutes: 0,
    enableSoundAlert: false,
    autoTaskFromAlerts: false,
    ai: { ...realConfig.ai, enabled: true, model: 'test/model', scope: 'all', batchWindowMs: 50, contextMessages: 6, contextMinutes: 30 },
    taskDetails: { ...realConfig.taskDetails, enabled: true, quietSeconds: 1, maxWaitSeconds: 4 },
    autoSchedule: { enabled: false },
    reminders: { enabled: false }
}, null, 2));

const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const thuNamToi = (() => { const d = new Date(); d.setDate(d.getDate() + ((4 - d.getDay() + 7) % 7 || 7)); return dayKey(d); })();
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- OpenRouter giả lập ----------
const TEST_KEY = 'sk-or-v1-test-key-tailieu-0123456789';
const mockRequests = [];
const mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    mockRequests.push(body);
    const schema = body.response_format?.json_schema?.name;
    const user = body.messages?.at(-1)?.content;
    let answer;
    if (schema === 'chep_anh') {
        answer = { noi_dung: 'Thứ | Tiết 1 | Tiết 2\nThứ 5 | 07:00 Toán | 07:50 Vật lý (P.204)' };
    } else if (schema === 'chi_tiet_viec') {
        answer = {
            tieu_de: 'Kiểm tra 15 phút Vật lý', tom_tat: 'Cô dặn cả lớp kiểm tra 15 phút Vật lý chương 2.',
            viec_can_lam: ['Ôn chương 2 Vật lý', 'Mang máy tính cầm tay'], thoi_gian: 'Thứ 5, tiết 2 (07:50)', dia_diem: 'P.204',
            nguoi_lien_quan: 'Cô giáo Vật lý', can_chuan_bi: ['Máy tính cầm tay'],
            tu_tai_lieu: [{ ten: 'Thời khoá biểu', thong_tin: 'Thứ 5 tiết 2 Vật lý, P.204' }],
            con_thieu: ['Chưa rõ có được dùng tài liệu không'], ngay: thuNamToi, gio: '07:50', do_chac_thoi_gian: 0.85
        };
    } else {
        // ai.js: {"tin_nhan": [...]} → {"ket_qua": [...]}
        const ds = JSON.parse(user).tin_nhan || [];
        answer = {
            ket_qua: ds.map(t => {
                const game = (t.ngu_canh || []).some(c => /boss|game/i.test(c));
                if (/cứu/i.test(t.noi_dung)) return { id: t.id, urgent: !game, reason: game ? 'Đang chơi game, "cứu" là nói đùa' : 'Kêu cứu', task: null };
                if (/kiểm tra/i.test(t.noi_dung)) return { id: t.id, urgent: false, reason: 'Nhắc kiểm tra', task: { title: 'Kiểm tra lý', due: null, priority: 'medium' } };
                return { id: t.id, urgent: false, reason: 'Tin thường', task: null };
            })
        };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: body.model, provider: 'Giả', usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 }, choices: [{ message: { content: JSON.stringify(answer) } }] }));
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mock.address().port}`;

const { taoBoTest } = await import('./helper.js');
const { setSecret } = await import('../src/store.js');
const tl = await import('../src/tailieu.js');
const { addMessage, tinTrongDoanChat } = await import('../src/history.js');
const { createTask, updateTask, listTasks } = await import('../src/tasks.js');
const { handleMessage } = await import('../src/pipeline.js');
const { soanChiTiet, khoiDongSoanViec, viecCoTheLienQuan, _noiBo } = await import('../src/soanviec.js');
const { startServer } = await import('../src/server.js');
setSecret('openrouterApiKey', TEST_KEY);

const { test, ketThuc } = taoBoTest('Tài liệu cho AI, ngữ cảnh đoạn chat, soạn chi tiết công việc');
const loi = (fn) => { try { fn(); return null; } catch (e) { return e.message; } };
const loiAsync = async (p) => { try { await p; return null; } catch (e) { return e.message; } };

// ---------- Kho tài liệu ----------
const tkb = tl.createDoc({ ten: 'Thời khoá biểu', noiDung: 'Thứ 5 | Tiết 2 07:50 | Vật lý | P.204\nThứ 6 | Tiết 1 07:00 | Toán | P.201' });
test('tạo tài liệu: mặc định dùng cho công việc, bật', [tkb.dungCho.congViec, tkb.dungCho.khanCap, tkb.bat], [true, false, true]);
test('thiếu tên → lỗi', loi(() => tl.createDoc({ ten: ' ', noiDung: 'x' })), 'Thiếu tên tài liệu');
test('nội dung quá dài → lỗi', !!loi(() => tl.createDoc({ ten: 'Dài', noiDung: 'a'.repeat(tl.MAX_DOC_CHARS + 1) })), true);
const ghiChu = tl.createDoc({ ten: 'Ghi chú nhóm', noiDung: 'Nhóm "Hội chơi game" hay nói đùa "cứu", "khẩn cấp".', dungCho: { congViec: false, khanCap: true } });
test('danh sách chỉ gửi bản rút gọn', Object.keys(tl.listDocs()[0]).includes('noiDung'), false);
test('chọn tài liệu theo mục: khanCap chỉ có ghi chú', tl.vanBanChoAI('khanCap', '').ten, ['Ghi chú nhóm']);
tl.updateDoc(ghiChu.id, { bat: false });
test('tài liệu tắt → không gửi', tl.vanBanChoAI('khanCap', '').ten, []);
tl.updateDoc(ghiChu.id, { bat: true });

// Tài liệu dài hơn phần còn lại → chỉ gửi dòng liên quan (kèm 3 dòng đầu làm tiêu đề)
const dai = tl.createDoc({ ten: 'Lịch cả năm', noiDung: ['Tiêu đề lịch', 'Cột: ngày | việc', '---', ...Array.from({ length: 400 }, (_, i) => `Dòng ${i} | sinh hoạt lớp`), 'Ngày 30 | Kiểm tra Hóa học P.305', ...Array.from({ length: 400 }, (_, i) => `Dòng cuối ${i} | trực nhật`)].join('\n') });
const chon = tl.vanBanChoAI('congViec', 'kiểm tra hóa học', 2000);
test('ngân sách nhỏ: tài liệu liên quan được trích đúng dòng', chon.vanBan.includes('Kiểm tra Hóa học P.305'), true);
test('ngân sách nhỏ: không vượt giới hạn ký tự', chon.vanBan.length <= 2000, true);
test('ngân sách nhỏ: chỉ kèm 1 dòng trước / sau, dòng ở xa không có', [chon.vanBan.includes('Dòng cuối 0 |'), chon.vanBan.includes('Dòng cuối 5 |'), chon.vanBan.includes('Dòng 200 |')], [true, false, false]);
tl.deleteDoc(dai.id);
test('xoá tài liệu', tl.listDocs().map(d => d.ten), ['Thời khoá biểu', 'Ghi chú nhóm']);

// ---------- Tải file lên ----------
const txt = await tl.taiLenTaiLieu({ tenFile: 'danh sach lop.txt', b64: Buffer.from('1. An\n2. Bình\n3. Chi').toString('base64') });
test('tải .txt: lấy tên file làm tên, trích đủ chữ', [txt.ten, txt.noiDung, txt.nguon.file], ['danh sach lop', '1. An\n2. Bình\n3. Chi', 'danh sach lop.txt']);
test('tải .exe → từ chối', !!(await loiAsync(tl.taiLenTaiLieu({ tenFile: 'virus.exe', b64: 'TVqQ' }))), true);
const truocAnh = mockRequests.length;
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(3000)]);
const anh = await tl.taiLenTaiLieu({ ten: 'TKB ảnh', tenFile: 'tkb.png', b64: png.toString('base64'), dungCho: { congViec: true, khanCap: false } });
test('ảnh, OCR tắt → GLM chép chữ', [anh.noiDung.includes('07:50 Vật lý'), anh.nguon.cachDoc], [true, 'GLM chép chữ trong ảnh']);
test('ảnh gửi cho GLM dạng image_url', mockRequests.slice(truocAnh).some(b => Array.isArray(b.messages?.[1]?.content) && b.messages[1].content.some(p => p.type === 'image_url')), true);
test('file gốc lưu trong data/tai_lieu', fs.existsSync(path.join(process.env.ZALOBOT_DATA_DIR, 'tai_lieu', anh.nguon.tenGoc)), true);
tl.deleteDoc(anh.id);
tl.deleteDoc(txt.id);
await sleep(100);
test('xoá tài liệu → xoá cả file gốc', fs.existsSync(path.join(process.env.ZALOBOT_DATA_DIR, 'tai_lieu', anh.nguon.tenGoc)), false);

// Chặn file cấu hình bí mật / chứa khoá bí mật + xoá sạch file tạm
const demFileTaiLieu = () => fs.existsSync(path.join(process.env.ZALOBOT_DATA_DIR, 'tai_lieu')) ? fs.readdirSync(path.join(process.env.ZALOBOT_DATA_DIR, 'tai_lieu')).length : 0;
const soFileTruoc = demFileTaiLieu();
for (const tenCam of ['.env', '.env.production', 'secrets.json', 'id_rsa', 'credentials.csv', 'firebase-adminsdk.json']) {
    const loiCam = await loiAsync(tl.taiLenTaiLieu({ tenFile: tenCam, b64: Buffer.from('SECRET=1234567890abcdef').toString('base64') }));
    test(`tải file nhạy cảm (${tenCam}) → từ chối`, /nhạy cảm|bí mật/i.test(loiCam || ''), true);
}
const pemKey = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestkeydata1234567890\n-----END RSA PRIVATE KEY-----';
const loiPem = await loiAsync(tl.taiLenTaiLieu({ tenFile: 'ghi_chu_key.txt', b64: Buffer.from(pemKey).toString('base64') }));
test('tải file chứa PRIVATE KEY → từ chối & xoá file tạm', [/nhạy cảm|bí mật/i.test(loiPem || ''), demFileTaiLieu()], [true, soFileTruoc]);

const mauEnv = await tl.taiLenTaiLieu({ tenFile: '.env.example.txt', b64: Buffer.from('OPENROUTER_API_KEY=\nPORT=3939').toString('base64') });
test('.env.example.txt mẫu (giá trị rỗng) vẫn tải lên được', mauEnv.ten, '.env.example');
tl.deleteDoc(mauEnv.id);
const loiMauGia = await loiAsync(tl.taiLenTaiLieu({ tenFile: '.env.example.txt', b64: Buffer.from('OPENROUTER_API_KEY=sk-or-v1-realsecret0123456789abcd\nDB_PASS=Secret999').toString('base64') }));
test('.env.example.txt nhưng chứa khoá thật → vẫn bị chặn theo nội dung', /nhạy cảm|bí mật/i.test(loiMauGia || ''), true);

// ---------- Ngữ cảnh đoạn chat ----------
const nhom = { sender: 'Hội chơi game', groupName: 'Hội chơi game', isGroup: true };
const r1 = addMessage({ ...nhom, nguoiGui: 'Minh', content: 'Vào game đánh boss đi ae' });
addMessage({ ...nhom, isSelf: true, content: 'ok vào' });
addMessage({ sender: 'Chat khác', content: 'tin của đoạn chat khác' });
const r3 = addMessage({ ...nhom, nguoiGui: 'Huy', content: 'boss mạnh quá' });
test('ngữ cảnh: chỉ tin cùng đoạn chat, trước tin đang xét, "Tôi" là mình',
    tinTrongDoanChat('Hội chơi game', { truocId: r3.id }).map(t => `${t.sender}: ${t.content}`),
    ['Minh: Vào game đánh boss đi ae', 'Tôi: ok vào']);
test('ngữ cảnh: tin đầu tiên không có gì trước nó', tinTrongDoanChat('Hội chơi game', { truocId: r1.id }), []);

let truoc = mockRequests.length;
const qd = await handleMessage({ ...nhom, nguoiGui: 'Huy', content: 'CỨU T…' });
const goi = mockRequests.slice(truoc).find(b => b.response_format?.json_schema?.name === 'phan_tich_tin');
const tin = JSON.parse(goi.messages[1].content).tin_nhan[0];
test('AI nhận các tin trước đó làm ngữ cảnh', tin.ngu_canh.map(s => s.replace(/^\[\d\d:\d\d\] /, '')),
    ['Minh: Vào game đánh boss đi ae', 'Tôi: ok vào', 'Huy: boss mạnh quá']);
test('AI biết dòng xem trước bị cắt', tin.xem_truoc_bi_cat, true);
test('AI có giờ gửi của tin', /^\d\d:\d\d$/.test(tin.gio_gui), true);
test('ghi chú "dùng khi xét tin khẩn" nằm trong lời dặn', goi.messages[0].content.includes('hay nói đùa "cứu"'), true);
test('tài liệu chỉ dùng cho công việc KHÔNG gửi khi xét tin khẩn', goi.messages[0].content.includes('Vật lý | P.204'), false);
test('trùng từ khóa "cứu" nhưng ngữ cảnh là chơi game → không báo động', [qd.urgent, qd.alerted, qd.source], [false, false, 'ai']);
test('lý do nhắc ngữ cảnh', qd.reason.includes('chơi game'), true);

// ---------- Soạn chi tiết công việc ----------
khoiDongSoanViec();
const lop = { sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true };
addMessage({ ...lop, nguoiGui: 'Cô Lan', content: 'Thứ 5 cả lớp kiểm tra 15 phút Lý chương 2 nhé' });
truoc = mockRequests.length;
const qd2 = await handleMessage({ ...lop, nguoiGui: 'Cô Lan', content: 'Nhớ kiểm tra lý, mang máy tính' });
const viec = qd2.task;
test('việc từ AI ghi nguồn: đoạn chat, người gửi, giờ gửi', [viec.source.chat, viec.source.nguoiGui, typeof viec.source.luc], ['Lớp 10A1', 'Cô Lan', 'number']);
test('việc vừa tạo đang chờ đoạn chat ngớt', _noiBo.choSoan.has(viec.id), true);
await sleep(600);
addMessage({ ...lop, nguoiGui: 'Cô Lan', content: 'Phòng 204 nha' });   // tin bổ sung → chờ thêm
await sleep(700);
_noiBo.chayDenHan();
test('có tin mới trong đoạn chat → gia hạn chờ, chưa soạn', [_noiBo.choSoan.has(viec.id), !!listTasks().find(t => t.id === viec.id).chiTiet], [true, false]);
await sleep(700);
_noiBo.chayDenHan();
for (let i = 0; i < 40 && !listTasks().find(t => t.id === viec.id).chiTiet; i++) await sleep(50);
const daSoan = listTasks().find(t => t.id === viec.id);
const yeuCau = mockRequests.slice(truoc).find(b => b.response_format?.json_schema?.name === 'chi_tiet_viec');
const user = yeuCau?.messages?.[1]?.content || '';
test('GLM nhận cả hội thoại trước và sau tin gốc', [user.includes('kiểm tra 15 phút Lý chương 2'), user.includes('Phòng 204 nha')], [true, true]);
test('GLM nhận tài liệu dùng cho công việc', user.includes('### Thời khoá biểu'), true);
test('GLM không nhận ghi chú chỉ dùng khi xét tin khẩn', user.includes('Ghi chú nhóm'), false);
test('chi tiết: các bước cần làm', daSoan.chiTiet?.canLam, ['Ôn chương 2 Vật lý', 'Mang máy tính cầm tay']);
test('chi tiết: thông tin từ tài liệu', daSoan.chiTiet?.tuTaiLieu, [{ ten: 'Thời khoá biểu', thongTin: 'Thứ 5 tiết 2 Vật lý, P.204' }]);
test('chi tiết: ghi số tin hội thoại + tên tài liệu đã đọc', [daSoan.chiTiet?.soTinHoiThoai, daSoan.chiTiet?.taiLieu], [3, ['Thời khoá biểu']]);
test('việc bot tạo, chưa sửa tay → AI đặt tên rõ hơn', daSoan.title, 'Kiểm tra 15 phút Vật lý');
test('chưa có hạn + AI chắc → điền hạn chót', daSoan.due, `${thuNamToi}T07:50`);
test('ghi lại AI đã sửa gì', daSoan.chiTiet?.daDoi.length, 2);

// Chủ nhân đã sửa tay → AI chỉ thêm chi tiết, không đổi tên / hạn
const tay = createTask({ title: 'Kiểm tra lý', note: '' }, { type: 'zalo', sender: 'Lớp 10A1', chat: 'Lớp 10A1', content: 'Nhớ kiểm tra lý' });
updateTask(tay.id, { title: 'KT Lý (mình tự ghi)' }, { boiNguoiDung: true });
const tay2 = await soanChiTiet(tay.id, { thuCong: true });
test('đã sửa tay → giữ tên và hạn của Chủ nhân', [tay2.title, tay2.due, tay2.chiTiet.canLam.length], ['KT Lý (mình tự ghi)', null, 2]);
const thuong = createTask({ title: 'Mua sách' }, { type: 'manual' });
const thuong2 = await soanChiTiet(thuong.id, { thuCong: true });
test('việc tạo tay → AI không đổi tên / hạn', [thuong2.title, thuong2.due], ['Mua sách', null]);
const coGio = createTask({ title: 'Họp lớp', due: `${thuNamToi}T15:00` }, { type: 'zalo', sender: 'Lớp 10A1', chat: 'Lớp 10A1' });
test('việc đã có giờ → AI không dời', (await soanChiTiet(coGio.id)).due, `${thuNamToi}T15:00`);
test('không tìm thấy việc → 404', await loiAsync(soanChiTiet('00000000-0000-0000-0000-000000000000', { thuCong: true })), 'Không tìm thấy công việc');
_noiBo.choSoan.clear();

// ---------- API giao diện ----------
const { server, port } = await startServer({ port: 0, getBotStatus: () => ({ state: 'ui-only' }), onTestMessage: async () => ({}) });
const goc = await fetch(`http://127.0.0.1:${port}/`);
const cookie = goc.headers.get('set-cookie').split(';')[0];
// Giống app.js: mọi yêu cầu không phải GET đều gửi JSON (máy chủ chặn kiểu khác để chống CSRF)
const goiApi = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, {
        method,
        headers: { Cookie: cookie, ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}) },
        body: method !== 'GET' ? JSON.stringify(body ?? {}) : undefined
    });
    return { status: r.status, data: await r.json().catch(() => ({})) };
};
const trang = await goiApi('GET', '/api/state');
test('GET /api/state có danh sách tài liệu', trang.data.docs?.map(d => d.ten), ['Thời khoá biểu', 'Ghi chú nhóm']);
// 3000 × "Đi học đúng giờ. " = ~51.000 ký tự nhưng ~72 KB (chữ có dấu tốn 2–3 byte)
const taoApi = await goiApi('POST', '/api/docs', { ten: 'Quy định lớp', noiDung: 'Đi học đúng giờ. '.repeat(3000), dungCho: { congViec: true } });
test('POST /api/docs nhận tài liệu dài hơn 64 KB', [taoApi.status, taoApi.data.doc?.dungCho], [201, { congViec: true, khanCap: false }]);
test('GET /api/docs/:id trả cả nội dung', (await goiApi('GET', `/api/docs/${taoApi.data.doc.id}`)).data.doc?.noiDung.length, 'Đi học đúng giờ. '.repeat(3000).trim().length);
test('PATCH /api/docs/:id bật / tắt', (await goiApi('PATCH', `/api/docs/${taoApi.data.doc.id}`, { bat: false })).data.doc?.bat, false);
const upApi = await goiApi('POST', '/api/docs/upload', { tenFile: 'ghi chu.txt', b64: Buffer.from('a'.repeat(100000)).toString('base64') });
test('POST /api/docs/upload nhận file lớn hơn 64 KB', [upApi.status, upApi.data.doc?.noiDung.length], [201, 60000]);
test('tải lên quá giới hạn ký tự → ghi chú đã cắt', upApi.data.doc?.nguon.cachDoc.includes('cắt còn 60000'), true);
const soFileTruocEnv = demFileTaiLieu();
const upEnv = await goiApi('POST', '/api/docs/upload', { tenFile: '.env', b64: Buffer.from('OPENROUTER_API_KEY=sk-or-v1-secret0123456789abcd').toString('base64') });
test('POST /api/docs/upload file .env → 400 + không lưu file & không lộ secret', [upEnv.status, demFileTaiLieu() === soFileTruocEnv, JSON.stringify(upEnv).includes('secret0123456789')], [400, true, false]);

// Tài liệu bình thường chứa chuỗi bí mật nhúng → bị che trước khi gửi OpenRouter
const docCoKey = tl.createDoc({ ten: 'Ghi chú nối mạng', noiDung: 'API test: sk-or-v1-leakedkey0123456789abcdef', dungCho: { congViec: true, khanCap: true } });
const truocChe = mockRequests.length;
await handleMessage({ ...nhom, nguoiGui: 'Minh', content: 'Có lỗi kết nối sk-or-v1-msgkey0123456789abcdef' });
const guiChe = JSON.stringify(mockRequests.slice(truocChe));
test('ai.js che chuỗi bí mật trong tài liệu + tin nhắn trước khi gửi OpenRouter', [guiChe.includes('leakedkey0123456789'), guiChe.includes('msgkey0123456789'), guiChe.includes('[đã che khoá bí mật]')], [false, false, true]);
tl.deleteDoc(docCoKey.id);
test('DELETE /api/docs/:id', (await goiApi('DELETE', `/api/docs/${upApi.data.doc.id}`)).status, 200);
test('tài liệu không có → 404', (await goiApi('GET', '/api/docs/00000000-0000-0000-0000-000000000000')).status, 404);
const vApi = createTask({ title: 'Nộp bài' }, { type: 'zalo', sender: 'Lớp 10A1', chat: 'Lớp 10A1' });
const soanApi = await goiApi('POST', `/api/tasks/${vApi.id}/details`);
test('POST /api/tasks/:id/details → soạn chi tiết', [soanApi.status, soanApi.data.task?.chiTiet?.canLam.length], [200, 2]);
const suaApi = await goiApi('PATCH', `/api/tasks/${vApi.id}`, { title: 'Nộp bài Lý' });
test('sửa tên trên giao diện → đánh dấu đã sửa tay', suaApi.data.task?.daSuaTay, true);
const tickApi = await goiApi('PATCH', `/api/tasks/${thuong.id}`, { status: 'done' });
test('chỉ bấm "xong" không tính là sửa tay', [tickApi.status, tickApi.data.task?.daSuaTay ?? false], [200, false]);

// ---------- viecCoTheLienQuan chấm điểm ngữ nghĩa & vượt cửa sổ 15 việc trung gian ----------
const oldKyYeu = createTask(
    { title: 'Chuẩn bị chụp ảnh kỷ yếu cuối cấp', due: `${thuNamToi}T08:00` },
    { type: 'lich', sender: 'Lan', chat: 'Hội Cựu HS', content: 'Họp bàn chụp kỷ yếu cho khối 12' }
);
for (let i = 1; i <= 15; i++) {
    createTask({ title: `Nộp quỹ vệ sinh đợt ${i}` }, { type: 'lich', sender: 'Thủ quỹ', chat: 'Lớp 10A1' });
}
const newKyYeu = createTask(
    { title: 'Chụp kỷ yếu và áo dài lớp 10A1', due: `${thuNamToi}T09:00` },
    { type: 'lich', sender: 'Cô Lan', chat: 'Lớp 10A1' }
);
const relKyYeu = viecCoTheLienQuan(newKyYeu);
test('viecCoTheLienQuan chấm điểm ngữ nghĩa tìm ra việc khác nhóm nằm ngoài 15 việc gần nhất',
    relKyYeu.some(t => t.id === oldKyYeu.id),
    true);

server.close();
mock.close();
ketThuc();
process.exit(0);
