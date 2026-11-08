// Kiểm thử: kho tin nhắn SQLite (kho.js) + danh sách cấm đọc (camdoc.js). Thư mục tạm, không gọi mạng.
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-kho-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
fs.mkdirSync(process.env.ZALOBOT_DATA_DIR, { recursive: true });

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
const ghiConfig = (o) => fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig, ai: { ...realConfig.ai, enabled: false }, autoSchedule: { enabled: false }, reminders: { enabled: false }, ...o
}));
ghiConfig({ camDoc: [] });

const { taoBoTest } = await import('./helper.js');
const kho = await import('../src/kho.js');
const { chuanTenChat, biCamDoc, soTinDaBoQua } = await import('../src/camdoc.js');
const { handleMessage } = await import('../src/pipeline.js');
const { getHistory } = await import('../src/history.js');
const { loadConfig } = await import('../src/config.js');
const { LOG_FILES } = await import('../src/logger.js');

const { test, ketThuc } = taoBoTest('Kho tin nhắn (SQLite) + danh sách cấm đọc');
const PHUT = 60000;
const now = Date.now();
const nhom = (ten, nguoi, content, o = {}) => ({ sender: ten, groupName: ten, isGroup: true, nguoiGui: nguoi, content, ...o });
const rieng = (ten, content, o = {}) => ({ sender: ten, groupName: ten, isGroup: false, content, ...o });

// ---------- Lưu ----------
const lop = 'Lớp 10A1';   // tên Zalo hay có NBSP
const a = kho.luuTin(nhom(lop, 'Cô Hạnh', 'Hoá đơn tháng 10 nộp trước thứ 5 nhé', { guiLuc: now - 120 * PHUT, msgId: 'bb_msg_id_1' }), { nhanLuc: now - 119 * PHUT });
kho.luuTin(nhom(lop, 'An', 'dạ cô', { guiLuc: now - 110 * PHUT }));
kho.luuTin(nhom(lop, 'Bình', 'Mai kiểm tra Lý chương 2 đó', { guiLuc: now - 30 * PHUT }));
kho.luuTin(rieng('Chị Hoa', 'Em qua lấy đồ nhé', { guiLuc: now - 20 * PHUT }));
kho.luuTin(rieng('Chị Hoa', 'dạ chị', { isSelf: true, guiLuc: now - 19 * PHUT }));
kho.luuTin(nhom('Hội chơi game', 'Huy', 'CỨU T…', { kind: 'conv' }));
test('tin thử không lưu', kho.luuTin(rieng('Tin thử', 'abc', { isTest: true })), null);
test('trùng mã Zalo → không lưu lần hai', kho.luuTin(nhom(lop, 'Cô Hạnh', 'Hoá đơn tháng 10 nộp trước thứ 5 nhé', { msgId: 'bb_msg_id_1' })), null);
const t1 = kho.layTin(a);
test('lưu giờ gửi thật làm mốc, giữ giờ nhận', [t1.luc, t1.guiLuc, t1.nhanLuc], [now - 120 * PHUT, now - 120 * PHUT, now - 119 * PHUT]);
test('chat riêng: người gửi là tên đoạn chat; tin của mình là "Tôi"', kho.timTin({ doanChat: 'chi hoa' }).tin.map(t => t.nguoiGui), ['Chị Hoa', 'Tôi']);
test('dòng xem trước bị cắt "…" được đánh dấu', kho.timTin({ doanChat: 'Hội chơi game' }).tin[0].biCat, true);

// ---------- Tìm ----------
test('tìm không dấu, cả đ → d ("hoa don" ra "Hoá đơn")', kho.timTin({ tuKhoa: 'hoa don' }).tin.map(t => t.ma), [a]);
test('tìm có dấu cũng ra', kho.timTin({ tuKhoa: 'kiểm tra lý' }).tin.length, 1);
test('tìm phải khớp ĐỦ các từ', kho.timTin({ tuKhoa: 'hoa don game' }).tong, 0);
test('tên đoạn chat có NBSP, gõ thường không dấu vẫn khớp', kho.timTin({ doanChat: 'lop 10a1' }).tong, 3);
test('khớp một phần tên đoạn chat', kho.timDoanChat('10a1').map(c => c.ten), [lop]);
test('đoạn chat không có → danh sách khớp rỗng', kho.timTin({ doanChat: 'nhóm không tồn tại' }).doanChatKhop, []);
test('lọc theo người gửi (không dấu)', kho.timTin({ nguoiGui: 'co hanh' }).tin.map(t => t.nguoiGui), ['Cô Hạnh']);
test('khoảng thời gian', kho.timTin({ tu: now - 60 * PHUT, den: now - 10 * PHUT }).tin.map(t => t.noiDung), ['Mai kiểm tra Lý chương 2 đó', 'Em qua lấy đồ nhé', 'dạ chị']);
test('mới trước + giới hạn, vẫn đếm đủ tổng', (() => { const r = kho.timTin({ doanChat: lop, thuTu: 'moi_truoc', gioiHan: 1 }); return [r.tong, r.tin[0].noiDung]; })(), [3, 'Mai kiểm tra Lý chương 2 đó']);
for (const xau of ['"abc" OR', 'NEAR(x y', '*', 'a" AND "b', ')(']) {
    test(`chuỗi có toán tử FTS (${xau}) không làm hỏng câu tìm`, (() => { try { kho.timTin({ tuKhoa: xau }); return true; } catch { return false; } })(), true);
}
test('tìm liên quan: khớp MỘT trong các từ', kho.timTinLienQuan('hoá đơn game cứu').map(t => t.doanChat).sort(), ['Hội chơi game', lop].sort());
const q = kho.quanhTin(a, 5, 1);
test('xem quanh tin: tin gốc + tin sau trong cùng đoạn chat', [q.goc.ma, q.truoc.length, q.sau.map(t => t.noiDung)], [a, 0, ['dạ cô']]);
kho.danhDauDanhGia(a, { urgent: true, alerted: true, reason: 'Hạn nộp gấp' });
test('ghi kết quả xét khẩn, lọc chỉ tin khẩn', kho.timTin({ chiKhan: true }).tin.map(t => [t.ma, t.daBaoDong, t.lyDo]), [[a, true, 'Hạn nộp gấp']]);
test('danh sách đoạn chat, mới nhất trước', kho.cacDoanChat().map(c => c.ten), ['Hội chơi game', 'Chị Hoa', lop]);
test('bỏ qua đoạn chat khi tìm', kho.timTin({ boQuaChat: [lop] }).tin.some(t => t.doanChat === lop), false);
const dem = kho.demTin();
test('đếm tin: tổng theo ngày = tổng theo đoạn chat = số tin trong kho', [dem.tong, dem.theoChat.reduce((n, c) => n + c.soTin, 0)], [kho.timTin().tong, kho.timTin().tong]);
test('đếm tin: ngày dạng YYYY-MM-DD theo giờ máy', dem.theoNgay.every(x => /^\d{4}-\d{2}-\d{2}$/.test(x.ngay)), true);
test('đếm tin: bỏ đoạn chat cấm đọc', kho.demTin({ boQuaChat: [lop] }).theoChat.some(c => c.ten === lop), false);
test('đếm tin: đoạn chat không có → danh sách khớp rỗng', kho.demTin({ doanChat: 'khong co nhom nay' }).doanChatKhop, []);

// ---------- Nạp tin cũ ----------
const log = [
    '[2026-10-20 08:00:01] [INFO] 🖥️ Giao diện quản lý',
    `[2026-10-20 08:05:00] [TIN NHẮN] 💬 ${lop} (Cô Hạnh) [Nhóm: ${lop}]: Thông báo nghỉ học`,
    'thứ 6 do mưa bão',
    '[2026-10-20 08:06:00] [TIN NHẮN] 💬 Chị Hoa: Em ơi',
    '[2026-10-20 08:07:00] [TIN NHẮN] 💬 Chị Hoa (Tôi): Dạ',
    '[2026-10-20 08:08:00] [TIN NHẮN] 💬 [THỬ] Sếp: Server sập',
    '[2026-10-20 08:09:00] [TIN NHẮN] 💬 91 ( D ) [Nhóm: 91 ( D )]: tên nhóm có ngoặc'
].join('\n');
const tach = kho.tachTinTuLog(log);
test('tách log: tin nhóm có người gửi + tin nhiều dòng', [tach[0].groupName, tach[0].nguoiGui, tach[0].content], [lop, 'Cô Hạnh', 'Thông báo nghỉ học\nthứ 6 do mưa bão']);
const tachToi = kho.tachTinTuLog([
    '[2026-10-21 09:00:00] [TIN NHẮN] 💬 Tôi (ở Anh Ba): mai gặp nhé',
    '[2026-08-23 14:39:53] [TIN NHẮN] 💬 Tôi (ở Đoạn chat hiện tại): ghi chú cũ',
    `[2026-10-21 09:01:00] [TIN NHẮN] 💬 Tôi (ở ${lop}) [Nhóm: ${lop}]: em nộp rồi ạ`
].join('\n'));
test('tách log: tin của mình "Tôi (ở X)" → đoạn chat X', tachToi.map(t => [t.sender, !!t.isSelf, t.nguoiGui ?? '']), [['Anh Ba', true, ''], ['Không rõ đoạn chat', true, ''], [lop, true, '']]);
test('tách log: chat riêng, tin của mình "(Tôi)", bỏ tin thử, nhóm có ngoặc', tach.slice(1).map(t => [t.sender, !!t.isSelf, t.nguoiGui ?? '']), [['Chị Hoa', false, ''], ['Chị Hoa', true, ''], ['91 ( D )', false, '']]);
fs.mkdirSync(path.dirname(LOG_FILES.app), { recursive: true });
fs.writeFileSync(path.join(tmp, 'app.log'), log);
fs.writeFileSync(path.join(tmp, 'history.json'), JSON.stringify({ messages: [
    { at: new Date(2026, 9, 20, 8, 5, 0).getTime(), sender: lop, groupName: lop, isGroup: true, content: 'Thông báo nghỉ học\nthứ 6 do mưa bão', urgent: false },
    { at: new Date(2026, 9, 19, 9, 0).getTime(), sender: 'Sếp', groupName: '', content: 'Chỉ có trong lịch sử', urgent: true, alerted: true, reason: 'VIP' },
    { at: new Date(2026, 9, 19, 9, 1).getTime(), sender: 'Tin thử', content: 'bỏ', isTest: true }
] }));
const nap = kho.napTinCu({ historyFile: path.join(tmp, 'history.json'), logFile: path.join(tmp, 'app.log') });
test('nạp: lịch sử 2 tin (bỏ tin thử) + log 4 tin (tin trùng với lịch sử không nạp lại)', [nap.history, nap.log], [2, 3]);
test('nạp lại lần hai → không thêm gì', kho.napTinCu({ historyFile: path.join(tmp, 'history.json'), logFile: path.join(tmp, 'app.log') }), { history: 0, log: 0 });
test('tin nạp từ lịch sử giữ kết quả báo động', kho.timTin({ tuKhoa: 'chi co trong lich su' }).tin.map(t => [t.khan, t.daBaoDong, t.nguon]), [[true, true, 'history']]);
const truocMoc = kho.timTin({ tuKhoa: 'em oi' }).tong;
kho.luuTin(rieng('Chị Hoa', 'tin trực tiếp mới'));
fs.appendFileSync(path.join(tmp, 'app.log'), `\n[${new Date().toISOString().slice(0, 10)} 23:59:00] [TIN NHẮN] 💬 Chị Hoa: tin trực tiếp mới`);
kho.napTinCu({ historyFile: path.join(tmp, 'history.json'), logFile: path.join(tmp, 'app.log') });
test('log sau khi kho đã có tin trực tiếp → không nạp (tránh trùng)', [kho.timTin({ tuKhoa: 'tin truc tiep moi' }).tong, truocMoc], [1, 1]);

// ---------- Phiên chạy / khoảng vắng ----------
const d = kho.moKho();
test('chưa có phiên nào → chưa biết bot vắng lúc nào', kho.khoangVang(now - 86400000), { batDauTheoDoi: null, vang: [] });
d.prepare('INSERT INTO phien_chay (bat_dau, nhip, ket_thuc) VALUES (?, ?, ?)').run(now - 10 * 3600000, now - 8 * 3600000, now - 8 * 3600000);
d.prepare('INSERT INTO phien_chay (bat_dau, nhip) VALUES (?, ?)').run(now - 6 * 3600000, now - 5 * 3600000);   // tắt đột ngột
const vang = kho.batDauPhien();
test('mở phiên mới sau khi tắt đột ngột → báo khoảng vắng từ nhịp cuối', vang && [vang.tu, Math.round((vang.den - now) / 1000)], [now - 5 * 3600000, 0]);
const kv = kho.khoangVang(now - 12 * 3600000);
test('khoảng vắng: trước phiên đầu không tính; giữa 2 phiên; sau nhịp cuối', kv.vang.map(v => [Math.round((now - v.tu) / 3600000 * 12) / 12, Math.round((now - v.den) / 3600000 * 12) / 12]), [[8, 6], [5 - 5 / 60, 0]]);
test('phiên đang chạy phủ tới bây giờ (chỉ còn khoảng vắng trước nó)', kho.khoangVang(now - 3600000).vang.map(v => Math.round((v.den - v.tu) / 60000)), [60]);
kho.ketThucPhien('thử');
test('đóng phiên → ghi lý do', d.prepare('SELECT ly_do FROM phien_chay ORDER BY id DESC LIMIT 1').get().ly_do, 'thử');

// ---------- Dọn / xoá ----------
kho.luuTin(rieng('Cũ lắm', 'tin 400 ngày trước', { guiLuc: now - 400 * 86400000 }));
test('dọn tin quá số ngày giữ', kho.donTinCu(365), 1);
// "Chị Hoa" lúc này có 5 tin: 2 tin trực tiếp đầu bài, 2 tin nạp từ log, 1 "tin trực tiếp mới"
test('xoá mọi tin của một đoạn chat (gõ khác dấu vẫn đúng)', kho.xoaTinDoanChat('CHI HOA'), 5);
test('sau khi xoá: không còn tin, tìm từ khoá cũng không ra', [kho.timTin({ doanChat: 'Chị Hoa' }).tong, kho.timTin({ tuKhoa: 'lay do' }).tong], [0, 0]);

// ---------- Cấm đọc ----------
test('chuẩn hoá tên: bỏ dấu, đ, NBSP, hoa thường', chuanTenChat('  Đội Bóng   ĐÁ  '), 'doi bong da');
ghiConfig({ camDoc: ['Nhóm Bí Mật', 'Lớp 10A1'] });
await new Promise(r => setTimeout(r, 30));
test('so khớp danh sách cấm đọc', [biCamDoc('nhom bi mat'), biCamDoc('Lớp 10A1'), biCamDoc('Nhóm Bí Mật 2')], [true, true, false]);
const soTinTruoc = getHistory().messages.length;
const soKhoTruoc = kho.thongKe().soTin;
const qd = await handleMessage(nhom('Nhóm Bí Mật', 'X', 'Chuyện riêng tư, sập hết rồi cứu'));
const logApp = fs.existsSync(LOG_FILES.app) ? fs.readFileSync(LOG_FILES.app, 'utf-8') : '';
test('cấm đọc: không báo động, đánh dấu bị chặn', [qd.urgent, qd.alerted, qd.blocked], [false, false, true]);
test('cấm đọc: không vào lịch sử, không vào kho', [getHistory().messages.length - soTinTruoc, kho.thongKe().soTin - soKhoTruoc], [0, 0]);
test('cấm đọc: không ghi nội dung hay tên đoạn chat vào log', [logApp.includes('Chuyện riêng tư'), logApp.includes('Nhóm Bí Mật')], [false, false]);
test('cấm đọc: chỉ đếm số tin đã bỏ qua', soTinDaBoQua() >= 1, true);
const thu = await handleMessage({ sender: 'Nhóm Bí Mật', content: 'tin thử trên giao diện', isTest: true });
test('tin thử trên giao diện không bị chặn', thu.blocked ?? false, false);
await handleMessage(rieng('Bạn thường', 'Chào bạn'));
test('đoạn chat khác vẫn được lưu', kho.timTin({ doanChat: 'Bạn thường' }).tong, 1);
test('cấu hình cấm đọc lưu đủ tên có NBSP', loadConfig().camDoc.length, 2);

// ---------- Ảnh / file gửi vào chat của chính mình (My Documents, VIP tự báo động) ----------
ghiConfig({ camDoc: [], vipSenders: ['My Documents'], enableSoundAlert: false, autoTaskFromAlerts: false, cooldownMinutes: 0 });
await new Promise(r => setTimeout(r, 30));
const myDocs = (o) => ({ sender: 'My Documents', groupName: 'My Documents', nguoiGui: 'Tôi', isGroup: false, kenhCuaToi: true, ...o });
let md = await handleMessage(myDocs({ kind: 'conv', content: 'Hình ảnh' }));
test('My Documents: ảnh (thanh bên) → không báo động', [md.urgent, md.alerted, md.reason.includes('không báo động')], [false, false, true]);
md = await handleMessage(myDocs({ kind: 'chat', content: '[2 hình ảnh]', soAnh: 2, msgId: 'bb_msg_id_1794000000000' }));
test('My Documents: nhiều ảnh trong khung chat → không báo động', md.alerted, false);
md = await handleMessage(myDocs({ kind: 'chat', content: 'TKB_HK1.pdf\n1.2 MB', file: { ten: 'TKB_HK1.pdf', dungLuong: '1.2 MB' } }));
test('My Documents: chỉ có file → không báo động', md.alerted, false);
md = await handleMessage(myDocs({ kind: 'chat', content: 'Cứu, mai thi mà chưa học gì' }));
test('My Documents: tin chữ → vẫn báo động (kênh tự báo động)', md.alerted, true);
md = await handleMessage({ sender: 'Sếp', content: 'Hình ảnh' });
test('ảnh từ người khác không bị đổi cách xét', md.reason.includes('không báo động'), false);

(await import('../src/store.js')).flushPending();
kho.dongKho();
fs.rmSync(tmp, { recursive: true, force: true });
ketThuc();
process.exit(0);
