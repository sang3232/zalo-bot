// Kiểm thử: kho file (src/khofile.js) — quét data/files + data/tai_lieu, nguồn file, trích chữ, trùng nội dung, GLM chép
// ảnh, giới hạn lượt AI mỗi giờ, chặn đường dẫn ra ngoài, lệnh tim_file / doc_file của trợ lý, API trang Kho file.
// OpenRouter giả lập, thư mục tạm — không đụng dữ liệu thật, không mở Explorer.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-khofile-'));
const DATA = path.join(tmp, 'data');
process.env.ZALOBOT_DATA_DIR = DATA;
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.GLM_MODEL;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    ai: { ...realConfig.ai, enabled: false }, autoSchedule: { enabled: false }, reminders: { enabled: false },
    camDoc: ['Nhóm Bí Mật'],
    troLy: { enabled: true, model: 'test/tro-ly' },
    khoFile: { enabled: true, docAnhBangGLM: true, maxPerHour: 10, maxMB: 20 }
}, null, 2));

const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- OpenRouter giả lập ----------
const mockRequests = [];
const mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    mockRequests.push(body);
    const schema = body.response_format?.json_schema?.name;
    let answer;
    const msgContent = body.messages.at(-1)?.content;
    const coAnh = Array.isArray(msgContent) && msgContent.some(p => p?.type === 'image_url');
    const chu = Array.isArray(msgContent)
        ? msgContent.filter(p => p?.type === 'text').map(p => p.text).join('\n')
        : String(msgContent || '');
    if (schema === 'chep_anh') {
        answer = { noi_dung: 'THỜI KHOÁ BIỂU LỚP 10A1\nThứ 2 | Toán | Văn\nThứ 6 | Sinh học | Sử' };
    } else if (schema === 'chi_muc_file') {
        if (coAnh && /anh_msg42_1\.png/i.test(chu)) {
            answer = {
                tom_tat: 'Thời khoá biểu lớp 10A1.',
                loai: 'thời khoá biểu',
                la_rac: false,
                chu_de: '',
                nhan: ['10A1'],
                ten_goi_y: 'Thời khoá biểu 10A1',
                chu_trong_anh: 'THỜI KHOÁ BIỂU LỚP 10A1\nThứ 2 | Toán | Văn\nThứ 6 | Sinh học | Sử'
            };
        } else if (coAnh && /zalo_photo_8812|zalo_photo_cu_8813/i.test(chu)) {
            answer = {
                tom_tat: 'Ảnh chế trêu đùa trong nhóm chat, không có thông tin cần lưu.',
                loai: 'meme',
                la_rac: true,
                chu_de: '',
                nhan: ['meme', 'giải trí'],
                ten_goi_y: 'Ảnh chế trêu đùa nhóm',
                chu_trong_anh: ''
            };
        } else {
            answer = /sinh/i.test(chu)
                ? { tom_tat: 'Đề cương ôn tập Sinh học RA1, hạn nộp thứ 6.', loai: 'đề cương', la_rac: false, chu_de: 'Sinh học', nhan: ['RA1', 'ôn tập'], ten_goi_y: 'Đề cương Sinh: RA1 / HK1', chu_trong_anh: '' }
                : { tom_tat: 'Thời khoá biểu lớp 10A1.', loai: 'thời khoá biểu', la_rac: false, chu_de: '', nhan: ['10A1'], ten_goi_y: 'Thời khoá biểu 10A1', chu_trong_anh: '' };
        }
    } else {
        answer = {};
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: body.model, provider: 'Giả', usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 }, choices: [{ message: { content: JSON.stringify(answer) } }] }));
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mock.address().port}`;

const { taoBoTest } = await import('./helper.js');
const { setSecret } = await import('../src/store.js');
const kho = await import('../src/kho.js');
const khofile = await import('../src/khofile.js');
const { createDoc, listDocs } = await import('../src/tailieu.js');
const { chayLenh } = await import('../src/troly/congcu.js');
const { xuLyHanhDong, danhSachHanhDong } = await import('../src/troly/hanhdong.js');
const { startServer } = await import('../src/server.js');
setSecret('openrouterApiKey', 'sk-or-v1-test-key-khofile-0123456789');

const { test, ketThuc } = taoBoTest('Kho file');
const section = (t) => console.log(`\n── ${t}`);
const viet = (rel, noiDung) => {
    const p = path.join(DATA, ...rel.split('/'));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, noiDung);
    return p;
};
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ctx = () => ({ phien: null, nguon: new Map(), hanhDong: [], timThem: [] });
const theoTen = (ten) => khofile.timFile({ gioiHan: 300 }).file.find(f => f.ten === ten);

// ═══════════════════════════════════════════════════
section('Đường dẫn');
test('đường trong data/files → tương đối dấu /', khofile.duongTuongDoi(path.join(DATA, 'files', 'a', 'b.txt')), 'files/a/b.txt');
test('đường ngoài kho file → null', [khofile.duongTuongDoi(path.join(DATA, 'secrets.json')), khofile.duongTuongDoi(path.join(tmp, 'x.txt'))], [null, null]);
const nem = (f) => { try { f(); return 'không lỗi'; } catch (e) { return e.message; } };
test('../ ra ngoài → lỗi', nem(() => khofile.duongTuyetDoi('files/../secrets.json')), 'Đường dẫn nằm ngoài kho file');
test('đường tuyệt đối lạ → lỗi', nem(() => khofile.duongTuyetDoi(path.join(tmp, 'x.txt'))), 'Đường dẫn nằm ngoài kho file');

// ═══════════════════════════════════════════════════
section('Ghi nguồn + quét thư mục');
const deCuong = 'ĐỀ CƯƠNG ÔN TẬP SINH HỌC RA1\nCâu 1: Nguyên phân là gì?\nCâu 2: Giảm phân khác nguyên phân thế nào?\nHạn nộp: thứ 6.';
const pDeCuong = viet('files/2026-10-22/1792679122790_de_cuong_sinh.txt', deCuong);
const maDeCuong = khofile.ghiNhan({ duong: pDeCuong, nguon: 'zalo', doanChat: 'Lớp 10A1', nguoiGui: 'Cô Lan', ten: 'de_cuong_sinh.txt' });
test('ghi nhận file tải từ Zalo kèm đoạn chat + người gửi', [typeof maDeCuong, khofile.layFile(maDeCuong).doanChat, khofile.layFile(maDeCuong).nguoiGui, khofile.layFile(maDeCuong).trangThai], ['number', 'Lớp 10A1', 'Cô Lan', 'cho']);
test('ghi nhận lại cùng file → không thêm dòng', khofile.ghiNhan({ duong: pDeCuong, nguon: 'zalo' }), maDeCuong);
test('file ngoài kho → không ghi', khofile.ghiNhan({ duong: path.join(tmp, 'config.json') }), null);
viet('files/da_doc/2026-10-23/1792765522790_ban_sao_de_cuong.txt', deCuong);              // cùng nội dung
viet('files/2026-10-22/1792679122999_anh_msg42_1.png', PNG_1x1);                           // ảnh trong tin
viet('files/2026-10-22/1792679123000_video.mp4', Buffer.alloc(2048, 1));                  // loại không đọc
viet('files/2026-10-24/1792851922790_thong_bao.txt', 'Thông báo: chiều thứ 5 họp lớp 10A1 ở phòng 204, mang sổ liên lạc.');
viet('files/2026-10-24/1792851922791_ghi_chu.txt', 'Ghi chú lớp 10A1: nộp tiền quỹ lớp trước thứ 2.');
viet('files/2026-10-25/1792938322790_bi_mat.txt', 'Tài liệu của Nhóm Bí Mật: hoá đơn sinh hoạt.');
viet('tai_lieu/1792938322791_tkb.txt', 'Thời khoá biểu lớp 10A1: Thứ 2 Toán Văn; Thứ 6 Sinh Sử');
createDoc({ ten: 'Thời khoá biểu', noiDung: 'Thứ 2 Toán Văn' }, { loai: 'file', file: 'tkb.txt', tenGoc: '1792938322791_tkb.txt' });
const quet = khofile.quetKhoFile();
test('quét: thêm 7 file mới (file đã ghi nhận không thêm lại)', quet, { them: 7, bo: 0, doi: 0 });
khofile.ghiNhan({ duong: path.join(DATA, 'files', '2026-10-25', '1792938322790_bi_mat.txt'), doanChat: 'Nhóm Bí Mật' });
test('nguồn đoán theo thư mục', ['ban_sao_de_cuong.txt', 'anh_msg42_1.png', 'thong_bao.txt'].map(t => theoTen(t)?.nguon), ['tha_tay', 'anh_zalo', 'zalo']);
const tkb = khofile.timFile({ nguon: 'tai_lieu' }).file[0];
test('file tài liệu: tên gốc + gắn với tài liệu', [tkb?.ten, tkb?.taiLieuId], ['tkb.txt', listDocs()[0].id]);

// ═══════════════════════════════════════════════════
section('Đọc + tóm tắt');
let lanGhi = 0;
// Đổi cấu hình kho file giữa chừng (đẩy giờ sửa file để loadConfig đọc lại)
const ghiCauHinh = (khoFile) => {
    const p = process.env.ZALOBOT_CONFIG;
    const c = JSON.parse(fs.readFileSync(p, 'utf-8'));
    c.khoFile = { ...c.khoFile, ...khoFile };
    fs.writeFileSync(p, JSON.stringify(c, null, 2));
    const t = new Date(Date.now() + (++lanGhi) * 5000);
    fs.utimesSync(p, t, t);
};
const soChep = () => mockRequests.filter(r => r.response_format?.json_schema?.name === 'chep_anh').length;
const daDoc = await khofile.lapChiMuc();
test('đọc hết 8 file đang chờ', daDoc, 8);
const f1 = khofile.layFile(maDeCuong);
const banSao = theoTen('ban_sao_de_cuong.txt');
test('đã đọc file chữ: tóm tắt, loại, chủ đề, nhãn', [f1.trangThai, f1.tomTat, f1.loai, f1.chuDe, f1.nhan], ['xong', 'Đề cương ôn tập Sinh học RA1, hạn nộp thứ 6.', 'đề cương', 'Sinh học', ['RA1', 'ôn tập']]);
test('tên gợi ý bỏ ký tự cấm trong tên file', f1.tenGoiY, 'Đề cương Sinh RA1 HK1');
test('chữ trích giữ nguyên', f1.chu, deCuong);
test('hai file cùng nội dung: một file dùng lại kết quả của file kia', [banSao.trangThai, banSao.tomTat, [f1, banSao].filter(f => f.lyDo.startsWith('cùng nội dung')).length], ['xong', f1.tomTat, 1]);
const anh = theoTen('anh_msg42_1.png');
test('ảnh không OCR được → Vision AI đọc trực tiếp ảnh + tóm tắt 1 bước', [anh.trangThai, anh.lyDo, khofile.layFile(anh.ma).chu.startsWith('THỜI KHOÁ BIỂU')], ['xong', 'AI đọc ảnh trực tiếp', true]);
test('loại không đọc → bỏ qua, không gọi AI', [theoTen('video.mp4').trangThai, theoTen('video.mp4').lyDo], ['bo_qua', 'bot không đọc loại file .mp4']);
// 6 file dùng AI (đề cương, ảnh, thông báo, ghi chú, bí mật, tkb): ảnh gửi trực tiếp qua Vision nên chỉ tốn đúng 1 yêu cầu
const coAnhVision = mockRequests.some(r => Array.isArray(r.messages?.at(-1)?.content) && r.messages.at(-1).content.some(p => p?.type === 'image_url'));
test('số yêu cầu AI: mỗi nội dung đúng 1 lần (ảnh dùng Vision trực tiếp, không gọi chep_anh)', [mockRequests.length, soChep(), coAnhVision], [6, 0, true]);
let tk = khofile.thongKeFile();
test('thống kê', [tk.tong, tk.xong, tk.boQua, tk.luotAIConLai], [8, 7, 1, 4]);

section('Giới hạn lượt AI mỗi giờ');
ghiCauHinh({ maxPerHour: 6 });
viet('files/2026-10-26/1793024722790_lich_thi.txt', 'Lịch thi học kỳ 1 lớp 10A1: Toán 15/12, Văn 16/12.');
khofile.quetKhoFile();
const truoc = mockRequests.length;
test('hết lượt → đọc chữ nhưng chờ lượt AI để tóm tắt', [await khofile.lapChiMuc(), mockRequests.length - truoc], [1, 0]);
const lichThi = theoTen('lich_thi.txt');
test('file chờ lượt AI giữ sẵn chữ đã trích', [lichThi.trangThai, lichThi.soKyTu > 0], ['cho_ai', true]);
test('còn hết lượt → không đọc lại', [await khofile.lapChiMuc(), mockRequests.length - truoc], [0, 0]);
ghiCauHinh({ maxPerHour: 7 });
test('có lượt → tóm tắt file đang chờ (không trích lại chữ)', [await khofile.lapChiMuc(), mockRequests.length - truoc, theoTen('lich_thi.txt').trangThai], [1, 1, 'xong']);
ghiCauHinh({ maxPerHour: 30 });

// ═══════════════════════════════════════════════════
section('Tìm');
test('tìm không dấu trong chữ của file', khofile.timFile({ tuKhoa: 'nguyen phan' }).file.map(f => f.ma).includes(maDeCuong), true);
test('tìm theo tóm tắt / nhãn', khofile.timFile({ tuKhoa: 'ra1' }).tong >= 2, true);
test('lọc đoạn chat (không dấu, một phần tên)', khofile.timFile({ doanChat: 'lop 10a' }).file.map(f => f.ma), [maDeCuong]);
test('bỏ đoạn chat cấm đọc', khofile.timFile({ tuKhoa: 'hoa don', boQuaChat: ['Nhóm Bí Mật'] }).tong, 0);

let c = ctx();
let kq = await chayLenh('tim_file', { tu_khoa: 'de cuong sinh' }, c);
test('lệnh tim_file: có mã [F:..] + nguồn', kq.ok && kq.text.includes(`[F:${maDeCuong}]`) && kq.text.includes('Lớp 10A1') && c.nguon.has(`F:${maDeCuong}`), true);
kq = await chayLenh('tim_file', { tu_khoa: 'hoa don' }, ctx());
test('lệnh tim_file: không lộ file của đoạn chat cấm đọc', kq.text.includes('Bí Mật'), false);
kq = await chayLenh('doc_file', { ma: maDeCuong }, ctx());
test('lệnh doc_file: đọc chữ', kq.text.includes('Câu 2: Giảm phân'), true);
kq = await chayLenh('doc_file', { ma: maDeCuong, tim: 'han nop' }, ctx());
test('lệnh doc_file: chỉ dòng có từ cần tìm', kq.text.split('--- chữ trong file ---\n')[1], 'Hạn nộp: thứ 6.');
const maBiMat = theoTen('bi_mat.txt').ma;
kq = await chayLenh('doc_file', { ma: maBiMat }, ctx());
test('lệnh doc_file: file đoạn chat cấm đọc → như không có', kq.text, `Không có file mã ${maBiMat}.`);
kq = await chayLenh('tim_lien_quan', { cau_hoi: 'đề cương sinh học' }, ctx());
test('tìm liên quan có phần FILE', kq.text.includes('FILE:') && kq.text.includes(`[F:${maDeCuong}]`), true);

// ═══════════════════════════════════════════════════
section('File đổi / mất / đọc lại');
fs.writeFileSync(pDeCuong, `${deCuong}\nCâu 3: Đột biến gen là gì?`);
fs.utimesSync(pDeCuong, new Date(), new Date(Date.now() + 5000));
test('quét: file bị sửa → đọc lại', khofile.quetKhoFile().doi, 1);
test('file bị sửa → trạng thái chờ', khofile.layFile(maDeCuong).trangThai, 'cho');
fs.rmSync(path.join(DATA, 'files', '2026-10-23'), { recursive: true, force: true });
fs.rmSync(path.join(DATA, 'files', 'da_doc'), { recursive: true, force: true });
test('quét: file đã mất → bỏ khỏi chỉ mục', [khofile.quetKhoFile().bo, theoTen('ban_sao_de_cuong.txt')], [1, undefined]);
test('đọc lại: quên kết quả cũ', [khofile.docLai(anh.ma).trangThai, khofile.layFile(anh.ma).tomTat], ['cho', '']);
test('đọc lại mã không có → null', khofile.docLai(99999), null);
test('mở thư mục chứa: mã không có → 404', (() => { try { khofile.moThuMucChua(99999); return 0; } catch (e) { return e.status; } })(), 404);

// ═══════════════════════════════════════════════════
section('Sắp xếp file: đề xuất → duyệt → hoàn tác');
await khofile.lapChiMuc();                                   // đọc lại các file vừa đổi / đặt đọc lại
viet('files/2026-10-27/1793110722790_thong_bao_ban_sao.txt', 'Thông báo: chiều thứ 5 họp lớp 10A1 ở phòng 204, mang sổ liên lạc.');
khofile.quetKhoFile();
await khofile.lapChiMuc();
test('file mới nhận (dưới 24 giờ) → chưa đề xuất xếp', khofile.goiYSapXep().length, 0);
kho.moKho().prepare('UPDATE file SET nhan_luc = nhan_luc - ?').run(3 * 86400000);
kho.moKho().prepare("UPDATE file SET nhan_luc = nhan_luc - 1000 WHERE duong LIKE '%1792851922790_thong_bao.txt'").run();   // bản gốc nhận trước
const goiY = khofile.goiYSapXep({ boQuaChat: ['Nhóm Bí Mật'] });
const goiYCua = (ten) => goiY.find(m => m.tu.endsWith(ten));
test('đề cương → <chủ đề>/<đoạn chat>/<tên gợi ý>', goiYCua('de_cuong_sinh.txt')?.den, 'files/Sinh học/Lớp 10A1/Đề cương Sinh RA1 HK1.txt');
test('file không có đoạn chat → theo tháng nhận', /^files\/Thời khoá biểu\/Tháng \d{2}-\d{4}\/Thời khoá biểu 10A1/.test(goiYCua('_thong_bao.txt')?.den || ''), true);
test('file trùng nội dung → _trung_lap (giữ bản nhận trước)', [goiYCua('thong_bao_ban_sao.txt')?.loai, goiYCua('thong_bao_ban_sao.txt')?.den], ['trung_lap', 'files/_trung_lap/thong_bao_ban_sao.txt']);
test('hai file cùng đích → thêm " (2)"', new Set(goiY.map(m => m.den.toLowerCase())).size, goiY.length);
test('không xếp: file tài liệu, file không đọc được, đoạn chat cấm đọc', goiY.some(m => /tkb|video|bi_mat/.test(m.tu)), false);

let c2 = ctx();
let kq2 = await chayLenh('de_xuat_sap_xep_file', {}, c2);
const hdXep = c2.hanhDong[0];
test('lệnh trợ lý tạo đề xuất chờ duyệt, chưa chuyển file', [kq2.ok, hdXep?.loai, hdXep?.trangThai, fs.existsSync(pDeCuong)], [true, 'sap_xep_file', 'cho', true]);
const muc = hdXep.thamSo.muc;
const mDeCuong = muc.find(m => m.ma === maDeCuong);
const mBanSao = muc.find(m => m.loai === 'trung_lap');
// Chỗ đích của đề cương đã có file khác → không ghi đè
viet('files/Sinh học/Lớp 10A1/Đề cương Sinh RA1 HK1.txt', 'file của Chủ nhân, không được ghi đè');
const xl = await xuLyHanhDong(hdXep.ma, true, { chon: [maDeCuong, mBanSao.ma] });
test('duyệt với 2 file được tích → chỉ chuyển 2 file', [xl.trangThai, xl.ketQua.startsWith('Đã chuyển 2 file')], ['da_lam', true]);
const deCuongSau = khofile.layFile(maDeCuong);
test('không ghi đè: trùng tên → " (2)"', deCuongSau.duong, 'files/Sinh học/Lớp 10A1/Đề cương Sinh RA1 HK1 (2).txt');
test('file đã chuyển thật trên đĩa, chỗ cũ trống', [fs.existsSync(path.join(DATA, ...deCuongSau.duong.split('/'))), fs.existsSync(pDeCuong)], [true, false]);
test('file của Chủ nhân ở chỗ đích còn nguyên', fs.readFileSync(path.join(DATA, 'files', 'Sinh học', 'Lớp 10A1', 'Đề cương Sinh RA1 HK1.txt'), 'utf-8'), 'file của Chủ nhân, không được ghi đè');
test('file trùng vào _trung_lap', khofile.layFile(mBanSao.ma).duong, 'files/_trung_lap/thong_bao_ban_sao.txt');
test('file không tích → không chuyển', khofile.layFile(muc.find(m => m.ma !== maDeCuong && m.ma !== mBanSao.ma).ma).duong.startsWith('files/2026-'), true);
test('thư mục ngày rỗng sau khi chuyển → được dọn', fs.existsSync(path.join(DATA, 'files', '2026-10-27')), false);
test('vẫn tìm được file sau khi chuyển', khofile.timFile({ tuKhoa: 'nguyen phan' }).file.map(f => f.ma), [maDeCuong]);
const hoanTac = khofile.hoanTacLo(`hd-${hdXep.ma}`);
test('hoàn tác lô: trả 2 file về chỗ cũ', [hoanTac.xong, hoanTac.loi, fs.existsSync(pDeCuong), khofile.layFile(maDeCuong).duong, khofile.layFile(maDeCuong).ten], [2, [], true, 'files/2026-10-22/1792679122790_de_cuong_sinh.txt', 'de_cuong_sinh.txt']);
test('hoàn tác lần hai → 409', (() => { try { khofile.hoanTacLo(`hd-${hdXep.ma}`); return 0; } catch (e) { return e.status; } })(), 409);

section('Sắp xếp: chặn đường dẫn, tên hợp lệ, chỉ định của trợ lý');
test('thư mục: bỏ ký tự cấm và ".."', khofile.thuMucHopLe('Học tập/../../bí:mật'), 'Học tập/bí mật');
test('thư mục quá 3 cấp → lỗi', nem(() => khofile.thuMucHopLe('a/b/c/d')), 'Thư mục đích tối đa 3 cấp');
test('tên dành riêng của Windows → lỗi', nem(() => khofile.tenMoiHopLe('CON', 'txt')), 'Tên file mới không hợp lệ');
test('tên mới giữ đuôi cũ', khofile.tenMoiHopLe('Báo cáo: tuần 1.docx', 'txt'), 'Báo cáo tuần 1.txt');
test('thực hiện mục trỏ ra ngoài data/files → bỏ qua, không chuyển gì', nem(() => khofile.thucHienSapXep({ muc: [
    { ma: maDeCuong, tu: 'files/2026-10-22/1792679122790_de_cuong_sinh.txt', den: 'tai_lieu/x.txt' },
    { ma: maDeCuong, tu: 'files/2026-10-22/1792679122790_de_cuong_sinh.txt', den: 'files/../secrets.json' }
] }, { ma: 990 })).startsWith('Không chuyển được file nào'), true);
test('file vẫn ở chỗ cũ', fs.existsSync(pDeCuong), true);
const chiDinh = khofile.mucTheoChiDinh([{ ma: maDeCuong, thu_muc: 'Học tập/Sinh', ten_moi: 'Đề cương' }, { ma: tkb.ma, thu_muc: 'X' }, { ma: 99999, thu_muc: 'X' }]);
test('chỉ định của trợ lý: hợp lệ + báo lỗi từng mục', [chiDinh.muc.map(m => m.den), chiDinh.loi.length], [['files/Học tập/Sinh/Đề cương.txt'], 2]);
c2 = ctx();
kq2 = await chayLenh('de_xuat_doi_ten_file', { ma: maDeCuong, ten_moi: 'Đề cương Sinh học' }, c2);
test('đề xuất đổi tên: giữ thư mục + đuôi', c2.hanhDong[0]?.thamSo.muc[0].den, 'files/2026-10-22/Đề cương Sinh học.txt');
await xuLyHanhDong(c2.hanhDong[0].ma, false);
test('bỏ đề xuất đổi tên → không đổi', fs.existsSync(pDeCuong), true);

// ═══════════════════════════════════════════════════
section('API trang Kho file');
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
let res = await request({ path: '/api/files?q=sinh', headers: ck });
test('GET /api/files tìm + thống kê', [res.status, res.json?.file?.some(f => f.ma === maDeCuong), typeof res.json?.thongKe?.tong], [200, true, 'number']);
test('GET /api/files không gửi chữ trích (nhẹ)', res.json?.file?.every(f => !('chu' in f)), true);
const fp1 = khofile.timFile({ gioiHan: 2, offset: 0, boQuaChat: ['Nhóm Bí Mật'] });
const fp2 = khofile.timFile({ gioiHan: 2, offset: 2, boQuaChat: ['Nhóm Bí Mật'] });
const fpApi1 = await request({ path: '/api/files?limit=2&offset=0', headers: ck });
const fpApi2 = await request({ path: '/api/files?limit=2&offset=2', headers: ck });
test('timFile & GET /api/files phân trang offset không trùng lặp',
    [
        fp1.tong >= 5,
        fp1.file.length,
        fp2.file.length,
        fp1.file.some(a => fp2.file.some(b => b.ma === a.ma)),
        fpApi1.status,
        fpApi1.json?.file?.length,
        fpApi2.json?.file?.some(a => fpApi1.json?.file?.some(b => b.ma === a.ma))
    ],
    [true, 2, 2, false, 200, 2, false]);
res = await request({ path: `/api/files?q=hoa%20don`, headers: ck });
test('GET /api/files bỏ đoạn chat cấm đọc', res.json?.tong, 0);
res = await request({ path: `/api/files/${maBiMat}`, headers: ck });
test('GET file của đoạn chat cấm đọc → 404', res.status, 404);
const maThongBao = theoTen('thong_bao.txt').ma;
res = await request({ path: `/api/files/${maThongBao}`, headers: ck });
test('GET /api/files/:id có xem trước chữ', [res.status, res.json?.file?.xemTruoc?.startsWith('Thông báo')], [200, true]);
res = await request({ path: `/api/sources/F:${maThongBao}`, headers: ck });
test('GET nguồn [F:...]', [res.status, res.json?.loai, res.json?.file?.ten], [200, 'file', 'thong_bao.txt']);
res = await request({ method: 'POST', path: `/api/files/${maThongBao}/to-doc`, headers: js, body: {} });
test('thêm file làm tài liệu AI', [res.status, res.json?.doc?.nguon?.tuKhoFile, listDocs().length], [201, maThongBao, 2]);
res = await request({ method: 'POST', path: `/api/files/${maThongBao}/reread`, headers: js, body: {} });
test('POST đọc lại', [res.status, res.json?.file?.trangThai], [200, 'cho']);
res = await request({ method: 'POST', path: '/api/files/99999/reveal', headers: js, body: {} });
test('mở thư mục chứa: mã không có → 404', res.status, 404);
res = await request({ method: 'POST', path: '/api/files/rescan', headers: js, body: {} });
test('POST quét lại', [res.status, typeof res.json?.them, typeof res.json?.thongKe?.tong], [200, 'number', 'number']);
kho.moKho().prepare('UPDATE file SET nhan_luc = nhan_luc - ?').run(3 * 86400000);
res = await request({ method: 'POST', path: '/api/files/propose-sort', headers: js, body: {} });
const hdApi = res.json?.hanhDong;
test('POST đề xuất sắp xếp → thẻ chờ duyệt', [res.status, hdApi?.loai, hdApi?.trangThai, hdApi?.thamSo?.muc?.length > 0], [201, 'sap_xep_file', 'cho', true]);
res = await request({ method: 'POST', path: `/api/agent/actions/${hdApi.ma}`, headers: js, body: { duyet: true, chon: ['x'] } });
test('duyệt với danh sách chọn hỏng → 400', res.status, 400);
res = await request({ method: 'POST', path: `/api/agent/actions/${hdApi.ma}`, headers: js, body: { duyet: true, chon: [hdApi.thamSo.muc[0].ma] } });
test('POST duyệt kèm file được chọn', [res.status, res.json?.hanhDong?.ketQua?.startsWith('Đã chuyển 1 file')], [200, true]);
res = await request({ method: 'POST', path: '/api/files/undo', headers: js, body: { lo: '../x' } });
test('hoàn tác: mã lô lạ → 400', res.status, 400);
res = await request({ method: 'POST', path: '/api/files/undo', headers: js, body: { lo: `hd-${hdApi.ma}` } });
test('POST hoàn tác lô', [res.status, res.json?.xong], [200, 1]);
res = await request({ path: '/api/state', headers: ck });
test('/api/state có thống kê kho file', typeof res.json?.khoFile?.tong, 'number');

// ═══════════════════════════════════════════════════
section('File Chủ nhân tự gửi (My Documents)');
const { bus } = await import('../src/bus.js');
const thongBaoFile = [];
bus.on('notice', n => { if (n.kind === 'file-doc') thongBaoFile.push(n); });
const pTkb = viet('files/2026-11-08/1794100000000_anh_bb_msg_id_1794100000000_1.txt', 'THỜI KHOÁ BIỂU LỚP 10A1\nThứ 2: Toán, Văn\nThứ 6: Lý, Sử');
const maTkb = khofile.ghiNhan({ duong: pTkb, nguon: 'anh_zalo', doanChat: 'My Documents', nguoiGui: 'Tôi', ten: 'Ảnh gửi vào My Documents.txt', baoKhiXong: true });
const pThuong = viet('files/2026-11-08/1794100000001_ghi_chu_nhom.txt', 'Ghi chú lớp: thời khoá biểu tuần sau đổi.');
khofile.ghiNhan({ duong: pThuong, nguon: 'zalo', doanChat: 'Lớp 10A1', nguoiGui: 'Cô Lan' });
await khofile.lapChiMuc();
test('đọc xong file Chủ nhân gửi → báo giao diện (file từ người khác thì không)', [thongBaoFile.length, thongBaoFile[0]?.fileId, thongBaoFile[0]?.title], [1, maTkb, '🖼️ Bot đã đọc file bạn gửi']);
const deXuatTkb = danhSachHanhDong({ trangThai: 'cho' }).filter(h => h.loai === 'them_tai_lieu');
test('thời khoá biểu → một đề xuất lưu làm tài liệu AI (chờ duyệt, chưa lưu)', [deXuatTkb.length, deXuatTkb[0]?.thamSo?.ten, deXuatTkb[0]?.thamSo?.noiDung?.startsWith('THỜI KHOÁ BIỂU'), listDocs().length], [1, 'Thời khoá biểu 10A1', true, 2]);
test('lời báo nhắc bấm Duyệt', thongBaoFile[0]?.body?.includes('bấm Duyệt'), true);

// ═══════════════════════════════════════════════════
section('Bảo mật: bỏ qua file cấu hình bí mật & che chuỗi nhạy cảm');
viet('files/2026-11-09/1794200000000_.env', 'OPENROUTER_API_KEY=sk-or-v1-envleak0123456789abcdef\nDB_PASS=abc123456');
viet('files/2026-11-09/1794200000001_secrets.json', '{"token":"ghp_JsonSecret0123456789abcdef"}');
viet('files/2026-11-09/1794200000002_id_rsa', '-----BEGIN OPENSSH PRIVATE KEY-----\nabc\n-----END OPENSSH PRIVATE KEY-----');
viet('files/2026-11-09/1794200000003_key_noi_bo.txt', 'Ghi chú nội bộ\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG\n-----END PRIVATE KEY-----');
viet('files/2026-11-09/1794200000004_thong_bao_co_token.txt', 'Đề cương Sinh học nộp thứ 6. Token test: ghp_LeakInlineToken0123456789abcdef');
khofile.quetKhoFile();
const reqTruocBiMat = mockRequests.length;
await khofile.lapChiMuc();
test('file bí mật (.env, secrets.json, id_rsa, PRIVATE KEY) → bo_qua, không giữ chữ',
    ['.env', 'secrets.json', 'id_rsa', 'key_noi_bo.txt'].map(t => {
        const f = theoTen(t);
        return [f?.trangThai, f?.soKyTu, khofile.layFile(f?.ma)?.chu];
    }),
    [['bo_qua', 0, ''], ['bo_qua', 0, ''], ['bo_qua', 0, ''], ['bo_qua', 0, '']]);
const guiMoi = mockRequests.slice(reqTruocBiMat);
test('chỉ gọi AI đúng 1 lần cho file bình thường, 0 lần cho 4 file bí mật', guiMoi.length, 1);
const jsonGui = JSON.stringify(guiMoi);
test('file bình thường có inline token → che trước khi gửi OpenRouter, vẫn lập chỉ mục xong',
    [theoTen('thong_bao_co_token.txt')?.trangThai, jsonGui.includes('LeakInlineToken0123456789'), jsonGui.includes('envleak0123456789'), jsonGui.includes('[đã che khoá bí mật]')],
    ['xong', false, false, true]);

// ---------- Đồng nghĩa + phiên bản nháp vs chính thức ----------
test('timFile đồng nghĩa: "lịch giảng dạy" khớp thời khoá biểu (tkb.txt)',
    khofile.timFile({ tuKhoa: 'lịch giảng dạy' }).file.some(f => f.ten === 'tkb.txt'),
    true);
viet('files/2026-11-09/1794200000010_banner_chao_mung.txt', 'Thiết kế backdrop sân khấu hội diễn văn nghệ 20/11');
viet('files/2026-11-09/1794200000011_lich_tap_nhap.txt', 'Bản nháp lịch tổng duyệt văn nghệ ngày 18/11');
viet('files/2026-11-09/1794200000012_lich_tap_chinh_thuc.txt', 'Lịch tổng duyệt văn nghệ ngày 18/11 áp dụng chính thức');
khofile.quetKhoFile();
await khofile.lapChiMuc();
test('timFile đồng nghĩa: "khẩu hiệu" khớp backdrop/banner chào mừng',
    khofile.timFile({ tuKhoa: 'khẩu hiệu' }).file.some(f => f.ten === 'banner_chao_mung.txt'),
    true);
{
    const dsTen = khofile.timFile({ tuKhoa: 'tổng duyệt văn nghệ' }).file.map(f => f.ten);
    const iChinhThuc = dsTen.indexOf('lich_tap_chinh_thuc.txt');
    const iNhap = dsTen.indexOf('lich_tap_nhap.txt');
    test('timFile xếp bản chính thức cao hơn bản nháp cùng chủ đề',
        iChinhThuc >= 0 && iNhap > iChinhThuc,
        true);
}

// ---------- Vision-first cho tài liệu Office (.docx) + ngữ cảnh xung quanh ----------
section('Vision-first cho tài liệu .docx (số thập phân không bị coi là rác) + ngữ cảnh chat');
{
    const { execFileSync } = await import('child_process');
    const docxRel = 'files/2026-11-09/1794200000050_de_cuong_vat_ly.docx';
    const docxAbs = path.join(DATA, docxRel);
    fs.mkdirSync(path.dirname(docxAbs), { recursive: true });
    const pyBin = process.env.ZALOBOT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    execFileSync(pyBin, ['-c', `
import docx, sys
d = docx.Document()
d.add_heading('DE CUONG ON TAP VAT LY 11', level=1)
d.add_paragraph('Thong so thi nghiem do duoc: 31.2, 31.4 va 31.6 do C.')
d.add_paragraph('Han nop bao cao: thu 6 tuan nay tai phong Lab 302.')
d.save(sys.argv[1])
`, docxAbs], { timeout: 15000 });

    const mocFile = Date.now();
    kho.luuTin({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Cô Lan', content: 'Cô gửi bản đề cương Vật lý giữa kỳ mới nhất nha cả lớp', kind: 'chat', guiLuc: mocFile - 120000 });
    kho.luuTin({ sender: 'Lớp 10A1', groupName: 'Lớp 10A1', isGroup: true, nguoiGui: 'Hùng', content: 'Cảm ơn cô, để tụi em tải đề cương Vật lý làm bài ạ', kind: 'chat', guiLuc: mocFile - 30000 });

    const maDocx = khofile.ghiNhan({ duong: docxAbs, nguon: 'zalo', doanChat: 'Lớp 10A1', nguoiGui: 'Cô Lan', ten: 'de_cuong_vat_ly.docx' });
    const reqTruocDocx = mockRequests.length;
    await khofile.lapChiMuc();
    const rowDocx = khofile.layFile(maDocx);
    const reqDocx = mockRequests.slice(reqTruocDocx).find(r => r.response_format?.json_schema?.name === 'chi_muc_file');
    const docxContent = reqDocx?.messages?.at(-1)?.content;
    const docxCoAnh = Array.isArray(docxContent) && docxContent.some(p => p?.type === 'image_url');
    const docxText = Array.isArray(docxContent) ? docxContent.filter(p => p?.type === 'text').map(p => p.text).join('\n') : String(docxContent || '');
    test('.docx có số thập phân 31.2/31.4 vẫn là xong (không vào mục rác), gửi kèm ảnh trang cho Vision & có ngữ cảnh xung quanh',
        [
            rowDocx?.trangThai,
            rowDocx?.lyDo?.includes('ảnh trang tài liệu'),
            docxCoAnh,
            docxText.includes('NGỮ CẢNH TIN NHẮN XUNG QUANH'),
            docxText.includes('đề cương Vật lý giữa kỳ'),
            docxText.includes('tải đề cương Vật lý'),
            docxText.includes('CHỮ TRÍCH XUẤT BỔ TRỢ')
        ],
        ['xong', true, true, true, true, true, true]);

    const memeRel = 'files/2026-11-09/1794200000051_zalo_photo_8812.png';
    const memeAbs = path.join(DATA, memeRel);
    const baoVeRel = 'files/2026-11-09/1794200000052_zalo_photo_8812_tha_tay.png';
    const baoVeAbs = path.join(DATA, baoVeRel);
    const pngNho = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    fs.writeFileSync(memeAbs, pngNho);
    fs.writeFileSync(baoVeAbs, Buffer.concat([pngNho, Buffer.from('\0')]));

    const mocMeme = Date.now();
    kho.luuTin({ sender: 'Hội 12A', groupName: 'Hội 12A', isGroup: true, nguoiGui: 'Nam', content: 'Haha coi tấm ảnh chế này hài xỉu :)))', kind: 'chat', guiLuc: mocMeme - 10000 });
    const maMeme = khofile.ghiNhan({ duong: memeAbs, nguon: 'anh_zalo', doanChat: 'Hội 12A', nguoiGui: 'Nam', ten: 'zalo_photo_8812.png' });
    const maBaoVe = khofile.ghiNhan({ duong: baoVeAbs, nguon: 'tha_tay', doanChat: 'Kho riêng', nguoiGui: 'Tôi', ten: 'zalo_photo_8812_tha_tay.png' });

    const reqTruocMeme = mockRequests.length;
    await khofile.lapChiMuc();
    const reqMeme = mockRequests.slice(reqTruocMeme).find(r => {
        const mc = r?.messages?.at(-1)?.content;
        const txt = Array.isArray(mc) ? mc.filter(p => p?.type === 'text').map(p => p.text).join('\n') : String(mc || '');
        return txt.includes('Tên file: zalo_photo_8812.png');
    });
    const memeMc = reqMeme?.messages?.at(-1)?.content;
    const memeCoAnh = Array.isArray(memeMc) && memeMc.some(p => p?.type === 'image_url');
    const memeTxt = Array.isArray(memeMc) ? memeMc.filter(p => p?.type === 'text').map(p => p.text).join('\n') : '';
    const rowMeme = khofile.layFile(maMeme);
    const rowBaoVe = khofile.layFile(maBaoVe);
    test('Ảnh meme đưa vào Vision AI + ngữ cảnh chat → đẩy sang Mục rác; ảnh thả tay được bảo vệ khỏi Mục rác',
        [
            memeCoAnh,
            memeTxt.includes('NGỮ CẢNH TIN NHẮN XUNG QUANH') && memeTxt.includes('hài xỉu'),
            rowMeme?.trangThai,
            rowBaoVe?.trangThai
        ],
        [true, true, 'rac', 'xong']);

    // ---------- Đọc lại hàng loạt kèm ngữ cảnh & lọc Mục rác ----------
    section('Đọc lại hàng loạt kèm ngữ cảnh & lọc Mục rác (docLaiTatCa + /api/files/reread-all)');
    const oldImgRel = 'files/2026-11-09/1794200000053_zalo_photo_cu_8813.png';
    const oldImgAbs = path.join(DATA, oldImgRel);
    fs.writeFileSync(oldImgAbs, Buffer.concat([pngNho, Buffer.from('\x01\x02')]));
    const mocCuImg = Date.now();
    kho.luuTin({ sender: 'Hội 12A', groupName: 'Hội 12A', isGroup: true, nguoiGui: 'Nam', content: 'Haha ảnh chế cũ trong nhóm nè :)))', kind: 'chat', guiLuc: mocCuImg - 5000 });
    const maCuImg = khofile.ghiNhan({ duong: oldImgAbs, nguon: 'anh_zalo', doanChat: 'Hội 12A', nguoiGui: 'Nam', ten: 'zalo_photo_cu_8813.png' });
    kho.moKho().prepare("UPDATE file SET trang_thai = 'khong_chu', ly_do = 'GLM chép chữ trong ảnh', chu = 'Ảnh cũ từ điển vật lý', tom_tat = 'Tóm tắt cũ cần giữ lúc chờ' WHERE id = ?").run(maCuImg);

    const kqApiReread = await request({ method: 'POST', path: '/api/files/reread-all', headers: js, body: { phamVi: 'chua_vision' } });
    const cuTrongCho = khofile.layFile(maCuImg);
    const timTrongCho = cuTrongCho?.tomTat === 'Tóm tắt cũ cần giữ lúc chờ'
        && khofile.timFile({ tuKhoa: 'lịch giảng dạy' }).file.some(f => f.ten === 'tkb.txt');
    const docxTrongCho = khofile.layFile(maDocx);

    await khofile.lapChiMuc();
    const cuSauVision = khofile.layFile(maCuImg);
    const reqCu = mockRequests.slice(reqTruocMeme).reverse().find(r => {
        const mc = r?.messages?.at(-1)?.content;
        const txt = Array.isArray(mc) ? mc.filter(p => p?.type === 'text').map(p => p.text).join('\n') : String(mc || '');
        return txt.includes('Tên file: zalo_photo_cu_8813.png');
    });
    const reqCuMc = reqCu?.messages?.at(-1)?.content;
    const cuCoAnh = Array.isArray(reqCuMc) && reqCuMc.some(p => p?.type === 'image_url');
    const cuCoNguCanh = Array.isArray(reqCuMc) && reqCuMc.filter(p => p?.type === 'text').map(p => p.text).join('\n').includes('ảnh chế cũ trong nhóm');
    test('docLaiTatCa + /api/files/reread-all giữ tìm kiếm lúc chờ, bỏ qua camDoc & file đã đọc Vision, đọc lại đưa meme vào Mục rác',
        [
            kqApiReread.status,
            kqApiReread.json?.ok,
            kqApiReread.json?.daXepHang >= 1,
            kqApiReread.json?.boQuaCamDoc >= 1,
            kqApiReread.json?.boQuaDaMoi >= 1,
            cuTrongCho?.trangThai,
            timTrongCho,
            docxTrongCho?.trangThai,
            cuCoAnh,
            cuCoNguCanh,
            cuSauVision?.trangThai
        ],
        [200, true, true, true, true, 'cho_ai', true, 'xong', true, true, 'rac']);
}

server.close();
mock.close();
khofile.dungKhoFile();
kho.dongKho();
await sleep(100);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows còn giữ file → để hệ thống dọn */ }
ketThuc();
process.exit(0);
