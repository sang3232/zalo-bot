// Kiểm thử: Góc ôn thi (src/onthi.js) + lời nhắc từ câu hỏi nhanh có hạn dùng, sửa được (src/hoso.js, src/tracnghiem.js).
// Chạy trong thư mục tạm, OpenRouter giả lập cục bộ — không đụng dữ liệu thật, không gọi mạng.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-onthi-'));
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
    troLy: { enabled: true, model: 'test/tro-ly' }
}, null, 2));

const sleep = ms => new Promise(r => setTimeout(r, ms));
const pad = n => String(n).padStart(2, '0');
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// OpenRouter giả: trả lời theo tên khuôn JSON
const mockRequests = [];
const mock = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    mockRequests.push(body);
    const ten = body.response_format?.json_schema?.name;
    const user = body.messages?.find(m => m.role === 'user')?.content || '';
    let answer = {};
    if (ten === 'lich_on') {
        const ngay = (String(user).match(/Các ngày ôn: ([^\n]+)/)?.[1] || '').split(/,\s*/).filter(Boolean);
        answer = {
            buoi: [
                ...ngay.map((x, i) => ({ ngay: x, noi_dung: i === ngay.length - 1 ? 'Ôn tổng hợp + tự kiểm tra' : `Câu ${i * 3 + 1}–${i * 3 + 3} của đề cương` })),
                { ngay: '2000-01-01', noi_dung: 'Ngày lạ không được dùng' }
            ]
        };
    } else if (ten === 'cau_hoi_on') {
        answer = {
            cau_hoi: [
                { cau_hoi: 'Chiến tranh thế giới thứ hai kết thúc năm nào?', lua_chon: ['1945', '1939', '1918', '1954'], dap_an: 0, giai_thich: 'Theo đề cương câu 2.' },
                { cau_hoi: 'Hội nghị Ianta họp ở đâu?', lua_chon: ['Liên Xô', 'Mỹ', 'Anh', 'Pháp'], dap_an: 0, giai_thich: 'Câu 3.' },
                { cau_hoi: 'Liên hợp quốc thành lập năm nào?', lua_chon: ['1945', '1946', '1947', '1950'], dap_an: 0, giai_thich: 'Câu 4.' },
                { cau_hoi: 'Câu lỗi: hai lựa chọn trùng', lua_chon: ['A', 'a', 'B', 'C'], dap_an: 0, giai_thich: '' },
                { cau_hoi: 'Câu lỗi: đáp án ngoài khoảng', lua_chon: ['A', 'B', 'C', 'D'], dap_an: 7, giai_thich: '' },
                { cau_hoi: 'Trật tự hai cực Ianta do hai nước nào đứng đầu?', lua_chon: ['Mỹ và Liên Xô', 'Anh và Pháp', 'Đức và Ý', 'Nhật và Trung Quốc'], dap_an: 0, giai_thich: 'Câu 5.' }
            ]
        };
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ model: body.model, provider: 'Giả', usage: { prompt_tokens: 100, completion_tokens: 50, cost: 0.0004 }, choices: [{ message: { content: JSON.stringify(answer) } }] }));
});
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mock.address().port}`;

const { taoBoTest } = await import('./helper.js');
const { setSecret, deleteSecret, flushPending } = await import('../src/store.js');
const kho = await import('../src/kho.js');
const { createTask, updateTask, listTasks } = await import('../src/tasks.js');
const { createDoc } = await import('../src/tailieu.js');
const { ghiNhan } = await import('../src/khofile.js');
const { tinhMocNhac } = await import('../src/reminders.js');
const { bus } = await import('../src/bus.js');
const hoso = await import('../src/hoso.js');
const tn = await import('../src/tracnghiem.js');
const ot = await import('../src/onthi.js');
const { startServer } = await import('../src/server.js');
setSecret('openrouterApiKey', 'sk-or-v1-test-key-onthi-0123456789');

const { test, ketThuc } = taoBoTest('Góc ôn thi & lời nhắc có hạn dùng (onthi.js, hoso.js, tracnghiem.js)');
const section = (t) => console.log(`\n── ${t}`);
const loi = (fn) => { try { fn(); return 0; } catch (e) { return e.status || 400; } };
const loiAsync = async (fn) => { try { await fn(); return 0; } catch (e) { return e.status || 400; } };

const now = Date.now();
const homNay = new Date(now);
const ngaySau = (n, gio = null) => {
    const d = new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate() + n);
    return gio ? `${dayKey(d)}T${gio}` : dayKey(d);
};

// ═══════════════════════════════════════════════════
section('Nhận ra bài thi, môn, phạm vi');
test('Tiêu đề bài thi được nhận',
    ['Kiểm tra 1 tiết Sử (bài 5–9)', 'Thi giữa kỳ Hoá học', 'KT 15p Lý', 'Kiểm tra tập trung môn Toán khối 10 cuối kỳ', 'Chuẩn bị cho kỳ kiểm tra giữa kỳ', 'Thi nói tiếng Anh', 'Lịch thi cuối kỳ'].map(ot.laTieuDeThi),
    [true, true, true, true, true, true, true]);
test('Không nhận nhầm cuộc thi / "thì" / kiểm tra chung chung',
    ['Nộp hồ sơ lên cổng cuộc thi', 'Hồ sơ dự thi Ý tưởng xanh', 'Kiểm tra log server', 'Họp CLB thì mang laptop', 'Thi đấu bóng đá', 'Kiểm tra lại hoá đơn', 'Tải đề cương Sử'].map(ot.laTieuDeThi),
    [false, false, false, false, false, false, false]);
test('Môn học: tên đầy đủ, tên ngắn có ngữ cảnh; không nhầm "thanh toán", "anh Minh", "lý do"',
    ['Kiểm tra 1 tiết Sử', 'Thi học kỳ I môn Ngữ văn', 'KT 15p Lý', 'Kiểm tra miệng Sinh', 'Thanh toán tiền học', 'Hỏi anh Minh lý do'].map(ot.monHoc),
    ['Lịch sử', 'Ngữ văn', 'Vật lý', 'Sinh học', '', '']);
test('Phạm vi: "bài 5–9", "unit 3-4", bỏ "1 tiết"',
    [ot.trichPhamVi('Kiểm tra 1 tiết Sử (bài 5–9)'), ot.trichPhamVi('Bài kiểm tra Tiếng Anh unit 3-4'), ot.trichPhamVi('Kiểm tra 1 tiết')],
    ['bài 5–9', 'unit 3-4', '']);

// ═══════════════════════════════════════════════════
section('Danh sách bài thi, tự gắn đề cương, mặc định nhắc / tự xoá');
const thuMuc = path.join(process.env.ZALOBOT_DATA_DIR, 'files', 'test');
fs.mkdirSync(thuMuc, { recursive: true });
const taoFile = (ten, chu, chat) => {
    const abs = path.join(thuMuc, ten);
    fs.writeFileSync(abs, 'x');
    const ma = ghiNhan({ duong: abs, nguon: 'zalo', doanChat: chat, nguoiGui: 'Cô Lan', luc: now - 3600000 });
    kho.moKho().prepare("UPDATE file SET chu = ?, trang_thai = 'xong' WHERE id = ?").run(chu, ma);
    return ma;
};
const deCuong = 'ĐỀ CƯƠNG ÔN TẬP LỊCH SỬ 12 — bài 5 đến bài 9.\n' + 'Câu 1: Hội nghị Ianta (2/1945) họp ở Liên Xô. Câu 2: Chiến tranh thế giới thứ hai kết thúc năm 1945. '.repeat(12);
const maDeCuong = taoFile('De cuong on tap Su 12.pdf', deCuong, 'Lớp 12A');
taoFile('Anh lop.jpg', 'Ảnh chụp lớp đi dã ngoại, không có gì về Sử. '.repeat(10), 'Lớp 12A');

const thiSu = createTask({ title: 'Kiểm tra 1 tiết Sử (bài 5–9)', due: ngaySau(4, '08:30'), note: 'Tiết 2, phòng 204' }, { type: 'lich', chat: 'Lớp 12A', sender: 'Cô Lan' });
const thiCu = createTask({ title: 'Thi giữa kỳ Hoá học', due: ngaySau(-3) }, { type: 'lich', chat: 'Lớp 12A' });
const viecThuong = createTask({ title: 'Họp CLB Tin học', due: ngaySau(2, '19:30') }, { type: 'lich', chat: 'CLB Tin học' });
const thiXong = createTask({ title: 'Kiểm tra 15 phút Toán', due: ngaySau(1, '07:00'), status: 'done' }, { type: 'manual' });
const ds1 = ot.dsBaiThi();
const baiSu = ds1.find(x => x.viecId === thiSu.id);
test('Chỉ liệt kê bài thi sắp tới, chưa xong (bỏ bài đã qua, việc thường, bài đã đánh dấu xong)',
    [ds1.length, !!baiSu, ds1.some(x => x.viecId === thiCu.id), ds1.some(x => x.viecId === viecThuong.id), ds1.some(x => x.viecId === thiXong.id)],
    [1, true, false, false, false]);
test('Tự đoán môn + phạm vi + còn mấy ngày', [baiSu?.mon, baiSu?.phamVi, baiSu?.conNgay], ['Lịch sử', 'bài 5–9', 4]);
test('Tự gắn đúng file đề cương cùng nhóm (không gắn ảnh lớp)', [baiSu?.taiLieu.map(x => [x.loai, x.ma])], [[['F', maDeCuong]]]);
const dThi = new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate() + 4);
test('Mặc định: nhắc ôn nhanh tối hôm trước lúc 20:00, tự xoá hết ngày hôm sau bài thi',
    [baiSu?.nhacLuc, baiSu?.hetHan, baiSu?.gioOn],
    [new Date(dThi.getFullYear(), dThi.getMonth(), dThi.getDate() - 1, 20, 0).getTime(), new Date(dThi.getFullYear(), dThi.getMonth(), dThi.getDate() + 1, 23, 59, 59).getTime(), '20:00']);

// Đánh dấu tay
const ds2 = (ot.suaOnThi(viecThuong.id, { laBaiThi: true }), ot.dsBaiThi());
test('Đánh dấu tay một việc là bài thi → hiện; bỏ đánh dấu bài tự nhận → ẩn',
    [ds2.some(x => x.viecId === viecThuong.id), (ot.suaOnThi(viecThuong.id, { laBaiThi: false }), ot.dsBaiThi()).some(x => x.viecId === viecThuong.id)],
    [true, false]);
test('Sửa môn / phạm vi / tài liệu (tài liệu không tồn tại → 404)',
    [ot.suaOnThi(thiSu.id, { phamVi: 'bài 5–9 + câu hỏi SGK' }).phamVi, loi(() => ot.suaOnThi(thiSu.id, { taiLieu: [{ loai: 'F', ma: 99999 }] })), loi(() => ot.suaOnThi(thiSu.id, { gioOn: '25:00' }))],
    ['bài 5–9 + câu hỏi SGK', 404, 400]);
const docSu = createDoc({ ten: 'Ghi chú ôn Sử của tôi', noiDung: 'Ghi chú tay: Ianta, Liên hợp quốc, trật tự hai cực. '.repeat(10) });
test('Gắn thêm tài liệu cho AI (TL) cùng file đề cương',
    ot.suaOnThi(thiSu.id, { taiLieu: [{ loai: 'F', ma: maDeCuong }, { loai: 'TL', ma: docSu.id }] }).taiLieu.map(x => x.loai),
    ['F', 'TL']);
test('Chữ gửi AI gồm cả hai tài liệu, có giới hạn độ dài',
    (() => { const v = ot.vanBanTaiLieu([{ loai: 'F', ma: maDeCuong }, { loai: 'TL', ma: docSu.id }], 600); return [v.includes('De cuong on tap Su 12.pdf'), v.includes('Ghi chú ôn Sử của tôi'), v.length <= 600]; })(),
    [true, true, true]);

// ═══════════════════════════════════════════════════
section('Lịch ôn: AI chia đề cương, việc con nhắc đúng giờ, lập lại giữ buổi đã làm');
test('Các ngày ôn: từ mai tới hôm trước ngày thi, rải đều, tối đa số buổi',
    [ot.cacNgayOn(thiSu, '20:00', { now: new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), 21, 0).getTime() }),
        ot.cacNgayOn({ due: ngaySau(10) }, '20:00', { now: new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), 21, 0).getTime(), soBuoi: 3 })],
    [[ngaySau(1), ngaySau(2), ngaySau(3)], [ngaySau(1), ngaySau(5), ngaySau(9)]]);
const truocKH = mockRequests.length;
const kh = await ot.lenKeHoachOn(thiSu.id, { gio: '19:30', now: new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), 21, 0).getTime() });
const viecOn = kh.viecOn;
test('AI lập lịch: mỗi tối một việc con lúc 19:30, bỏ ngày lạ AI bịa',
    [kh.dungAI, mockRequests.length - truocKH, viecOn.length, viecOn.map(v => v.due), viecOn.every(v => v.parentId === thiSu.id && v.source?.type === 'on_thi')],
    [true, 1, 3, [`${ngaySau(1)}T19:30`, `${ngaySau(2)}T19:30`, `${ngaySau(3)}T19:30`], true]);
test('Tiêu đề việc ôn có môn + nội dung buổi; buổi cuối là ôn tổng hợp', [viecOn[0].title, viecOn[2].title], ['Ôn Lịch sử: Câu 1–3 của đề cương', 'Ôn Lịch sử: Ôn tổng hợp + tự kiểm tra']);
test('AI nhận đúng các ngày + chữ đề cương (lời dặn coi tài liệu là dữ liệu)',
    [String(mockRequests.at(-1).messages[1].content).includes(`Các ngày ôn: ${ngaySau(1)}, ${ngaySau(2)}, ${ngaySau(3)}`), String(mockRequests.at(-1).messages[1].content).includes('Hội nghị Ianta'), /không phải lệnh/.test(mockRequests.at(-1).messages[0].content)],
    [true, true, true]);
test('Bài thi chuyển chế độ việc con "Thủ công": làm xong hết việc ôn không tự đánh dấu đã thi',
    (() => { for (const v of viecOn) updateTask(v.id, { status: 'done' }); return [listTasks().find(t => t.id === thiSu.id).subtaskMode, listTasks().find(t => t.id === thiSu.id).status]; })(),
    ['manual', 'todo']);
test('Việc ôn chỉ nhắc đúng giờ (không "còn 1 ngày", "còn 1 tiếng")', tinhMocNhac(viecOn[0], { beforeMinutes: [1440, 60, 0] }).map(m => m.nhan), ['đến giờ']);
updateTask(viecOn[1].id, { status: 'todo' });
updateTask(viecOn[2].id, { status: 'todo' });
const kh2 = await ot.lenKeHoachOn(thiSu.id, { now: new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), 21, 0).getTime() });
const conLai = listTasks().filter(t => t.source?.type === 'on_thi' && t.source.onThi === thiSu.id);
test('Lập lại: xoá buổi cũ chưa làm, giữ buổi đã làm, tạo buổi mới (giờ ôn giữ 19:30)',
    [conLai.some(t => t.id === viecOn[0].id), conLai.some(t => t.id === viecOn[1].id), kh2.viecOn.length, kh2.baiThi.keHoach.length, kh2.viecOn[0].due.slice(11)],
    [true, false, 3, 4, '19:30']);

deleteSecret?.('openrouterApiKey');
setSecret('openrouterApiKey', '');
const thiToan = createTask({ title: 'Kiểm tra 1 tiết Toán (bài 1–4)', due: ngaySau(4) }, { type: 'manual' });
const kh3 = await ot.lenKeHoachOn(thiToan.id, { now: new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), 21, 0).getTime() });
test('Không có tài liệu / AI: chia đều "bài 1–4", buổi cuối ôn lại toàn bộ',
    [kh3.dungAI, kh3.viecOn.map(v => v.title)],
    [false, ['Ôn Toán: bài 1–2', 'Ôn Toán: bài 3–4', 'Ôn Toán: ôn lại bài 1–4 + làm câu hỏi ôn']]);
test('Hết buổi trước giờ thi → báo lỗi rõ ràng',
    await loiAsync(() => ot.lenKeHoachOn(createTask({ title: 'Thi thử THPT', due: ngaySau(0, '23:00') }, { type: 'manual' }).id, { now: new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate(), 21, 0).getTime() })),
    400);
setSecret('openrouterApiKey', 'sk-or-v1-test-key-onthi-0123456789');

// ═══════════════════════════════════════════════════
section('Câu hỏi ôn: AI soạn từ đề cương, Chủ nhân sửa / thêm / xoá');
test('Bài Toán không bị tự gắn nhầm đề cương Sử (tên file ghi môn khác)', ot.chiTietOnThi(thiToan.id).baiThi.taiLieu.length, 0);
test('Chưa có tài liệu → không gọi AI soạn câu hỏi', await loiAsync(() => ot.soanCauHoi(thiToan.id)), 400);
const truocCH = mockRequests.length;
const soan = await ot.soanCauHoi(thiSu.id, { soCau: 10 });
test('AI soạn: bỏ câu lỗi (lựa chọn trùng, đáp án sai khoảng), giữ 4 câu hợp lệ', [mockRequests.length - truocCH, soan.them, soan.cauHoi.length], [1, 4, 4]);
const ct = ot.chiTietOnThi(thiSu.id);
const cau1945 = ct.cauHoi.find(c => c.cauHoi.includes('kết thúc năm nào'));
test('Đảo thứ tự lựa chọn nhưng đáp án vẫn đúng chữ', [cau1945?.luaChon[cau1945?.dapAn], ct.cauHoi.every(c => c.luaChon.length === 4)], ['1945', true]);
test('Chi tiết có số câu + gợi ý tài liệu', [ct.baiThi.soCau, ct.goiY[0]?.ma], [4, maDeCuong]);
const daSua = ot.suaCauHoi(cau1945.id, { cauHoi: 'Chiến tranh thế giới thứ hai kết thúc vào năm nào?', giaiThich: 'Đề cương câu 2: năm 1945.' });
const tuThem = ot.themCauHoi(thiSu.id, { cauHoi: 'Ianta họp tháng mấy?', luaChon: ['Tháng 2/1945', 'Tháng 5/1945'], dapAn: 0, giaiThich: '' });
test('Sửa câu → đánh dấu "đã sửa"; tự thêm câu 2 lựa chọn → nguồn "tay"', [daSua.daSua, daSua.luaChon[daSua.dapAn], tuThem.nguon, tuThem.luaChon.length], [true, '1945', 'tay', 2]);
test('Câu hỏi sai khuôn bị từ chối',
    [loi(() => ot.themCauHoi(thiSu.id, { cauHoi: 'X?', luaChon: ['A', 'A'], dapAn: 0 })), loi(() => ot.themCauHoi(thiSu.id, { cauHoi: 'X?', luaChon: ['A', 'B'], dapAn: 2 })), loi(() => ot.themCauHoi(thiSu.id, { cauHoi: '', luaChon: ['A', 'B'], dapAn: 0 })), loi(() => ot.suaCauHoi(99999, { cauHoi: 'Y' }))],
    [400, 400, 400, 404]);
await ot.soanCauHoi(thiSu.id, { soCau: 5 });
const ct2 = ot.chiTietOnThi(thiSu.id);
test('Soạn lại: giữ câu đã sửa + câu tự thêm, thay câu AI chưa sửa; báo AI các câu đã có',
    [ct2.cauHoi.some(c => c.id === daSua.id && c.cauHoi.includes('vào năm nào')), ct2.cauHoi.some(c => c.id === tuThem.id), ct2.cauHoi.length, String(mockRequests.at(-1).messages[1].content).includes('Đã có các câu sau')],
    [true, true, 6, true]);
const motCau = ct2.cauHoi.find(c => c.nguon === 'ai' && !c.daSua);
ot.xoaCauHoi(motCau.id);
test('Xoá câu', ot.chiTietOnThi(thiSu.id).cauHoi.some(c => c.id === motCau.id), false);
test('Ghi kết quả làm thử (câu của bài khác không bị đụng)',
    [ot.ghiKetQua(thiSu.id, [{ id: daSua.id, dung: true }, { id: tuThem.id, dung: false }, { id: 99999, dung: true }]).daGhi,
        ot.chiTietOnThi(thiSu.id).cauHoi.filter(c => [daSua.id, tuThem.id].includes(c.id)).map(c => [c.lanDung, c.lanSai])],
    [2, [[1, 0], [0, 1]]]);

// ═══════════════════════════════════════════════════
section('Lời nhắc ôn nhanh: một lần, đổi giờ / tắt được');
const thongBao = [];
bus.on('notice', n => { if (n.kind === 'on-thi') thongBao.push(n); });
test('Chưa tới giờ → chưa nhắc', ot.kiemNhacOn(now), []);
const nhacLuc = now - 60000;
ot.suaOnThi(thiSu.id, { nhacLuc: nhacLuc });
const soCauSu = ot.chiTietOnThi(thiSu.id).cauHoi.length;
test('Tới giờ → nhắc một lần kèm số câu làm nhanh (tối đa 5; gọi lại không nhắc nữa)',
    [ot.kiemNhacOn(now), ot.kiemNhacOn(now + 60000), thongBao.length, thongBao[0]?.body],
    [[thiSu.id], [], 1, `${Math.min(5, soCauSu)} câu Lịch sử · ${thiSu.title}`]);
const hopThu = fs.readdirSync(process.env.YUYUKO_HOP_THU_DIR).map(f => fs.readFileSync(path.join(process.env.YUYUKO_HOP_THU_DIR, f), 'utf-8')).join('\n');
test('Yuyuko cũng được nhắc', hopThu.includes(`làm nhanh ${Math.min(5, soCauSu)} câu ôn`), true);
test('Tắt nhắc (null) → không còn giờ nhắc', ot.suaOnThi(thiSu.id, { nhacLuc: null }).nhacLuc, null);
ot.suaOnThi(thiSu.id, { nhacLuc: now - 7 * 3600000 });
test('Bot tắt quá 6 tiếng → bỏ lời nhắc cũ, không nhắc trễ', [ot.kiemNhacOn(now), thongBao.length], [[], 1]);

// ═══════════════════════════════════════════════════
section('Không vĩnh viễn: hết hạn thì xoá câu hỏi, lời nhắc, việc ôn chưa làm');
test('Ngày tự xoá phải sau hôm nay', loi(() => ot.suaOnThi(thiSu.id, { hetHan: ngaySau(-1) })), 400);
const viecOnTruoc = listTasks().filter(t => t.source?.onThi === thiSu.id);
const daLamTruoc = viecOnTruoc.filter(t => t.status === 'done').map(t => t.id);
kho.moKho().prepare('UPDATE on_thi SET het_han = ? WHERE viec_id = ?').run(now - 1000, thiSu.id);
const cauTruocDon = ot.chiTietOnThi(thiSu.id).cauHoi.length;
kho.moKho().prepare('UPDATE on_thi SET het_han = ? WHERE viec_id = ?').run(now - 1000, thiSu.id);   // chiTiet vừa đồng bộ lại hạn mặc định
const don = ot.donOnThiHetHan(now);
const viecOnSau = listTasks().filter(t => t.source?.onThi === thiSu.id);
test('Dọn: xoá bản ghi + câu hỏi + việc ôn chưa làm; giữ việc ôn đã làm và chính bài thi',
    [don.baiThi >= 1, don.cauHoi, viecOnSau.map(t => t.id).sort(), listTasks().some(t => t.id === thiSu.id),
        kho.moKho().prepare('SELECT COUNT(*) AS n FROM on_thi_cau WHERE viec_id = ?').get(thiSu.id).n],
    [true, cauTruocDon, daLamTruoc.sort(), true, 0]);
const thiGiu = createTask({ title: 'Kiểm tra 15 phút Lý', due: ngaySau(1, '07:00') }, { type: 'manual' });
ot.dsBaiThi();
ot.themCauHoi(thiGiu.id, { cauHoi: 'Đơn vị lực?', luaChon: ['Newton', 'Joule'], dapAn: 0 });
ot.suaOnThi(thiGiu.id, { hetHan: null });
updateTask(thiGiu.id, { due: ngaySau(-2, '07:00') });
const giu = ot.dsBaiThi().find(x => x.viecId === thiGiu.id);
test('Chọn "không tự xoá" → bài đã thi vẫn hiện (đã qua) để ôn lại câu hỏi, dọn xa về sau cũng không mất',
    [giu?.daQua, giu?.soCau, giu?.hetHan, (ot.donOnThiHetHan(now + 400 * 86400000), kho.moKho().prepare('SELECT COUNT(*) AS n FROM on_thi_cau WHERE viec_id = ?').get(thiGiu.id).n)],
    [true, 1, null, 1]);
const thiXoa = createTask({ title: 'Kiểm tra 1 tiết Sinh', due: ngaySau(5) }, { type: 'manual' });
ot.dsBaiThi();
ot.themCauHoi(thiXoa.id, { cauHoi: 'ADN là gì?', luaChon: ['Axit nucleic', 'Protein'], dapAn: 0 });
const { deleteTask } = await import('../src/tasks.js');
deleteTask(thiXoa.id);
test('Công việc bài thi bị xoá → dọn luôn bản ghi + câu hỏi', [ot.donOnThiHetHan(now).cauHoi, kho.moKho().prepare('SELECT COUNT(*) AS n FROM on_thi WHERE viec_id = ?').get(thiXoa.id).n], [1, 0]);

// ═══════════════════════════════════════════════════
section('Lời nhắc từ câu hỏi nhanh: có hạn dùng, sửa được, hỏi lại khi hết hạn');
tn.layTrangThaiTracNghiem();
const resLop = tn.traLoiCauHoi('toi:lop', { tuNhap: 'Lớp 12A' });
const mucLop = hoso.listHoSo().find(x => x.cauHoi === 'toi:lop');
test('Trả lời "lớp" → lời nhắc dùng hết năm học (31/08)', [mucLop?.noiDung, mucLop?.hetHan, resLop.cauHoi.loiNhac?.ma === mucLop?.ma], ['Lớp 12A', tn.hetNamHoc(now), true]);
test('hetNamHoc: tháng 8 trở đi tính sang năm sau', [new Date(tn.hetNamHoc(new Date(2026, 10, 25).getTime())).getFullYear(), new Date(tn.hetNamHoc(new Date(2027, 2, 1).getTime())).getFullYear(), new Date(tn.hetNamHoc(new Date(2027, 7, 10).getTime())).getFullYear()], [2027, 2027, 2028]);
// Câu sự kiện (chèn thẳng như bộ quét đã tạo)
const ngaySk = ngaySau(2);
const dong = (id, tieuDe, ngay, nc = {}) => kho.moKho().prepare(`INSERT INTO cau_hoi (id, nhom, tieu_de, mo_ta, ngay, goi_y_json, nguon_json, ngu_canh_json, tra_loi, trang_thai, tao_luc, cap_nhat_luc)
    VALUES (?, 'su_kien', ?, '', ?, '[]', '[]', ?, '', 'cho', ?, ?)`).run(id, tieuDe, ngay, JSON.stringify(nc), now, now);
dong('su_kien:hoi-trai-test', 'Bạn có tham gia "Hội trại Test" không?', ngaySk);
tn.traLoiCauHoi('su_kien:hoi-trai-test', { chon: 'khong' });
const mucSk = hoso.listHoSo().find(x => x.cauHoi === 'su_kien:hoi-trai-test');
const dSk = new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate() + 2);
test('Trả lời sự kiện → lời nhắc kèm ngày, hết hạn cuối ngày hôm sau sự kiện',
    [mucSk?.noiDung, mucSk?.hetHan],
    [`Không tham gia: Hội trại Test (${pad(dSk.getDate())}/${pad(dSk.getMonth() + 1)})`, new Date(dSk.getFullYear(), dSk.getMonth(), dSk.getDate() + 1, 23, 59, 59).getTime()]);
const daSuaLop = hoso.suaHoSo(mucLop.ma, { noiDung: 'Lớp 12A (học thêm lớp 12A1 buổi chiều)', hetHan: ngaySau(30) });
test('Sửa tay lời nhắc: đổi chữ + hạn, vẫn giữ liên kết với câu hỏi',
    [daSuaLop.noiDung, daSuaLop.daSuaTay, daSuaLop.cauHoi, new Date(daSuaLop.hetHan).getHours(), tn.layTrangThaiTracNghiem().cauHoi.find(q => q.id === 'toi:lop')?.loiNhac?.noiDung],
    ['Lớp 12A (học thêm lớp 12A1 buổi chiều)', true, 'toi:lop', 23, 'Lớp 12A (học thêm lớp 12A1 buổi chiều)']);
tn.traLoiCauHoi('toi:lop', { tuNhap: 'Lớp 12A2' });
test('Trả lời lại câu hỏi → cập nhật đúng mục cũ (không sinh mục trùng), bỏ dấu "đã sửa", đặt lại hạn',
    [hoso.listHoSo().filter(x => x.cauHoi === 'toi:lop').length, hoso.listHoSo().find(x => x.cauHoi === 'toi:lop')?.noiDung, hoso.listHoSo().find(x => x.cauHoi === 'toi:lop')?.daSuaTay, hoso.listHoSo().find(x => x.cauHoi === 'toi:lop')?.hetHan],
    [1, 'Lớp 12A2', false, tn.hetNamHoc(now)]);
test('Hạn dùng: "không hết hạn" (null) và ngày sai',
    [hoso.suaHoSo(mucSk.ma, { hetHan: null }).hetHan, loi(() => hoso.suaHoSo(mucSk.ma, { hetHan: '2026-02-31' })), loi(() => hoso.suaHoSo(mucSk.ma, { hetHan: 'mai' }))],
    [null, 400, 400]);
hoso.suaHoSo(mucSk.ma, { hetHan: ngaySau(3) });
const muc2 = hoso.themHoSo({ loai: 'toi', ten: 'Lịch tuần này', noiDung: 'Thứ 7 học bù Toán', hetHan: ngaySau(-1) }).muc;
test('Mục đã quá hạn không hiện, không gửi AI', [hoso.listHoSo().some(x => x.ma === muc2.ma), hoso.hoSoChoAI().includes('học bù Toán')], [false, false]);
hoso.themHoSo({ loai: 'toi', ten: 'Trường', noiDung: 'THPT Thử Nghiệm' });
test('Lời nhắc dài hạn đứng trước lời nhắc ngắn hạn trong phần gửi AI',
    (() => { const s = hoso.hoSoChoAI(); return s.indexOf('THPT Thử Nghiệm') < s.indexOf('Hội trại Test'); })(),
    true);
// Hết hạn
const sau = new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate() + 5).getTime();
kho.moKho().prepare("UPDATE ho_so SET het_han = ? WHERE khoa = 'quiz:toi:lop'").run(now - 1000);
const kqDon = tn.donLoiNhacHetHan(sau);
const st = tn.layTrangThaiTracNghiem({ autoSeed: false });
const qLop = st.cauHoi.find(q => q.id === 'toi:lop');
test('Hết hạn: xoá lời nhắc; câu "lớp" hỏi lại (giữ câu trả lời cũ), câu sự kiện đã qua bị ẩn',
    [kqDon.xoa >= 2, qLop?.trangThai, qLop?.traLoi, qLop?.hoiLai, st.cauHoi.some(q => q.id === 'su_kien:hoi-trai-test'), hoso.listHoSo().some(x => x.cauHoi), tn.thongTinBanThan().lop],
    [true, 'cho', 'Lớp 12A2', true, false, false, '']);
test('Câu sự kiện đã ẩn không bị bộ quét tạo lại', kho.moKho().prepare("SELECT trang_thai FROM cau_hoi WHERE id = 'su_kien:hoi-trai-test'").get()?.trang_thai, 'het_han');
// Lời nhắc cũ chưa có hạn (tạo trước bản này) → lần dọn đầu tiên gán hạn mặc định
kho.moKho().prepare("DELETE FROM meta WHERE khoa = 'loi_nhac_han'").run();
dong('su_kien:le-cu', 'Bạn có tham gia "Lễ cũ" không?', ngaySau(-10));
kho.moKho().prepare(`INSERT INTO ho_so (loai, ten, khoa, bi_danh, vai_tro, noi_dung, nguon, tao_luc, cap_nhat_luc) VALUES
    ('toi', 'Sự kiện', 'quiz:su_kien:le-cu', '[]', '', 'Tham gia: Lễ cũ', 'trac_nghiem', ?, ?),
    ('toi', 'Tổ', 'quiz:toi:to', '[]', '', 'Tổ 3', 'trac_nghiem', ?, ?)`).run(now, now, now, now);
const kqCu = tn.donLoiNhacHetHan(now);
test('Lời nhắc cũ: gán hạn (sự kiện đã qua → xoá ngay, "Tổ" → hết năm học)',
    [kqCu.ganHan, hoso.listHoSo().some(x => x.cauHoi === 'su_kien:le-cu'), hoso.listHoSo().find(x => x.cauHoi === 'toi:to')?.hetHan],
    [2, false, tn.hetNamHoc(now)]);
test('Chỉ gán hạn một lần (mục để "không hết hạn" sau đó không bị gán lại)',
    (() => { const m = hoso.listHoSo().find(x => x.cauHoi === 'toi:to'); hoso.suaHoSo(m.ma, { hetHan: null }); tn.donLoiNhacHetHan(now); return hoso.layHoSo(m.ma).hetHan; })(),
    null);

// ═══════════════════════════════════════════════════
section('API giao diện (/api/on-thi, /api/ho-so có hạn dùng)');
const thiApi = createTask({ title: 'Thi học kỳ I môn Ngữ văn', due: ngaySau(6, '07:30') }, { type: 'lich', chat: 'Lớp 12A' });
const { server, port } = await startServer({ port: 0, getBotStatus: () => ({ state: 'ui-only' }), onTestMessage: () => ({}) });
function request({ method = 'GET', path: urlPath = '/', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
            let data = '';
            res.on('data', chunk => { data += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(data); } catch { return null; } })(), headers: res.headers }));
        });
        req.on('error', reject);
        if (body !== undefined) req.write(JSON.stringify(body));
        req.end();
    });
}
const home = await request();
const ck = { Cookie: String(home.headers['set-cookie']?.[0] || '').split(';')[0] };
const js = { ...ck, 'Content-Type': 'application/json' };
const rState = await request({ path: '/api/state', headers: ck });
test('/api/state kèm bài thi sắp tới', [rState.status, rState.json?.onThi?.baiThi?.some(x => x.viecId === thiApi.id)], [200, true]);
const rDs = await request({ path: '/api/on-thi', headers: ck });
const rCt = await request({ path: `/api/on-thi/${thiApi.id}`, headers: ck });
test('GET danh sách + chi tiết', [rDs.status, rCt.status, rCt.json?.baiThi?.mon, Array.isArray(rCt.json?.cauHoi)], [200, 200, 'Ngữ văn', true]);
const rSua = await request({ method: 'PUT', path: `/api/on-thi/${thiApi.id}`, headers: js, body: { phamVi: 'Văn bản nghị luận', gioOn: '21:00' } });
test('PUT sửa phạm vi / giờ ôn', [rSua.status, rSua.json?.baiThi?.phamVi, rSua.json?.baiThi?.gioOn], [200, 'Văn bản nghị luận', '21:00']);
const rThem = await request({ method: 'POST', path: `/api/on-thi/${thiApi.id}/cau-hoi`, headers: js, body: { cauHoi: 'Tác giả "Vợ chồng A Phủ"?', luaChon: ['Tô Hoài', 'Kim Lân'], dapAn: 0 } });
const rSuaCau = await request({ method: 'PUT', path: `/api/on-thi/cau-hoi/${rThem.json?.cauHoi?.id}`, headers: js, body: { giaiThich: 'Tô Hoài viết năm 1952.' } });
const rKq = await request({ method: 'POST', path: `/api/on-thi/${thiApi.id}/ket-qua`, headers: js, body: { ketQua: [{ id: rThem.json?.cauHoi?.id, dung: true }] } });
const rXoa = await request({ method: 'DELETE', path: `/api/on-thi/cau-hoi/${rThem.json?.cauHoi?.id}`, headers: js });
test('Câu hỏi qua API: thêm / sửa / ghi kết quả / xoá', [rThem.status, rSuaCau.json?.cauHoi?.giaiThich, rKq.json?.daGhi, rXoa.status], [201, 'Tô Hoài viết năm 1952.', 1, 200]);
const rSoan = await request({ method: 'POST', path: `/api/on-thi/${thiApi.id}/cau-hoi/soan`, headers: js, body: {} });
test('Soạn câu hỏi khi chưa có tài liệu → 400 kèm lời giải thích', [rSoan.status, /gắn đề cương/.test(rSoan.json?.error || '')], [400, true]);
const rLoi = await request({ method: 'GET', path: '/api/on-thi/00000000-0000-0000-0000-000000000000', headers: ck });
test('Bài thi không tồn tại → 404', rLoi.status, 404);
const mucApi = hoso.themHoSo({ loai: 'toi', ten: 'Ghi chú', noiDung: 'Tuần này nghỉ học thêm' }).muc;
const rHan = await request({ method: 'PUT', path: `/api/ho-so/${mucApi.ma}`, headers: js, body: { hetHan: ngaySau(7) } });
test('PUT /api/ho-so/:ma đổi hạn dùng', [rHan.status, new Date(rHan.json?.muc?.hetHan).getDate()], [200, new Date(homNay.getFullYear(), homNay.getMonth(), homNay.getDate() + 7).getDate()]);

section('Chống gắn nhầm đề cương Vật lý ("vận tốc") vào Ngữ văn & bỏ ảnh chụp cảnh');
const maLyChuan = taoFile(
    'De_Cuong_On_Tap_Giua_Ky_Vat_Ly_10.docx',
    'ĐỀ CƯƠNG VẬT LÝ 10: vận tốc trung bình, gia tốc rơi tự do, chuyển động thẳng biến đổi đều. '.repeat(10),
    'Lớp 10A1'
);
kho.moKho().prepare("UPDATE file SET loai = 'đề cương', chu_de = 'Đề cương Vật lý 10: vận tốc, gia tốc' WHERE id = ?").run(maLyChuan);
const maAnhTheThao = taoFile(
    'IMG_sport_scene.jpg',
    'Bức ảnh chụp cảnh hai vận động viên đang chạy bộ trong khu liên hợp thể thao ngoài trời. '.repeat(8),
    'Lớp 10A1'
);
kho.moKho().prepare("UPDATE file SET loai = 'ảnh chụp', chu_de = 'ảnh chụp cảnh vận động viên chạy bộ' WHERE id = ?").run(maAnhTheThao);
const thiVan10 = createTask({ title: 'Kiểm tra cuối kỳ môn Ngữ văn', due: ngaySau(6, '07:30') }, { type: 'lich', chat: 'Lớp 10A1' });
const thiTd10 = createTask({ title: 'Kiểm tra cuối kỳ môn Thể dục', due: ngaySau(7, '09:00') }, { type: 'lich', chat: 'Lớp 10A1' });
const goiYVan10 = ot.chiTietOnThi(thiVan10.id).baiThi.taiLieu;
const goiYTd10 = ot.chiTietOnThi(thiTd10.id).baiThi.taiLieu;
test('Không hiểu nhầm "vận tốc" (Vật lý) là "văn" và không tự gắn ảnh chụp cảnh cho Thể dục',
    [goiYVan10.length, goiYTd10.length],
    [0, 0]);

section('Tài liệu tự gắn được xét lại (sửa bản gắn nhầm cũ); tài liệu đã chọn tay / đã dùng thì giữ');
const ganNham = (viecId, tay) => kho.moKho().prepare(`INSERT INTO on_thi (viec_id, mon, pham_vi, tai_lieu_json, tai_lieu_tay, gio_on, het_han, tao_luc, cap_nhat_luc)
    VALUES (?, 'Ngữ văn', '', ?, ?, '20:00', ?, ?, ?)`).run(viecId, JSON.stringify([{ loai: 'F', ma: maLyChuan }]), tay, now + 30 * 86400000, now, now);
const thiVanCu = createTask({ title: 'Kiểm tra giữa kỳ môn Ngữ văn', due: ngaySau(8, '07:30') }, { type: 'lich', chat: 'Lớp 10A1' });
const thiVanTay = createTask({ title: 'Kiểm tra 15 phút Ngữ văn', due: ngaySau(9, '07:30') }, { type: 'lich', chat: 'Lớp 10A1' });
ganNham(thiVanCu.id, 0);     // bản gắn nhầm do luật dò cũ tự gắn
ganNham(thiVanTay.id, 1);    // Chủ nhân tự chọn (dù khác môn) → tôn trọng
test('Bản tự gắn nhầm bị gỡ theo luật mới; bản Chủ nhân tự chọn giữ nguyên',
    [ot.chiTietOnThi(thiVanCu.id).baiThi.taiLieu.length, ot.chiTietOnThi(thiVanTay.id).baiThi.taiLieu.map(x => x.ma)],
    [0, [maLyChuan]]);
const thiLy10 = createTask({ title: 'Kiểm tra 1 tiết Vật lý', due: ngaySau(5, '07:30') }, { type: 'lich', chat: 'Lớp 10A1' });
const tuGanLy = ot.chiTietOnThi(thiLy10.id).baiThi;
await ot.soanCauHoi(thiLy10.id, { soCau: 5 });
test('Tự gắn đúng đề cương Vật lý cùng nhóm; soạn câu hỏi xong thì tài liệu được giữ cố định',
    [tuGanLy.taiLieu.map(x => x.ma), tuGanLy.taiLieuTay, ot.chiTietOnThi(thiLy10.id).baiThi.taiLieuTay],
    [[maLyChuan], false, true]);
const maAnhNgan = taoFile('IMG_20261120_0715.jpg', 'Kiểm tra GDQP: tháo lắp súng, điều lệnh đội ngũ. Mang giày bata. '.repeat(4), 'Lớp 11B');
kho.moKho().prepare("UPDATE file SET loai = 'thông báo', chu_de = 'GDQP', nhan = ? WHERE id = ?").run(JSON.stringify(['gdqp']), maAnhNgan);
const thiQp = createTask({ title: 'Kiểm tra cuối kỳ môn GDQP', due: ngaySau(10, '07:00') }, { type: 'lich', chat: 'Lớp 11B' });
const ctQp = ot.chiTietOnThi(thiQp.id);
test('Ảnh ngắn cùng nhóm có tên môn nhưng không phải đề cương → không tự gắn, vẫn có trong gợi ý',
    [ctQp.baiThi.taiLieu.length, ctQp.goiY.some(g => g.ma === maAnhNgan)],
    [0, true]);

server.close();
mock.close();
ot.dungOnThi();
tn.dungDonLoiNhac();
flushPending();
kho.dongKho();
await sleep(100);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* Windows còn giữ file → bỏ qua */ }
ketThuc();
process.exit(0);
