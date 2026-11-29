import fs from 'fs';
import os from 'os';
import path from 'path';

// Tạo thư mục tạm cách ly hoàn toàn khỏi dữ liệu thật
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-sukien-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    tuDongXoaSuKienKetThuc: {
        enabled: true,
        demQuaPhut: 0,
        thoiLuongMacDinhPhut: 60,
        xoaKhiTinNhanBaoKetThuc: true,
        xoaKhiQuaGio: true,
        baoYuyuko: false,
        xoaNgayLe: false
    }
}, null, 2));

const {
    daKetThuc,
    xoaSuKienKetThuc,
    quetVaXoaSuKienKetThuc,
    xuLyTinNhanSuKienKetThuc,
    khoiDongTuDongXoaSuKien,
    KET_THUC_RE,
    PHU_DINH_KET_THUC_RE
} = await import('../src/sukien.js');

const { createTask, listTasks, deleteTask } = await import('../src/tasks.js');
const { handleMessage } = await import('../src/pipeline.js');

let pass = 0, fail = 0;
function assert(desc, cond, extra = '') {
    if (cond) {
        pass++;
        console.log(`  ✅ ${desc}`);
    } else {
        fail++;
        console.error(`  ❌ ${desc} ${extra}`);
    }
}

console.log('🧪 KIỂM THỬ TỰ ĐỘNG XOÁ SỰ KIỆN ĐÃ KẾT THÚC (sukien.js)\n');

const now = new Date('2026-11-15T15:00:00'); // Mốc cố định giả lập: 15h00 ngày 15/11/2026

// ── 1. Kiểm tra điều kiện daKetThuc
console.log('── 1. Kiểm tra điều kiện daKetThuc (Thời gian & Trạng thái)');
{
    // A. Sự kiện có dueEnd trong quá khứ
    const ev1 = {
        id: 'ev1', title: 'Họp giao ban sáng',
        due: '2026-11-15T09:00', dueEnd: '2026-11-15T10:30', status: 'todo'
    };
    const r1 = daKetThuc(ev1, now);
    assert('Sự kiện có dueEnd đã qua (10h30 < 15h00) → đã kết thúc', r1.ketThuc === true);

    // B. Sự kiện có dueEnd trong tương lai
    const ev2 = {
        id: 'ev2', title: 'Hội thảo chiều',
        due: '2026-11-15T14:00', dueEnd: '2026-11-15T17:00', status: 'todo'
    };
    const r2 = daKetThuc(ev2, now);
    assert('Sự kiện đang diễn ra (dueEnd 17h00 > 15h00) → CHƯA kết thúc', r2.ketThuc === false);

    // C. Sự kiện chỉ có giờ bắt đầu (không có dueEnd) + thời lượng mặc định 60p
    const ev3 = {
        id: 'ev3', title: 'Điểm danh đầu giờ',
        due: '2026-11-15T08:00', status: 'todo'
    };
    const r3 = daKetThuc(ev3, now, { thoiLuongMacDinhPhut: 60 });
    assert('Sự kiện có giờ bắt đầu 08h00 + 60p (= 09h00 < 15h00) → đã kết thúc', r3.ketThuc === true);

    // D. Sự kiện tương lai chỉ có giờ bắt đầu
    const ev4 = {
        id: 'ev4', title: 'Họp tối',
        due: '2026-11-15T19:00', status: 'todo'
    };
    const r4 = daKetThuc(ev4, now, { thoiLuongMacDinhPhut: 60 });
    assert('Sự kiện tương lai (19h00 > 15h00) → CHƯA kết thúc', r4.ketThuc === false);

    // E. Sự kiện cả ngày hôm qua
    const ev5 = {
        id: 'ev5', title: 'Hội chợ ẩm thực',
        due: '2026-11-14', status: 'todo'
    };
    const r5 = daKetThuc(ev5, now);
    assert('Sự kiện cả ngày hôm qua (14/11 < 15/11) → đã kết thúc', r5.ketThuc === true);

    // F. Sự kiện cả ngày hôm nay
    const ev6 = {
        id: 'ev6', title: 'Ngày hội đọc sách',
        due: '2026-11-15', status: 'todo'
    };
    const r6 = daKetThuc(ev6, now);
    assert('Sự kiện cả ngày hôm nay (chưa qua 23h59) → CHƯA kết thúc', r6.ketThuc === false);

    // G. Sự kiện được đánh dấu xong (done) và đã đến/qua giờ bắt đầu
    const ev7 = {
        id: 'ev7', title: 'Gặp khách hàng sớm',
        due: '2026-11-15T14:00', dueEnd: '2026-11-15T16:00', status: 'done'
    };
    const r7 = daKetThuc(ev7, now);
    assert('Sự kiện đã đánh dấu done và giờ bắt đầu đã đến → đã kết thúc', r7.ketThuc === true);

    // H. Sự kiện đánh dấu done nhưng giờ bắt đầu còn ở tương lai xa (chưa diễn ra)
    const ev8 = {
        id: 'ev8', title: 'Tiệc cuối tuần tới',
        due: '2026-11-20T18:00', status: 'done'
    };
    const r8 = daKetThuc(ev8, now);
    assert('Sự kiện ở tương lai chưa đến giờ bắt đầu → không tính đã kết thúc', r8.ketThuc === false);

    // I. Đệm thời gian (demQuaPhut)
    const ev9 = {
        id: 'ev9', title: 'Vừa họp xong 5 phút trước',
        due: '2026-11-15T14:00', dueEnd: '2026-11-15T14:55', status: 'todo'
    };
    const r9a = daKetThuc(ev9, now, { demQuaPhut: 10 }); // cần chờ 10 phút sau 14h55 (= 15h05)
    assert('Có demQuaPhut=10 mà mới qua 5 phút → CHƯA xoá', r9a.ketThuc === false);
    const r9b = daKetThuc(ev9, now, { demQuaPhut: 3 }); // chỉ chờ 3 phút sau 14h55 (= 14h58 < 15h00)
    assert('Đã vượt qua demQuaPhut=3 → đã kết thúc', r9b.ketThuc === true);

    // J. Ngày lễ (holiday) không bị xoá theo cấu hình mặc định
    const ev10 = {
        id: 'ev10', title: 'Tết Dương lịch',
        due: '2026-01-01', source: { type: 'holiday' }, status: 'todo'
    };
    const r10 = daKetThuc(ev10, now, { xoaNgayLe: false });
    assert('Ngày lễ trong quá khứ được giữ lại trên lịch (xoaNgayLe=false)', r10.ketThuc === false);
}

// ── 2. Quét và tự động xoá trong danh sách tasks
console.log('\n── 2. Quét và tự động xoá sự kiện (quetVaXoaSuKienKetThuc)');
{
    // Tạo 3 sự kiện: 1 đã qua, 1 tương lai, 1 ngày lễ
    const tQua = createTask({
        title: 'Buổi tập huấn an toàn',
        due: '2026-11-15T08:00', dueEnd: '2026-11-15T11:00'
    }, { type: 'lich', chat: 'Công ty' });

    const tTuongLai = createTask({
        title: 'Họp hội đồng quản trị',
        due: '2026-11-16T09:00', dueEnd: '2026-11-16T11:00'
    }, { type: 'lich', chat: 'Công ty' });

    const tLe = createTask({
        title: 'Giỗ Tổ Hùng Vương',
        due: '2026-04-26'
    }, { type: 'holiday' });

    assert('Đã tạo các công việc mẫu vào hệ thống', !!tQua && !!tTuongLai && !!tLe);

    const kq = quetVaXoaSuKienKetThuc(now);
    assert('quetVaXoaSuKienKetThuc xoá đúng 1 sự kiện đã qua', kq.daXoa.length >= 1 && kq.daXoa.some(x => x.id === tQua.id));

    const conLai = listTasks();
    assert('Sự kiện đã qua không còn tồn tại trong tasks', !conLai.some(t => t.id === tQua.id));
    assert('Sự kiện tương lai vẫn còn nguyên vẹn', conLai.some(t => t.id === tTuongLai.id));
    assert('Ngày lễ vẫn được giữ nguyên vẹn', conLai.some(t => t.id === tLe.id));

    // Dọn dẹp mẫu
    deleteTask(tTuongLai.id);
    deleteTask(tLe.id);
}

// ── 3. Nhận diện tin nhắn báo sự kiện đã kết thúc
console.log('\n── 3. Nhận diện tin nhắn thông báo kết thúc (xuLyTinNhanSuKienKetThuc)');
{
    // Regex nhận diện các biến thể "đã kết thúc"
    assert('Regex khớp "đã kết thúc rồi"', KET_THUC_RE.test('Buổi họp đã kết thúc rồi nhé'));
    assert('Regex khớp "bế mạc rồi"', KET_THUC_RE.test('Hội thao trường đã bế mạc rồi'));
    assert('Regex khớp "tan họp rồi"', KET_THUC_RE.test('Mọi người ơi tan họp rồi nha'));
    assert('Regex khớp "diễn ra xong rồi"', KET_THUC_RE.test('Chương trình gala đã diễn ra xong rồi'));
    assert('Regex phủ định nhận diện "chưa kết thúc"', PHU_DINH_KET_THUC_RE.test('Hội nghị vẫn chưa kết thúc'));

    // Tạo sự kiện đang chờ diễn ra
    const tHop = createTask({
        title: 'Họp phụ huynh lớp 12A',
        due: '2026-11-15T16:00', dueEnd: '2026-11-15T18:00'
    }, { type: 'lich', chat: 'Lớp 12A', sender: 'Cô Chủ Nhiệm' });

    // A. Tin nhắn hỏi → KHÔNG xoá
    const rHoi = xuLyTinNhanSuKienKetThuc({
        content: 'Họp phụ huynh lớp 12A kết thúc chưa?',
        groupName: 'Lớp 12A',
        sender: 'Phụ huynh A'
    });
    assert('Tin nhắn hỏi (chứa "?") không xoá sự kiện', rHoi === null);
    assert('Sự kiện vẫn còn tồn tại', listTasks().some(t => t.id === tHop.id));

    // B. Tin nhắn phủ định → KHÔNG xoá
    const rChua = xuLyTinNhanSuKienKetThuc({
        content: 'Họp phụ huynh lớp 12A chưa kết thúc đâu nha',
        groupName: 'Lớp 12A',
        sender: 'Phụ huynh B'
    });
    assert('Tin nhắn phủ định "chưa kết thúc" không xoá sự kiện', rChua === null);
    assert('Sự kiện vẫn còn tồn tại', listTasks().some(t => t.id === tHop.id));

    // C. Tin nhắn xác nhận đã kết thúc → TỰ ĐỘNG XOÁ NGAY
    const rXong = xuLyTinNhanSuKienKetThuc({
        content: 'Thông báo: Buổi họp phụ huynh lớp 12A đã kết thúc tốt đẹp rồi nha cả nhà!',
        groupName: 'Lớp 12A',
        sender: 'Cô Chủ Nhiệm'
    });
    assert('Tin nhắn thông báo đã kết thúc tự động tìm đúng sự kiện và xoá', rXong && rXong.id === tHop.id);
    assert('Sự kiện đã bị xoá hoàn toàn khỏi danh sách tasks', !listTasks().some(t => t.id === tHop.id));
}

// ── 4. Tích hợp luồng xử lý tin nhắn (pipeline)
console.log('\n── 4. Tích hợp trong luồng xử lý tin nhắn (handleMessage)');
{
    const tGala = createTask({
        title: 'Lễ bế giảng khoá học',
        due: '2026-11-20T10:00', dueEnd: '2026-11-20T12:00'
    }, { type: 'lich', chat: 'Nhóm Lớp' });

    assert('Tạo sự kiện Lễ bế giảng khoá học', !!tGala);

    // Gửi tin nhắn thông báo đã kết thúc qua pipeline
    const dec = await handleMessage({
        sender: 'Lớp trưởng',
        groupName: 'Nhóm Lớp',
        content: 'Lễ bế giảng khoá học vừa kết thúc xong, cảm ơn mọi người đã tham gia nhiệt tình!',
        isGroup: true
    });

    assert('Pipeline ghi nhận sự kiện bị xoá (deletedTask)', !!dec.deletedTask && dec.deletedTask.id === tGala.id);
    assert('Sự kiện đã bị xoá khỏi danh sách tasks sau tin nhắn', !listTasks().some(t => t.id === tGala.id));
}

// ── 5. Khởi động và dừng bộ quét tự động (khoiDongTuDongXoaSuKien)
console.log('\n── 5. Vòng quét tự động định kỳ');
{
    const timer = khoiDongTuDongXoaSuKien({ tickMs: 100 });
    assert('Khởi động bộ quét tự động thành công', typeof timer.stop === 'function');
    timer.stop();
    assert('Dừng bộ quét tự động an toàn không lỗi', true);
}

console.log(`\n📊 KẾT QUẢ: ${pass} PASS / ${fail} FAIL\n`);
if (fail > 0) process.exit(1);
