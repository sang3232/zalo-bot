// Kiểm thử: tiết kiệm tài nguyên — giới hạn tự tải theo loại / dung lượng, không tải lại file trùng (autoplan.js + khofile.js),
// quyết định tải lại trang Zalo khi phình to, đồng hồ dữ liệu (tietkiem.js). Thư mục tạm, không mở trình duyệt, không gọi mạng.
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-tietkiem-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
fs.mkdirSync(process.env.ZALOBOT_DATA_DIR, { recursive: true });
const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({ ...realConfig, ai: { ...realConfig.ai, enabled: false } }));

const { taoBoTest } = await import('./helper.js');
const { lyDoKhongTai, doiDungLuong } = await import('../src/autoplan.js');
const { timFileGiong, ghiNhan } = await import('../src/khofile.js');
const { nenTaiLai, congDuLieu, thongKeDuLieu, cauHinhTietKiem } = await import('../src/tietkiem.js');
const { loadConfig, saveConfig: updateConfig } = await import('../src/config.js');
const kho = await import('../src/kho.js');

const { test, ketThuc } = taoBoTest('Tiết kiệm tài nguyên (giới hạn tải, file trùng, tải lại trang, đồng hồ dữ liệu)');
const MB = 1048576;
const cfg = { maxFileMB: 20, maxMediaMB: 5 };

// ---------- Giới hạn tự tải ----------
test('doiDungLuong: "300.62 MB" / "850 KB" / "1,2 GB" / rác', [doiDungLuong('300.62 MB'), doiDungLuong('850 KB'), doiDungLuong('1,2 GB'), doiDungLuong('abc')],
    [Math.round(300.62 * MB), 850 * 1024, Math.round(1.2 * 1024 * MB), 0]);
test('Video 300 MB → không tải (giới hạn video 5 MB)', /quá giới hạn 5 MB/.test(lyDoKhongTai('Video Clip 07.mp4', 300.62 * MB, cfg)), true);
test('Video 3 MB → tải', lyDoKhongTai('clip.mp4', 3 * MB, cfg), '');
test('Âm thanh 8 MB → không tải', lyDoKhongTai('ghi am.m4a', 8 * MB, cfg) !== '', true);
test('docx 68 MB → không tải (giới hạn file 20 MB)', /quá giới hạn 20 MB/.test(lyDoKhongTai('Bao_cao.docx', 68 * MB, cfg)), true);
test('docx 2 MB / zip 15 MB → tải', [lyDoKhongTai('Bao_cao.docx', 2 * MB, cfg), lyDoKhongTai('bai tap.zip', 15 * MB, cfg)], ['', '']);
test('Chưa biết dung lượng (0) → chưa chặn (đọc lại trên thẻ trước khi bấm)', lyDoKhongTai('video.mp4', 0, cfg), '');
test('File chạy được → không tải dù nhỏ', /chạy được/.test(lyDoKhongTai('setup.exe', 1000, cfg)), true);
test('maxMediaMB = 0 → không tự tải video nào', lyDoKhongTai('a.mp4', 1, { maxFileMB: 20, maxMediaMB: 0 }) !== '', true);
test('Cài đặt: lưu được giới hạn tải + tiết kiệm',
    (() => { updateConfig({ autoSchedule: { maxFileMB: 30, maxMediaMB: 2 }, tietKiem: { tatGpu: false, taiLaiKhiMB: 800 } }); const c = loadConfig(); return [c.autoSchedule.maxFileMB, c.autoSchedule.maxMediaMB, c.tietKiem.tatGpu, c.tietKiem.taiLaiKhiMB, c.tietKiem.taiLaiTrang]; })(),
    [30, 2, false, 800, true]);
let loiCfg = '';
try { updateConfig({ tietKiem: { taiLaiKhiMB: 10 } }); } catch (e) { loiCfg = e.message; }
test('Cài đặt: ngưỡng bộ nhớ quá nhỏ → báo lỗi', /bộ nhớ/i.test(loiCfg), true);

// ---------- Không tải lại file trùng ----------
const thuMuc = path.join(process.env.ZALOBOT_DATA_DIR, 'files', '2026-11-09');
fs.mkdirSync(thuMuc, { recursive: true });
const duong = path.join(thuMuc, '1794230944900_Bao_cao.docx');
fs.writeFileSync(duong, Buffer.alloc(2 * MB + 12345));
ghiNhan({ duong, nguon: 'zalo', ten: 'Bao_cao.docx' });
test('File trùng: cùng tên, dung lượng thẻ làm tròn ("2.01 MB") → có sẵn', timFileGiong('Bao_cao.docx', doiDungLuong('2.01 MB')), duong);
test('File trùng: khác dung lượng nhiều → tải bản mới', timFileGiong('Bao_cao.docx', 5 * MB), null);
test('File trùng: khác tên → không trùng', timFileGiong('Bao_cao_v2.docx', doiDungLuong('2.01 MB')), null);
fs.rmSync(duong);
test('File trùng: bản cũ đã bị xoá khỏi ổ → tải lại', timFileGiong('Bao_cao.docx', doiDungLuong('2.01 MB')), null);

// ---------- Tải lại trang Zalo khi phình to ----------
const tk = { ...cauHinhTietKiem(), taiLaiTrang: true, taiLaiKhiMB: 500, taiLaiSauGio: 20, gioVang: [2, 5] };
const ranh = { ranh: true, nguoiDungMs: 3600000, yenTinMs: 3600000 };
test('Tải lại: giờ vắng + bộ nhớ quá ngưỡng', nenTaiLai({ ...ranh, heapMB: 600, tuoiGio: 3, gio: 3 }, tk) !== '', true);
test('Tải lại: giờ vắng + trang chạy > 20 giờ (bộ nhớ thấp)', nenTaiLai({ ...ranh, heapMB: 200, tuoiGio: 26, gio: 4 }, tk) !== '', true);
test('Không tải lại: ban ngày, bộ nhớ quá ngưỡng nhưng chưa gấp đôi', nenTaiLai({ ...ranh, heapMB: 700, tuoiGio: 30, gio: 14 }, tk), '');
test('Tải lại: ban ngày nhưng bộ nhớ gấp đôi ngưỡng', nenTaiLai({ ...ranh, heapMB: 1100, tuoiGio: 2, gio: 14 }, tk) !== '', true);
test('Không tải lại: Chủ nhân vừa dùng cửa sổ bot', nenTaiLai({ ...ranh, nguoiDungMs: 60000, heapMB: 1100, tuoiGio: 30, gio: 3 }, tk), '');
test('Không tải lại: vừa có tin mới', nenTaiLai({ ...ranh, yenTinMs: 30000, heapMB: 1100, tuoiGio: 30, gio: 3 }, tk), '');
test('Không tải lại: công tắc tắt', nenTaiLai({ ...ranh, heapMB: 1100, tuoiGio: 30, gio: 3 }, { ...tk, taiLaiTrang: false }), '');

// ---------- Đồng hồ dữ liệu ----------
congDuLieu('anh', 2 * MB);
congDuLieu('anh', 1 * MB);
congDuLieu('video', 5 * MB);
congDuLieu('tai_file', 3 * MB);
congDuLieu('', 4096, 'gui');
congDuLieu('la_lung', 100);
const tkDl = thongKeDuLieu(7);
test('Đồng hồ dữ liệu: cộng theo loại hôm nay', [tkDl.homNay.theoLoai.anh, tkDl.homNay.theoLoai.video, tkDl.homNay.theoLoai.tai_file, tkDl.homNay.theoLoai.khac], [3 * MB, 5 * MB, 3 * MB, 100]);
test('Đồng hồ dữ liệu: tổng nhận / gửi', [tkDl.homNay.nhan, tkDl.homNay.gui], [11 * MB + 100, 4096]);
test('Đồng hồ dữ liệu: 7 ngày, mới trước', [tkDl.ngay.length, tkDl.ngay[0].ngay > tkDl.ngay[1].ngay], [7, true]);

(await import('../src/store.js')).flushPending?.();
kho.dongKho();
fs.rmSync(tmp, { recursive: true, force: true });
ketThuc();
