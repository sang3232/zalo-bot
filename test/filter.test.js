import fs from 'fs';
import os from 'os';
import path from 'path';

// Cô lập cấu hình & thư mục tạm để không đọc config thật hay tạo file rác trong ZALOBOT_HOME
const _tmpFilter = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-filter-'));
process.env.ZALOBOT_DATA_DIR = path.join(_tmpFilter, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(_tmpFilter, 'logs');
process.env.ZALOBOT_CONFIG = path.join(_tmpFilter, 'config.json');
fs.copyFileSync(new URL('../config/config.example.json', import.meta.url), process.env.ZALOBOT_CONFIG);
process.on('exit', () => { try { fs.rmSync(_tmpFilter, { recursive: true, force: true }); } catch {} });

const { evaluateMessage, classifyMessage, laTinThuHoi } = await import('../src/filter.js');

console.log('🧪 Bắt đầu kiểm thử toàn diện bộ lọc tin nhắn...\n');

let passed = 0;
let failed = 0;

function test(name, result, expected) {
    const ok = result === expected;
    if (ok) {
        passed++;
        console.log(`  ✅ ${name}`);
    } else {
        failed++;
        console.log(`  ❌ ${name} — Mong đợi: ${expected}, Nhận được: ${result}`);
    }
}

// ═══════════════════════════════════════════════════
// NHÓM 1: Tin nhắn bình thường → KHÔNG gọi
// ═══════════════════════════════════════════════════
console.log('\n📋 NHÓM 1: Tin nhắn bình thường');

test('Tin bình thường', evaluateMessage({
    sender: 'Bạn A', content: 'Mai đi ăn trưa không mày?', isGroup: false
}).shouldCall, false);

test('Tin chào hỏi', evaluateMessage({
    sender: 'Bạn B', content: 'Hello, dạo này thế nào?', isGroup: false
}).shouldCall, false);

// ═══════════════════════════════════════════════════
// NHÓM 2: Từ khóa khẩn cấp → PHẢI gọi
// ═══════════════════════════════════════════════════
console.log('\n🚨 NHÓM 2: Từ khóa khẩn cấp');

test('Chứa "sập server"', evaluateMessage({
    sender: 'Bạn B', content: 'Alo gấp có sự cố sập server rồi ông ơi!', isGroup: false
}).shouldCall, true);

test('Chứa "lỗi"', evaluateMessage({
    sender: 'Dev Team', content: 'Hệ thống đang bị lỗi nghiêm trọng', isGroup: false
}).shouldCall, true);

// ═══════════════════════════════════════════════════
// NHÓM 3: Người gửi VIP → PHẢI gọi
// ═══════════════════════════════════════════════════
console.log('\n👑 NHÓM 3: Người gửi VIP');

test('VIP "Sếp" nhắn', evaluateMessage({
    sender: 'Sếp', content: 'Em gửi anh báo cáo nhé', isGroup: false
}).shouldCall, true);

// ═══════════════════════════════════════════════════
// NHÓM 4: Cooldown chống spam
// ═══════════════════════════════════════════════════
console.log('\n⏳ NHÓM 4: Cooldown chống spam');

const test4 = evaluateMessage({
    sender: 'Sếp', content: 'Báo cáo gấp!', isGroup: false
});
test('Cooldown hoạt động', test4.shouldCall === false && test4.isCoolingDown === true, true);

// ═══════════════════════════════════════════════════
// NHÓM 5: [FIX] Lọc nhãn ngày tháng Zalo — KHÔNG gọi
// ═══════════════════════════════════════════════════
console.log('\n📅 NHÓM 5: Nhãn ngày tháng Zalo (phải bỏ qua)');

test('"Hôm qua" (nhãn ngày)', evaluateMessage({
    sender: 'Zalo', content: 'Hôm qua', isGroup: false
}).shouldCall, false);

test('"15/07" (nhãn ngày)', evaluateMessage({
    sender: 'Zalo', content: '15/07', isGroup: false
}).shouldCall, false);

test('"15/07/2026" (nhãn ngày)', evaluateMessage({
    sender: 'Zalo', content: '15/07/2026', isGroup: false
}).shouldCall, false);

test('"2 ngày trước" (nhãn ngày)', evaluateMessage({
    sender: 'Zalo', content: '2 ngày trước', isGroup: false
}).shouldCall, false);

test('"Thứ Hai" (nhãn ngày)', evaluateMessage({
    sender: 'Zalo', content: 'Thứ Hai', isGroup: false
}).shouldCall, false);

// ═══════════════════════════════════════════════════
// NHÓM 6: [FIX] Tin nhắn chứa số có dạng dd/mm NHƯNG LÀ NỘI DUNG THỰC — PHẢI GỌI NẾU CÓ TỪ KHÓA
// ═══════════════════════════════════════════════════
console.log('\n🔧 NHÓM 6: [FIX] Tin nhắn chat chứa dd/mm → KHÔNG bị lọc nhầm');

test('"Lỗi từ 15/08 đến nay" phải được xử lý', evaluateMessage({
    sender: 'Dev', content: 'Lỗi từ 15/08 đến nay chưa fix', isGroup: false
}).shouldCall, true);  // Chứa "lỗi" → phải gọi, KHÔNG bị bỏ qua vì 15/08

test('"Bán 2/3 lô hàng" phải KHÔNG gọi (không có từ khóa)', evaluateMessage({
    sender: 'Bạn C', content: 'Bán 2/3 lô hàng cho khách nhé', isGroup: false
}).shouldCall, false);

test('"Server sập lúc 3/8" phải GỌI (có từ khóa "sập")', evaluateMessage({
    sender: 'Admin', content: 'Server sập lúc 3/8 cần fix gấp', isGroup: false
}).shouldCall, true);

// ═══════════════════════════════════════════════════
// NHÓM 7: Tin nhắn rỗng/đặc biệt → KHÔNG gọi
// ═══════════════════════════════════════════════════
console.log('\n🚫 NHÓM 7: Nội dung đặc biệt');

test('Nội dung rỗng', evaluateMessage({
    sender: 'Ai đó', content: '', isGroup: false
}).shouldCall, false);

test('Nội dung null', evaluateMessage({
    sender: 'Ai đó', content: null, isGroup: false
}).shouldCall, false);

// ═══════════════════════════════════════════════════
// NHÓM 8: [FIX] Từ thường gần giống từ khóa → KHÔNG gọi nhầm
// ═══════════════════════════════════════════════════
console.log('\n🎯 NHÓM 8: [FIX] Không báo động nhầm vì từ gần giống từ khóa');

[
    ['Tên "Khang" ≠ "khẩn"', 'Lý Văn Khang\nTui đki'],
    ['"gặp" ≠ "gấp"', 'Mai mình gặp nhau nhé'],
    ['"sắp" ≠ "sập"', 'Sắp đi học rồi'],
    ['"lời" ≠ "lỗi"', 'Nói lời cảm ơn đi'],
    ['"lợi" ≠ "lỗi"', 'Có lợi nhuận không'],
    ['"khăn" ≠ "khẩn"', 'Khăn giấy để đâu'],
    ['"cửu" ≠ "cứu"', 'Về miền Tây Cửu Long chơi'],
].forEach(([name, content], i) => {
    test(name, evaluateMessage({ sender: `Người thường ${i}`, content, isGroup: false }).shouldCall, false);
});

test('Gõ không dấu "server sap roi" vẫn GỌI', evaluateMessage({
    sender: 'Ops', content: 'server sap roi', isGroup: false
}).shouldCall, true);

test('Unicode tổ hợp (NFD) "sập" vẫn GỌI', evaluateMessage({
    sender: 'Ops NFD', content: 'Server sập rồi'.normalize('NFD'), isGroup: false
}).shouldCall, true);

// ═══════════════════════════════════════════════════
// NHÓM 9: Nhận diện tin thu hồi (đủ & bị Zalo cắt "…" ở thanh bên)
// ═══════════════════════════════════════════════════
console.log('\n♻️ NHÓM 9: Tin nhắn đã thu hồi (đủ & bị cắt "…")');

[
    'Tin nhắn đã được thu hồi',
    'Tin nhắn đã thu hồi',
    'Bạn đã thu hồi một tin nhắn',
    'Message has been recalled',
    'You unsent a message.',
    'Tin nhắn đã được…',
    'Tin nhắn đã được...',
    'Tin nhắn đã được thu…',
    'Tin nhắn đã thu…',
    'Đã thu hồi…',
    'Bạn đã thu hồi…',
    'Message has been…',
    'Message was unsent',
    'Tin\u00a0nhắn\u00a0đã\u00a0được…'.normalize('NFD'),
].forEach((s) => {
    test(`thu hồi: ${JSON.stringify(s.normalize('NFC'))}`, laTinThuHoi(s), true);
});

[
    'Tin nhắn đã…',                         // tiền tố quá ngắn (< 13 ký tự), chưa đủ kết luận thu hồi
    'Tin nhắn đã được gửi lúc 9h từ sếp',
    'Tin nhắn đã lưu trên máy',
    'Message…',
    'You…',
    'Thủ tục thu hồi đất hôm nay',
].forEach((s) => {
    test(`KHÔNG phải thu hồi: ${JSON.stringify(s)}`, laTinThuHoi(s), false);
});

test('evaluateMessage: tin chứa "sập" vẫn GỌI dù có chữ "tin nhắn đã gửi"', evaluateMessage({
    sender: 'Dev Ops', content: 'Tin nhắn đã được gửi báo server sập rồi', isGroup: false
}).shouldCall, true);

// ═══════════════════════════════════════════════════
// NHÓM 10: Lọc bối cảnh chơi game & y tế khẩn cấp không cần từ khóa
// ═══════════════════════════════════════════════════
console.log('\n🎮 NHÓM 10: Game / đùa cợt vs Khẩn thực tế / Y tế');
{
    const cfgC = { urgentKeywords: ['cứu', 'sập', 'lỗi', 'gấp'], vipSenders: ['Sếp'] };
    test('Bỏ qua tin chơi game ("gank mid sập trụ haha")',
        classifyMessage({ sender: 'Minh', content: 'Cứu t với nó gank mid sập trụ rồi haha', isGroup: true }, cfgC).isUrgent, false);
    test('Bỏ qua tin game lag ("lỗi game lag cười xỉu")',
        classifyMessage({ sender: 'Huy', content: 'Lên top lỗi game lag quá cười xỉu', isGroup: true }, cfgC).isUrgent, false);
    test('VIP vẫn báo động dù có từ game',
        classifyMessage({ sender: 'Sếp', content: 'gank mid gấp anh xem lại', isGroup: false }, cfgC).isUrgent, true);
    test('Khẩn thực tế ("sập production") vượt qua bộ lọc game',
        classifyMessage({ sender: 'Dev', content: 'Server gank không nổi sập production rồi cứu', isGroup: true }, cfgC).isUrgent, true);
    test('Y tế khẩn ("ngã bất tỉnh đi cấp cứu") luôn báo động',
        classifyMessage({ sender: 'Mẹ', content: 'Bố bị ngã bất tỉnh đang đưa đi cấp cứu rồi con ơi', isGroup: false }, cfgC).isUrgent, true);
    test('Y tế khẩn ("đột quỵ nhập viện") báo động ngay cả khi không cấu hình từ khóa',
        classifyMessage({ sender: 'Bạn D', content: 'Thằng A bị đột quỵ nhập viện ở viện 108', isGroup: false }, { urgentKeywords: [], vipSenders: [] }).isUrgent, true);
}

// ═══════════════════════════════════════════════════
// KẾT QUẢ
// ═══════════════════════════════════════════════════
console.log(`\n${'═'.repeat(50)}`);
console.log(`📊 KẾT QUẢ: ${passed} PASS / ${failed} FAIL / ${passed + failed} TOTAL`);
if (failed === 0) {
    console.log('🎉 TẤT CẢ CÁC TEST ĐỀU PASS!');
} else {
    console.log(`⚠️  CÓ ${failed} TEST THẤT BẠI!`);
    process.exit(1);
}
