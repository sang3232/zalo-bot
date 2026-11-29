// Kiểm thử: cảnh báo tin nghi lừa đảo (luadao.js) + tin bị thu hồi (thuhoi.js, kho.danhDauThuHoi). Thư mục tạm, không gọi mạng.
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-luadao-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.YUYUKO_HOP_THU_DIR;
fs.mkdirSync(process.env.ZALOBOT_DATA_DIR, { recursive: true });

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
const ghiConfig = (o) => {
    fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
        ...realConfig, ai: { ...realConfig.ai, enabled: false }, autoSchedule: { enabled: false }, reminders: { enabled: false },
        taskDetails: { enabled: false }, chatMemory: { enabled: false }, enableSoundAlert: false, ...o
    }));
    const t = new Date(Date.now() + Math.floor(Math.random() * 100000));
    fs.utimesSync(process.env.ZALOBOT_CONFIG, t, t);
};
ghiConfig({});

const { taoBoTest } = await import('./helper.js');
const { xetLuaDao, kiemTraLuaDao } = await import('../src/luadao.js');
const kho = await import('../src/kho.js');
const { xuLyThuHoi, viecTuTin } = await import('../src/thuhoi.js');
const { handleMessage } = await import('../src/pipeline.js');
const { getHistory } = await import('../src/history.js');
const { createTask, listTasks } = await import('../src/tasks.js');
const { bus } = await import('../src/bus.js');

const { test, ketThuc } = taoBoTest('Cảnh báo lừa đảo + tin bị thu hồi (luadao.js, thuhoi.js)');
const loai = (s, o) => xetLuaDao(s, o)?.loai ?? null;
const thongBao = [];
bus.on('notice', n => thongBao.push(n));

// ---------- Nhận dấu hiệu ----------
test('Đòi mã OTP', loai('Bạn ơi gửi giúp mình mã OTP vừa nhắn về máy bạn với'), 'otp');
test('"đọc giúp mình cái mã" (không dấu)', loai('doc giup minh cai ma vua gui ve dt ban voi'), 'otp');
test('Mã xác nhận 6 số', loai('Cho em xin mã xác nhận gồm 6 số nhé'), 'otp');
test('"cho mình mã đề" (học sinh) → không phải OTP', loai('cho mình mã đề 132 với'), null);
test('"gửi mail" → không', loai('nhớ gửi mail cho cô trước 8h'), null);
test('STK + đòi chuyển khoản', loai('Chuyển khoản giúp mình 2 triệu vào STK 1903 5555 1234 Techcombank nhé, mai mình trả'), 'chuyen_tien');
test('… mức cao', xetLuaDao('Chuyển khoản giúp mình 2 triệu vào STK 1903 5555 1234 Techcombank nhé').muc, 'cao');
test('Ví Momo + số tiền', loai('ck qua momo 0903123456 500k giúp mình với'), 'chuyen_tien');
test('Mượn tiền gấp (có số tiền)', loai('Cho mình mượn 3tr gấp, tối mình trả liền'), 'chuyen_tien');
test('… mức vừa (chưa có số tài khoản)', xetLuaDao('Cho mình mượn 3tr gấp, tối mình trả liền').muc, 'vua');
test('"đóng 50k quỹ lớp, gặp cô ở phòng 12" → không (gặp ≠ gấp)', loai('Các em đóng 50k quỹ lớp, gặp cô ở phòng 12 nhé'), null);
test('"hẹn gặp lúc 2 giờ" → không', loai('Hẹn gặp ở cổng trường lúc 2 giờ, mang 20k tiền gửi xe'), null);
test('Thẻ chia tiền nhóm', loai('[Chia tiền] Mỗi người 36.000.000đ'), 'chia_tien');
test('Chia tiền trong nhóm có số tiền', loai('chia tiền ăn mỗi đứa 120k nha', { laNhom: true }), 'chia_tien');
test('Chia tiền ăn với bạn (chat riêng) → không', loai('chia tiền ăn mỗi đứa 120k nha'), null);
test('Link lạ + nhận quà', loai('Nhận quà tri ân tại https://qua-tang-vn.xyz/nhan ngay'), 'link');
test('Link lạ + đăng nhập (không có http)', loai('đăng nhập vào zalo-xacminh.top để giữ tài khoản'), 'link');
test('Link rút gọn', loai('xem cái này nè bit.ly/3abcXYZ'), 'link');
test('Link rút gọn → mức vừa', xetLuaDao('xem cái này nè bit.ly/3abcXYZ').muc, 'vua');
test('Link Google Forms của cô + "đăng nhập" → không', loai('Các em đăng nhập rồi làm bài https://forms.gle/AbCdEf trước 9h'), null);
test('Link nhóm Zalo → không', loai('vào nhóm mới nhé https://zalo.me/g/abcxyz'), null);
test('Link thường, không mời chào → không', loai('bài này hay nè https://vnexpress.net/abc'), null);
test('Nhóm đã được giải tán', loai('Nhóm đã được giải tán'), 'giai_tan');
test('Tin tự huỷ có link', loai('vào đây https://abc.xyz/x', { tuHuy: true }), 'tu_huy');
test('Tin tự huỷ không có tiền / link → không', loai('tin này tự huỷ nha', { tuHuy: true }), null);
test('Tin bình thường', loai('Mai 7h kiểm tra 15 phút môn Toán'), null);
test('Số điện thoại + "liên hệ" → không', loai('Có gì liên hệ cô 0903123456 nhé'), null);
test('Ngụy trang "s.t.k" + "V.C.B" → vẫn bắt chuyen_tien mức cao',
    [loai('Chuyển khoản vào s.t.k 190355551234 V.C.B 2 triệu giúp mình'),
     xetLuaDao('Chuyển khoản vào s.t.k 190355551234 V.C.B 2 triệu giúp mình')?.muc],
    ['chuyen_tien', 'cao']);
test('Ngụy trang "o.t.p" → vẫn bắt otp', loai('Bạn ơi gửi giúp mình mã o.t.p vừa nhắn về'), 'otp');
test('Ngụy trang "o t p" → vẫn bắt otp', loai('Cho mình xin mã o t p 6 số nha'), 'otp');
test('Ngụy trang "x.a.c m.i.n.h" kèm link lạ → vẫn bắt link',
    loai('Vào https://qua-tang-vn.xyz để x.a.c m.i.n.h nhận thưởng ngay'), 'link');

// ---------- kiemTraLuaDao: ghi kho, báo, không lặp ----------
const msg = (o) => ({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Bạn Ba', content: '', ...o });
const ma = kho.luuTin(msg({ content: 'Chuyển khoản giúp mình 2 triệu vào STK 1903555512 Vietcombank gấp' }));
let kq = kiemTraLuaDao(msg({ content: 'Chuyển khoản giúp mình 2 triệu vào STK 1903555512 Vietcombank gấp' }), ma);
test('Báo lên giao diện', thongBao.map(n => [n.kind, /Lớp 10A1/.test(n.title)]), [['lua-dao', true]]);
test('Ghi lý do vào kho', kho.layTin(ma).luaDao, kq.lyDo);
kiemTraLuaDao(msg({ content: 'Chuyển khoản giúp mình 2 triệu vào STK 1903555512 Vietcombank gấp nha' }));
test('Cùng đoạn chat + cùng loại trong 10 phút → không báo lại', thongBao.length, 1);
test('Tin của chính mình → không xét', kiemTraLuaDao(msg({ isSelf: true, content: 'gửi mình mã OTP' })), null);
test('My Documents → không xét', kiemTraLuaDao(msg({ kenhCuaToi: true, content: 'gửi mình mã OTP' })), null);
ghiConfig({ canhBaoLuaDao: { enabled: false } });
test('Tắt trong Cài đặt → không xét', kiemTraLuaDao(msg({ groupName: 'Nhóm B', content: 'gửi mình mã OTP' })), null);
ghiConfig({});

// Qua pipeline: tin vào → kho + lịch sử có nhãn, decision có lý do
thongBao.length = 0;
const d = await handleMessage(msg({ groupName: 'Nhóm Đá Bóng', sender: 'Nhóm Đá Bóng', nguoiGui: 'Anh Tư', content: 'Mọi người ơi gửi giúp em mã OTP vừa nhắn về máy với' }));
test('Pipeline: decision có lý do nghi lừa đảo', d.luaDao, 'Đòi mã OTP / mã xác nhận');
test('Pipeline: lịch sử giao diện có nhãn', getHistory().messages.at(-1).luaDao, 'Đòi mã OTP / mã xác nhận');
test('Pipeline: báo một lần', thongBao.filter(n => n.kind === 'lua-dao').length, 1);
const d2 = await handleMessage(msg({ groupName: 'Nhóm Đá Bóng', sender: 'Nhóm Đá Bóng', nguoiGui: 'Anh Tư', content: 'Nhóm đã được giải tán' }));
test('Pipeline: thông báo giải tán → loại riêng, lời khuyên khôi phục', [thongBao.at(-1).kind, /gửi một tin bất kỳ/.test(thongBao.at(-1).body), !!d2.luaDao], ['giai-tan', true, true]);

// ---------- Tin bị thu hồi ----------
const now = Date.now();
const tId = (ts) => `bb_msg_id_${ts}`;
// 1. Khung chat đang mở: cùng id khung tin
const ts1 = now - 60000;
const m1 = kho.luuTin({ sender: 'Nhóm Dự Án', groupName: 'Nhóm Dự Án', isGroup: true, nguoiGui: 'Hùng', content: 'Thứ 6 nộp báo cáo lúc 9h', msgId: tId(ts1), guiLuc: ts1, kind: 'chat' });
let r = xuLyThuHoi({ chat: 'Nhóm Dự Án', msgId: tId(ts1), live: true });
test('Khung chat: đánh dấu đúng tin theo id', r.tin.map(t => t.ma), [m1]);
test('… chữ gốc vẫn giữ trong kho', [kho.layTin(m1).noiDung, kho.layTin(m1).thuHoiLuc > 0], ['Thứ 6 nộp báo cáo lúc 9h', true]);
test('Lọc "chỉ tin bị thu hồi" (Tra cứu tin / trợ lý)', kho.timTin({ chiThuHoi: true, gioiHan: 50 }).tin.map(t => t.ma), [m1]);
test('… thấy lại (mở lại chat) → không đánh dấu lần nữa', xuLyThuHoi({ chat: 'Nhóm Dự Án', msgId: tId(ts1) }).tin.length, 0);

// 2. Tin chỉ lưu từ thanh bên (không có id) → khớp theo giờ gửi trong id khung tin (±2 phút)
const ts2 = now - 30000;
const m2 = kho.luuTin({ sender: 'Mẹ', groupName: 'Mẹ', isGroup: false, nguoiGui: 'Mẹ', content: 'Con nhớ mua sữa', kind: 'conv' }, { nhanLuc: ts2 + 2000 });
r = xuLyThuHoi({ chat: 'Mẹ', msgId: tId(ts2) });
test('Khung chat, tin lưu từ thanh bên: khớp theo giờ gửi', r.tin.map(t => t.ma), [m2]);

// 3. Thanh bên: dòng xem trước trước khi thu hồi (bị cắt "…") khớp tin gần nhất của người đó
const m3 = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Cô Lan', content: 'Chiều nay nghỉ học, thứ 7 học bù tiết 3 và tiết 4 nhé các em', kind: 'chat', msgId: tId(now - 20000), guiLuc: now - 20000 });
kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Bạn Ba', content: 'Dạ', kind: 'conv' });
r = xuLyThuHoi({ chat: 'Lớp 12A', nguoi: 'Cô Lan', xemTruoc: 'Chiều nay nghỉ học, thứ 7 học bù…', live: true });
test('Thanh bên: khớp đúng tin của Cô Lan (bỏ qua tin của người khác)', r.tin.map(t => t.ma), [m3]);
test('Thanh bên: chữ không khớp tin nào → không đánh dấu bừa', xuLyThuHoi({ chat: 'Lớp 12A', nguoi: 'Cô Lan', xemTruoc: 'Một câu hoàn toàn khác' }).tin.length, 0);
test('Đoạn chat không có trong kho → không lỗi', xuLyThuHoi({ chat: 'Không Có', msgId: tId(now) }).tin.length, 0);

// 4. Việc tạo từ tin bị thu hồi → ghi chú + báo
thongBao.length = 0;
const ts4 = now - 10000;
const noiDung4 = 'Mai 7h30 thi giữa kỳ môn Hoá phòng 204';
const task = createTask({ title: 'Thi giữa kỳ Hoá', due: '2026-11-09T07:30' }, { type: 'zalo', sender: 'Lớp 10A1', chat: 'Lớp 10A1', nguoiGui: 'Cô Mai', content: noiDung4 });
const taskKhac = createTask({ title: 'Việc khác', due: null }, { type: 'zalo', sender: 'Lớp 10A2', chat: 'Lớp 10A2', content: noiDung4 });
const m4 = kho.luuTin({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Cô Mai', content: noiDung4, msgId: tId(ts4), guiLuc: ts4, kind: 'chat' });
test('viecTuTin: chỉ việc cùng đoạn chat', viecTuTin(kho.layTin(m4)).map(t => t.id), [task.id]);
r = xuLyThuHoi({ chat: 'Lớp 10A1', msgId: tId(ts4), live: true });
const sau = listTasks().find(t => t.id === task.id);
test('Việc tạo từ tin bị thu hồi → có ghi chú cần xem lại', /đã thu hồi tin gốc/.test(sau.note), true);
test('… việc ở đoạn chat khác không bị đụng', /thu hồi/.test(listTasks().find(t => t.id === taskKhac.id).note || ''), false);
test('… báo lên giao diện', thongBao.map(n => n.kind), ['thu-hoi']);
test('Tìm tin trong kho vẫn ra, có mốc thu hồi', kho.timTin({ tuKhoa: 'thi giua ky hoa' }).tin.map(t => t.thuHoiLuc > 0), [true]);

// ---------- Đọc bù: nhãn giờ ở thanh bên → mốc muộn nhất của tin cuối ----------
const { lucTuNhanGio } = await import('../src/docbu.js');
const goc = new Date(2026, 10, 8, 14, 30).getTime();   // Chủ nhật 08/11/2026 14:30
const cuoiNgay = (y, m, d) => new Date(y, m - 1, d, 23, 59, 59, 999).getTime();
test('"Vài giây"', lucTuNhanGio('Vài giây', goc), goc);
test('"5 phút"', lucTuNhanGio('5 phút', goc), goc - 5 * 60000);
test('"2 giờ"', lucTuNhanGio('2 giờ', goc), goc - 2 * 3600000);
test('"3 ngày"', lucTuNhanGio('3 ngày', goc), goc - 3 * 86400000);
test('"Hôm qua" → cuối ngày hôm qua', lucTuNhanGio('Hôm qua', goc), cuoiNgay(2026, 11, 7));
test('"T6" → thứ 6 gần nhất (06/11)', lucTuNhanGio('T6', goc), cuoiNgay(2026, 11, 6));
test('"CN" hôm nay là CN → CN tuần trước', lucTuNhanGio('CN', goc), cuoiNgay(2026, 11, 1));
test('"09:15" → hôm nay 09:15', lucTuNhanGio('09:15', goc), new Date(2026, 10, 8, 9, 15).getTime());
test('"20:00" (chưa tới) → hôm qua 20:00', lucTuNhanGio('20:00', goc), new Date(2026, 10, 7, 20, 0).getTime());
test('"15/10" → cuối ngày 15/10 năm nay', lucTuNhanGio('15/10', goc), cuoiNgay(2026, 10, 15));
test('"25/12" (chưa tới) → năm ngoái', lucTuNhanGio('25/12', goc), cuoiNgay(2025, 12, 25));
test('"15/10/25"', lucTuNhanGio('15/10/25', goc), cuoiNgay(2025, 10, 15));
test('Nhãn lạ → Infinity (cứ mở cho chắc)', lucTuNhanGio('???', goc), Infinity);

// ---------- Đọc bù: khoảng vắng đã đọc bù được đánh dấu cho trợ lý / bản tin ----------
const vangTu = now - 5 * 3600000;
const vangDen = now - 4 * 3600000;
kho.ghiDocBu({ tu: vangTu, den: vangDen, soChat: 2, soTin: 17, ghiChu: 'Lớp 12A: 15; Mẹ: 2' });
test('docBuTrong: tìm được lần đọc bù chồng lên khoảng', kho.docBuTrong(vangTu + 60000, vangDen - 60000).map(b => [b.soChat, b.soTin]), [[2, 17]]);
test('docBuTrong: khoảng khác → không có', kho.docBuTrong(now - 2 * 3600000, now - 3600000).length, 0);

// ---------- Đọc bù khoảng bot vẫn chạy: không chép lại tin đã có ----------
const lucX = now - 30 * 60000;
kho.luuTin({ sender: 'Nhóm Bóng Đá', groupName: 'Nhóm Bóng Đá', isGroup: true, nguoiGui: 'Anh Tư', content: 'Tối nay 7h đá sân Phú Thọ, ai đi thì…', kind: 'conv' }, { nhanLuc: lucX + 20000 });
test('Cùng đoạn chat, chữ đầy đủ khớp bản bị cắt "…", lệch 20 giây → đã có', kho.coTinTuongTu({ doanChat: 'Nhóm Bóng Đá', noiDung: 'Tối nay 7h đá sân Phú Thọ, ai đi thì báo nhé', luc: lucX }), true);
test('Chữ khác → chưa có', kho.coTinTuongTu({ doanChat: 'Nhóm Bóng Đá', noiDung: 'Mai nghỉ nha', luc: lucX }), false);
test('Cùng chữ nhưng cách 10 phút → tin khác', kho.coTinTuongTu({ doanChat: 'Nhóm Bóng Đá', noiDung: 'Tối nay 7h đá sân Phú Thọ, ai đi thì báo nhé', luc: lucX + 10 * 60000 }), false);
test('Đoạn chat khác → chưa có', kho.coTinTuongTu({ doanChat: 'Lớp 12A', noiDung: 'Tối nay 7h đá sân Phú Thọ, ai đi thì báo nhé', luc: lucX }), false);
test('Cùng mã tin Zalo → đã có', kho.coTinTuongTu({ doanChat: 'Lớp 10A1', noiDung: 'gì cũng được', luc: 0, msgId: tId(ts4) }), true);

ketThuc();
