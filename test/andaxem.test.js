import fs from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';

/**
 * Ẩn "Đã xem" (src/andaxem.js): nhận đúng yêu cầu báo "đã xem" của Zalo Web, chặn qua CDP Fetch (phiên CDP giả),
 * đếm / ghi nhớ đã xác nhận, tạm dừng tự mở chat khi không thấy gì để chặn, và cài đặt anDaXem (config.js).
 */

process.env.ZALOBOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-data-'));
process.env.ZALOBOT_CONFIG = path.join(process.env.ZALOBOT_DATA_DIR, 'config.json');
const ghiConfig = (o) => {
    fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({ ai: { enabled: false }, autoSchedule: { enabled: false }, reminders: { enabled: false }, ...o }));
    // loadConfig cache theo giờ sửa file → đẩy giờ sửa đi để chắc chắn đọc lại
    const t = new Date(Date.now() + Math.floor(Math.random() * 100000));
    fs.utimesSync(process.env.ZALOBOT_CONFIG, t, t);
};
ghiConfig({});

const { taoBoTest } = await import('./helper.js');
const ax = await import('../src/andaxem.js');
const { saveConfig, loadConfig, ConfigError } = await import('../src/config.js');
const { bus } = await import('../src/bus.js');

const { test, ketThuc } = taoBoTest('Ẩn "Đã xem" + tự mở chat (andaxem.js, config.anDaXem)');
const nghi = ms => new Promise(r => setTimeout(r, ms));

// ---------- Nhận đúng yêu cầu "đã xem" ----------
test('1-1: tt-chat2-wpa.chat.zalo.me/api/message/seenv2', ax.laYeuCauDaXem('https://tt-chat2-wpa.chat.zalo.me/api/message/seenv2?zpw_ver=663&zpw_type=30&nretry=0'), true);
test('Nhóm: tt-group-wpa.chat.zalo.me/api/group/seenv2', ax.laYeuCauDaXem('https://tt-group-wpa.chat.zalo.me/api/group/seenv2?zpw_ver=663'), true);
test('chat.zalo.me không có máy con', ax.laYeuCauDaXem('https://chat.zalo.me/api/message/seenv2'), true);
test('zaloapp.com (như ZaDark)', ax.laYeuCauDaXem('https://wpa.zaloapp.com/api/group/seenv2'), true);
test('Bản sau (seenv3) vẫn nhận', ax.laYeuCauDaXem('https://tt-chat3-wpa.chat.zalo.me/api/message/seenv3'), true);
test('"Đã nhận" (deliveredv2) → không chặn', ax.laYeuCauDaXem('https://tt-chat2-wpa.chat.zalo.me/api/message/deliveredv2'), false);
test('"Đang soạn tin" → không chặn', ax.laYeuCauDaXem('https://tt-chat2-wpa.chat.zalo.me/api/message/typing'), false);
test('Gửi tin → không chặn', ax.laYeuCauDaXem('https://tt-chat2-wpa.chat.zalo.me/api/message/sms'), false);
test('Máy lạ giả tên (chat.zalo.me.evil.com) → không', ax.laYeuCauDaXem('https://chat.zalo.me.evil.com/api/message/seenv2'), false);
test('Máy lạ, đường "seen" trong tham số → không', ax.laYeuCauDaXem('https://evil.com/x?u=chat.zalo.me/api/message/seenv2'), false);
test('Máy có đuôi giống (notchat.zalo.me) → không', ax.laYeuCauDaXem('https://notchat.zalo.me/api/message/seenv2'), false);
test('http (không mã hoá) → không', ax.laYeuCauDaXem('http://chat.zalo.me/api/message/seenv2'), false);
test('Chuỗi hỏng → không', ax.laYeuCauDaXem('khong phai url'), false);

// ---------- Trước khi gắn ----------
ax._noiBo.datLai();
test('Chưa mở Zalo → chưa được tự mở chat', [ax.coTheTuMo().ok, ax.coTheTuMo().lyDo], [false, 'Bot chưa mở Zalo']);

// ---------- Gắn vào một tab (phiên CDP giả) ----------
function taoTabGia({ hong = false } = {}) {
    const cdp = new EventEmitter();
    cdp.gui = [];
    cdp.send = async (lenh, thamSo) => {
        if (hong) throw new Error('Target closed');
        cdp.gui.push([lenh, thamSo]);
        return {};
    };
    return { cdp, page: { context: () => ({ newCDPSession: async () => cdp }) } };
}
const { cdp, page } = taoTabGia();
test('Gắn được bộ chặn', await ax.ganAnDaXem(page), true);
const bat = cdp.gui.find(([l]) => l === 'Fetch.enable');
test('Chỉ dừng các yêu cầu khớp mẫu "seen" / "typing" (không dừng mọi yêu cầu)', bat?.[1].patterns.map(p => p.urlPattern),
    ['*chat.zalo.me/api/message/seen*', '*chat.zalo.me/api/group/seen*', '*zaloapp.com/api/message/seen*', '*zaloapp.com/api/group/seen*',
        '*chat.zalo.me/api/message/typing*', '*chat.zalo.me/api/group/typing*', '*zaloapp.com/api/message/typing*', '*zaloapp.com/api/group/typing*']);
test('Chưa xác nhận → chưa được tự mở chat', [ax.coTheTuMo().ok, /Chưa xác nhận/.test(ax.coTheTuMo().lyDo)], [false, true]);

const phat = [];
bus.on('an-da-xem', s => phat.push(s));
async function yeuCau(url, id) {
    cdp.gui = [];
    cdp.emit('Fetch.requestPaused', { requestId: id, request: { url, method: 'POST' } });
    await nghi(20);
    return cdp.gui.map(([l, t]) => [l, t.errorReason || '']);
}

const moc = Date.now();
const cho = ax.choChanTu(moc, 2000);
test('Yêu cầu "đã xem" → chặn (BlockedByClient)', await yeuCau('https://tt-chat2-wpa.chat.zalo.me/api/message/seenv2?zpw_ver=663', 'r1'), [['Fetch.failRequest', 'BlockedByClient']]);
test('choChanTu: báo đã chặn ngay khi có', await cho, true);
let s = ax.trangThaiAnDaXem();
test('Đếm + đã xác nhận + được tự mở chat', [s.tong, s.phienNay, s.daXacNhan, s.tuMo.ok], [1, 1, true, true]);
test('Phát sự kiện cho giao diện', phat.length >= 1 && phat.at(-1).tong === 1, true);
const luu = JSON.parse(fs.readFileSync(ax._noiBo.FILE, 'utf-8'));
test('Ghi nhớ đã xác nhận vào data/an_da_xem.json', [luu.daXacNhan, luu.tong], [true, 1]);

test('Khớp mẫu nhưng máy lạ → cho đi', await yeuCau('https://evil.com/?u=chat.zalo.me/api/message/seenv2', 'r2'), [['Fetch.continueRequest', '']]);
test('Máy lạ không tính là đã chặn', ax.trangThaiAnDaXem().tong, 1);

ghiConfig({ anDaXem: { enabled: false } });
test('Tắt ẩn "Đã xem" → yêu cầu "đã xem" được đi', await yeuCau('https://tt-group-wpa.chat.zalo.me/api/group/seenv2', 'r3'), [['Fetch.continueRequest', '']]);
test('Tắt → không được tự mở chat', [ax.coTheTuMo().ok, ax.coTheTuMo().lyDo], [false, 'Ẩn "Đã xem" đang tắt']);
ghiConfig({ anDaXem: { enabled: true, tuMoChat: true } });
test('Bật lại → chặn', await yeuCau('https://tt-group-wpa.chat.zalo.me/api/group/seenv2', 'r4'), [['Fetch.failRequest', 'BlockedByClient']]);

test('choChanTu: không có gì để chặn → false sau thời gian chờ', await ax.choChanTu(Date.now() + 1, 100), false);

// ---------- "Đang soạn tin" ----------
test('Nhận yêu cầu "đang soạn tin" (1-1 + nhóm)', [ax.laYeuCauSoanTin('https://tt-chat2-wpa.chat.zalo.me/api/message/typing?zpw_ver=663'), ax.laYeuCauSoanTin('https://tt-group-wpa.chat.zalo.me/api/group/typing')], [true, true]);
test('"Đã xem" không phải "đang soạn tin"; máy lạ không', [ax.laYeuCauSoanTin('https://tt-chat2-wpa.chat.zalo.me/api/message/seenv2'), ax.laYeuCauSoanTin('https://evil.com/api/message/typing')], [false, false]);
const tong0 = ax.trangThaiAnDaXem().tong;
test('Gõ trong cửa sổ bot → chặn "đang soạn tin"', await yeuCau('https://tt-group-wpa.chat.zalo.me/api/group/typing', 't1'), [['Fetch.failRequest', 'BlockedByClient']]);
s = ax.trangThaiAnDaXem();
test('… đếm riêng, không tính là đã chặn "đã xem"', [s.soanTinDaChan, s.tong], [1, tong0]);
ghiConfig({ anDaXem: { enabled: true, tuMoChat: true, anSoanTin: false } });
test('Tắt ẩn "đang soạn tin" → cho đi', await yeuCau('https://tt-chat2-wpa.chat.zalo.me/api/message/typing', 't2'), [['Fetch.continueRequest', '']]);
test('… "đã xem" vẫn chặn', await yeuCau('https://tt-chat2-wpa.chat.zalo.me/api/message/seenv2', 't3'), [['Fetch.failRequest', 'BlockedByClient']]);
ghiConfig({ anDaXem: { enabled: true, tuMoChat: true } });

// ---------- Tự mở chat mà không thấy "đã xem" để chặn ----------
const thongBao = [];
bus.on('notice', n => thongBao.push(n));
ax.ghiNhanKhongThayChan('Nhóm A');
test('1 lần không thấy (có thể tin đã đọc trên điện thoại) → vẫn được tự mở', ax.coTheTuMo().ok, true);
await yeuCau('https://tt-chat2-wpa.chat.zalo.me/api/message/seenv2', 'r5');
ax.ghiNhanKhongThayChan('Nhóm A');
test('Chặn được ở giữa → đếm lại từ đầu', ax.coTheTuMo().ok, true);
ax.ghiNhanKhongThayChan('Nhóm B');
s = ax.trangThaiAnDaXem();
test('2 lần liền không thấy → tạm dừng tự mở chat', [s.tuMo.ok, !!s.tamDung, /Nhóm B/.test(s.tamDung?.lyDo || '')], [false, true, true]);
test('Báo lên giao diện khi tạm dừng', thongBao.map(n => n.kind), ['an-da-xem']);
test('Tạm dừng được ghi nhớ (bot khởi động lại vẫn dừng)', !!JSON.parse(fs.readFileSync(ax._noiBo.FILE, 'utf-8')).tamDung, true);
await yeuCau('https://tt-chat2-wpa.chat.zalo.me/api/message/seenv2', 'r6');
s = ax.trangThaiAnDaXem();
test('Chặn được lần nữa (Chủ nhân mở tay một chat) → bỏ tạm dừng', [s.tuMo.ok, s.tamDung], [true, null]);

// ---------- Tab đã đóng / gắn hỏng ----------
const hong = taoTabGia({ hong: true });
test('Gắn hỏng → false, không ném lỗi', await ax.ganAnDaXem(hong.page), false);
test('Gắn hỏng → có lý do để hiện', /Target closed/.test(ax.trangThaiAnDaXem().loi), true);

// ---------- Cài đặt anDaXem ----------
ghiConfig({});
test('Mặc định: bật ẩn "Đã xem" + "đang soạn tin" + đọc bù + đọc đủ tin bị cắt + thời gian chờ động + giữ tin thu hồi trên Web + chống thu hồi Cấm đọc, chưa tự mở chat', loadConfig().anDaXem, { enabled: true, anSoanTin: true, tuMoChat: false, docBu: true, docDuTinBiCat: true, thoiGianChoDong: true, giuTinThuHoiTrenWeb: true, chongThuHoiCamDoc: true, maxMoiGio: 20, khongTuMo: [], docBuGioiHan: { soNgay: 0, soChat: 0, soTinMoiChat: 0, anhMoiChat: 0, fileMoiChat: 0 } });
const c = saveConfig({ anDaXem: { enabled: true, anSoanTin: false, tuMoChat: true, docBu: false, docDuTinBiCat: false, maxMoiGio: 30, khongTuMo: ['Nhóm Ồn Ào', 'nhom on ao', ' ', 'Lớp 10A1'] } });
test('Lưu được + bỏ trùng tên (bỏ dấu, hoa thường)', c.anDaXem, { enabled: true, anSoanTin: false, tuMoChat: true, docBu: false, docDuTinBiCat: false, thoiGianChoDong: true, giuTinThuHoiTrenWeb: true, chongThuHoiCamDoc: true, maxMoiGio: 30, khongTuMo: ['Nhóm Ồn Ào', 'Lớp 10A1'], docBuGioiHan: { soNgay: 0, soChat: 0, soTinMoiChat: 0, anhMoiChat: 0, fileMoiChat: 0 } });
test('Tắt giữ tin thu hồi trên Web & Cấm đọc: lưu được', [saveConfig({ anDaXem: { giuTinThuHoiTrenWeb: false } }).anDaXem.giuTinThuHoiTrenWeb, saveConfig({ anDaXem: { chongThuHoiCamDoc: false } }).anDaXem.chongThuHoiCamDoc], [false, false]);
test('Giới hạn đọc bù: lưu được, 0 = không giới hạn', saveConfig({ anDaXem: { docBuGioiHan: { soNgay: 3, soChat: 0 } } }).anDaXem.docBuGioiHan, { soNgay: 3, soChat: 0, soTinMoiChat: 0, anhMoiChat: 0, fileMoiChat: 0 });
test('Giới hạn đọc bù: số âm → lỗi', (() => { try { saveConfig({ anDaXem: { docBuGioiHan: { soChat: -1 } } }); return ''; } catch (e) { return e instanceof ConfigError ? 'ConfigError' : e.message; } })(), 'ConfigError');
const { tuyChonNhaCungCap } = await import('../src/config.js');
test('Nhà cung cấp mặc định: rẻ nhất + không thu thập + không lưu', tuyChonNhaCungCap({}, loadConfig()), { require_parameters: true, data_collection: 'deny', sort: 'price', zdr: true });
saveConfig({ ai: { uuTienRe: false, khongLuuDuLieu: false } });
test('Tắt hai tuỳ chọn → vẫn luôn "không thu thập dữ liệu"', tuyChonNhaCungCap({ ignore: ['X'] }, loadConfig()), { require_parameters: true, data_collection: 'deny', ignore: ['X'] });
const loi = (fn) => { try { fn(); return ''; } catch (e) { return e instanceof ConfigError ? 'ConfigError' : e.message; } };
test('Số lần mỗi giờ ngoài 1–120 → lỗi', loi(() => saveConfig({ anDaXem: { maxMoiGio: 0 } })), 'ConfigError');
test('Công tắc không phải bật/tắt → lỗi', loi(() => saveConfig({ anDaXem: { tuMoChat: 'yes' } })), 'ConfigError');
test('Danh sách không phải mảng → lỗi', loi(() => saveConfig({ anDaXem: { khongTuMo: 'Nhóm A' } })), 'ConfigError');
test('Danh sách cấm đọc vẫn kiểm như cũ', loi(() => saveConfig({ camDoc: ['x'.repeat(201)] })), 'ConfigError');

ketThuc();
