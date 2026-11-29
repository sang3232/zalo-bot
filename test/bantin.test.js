// Kiểm thử: tính năng chủ động (src/bantin.js) — tin cần phản hồi, theo dõi chủ đề, bản tin sáng / tối, đề xuất theo dõi
// của trợ lý, API. OpenRouter giả lập, hộp thư Yuyuko trong thư mục tạm — không đụng dữ liệu thật.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-bantin-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
process.env.YUYUKO_HOP_THU_DIR = path.join(tmp, 'yuyuko');
fs.mkdirSync(process.env.YUYUKO_HOP_THU_DIR);
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.GLM_MODEL;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    ai: { ...realConfig.ai, enabled: false }, autoSchedule: { enabled: false }, reminders: { enabled: false },
    khoFile: { enabled: false },
    camDoc: ['Nhóm Bí Mật'],
    troLy: { enabled: true, model: 'test/tro-ly' },
    banTin: { enabled: true, sang: '07:00', toi: '21:30' },
    canPhanHoi: { enabled: true, gioCho: 3, tenCuaToi: ['Trần Hoài Nam', 'Nam'] },
    theoDoi: [
        { id: 'r1', doanChat: '10A1', tuKhoa: 'điểm thi', bat: true },
        { id: 'r2', doanChat: '', tuKhoa: 'họp phụ huynh', bat: false }
    ]
}, null, 2));

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- OpenRouter giả lập ----------
const mockRequests = [];
const mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    mockRequests.push(body);
    const noiDung = String(body.messages?.at(-1)?.content || '');
    const t = noiDung.match(/\[T:\d+\]/)?.[0] || '';
    const v = noiDung.match(/\[V:[\w-]+\]/)?.[0] || '';
    const answer = body.response_format?.json_schema?.name === 'ban_tin'
        ? { ban_tin: `Sáng nay có vài tin đáng chú ý.\n### Cần chú ý\n- Mẹ hỏi mấy giờ về ${t}\n- Việc hôm nay ${v}\n- Mã bịa [T:999999]`, cau_ngan: 'Sáng nay Mẹ hỏi mấy giờ về, có 1 việc hôm nay.' }
        : {};
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: body.model, provider: 'Giả', usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0003 }, choices: [{ message: { content: JSON.stringify(answer) } }] }));
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mock.address().port}`;

const { taoBoTest } = await import('./helper.js');
const { setSecret } = await import('../src/store.js');
const { loadConfig, saveConfig } = await import('../src/config.js');
const { bus } = await import('../src/bus.js');
const kho = await import('../src/kho.js');
const { createTask, updateTask, listTasks } = await import('../src/tasks.js');
const bantin = await import('../src/bantin.js');
const { layPhien, danhSachPhien } = await import('../src/troly/vong.js');
const { chayLenh } = await import('../src/troly/congcu.js');
const { xuLyHanhDong } = await import('../src/troly/hanhdong.js');
const { startServer } = await import('../src/server.js');
setSecret('openrouterApiKey', 'sk-or-v1-test-key-bantin-0123456789');

const { test, ketThuc } = taoBoTest('Bản tin, cần phản hồi, theo dõi chủ đề');
const section = (t) => console.log(`\n── ${t}`);
const thongBao = [];
bus.on('notice', n => thongBao.push(n));
const hopThu = () => {
    const f = path.join(process.env.YUYUKO_HOP_THU_DIR, 'yuyuko_hop_thu.jsonl');
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
};

// ---------- Tin mẫu ----------
const H = 3600000;
const now = Date.now();
const luu = (msg, truocGio) => kho.luuTin({ ...msg, guiLuc: now - truocGio * H }, { nhanLuc: now - truocGio * H });
const maMe = luu({ sender: 'Mẹ', content: 'Mấy giờ con về?' }, 5);
luu({ sender: 'Bạn A', content: 'Mai đi học không?' }, 6);
luu({ sender: 'Bạn A', isSelf: true, content: 'Có nha' }, 5.5);                     // đã trả lời
luu({ sender: 'Bạn B', content: 'Tối nay chơi game k' }, 1);                          // mới 1 giờ → chưa nhắc
luu({ sender: 'Bạn C', content: 'Ok nhé' }, 5);                                     // không phải câu hỏi
const maNhac = luu({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Lớp trưởng', content: '@Nam nộp bài chưa' }, 4);
luu({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Minh', content: 'chiều qua phía nam nhà tao chơi' }, 3.5);
luu({ sender: 'Nhóm Bí Mật', groupName: 'Nhóm Bí Mật', isGroup: true, nguoiGui: 'X', content: '@Nam có đó không?' }, 4);
luu({ sender: 'Anh Tư', content: 'Trần Hoài Nam ơi gửi anh file nhé' }, 30);         // quá cũ hơn khoảng xét (3 ngày)? 30h vẫn trong khoảng

// ═══════════════════════════════════════════════════
section('Nhận diện câu hỏi / nhắc tên');
test('câu hỏi', ['Mấy giờ con về?', 'Mai mấy giờ đi học vậy', 'đi chơi k', 'Ăn cơm chưa', 'Mai thi môn gì'].map(bantin.laCauHoi), [true, true, true, true, true]);
test('không phải câu hỏi', ['Dạ em cảm ơn ạ', 'Ok nhé', 'làm hộ tao', ''].map(bantin.laCauHoi), [false, false, false, false]);
test('nhắc tên: "@tên" hoặc tên nhiều chữ', [bantin.nhacTen('@Nam nộp bài chưa'), bantin.nhacTen('@nam ơi'), bantin.nhacTen('Trần Hoài Nam ơi'), bantin.nhacTen('tran hoai nam oi')], [true, true, true, true]);
test('không nhắc tên: tên một chữ không có "@", chữ dính liền', [bantin.nhacTen('đi về phía nam nhé'), bantin.nhacTen('@Namm ơi')], [false, false]);

// ═══════════════════════════════════════════════════
section('Cần bạn phản hồi');
let ds = bantin.danhSachCanPhanHoi();
test('liệt kê: nhắc tên trong nhóm + câu hỏi chat riêng + tin cũ nhắc tên', ds.map(x => [x.doanChat, x.lyDo]), [['Lớp 10A1', 'nhắc tên bạn'], ['Mẹ', 'câu hỏi trong chat riêng'], ['Anh Tư', 'nhắc tên bạn']]);
test('bỏ: đã trả lời, chưa đủ giờ chờ, không phải câu hỏi, đoạn chat cấm đọc', ds.some(x => ['Bạn A', 'Bạn B', 'Bạn C', 'Nhóm Bí Mật'].includes(x.doanChat)), false);
bantin.boQuaPhanHoi(maMe);
test('bấm "Đã xử lý" → không hiện nữa', bantin.danhSachCanPhanHoi().map(x => x.ma).includes(maMe), false);
luu({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, isSelf: true, content: 'Nộp rồi ạ' }, 0.5);
test('mình nhắn trong nhóm sau đó → coi như đã trả lời', bantin.danhSachCanPhanHoi().map(x => x.ma).includes(maNhac), false);

// ═══════════════════════════════════════════════════
section('Theo dõi chủ đề');
const tinNhom = (content, extra = {}) => ({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Cô Lan', content, ...extra });
test('tin khớp quy tắc → báo', bantin.xetTheoDoi(tinNhom('Có điểm thi rồi nha các em')).map(r => r.id), ['r1']);
test('báo giao diện + Yuyuko', [thongBao.at(-1)?.kind, thongBao.at(-1)?.title, hopThu().at(-1)?.loai], ['watch', '🔔 Lớp 10A1 nhắc “điểm thi”', 'thong_bao']);
test('trong 10 phút không báo lại cùng quy tắc / đoạn chat', bantin.xetTheoDoi(tinNhom('điểm thi môn Văn nữa')).length, 0);
test('khác đoạn chat của quy tắc → không báo', bantin.xetTheoDoi({ sender: 'Lớp 11B', groupName: 'Lớp 11B', isGroup: true, content: 'điểm thi' }).length, 0);
bantin.dungBanTin();   // xoá bộ nhớ "đã báo"
test('không dấu vẫn khớp', bantin.xetTheoDoi(tinNhom('diem thi co roi')).length, 1);
bantin.dungBanTin();
test('chữ dính liền không khớp ("điểm thiếu")', bantin.xetTheoDoi(tinNhom('còn điểm thiếu')).length, 0);
test('quy tắc đang tắt → không báo', bantin.xetTheoDoi(tinNhom('mai họp phụ huynh')).length, 0);
test('tin của mình / tin thử → không báo', [bantin.xetTheoDoi(tinNhom('điểm thi', { isSelf: true })).length, bantin.xetTheoDoi(tinNhom('điểm thi', { isTest: true })).length], [0, 0]);

const c = { phien: null, nguon: new Map(), hanhDong: [], timThem: [] };
const kq = await chayLenh('de_xuat_theo_doi', { tu_khoa: 'lịch thi', doan_chat: 'Lớp 10A1' }, c);
test('trợ lý đề xuất theo dõi → chờ duyệt, chưa thêm', [kq.ok, c.hanhDong[0]?.loai, loadConfig().theoDoi.length], [true, 'theo_doi', 2]);
const xl = await xuLyHanhDong(c.hanhDong[0].ma, true);
test('duyệt → thêm quy tắc', [xl.trangThai, loadConfig().theoDoi.at(-1)?.tuKhoa, loadConfig().theoDoi.at(-1)?.doanChat], ['da_lam', 'lịch thi', 'Lớp 10A1']);
const c2 = { phien: null, nguon: new Map(), hanhDong: [], timThem: [] };
await chayLenh('de_xuat_theo_doi', { tu_khoa: 'Lich thi', doan_chat: 'lop 10a1' }, c2);
test('duyệt quy tắc trùng → không thêm lần hai', [(await xuLyHanhDong(c2.hanhDong[0].ma, true)).ketQua, loadConfig().theoDoi.length], ['Đã có quy tắc theo dõi “Lich thi” rồi', 3]);

// ═══════════════════════════════════════════════════
section('Bản tin');
const homNay = new Date();
const viec = createTask({ title: 'Nộp đề cương Sử', due: `${homNay.getFullYear()}-${String(homNay.getMonth() + 1).padStart(2, '0')}-${String(homNay.getDate()).padStart(2, '0')}` });
const truocBT = mockRequests.length;
const bt = await bantin.taoBanTin({ buoi: 'sang' });
const p = layPhien(bt.phienId);
test('bản tin lưu thành cuộc trò chuyện 📰', [p.laBanTin, p.tieuDe.startsWith('Bản tin sáng'), p.luot.length], [true, true, 1]);
test('gửi dữ liệu cho AI: tin theo đoạn chat, việc hôm nay, cần phản hồi', (() => {
    const u = String(mockRequests.at(-1).messages.at(-1).content);
    return [u.includes('== Lớp 10A1'), u.includes('== VIỆC HÔM NAY'), u.includes(`[V:${viec.id.slice(0, 6)}]`), u.includes('== CẦN CHỦ NHÂN PHẢN HỒI'), u.includes('Nhóm Bí Mật')];
})(), [true, true, true, true, false]);
test('chỉ mã nguồn có trong dữ liệu thành nguồn; mã bịa bị đếm', [Object.keys(p.luot[0].nguon).length, p.luot[0].maKhongRo], [2, 1]);
test('báo giao diện + Yuyuko câu ngắn', [thongBao.at(-1)?.kind, thongBao.at(-1)?.body, hopThu().at(-1)?.noi_dung], ['digest', bt.cauNgan, bt.cauNgan]);
test('một lần gọi AI', mockRequests.length - truocBT, 1);
updateTask(viec.id, { status: 'done' });
const padD = n => String(n).padStart(2, '0');
const dayKeyOffset = (deltaDays) => {
    const d = new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate() + deltaDays);
    return `${d.getFullYear()}-${padD(d.getMonth() + 1)}-${padD(d.getDate())}`;
};
const viecDai = createTask({ title: 'Hội trại 3 ngày', due: dayKeyOffset(-1), dueEnd: dayKeyOffset(1) });
await bantin.taoBanTin({ buoi: 'sang' });
{
    const uDai = String(mockRequests.at(-1).messages.at(-1).content);
    test('bản tin xếp sự kiện kéo dài nhiều ngày vào VIỆC HÔM NAY, không coi là QUÁ HẠN',
        [uDai.includes('== VIỆC HÔM NAY'), uDai.includes(`[V:${viecDai.id.slice(0, 6)}]`), uDai.includes('== VIỆC QUÁ HẠN')],
        [true, true, false]);
}
updateTask(viecDai.id, { status: 'done' });
saveConfig({ canPhanHoi: { enabled: false } });   // tin chờ phản hồi cũ vẫn được nhắc trong mỗi bản tin — tắt để thử bản tin trống
const truoc2 = mockRequests.length;
const bt2 = await bantin.taoBanTin({ buoi: 'toi' });
test('không có gì mới → bản tin ngắn, không gọi AI', [layPhien(bt2.phienId).luot[0].traLoi.startsWith('Không có tin mới'), mockRequests.length - truoc2], [true, 0]);
saveConfig({ canPhanHoi: { enabled: true } });

section('Lịch bản tin');
const luc = (h, m) => new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), h, m);
const soPhien = () => danhSachPhien().filter(x => x.laBanTin).length;
let n0 = soPhien();
test('06:59 → chưa tới giờ', [await bantin.kiemTraBanTin(luc(6, 59)), soPhien()], [null, n0]);
test('07:05 → làm bản tin sáng', [!!(await bantin.kiemTraBanTin(luc(7, 5))), soPhien()], [true, n0 + 1]);
test('07:10 → hôm nay làm rồi', await bantin.kiemTraBanTin(luc(7, 10)), null);
test('bot mở lúc 12:00 (quá 4 giờ) → không làm bản tin sáng muộn', await bantin.kiemTraBanTin(luc(12, 0)), null);
test('21:40 → làm bản tin tối', [!!(await bantin.kiemTraBanTin(luc(21, 40))), soPhien()], [true, n0 + 2]);

// ═══════════════════════════════════════════════════
section('API');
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
let res = await request({ path: '/api/attention', headers: ck });
test('GET tin cần phản hồi', [res.status, res.json?.items?.map(x => x.doanChat)], [200, ['Anh Tư']]);
res = await request({ method: 'POST', path: '/api/attention/dismiss', headers: js, body: { ma: 'x' } });
test('bỏ qua: mã sai → 400', res.status, 400);
res = await request({ method: 'POST', path: '/api/attention/dismiss', headers: js, body: { ma: res.json ? bantin.danhSachCanPhanHoi()[0].ma : 0 } });
test('bỏ qua → danh sách mới', [res.status, res.json?.items?.length], [200, 0]);
res = await request({ path: '/api/state', headers: ck });
test('/api/state có tin cần phản hồi', Array.isArray(res.json?.canPhanHoi), true);
res = await request({ method: 'POST', path: '/api/digest', headers: js, body: { buoi: 'toi' } });
test('POST bản tin ngay', [res.status, typeof res.json?.phienId, layPhien(res.json.phienId).tieuDe.startsWith('Bản tin tối')], [200, 'string', true]);

// Che bí mật trước khi gửi OpenRouter ở bantin.js
const tSauBT = Math.max(Date.now(), luc(21, 45).getTime()) + 5000;
kho.luuTin({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Hùng', content: 'Token ghp_BanTinLeak0123456789abcdef OTP: 482910', guiLuc: tSauBT }, { nhanLuc: tSauBT });
const truocCheBT = mockRequests.length;
await bantin.taoBanTin({ buoi: 'toi', now: new Date(tSauBT + 5000) });
const guiBT = JSON.stringify(mockRequests.slice(truocCheBT));
test('bantin.js che token và OTP trước khi gửi OpenRouter',
    [mockRequests.length > truocCheBT, guiBT.includes('BanTinLeak0123456789'), guiBT.includes('482910'), guiBT.includes('[đã che')],
    [true, false, false, true]);

server.close();
mock.close();
bantin.dungBanTin();
kho.dongKho();
await sleep(100);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows còn giữ file → để hệ thống dọn */ }
ketThuc();
process.exit(0);
