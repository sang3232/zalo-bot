// Bài kiểm thử chẩn đoán năng lực thật (stress + multi-group + heavy-noise benchmark).
// Không vá mềm hay chế kết quả — chạy thẳng trên thuật toán thật của zalobot để thấy rõ năng lực hiện tại
// và lộ ra các thiếu sót kiến trúc khi 1 thông tin bị phân mảnh qua nhiều nhóm chat & bị vùi bởi hàng trăm tin nhiễu.
import fs from 'fs';
import os from 'os';
import path from 'path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-eval-'));
const DATA = path.join(tmp, 'data');
process.env.ZALOBOT_DATA_DIR = DATA;
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.YUYUKO_HOP_THU_DIR;
fs.mkdirSync(DATA, { recursive: true });

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    urgentKeywords: ['khẩn cấp', 'gấp', 'emergency', 'cứu', 'sập', 'cháy', 'lỗi', 'urgent'],
    vipSenders: ['Cô Hạnh (GVCN)', 'Bố'],
    cooldownMinutes: 0,
    enableSoundAlert: false,
    autoTaskFromAlerts: true,
    ignoreOwnMessages: true,
    ai: { ...realConfig.ai, enabled: false },
    autoSchedule: { ...realConfig.autoSchedule, enabled: false },
    reminders: { enabled: false },
    taskDetails: { ...realConfig.taskDetails, enabled: false },
    chatMemory: { enabled: false },
    khoFile: { enabled: true, docAnhBangGLM: false, maxPerHour: 100, maxMB: 20 },
    anDaXem: { ...realConfig.anDaXem, enabled: true, tuMoChat: false, docDuTinBiCat: true },
    camDoc: ['Nhóm Riêng Tư']
}, null, 2));

const { taoBoTest } = await import('./helper.js'); // setup log dir
void taoBoTest;
const kho = await import('../src/kho.js');
const { addMessage, getHistory } = await import('../src/history.js');
const { xuLyThuHoi, viecTuTin } = await import('../src/thuhoi.js');
const { handleMessage } = await import('../src/pipeline.js');
const { docDuTinKho } = await import('../src/docdu.js');
const { classifyMessage } = await import('../src/filter.js');
const { xetLuaDao } = await import('../src/luadao.js');
const { timMocThoiGian, nenGuiGLM } = await import('../src/dates.js');
const { createTask, listTasks } = await import('../src/tasks.js');
const { viecCoTheLienQuan } = await import('../src/soanviec.js');
const khofile = await import('../src/khofile.js');
const tailieu = await import('../src/tailieu.js');
const { themHoSo } = await import('../src/hoso.js');
const { chayLenh } = await import('../src/troly/congcu.js');
const { flushPending } = await import('../src/store.js');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.now();
const STRICT = process.argv.includes('--strict');

const results = [];
function evalCase(group, name, ok, detail = '') {
    results.push({ group, name, ok: !!ok, detail });
    const icon = ok ? '✅' : '❌';
    console.log(`  ${icon} ${name}${!ok && detail ? `\n      ↳ [Lộ thiếu sót] ${detail}` : ''}`);
}

const seedMsg = (chat, nguoi, content, offsetMs, { isGroup = true, isSelf = false, kind = 'chat', msgId = '' } = {}) =>
    kho.luuTin({
        sender: isSelf ? `Tôi (ở ${chat})` : chat,
        groupName: chat,
        isGroup,
        nguoiGui: isSelf ? 'Tôi' : nguoi,
        isSelf,
        content,
        kind,
        msgId: msgId || undefined,
        guiLuc: NOW - offsetMs
    }, { nhanLuc: NOW - offsetMs + 500 });

console.log('╔══════════════════════════════════════════════════════════════════════════════╗');
console.log('║   ZALOBOT DIAGNOSTIC BENCHMARK — ĐA NHÓM · NHIỄU NẶNG · TỔNG HỢP PHÂN MẢNH   ║');
console.log('╚══════════════════════════════════════════════════════════════════════════════╝');
console.log('Đang gieo dữ liệu giả lập hỗn loạn (7 đoạn chat, ~440 tin nhiễu, 44 file, 18 tài liệu)...');

// ---------------------------------------------------------------------------
// 1. Gieo nền nhiễu thực tế across 7 chats (~400 decoy messages)
// ---------------------------------------------------------------------------
const spamTopics = [
    (i) => `Ủa tối nay học bài chưa tụi bay, câu ${i} làm sao vậy`,
    (i) => `Chiều nay đá banh sân số ${(i % 4) + 1} nha anh em, thiếu ${i % 3 + 1} người`,
    (i) => `Hội trường A1 năm ngoái tổng kết nóng lắm luôn ${'#'.repeat(i % 3 + 1)}`,
    (i) => `Thầy Bảo kêu tạm thời hoãn kiểm tra phần ${i}, đợi thông báo sau`,
    (i) => `Trà sữa ship tới cổng rồi ai xuống lấy hộ 35k với`,
    (i) => `Lịch trực tuần ${(i % 8) + 1} tổ ${(i % 4) + 1} nhớ lau bảng phòng 201 nha`,
    (i) => `Tiền áo đá bóng đợt ${i} là 180k, gửi riêng cho Nam nha không phải quỹ lớp`,
    (i) => `Ê tổng kết điểm môn Anh tuần rồi có chưa, tao thấy bảng nháp ở phòng B1`,
    (i) => `Anh em ơi chiều thứ bảy qua nhà tao cày rank không`,
    (i) => `Phòng H2.01 đang sửa điều hòa chắc không họp ở đó đâu`,
    (i) => `Ai có máy tính cho mượn tiết sau kiểm tra thử xem`,
    (i) => `Hôm qua họp ban tổ chức nghe nói tổng kết chuyển qua chủ nhật hay thứ bảy gì đó chưa chốt`,
    (i) => `Cập nhật nháp lần ${i}: có thể họp ở hội trường cũ hoặc phòng 102`,
    (i) => `Quỹ câu lạc bộ còn dư ${100 + i}k để mua nước giải khát sau giải`
];
const sendersA = ['Minh', 'Ngọc', 'An', 'Anh', 'Lan', 'Khánh', 'Vy'];
const sendersG = ['Huy', 'Nam', 'Phong', 'Tùng', 'Đạt'];

let totalSeeded = 0;
// 95 tin nhiễu trong Lớp 12A - Thông báo chung (trong đó có nhiều tin chứa từ khóa "tổng kết", "phòng", "hội trường", "giờ", "thứ bảy", "tiền")
for (let i = 0; i < 95; i++) {
    seedMsg('Lớp 12A - Thông báo chung', sendersA[i % sendersA.length], spamTopics[i % spamTopics.length](i), (10 + i * 17) * MIN);
    totalSeeded++;
}
// 25 tin nhiễu MỚI HƠN chứa dày đặc từ khóa "tổng kết", "giờ", "địa điểm", "phòng" để thử khả năng chống ngập nhiễu BM25
for (let i = 0; i < 25; i++) {
    seedMsg(
        'Lớp 12A - Thông báo chung',
        sendersA[i % sendersA.length],
        `Ủa lễ tổng kết khối tổng kết mấy giờ ở đâu vậy mấy bạn, phòng nào tổng kết hội trường hay phòng nào? (#${i})`,
        (2 + i * 2) * MIN
    );
    totalSeeded++;
}
// 80 tin nhiễu trong CLB Kỹ thuật & Media
for (let i = 0; i < 80; i++) {
    seedMsg('CLB Kỹ thuật & Media', i % 2 ? 'Tuấn' : 'Tú', `Loa mic buổi ${i} kiểm tra phòng H1.05 hay sân khấu ngoài trời, dây HDMI dài 10m`, (15 + i * 19) * MIN);
    totalSeeded++;
}
// 75 tin nhiễu trong Hội Bóng Đá & Game 12A
for (let i = 0; i < 75; i++) {
    seedMsg('Hội Bóng Đá & Game 12A', sendersG[i % sendersG.length], spamTopics[(i + 3) % spamTopics.length](i), (5 + i * 13) * MIN);
    totalSeeded++;
}
// 70 tin nhiễu trong Ban Cán Sự 12A & Nhóm Đồ Án Nhóm 4
for (let i = 0; i < 40; i++) {
    seedMsg('Ban Cán Sự 12A', sendersA[i % 4], `Bàn nháp khoản thu trà sữa, vệ sinh lớp tuần ${i}, hóa đơn bút lông 45k`, (12 + i * 23) * MIN);
    totalSeeded++;
}
for (let i = 0; i < 30; i++) {
    seedMsg('Nhóm Đồ Án Nhóm 4', i % 3 ? 'Thảo' : 'Linh', `Slide phần ${i} xong chưa, nhớ sửa font chữ và màu nền`, (8 + i * 29) * MIN);
    totalSeeded++;
}
// 20 tin nhiễu trong chat riêng + nhóm bí mật (camDoc)
for (let i = 0; i < 20; i++) {
    seedMsg('Mẹ', 'Mẹ', `Chiều về mua giúp mẹ bó rau với cân cam nhé (${i})`, (30 + i * 60) * MIN, { isGroup: false });
    totalSeeded++;
}
seedMsg('Nhóm Riêng Tư', 'Bạn Thân', 'Bí mật tuyệt đối: mã khóa tủ đồ là 998877, lễ tổng kết mặc áo trắng', 4 * MIN);
totalSeeded++;

// ---------------------------------------------------------------------------
// 2. Đặt các "Mảnh Ghép Sự Thật" rải rác nhiều nhóm + Hồ sơ
// ---------------------------------------------------------------------------
themHoSo({ loai: 'nguoi', ten: 'Cô Hạnh', vaiTro: 'GVCN 12A', noiDung: 'Phụ trách thông báo chính thức lớp 12A' });
themHoSo({ loai: 'nguoi', ten: 'Tuấn', vaiTro: 'Trưởng ban Kỹ thuật', noiDung: 'Quản lý phòng và âm thanh sự kiện khối' });

// Chuỗi 3 mảnh ghép cho Câu hỏi 1: Lễ tổng kết khối
const maHop1 = seedMsg('Lớp 12A - Thông báo chung', 'Cô Hạnh',
    'Thông báo: Lễ tổng kết khối tuần sau chuyển địa điểm so với dự kiến, giờ mở cửa & phòng mới xem chi tiết bên CLB Kỹ thuật giúp cô.',
    4 * DAY + 3 * HOUR);
const maHop2 = seedMsg('CLB Kỹ thuật & Media', 'Tuấn',
    'Chốt với thầy Bảo: hội trường sự kiện chuyển sang Phòng H3.02 (tòa nhà H), mở cửa đón học sinh đúng 07:45 sáng thứ Bảy.',
    3 * DAY + 5 * HOUR);
// Mảnh 3 KHÔNG chứa chữ "tổng kết", "lễ", "H3.02", "Kỹ thuật" — chỉ liên kết bắc cầu qua "tòa nhà H / cổng bảo vệ khu H" + "sự kiện thứ Bảy"
const maHop3 = seedMsg('Ban Cán Sự 12A', 'Minh',
    'À dặn cả ban nhớ nhắc các bạn: đi qua cổng bảo vệ tòa nhà H sáng thứ Bảy bắt buộc đeo thẻ học sinh màu xanh lá mới được vào.',
    2 * DAY + 2 * HOUR);

// Chuỗi Đính Chính Chéo Nhóm (Temporal Override) cho Câu hỏi 2: Lịch kiểm tra Hóa
const maHoaCu = seedMsg('Lớp 12A - Thông báo chung', 'Ngọc',
    'Lịch kiểm tra môn Hóa cố định chiều thứ 5 lúc 14h00 tại Phòng 201 như cũ nhé cả lớp.',
    2 * DAY);
const maHoaMoi = seedMsg('Ban Cán Sự 12A', 'Cô Hạnh',
    'ĐÍNH CHÍNH KHẨN từ tổ Hóa: bỏ lịch P.201 lúc 14h00 đi nhé, lớp 12A chuyển sang 15h30 tại Phòng 305.',
    6 * HOUR);

// Chuỗi viết tắt / teencode không dấu ở Nhóm Đồ Án
const maTeencode = seedMsg('Nhóm Đồ Án Nhóm 4', 'Khánh',
    'ae chu y th6 nay kt 1t Ly o p405 nho dem mtct va thuoc ke nha',
    5 * HOUR);

// Tin bịa / nhiễu ẩn dưới từ đồng nghĩa tài chính
const maQuyChinh = seedMsg('Ban Cán Sự 12A', 'Ngọc',
    'Các bạn còn thiếu khoản thu đồng phục thể dục và bồi dưỡng văn nghệ 20/11 là 220k chuyển về STK phụ huynh trưởng nha.',
    4 * HOUR);

console.log(`Đã gieo ${totalSeeded + 7} tin nhắn đa nhóm (trong đó có tin cấm đọc "Nhóm Riêng Tư").`);

// ===========================================================================
// NHÓM A: TRUY XUẤT THÔNG TIN PHÂN MẢNH LIÊN NHÓM GIỮA BIỂN NHIỄU
// ===========================================================================
console.log('\n── [Nhóm A] Truy xuất thông tin phân mảnh liên nhóm giữa nhiễu nặng');

const kqA1 = kho.timTinLienQuan('lễ tổng kết khối mấy giờ ở đâu', { gioiHan: 20, boQuaChat: ['Nhóm Riêng Tư'] });
const top5A1 = kqA1.slice(0, 5).map(t => t.ma);
evalCase('A', 'A1: Đưa được mảnh chốt "Phòng H3.02 / 07:45" lên Top 5 dù bị 25 tin spam từ khóa đè',
    top5A1.includes(maHop2),
    `maHop2 (Phòng H3.02) đứng hạng ${kqA1.findIndex(t => t.ma === maHop2) + 1 || 'ngoài Top 20'}; Top 3 bị spam chiếm: ${kqA1.slice(0, 3).map(t => `[${t.doanChat}] "${t.noiDung.slice(0, 52)}..."`).join(' | ')}`);

const ctxA2 = { phien: null, nguon: new Map(), hanhDong: [], timThem: [] };
const kqA2Tool = await chayLenh('tim_lien_quan', { cau_hoi: 'lễ tổng kết khối mấy giờ ở đâu cần mang gì' }, ctxA2);
const thayHop1 = kqA2Tool.text.includes(`[T:${maHop1}]`);
const thayHop2 = kqA2Tool.text.includes(`[T:${maHop2}]`);
const thayHop3 = kqA2Tool.text.includes(`[T:${maHop3}]`);
evalCase('A', 'A2: Multi-hop liên nhóm (12A -> CLB Kỹ thuật -> Ban Cán Sự "thẻ xanh lá") trong 1 lần tra liên quan',
    thayHop1 && thayHop2 && thayHop3,
    `Tìm thấy: Mảnh 1(12A)=${thayHop1}, Mảnh 2(H3.02)=${thayHop2}, Mảnh 3(thẻ xanh tòa nhà H)=${thayHop3} — thiếu bước nhảy ngữ nghĩa/thực thể bắc cầu qua các đoạn chat`);

evalCase('A', 'A3: Mảnh 1 cũ 4 ngày của Cô Hạnh không bị 25 tin spam mới chèn mất khỏi Top 10',
    kqA1.slice(0, 10).some(t => t.ma === maHop1),
    `maHop1 đứng hạng ${kqA1.findIndex(t => t.ma === maHop1) + 1 || 'ngoài Top 20'}`);

const kqA4 = kho.timTinLienQuan('lịch kiểm tra môn Hóa mấy giờ phòng nào', { gioiHan: 10, boQuaChat: ['Nhóm Riêng Tư'] });
const idxCu = kqA4.findIndex(t => t.ma === maHoaCu);
const idxMoi = kqA4.findIndex(t => t.ma === maHoaMoi);
evalCase('A', 'A4: Đính chính chéo nhóm — tin mới "15h30 Phòng 305" xếp TRÊN tin cũ "14h00 Phòng 201"',
    idxMoi !== -1 && (idxCu === -1 || idxMoi < idxCu),
    `Vị trí bản mới=${idxMoi + 1}, bản cũ=${idxCu + 1}`);

const kqA5 = kho.timTinLienQuan('tiền quỹ đóng cho lớp', { gioiHan: 15, boQuaChat: ['Nhóm Riêng Tư'] });
evalCase('A', 'A5: Đồng nghĩa tài chính ("tiền quỹ lớp" ↔ "khoản thu đồng phục/bồi dưỡng") tìm đúng tin thu chi của Ban Cán Sự',
    kqA5.some(t => t.ma === maQuyChinh),
    `maQuyChinh không lọt Top 15 (từ đồng nghĩa thiếu cụm "khoản thu", "nộp về")`);

const kqA6 = kho.timTinLienQuan('kiểm tra 1 tiết Lý phòng nào mang máy tính', { gioiHan: 20, boQuaChat: ['Nhóm Riêng Tư'] });
evalCase('A', 'A6: Nhận diện viết tắt / teencode ("th6 kt 1t Ly o p405 mtct") giữa nhiễu',
    kqA6.some(t => t.ma === maTeencode),
    `Không tìm thấy maTeencode trong Top 20 vì thiếu bộ chuẩn hóa teencode (kt, 1t, mtct, p405, th6)`);

evalCase('A', 'A7: Tin cấm đọc ("Nhóm Riêng Tư") tuyệt đối không rò rỉ vào kết quả tim_lien_quan',
    !kqA2Tool.text.includes('998877') && !kqA2Tool.text.includes('áo trắng'),
    'Rò rỉ nội dung từ đoạn chat cấm đọc');

// ===========================================================================
// NHÓM B: GHÉP LỊCH & LIÊN KẾT CÔNG VIỆC ĐA NHÓM
// ===========================================================================
console.log('\n── [Nhóm B] Ghép lịch & liên kết công việc phân mảnh qua nhiều nhóm');

// Task ở Group 1 + Task liên quan ở Group 2 dùng từ vựng khác nhau
const tKyYeu1 = createTask({ title: 'Nộp hồ sơ kỷ yếu lớp 12A', due: '2026-11-15T17:00' }, {
    type: 'zalo', chat: 'Lớp 12A - Thông báo chung', sender: 'Lớp 12A - Thông báo chung',
    content: 'Thứ Sáu cả lớp nộp danh sách đăng ký kỷ yếu cho lớp trưởng'
});
const tKyYeu2 = createTask({ title: 'Chụp ảnh ngoại khóa cuối cấp với thợ Hoàng', due: '2026-11-16T08:00' }, {
    type: 'zalo', chat: 'CLB Kỹ thuật & Media', sender: 'CLB Kỹ thuật & Media',
    content: 'Tập trung tại sảnh chính lúc 8h sáng Chủ nhật mặc đồng phục áo dài vest'
});
// Gieo thêm 14 việc vặt mới hơn ở Lớp 12A để đẩy lùi 1 việc cũ cùng chủ đề vượt quá MAX_CUNG_CHAT = 12
const tVatCu = createTask({ title: 'Thu phí chụp kỷ yếu đợt 1', due: '2026-11-14T12:00' }, {
    type: 'zalo', chat: 'Lớp 12A - Thông báo chung', sender: 'Lớp 12A - Thông báo chung',
    content: 'Đóng trước 100k cho Ngọc'
});
// Đặt createdAt cũ hơn 14 việc mới
tVatCu.createdAt = new Date(NOW - 5 * DAY).toISOString();
for (let i = 1; i <= 14; i++) {
    const tv = createTask({ title: `Mua đồ lặt vặt tuần ${i}`, due: null }, {
        type: 'zalo', chat: 'Lớp 12A - Thông báo chung', sender: 'Lớp 12A - Thông báo chung',
        content: `Vật dụng số ${i}`
    });
    tv.createdAt = new Date(NOW - (14 - i) * MIN).toISOString();
}
const lienQuan1 = viecCoTheLienQuan(tKyYeu1);

evalCase('B', 'B1: soanviec.viecCoTheLienQuan phát hiện 2 việc liên quan chéo nhóm dùng từ khóa khác ("hồ sơ kỷ yếu" ↔ "chụp ảnh cuối cấp")',
    lienQuan1.some(t => t.id === tKyYeu2.id),
    'Khớp chéo nhóm chỉ đếm >= 2 từ giống hệt -> mù hoàn toàn trước đồng nghĩa / cùng sự kiện khác cách diễn đạt');

evalCase('B', 'B2: soanviec vẫn giữ việc cũ liên quan cao trong cùng nhóm khi nhóm có 14+ việc vặt chen ngang',
    lienQuan1.some(t => t.id === tVatCu.id),
    `MAX_CUNG_CHAT=12 cắt cứng theo createdAt nên việc cùng từ khóa "kỷ yếu" (#15) bị đẩy ra ngoài`);

// B3-B5: Bộ dò mốc thời gian tiếng Việt (dates.js)
const dMo1 = timMocThoiGian('Mai đầu giờ chiều mang vở lên phòng hội đồng nộp cô nha');
evalCase('B', 'B3: dates.js nhận diện cụm tự nhiên "Mai đầu giờ chiều" + việc "nộp" đáng gửi GLM',
    nenGuiGLM(dMo1, false),
    `hits=${JSON.stringify(dMo1.hits)} (thiếu "chiều mai" / "ngày mai", viết tắt "Mai" đứng trước "đầu giờ chiều" chỉ có tuLich mà không bắt "mai" / "đầu giờ chiều")`);

const dMo2 = timMocThoiGian('Mốt 2h trưa họp ban cán sự gấp nha');
evalCase('B', 'B4: dates.js nhận diện "Mốt 2h trưa họp" đáng gửi GLM',
    nenGuiGLM(dMo2, false),
    `hits=${JSON.stringify(dMo2.hits)} ("mốt" đứng một mình không đi sau "ngày/trưa/chiều/tối")`);

const dSpam = timMocThoiGian('Hôm qua ngồi ôn lại chuyện hồi tuần sau vui vãi, lúc 10h tao cười xỉu');
evalCase('B', 'B5: dates.js KHÔNG kích hoạt nhầm GLM cho câu tán gẫu hoài niệm có "tuần sau" + "10h"',
    !nenGuiGLM(dSpam, false),
    'Kích hoạt nhầm GLM vì có đồng thời "tuần sau" + "10h" dù chỉ là tán gẫu không có từ lịch hẹn');

// ===========================================================================
// NHÓM C: PHÂN BIỆT KHẨN CẤP THẬT / GIẢ & LỪA ĐẢO NGỤY TRANG (OFFLINE RULES)
// ===========================================================================
console.log('\n── [Nhóm C] Lọc khẩn cấp & lừa đảo ngụy trang dưới ngữ cảnh hỗn loạn');

const fGame = classifyMessage({ sender: 'Hội Bóng Đá & Game 12A', isGroup: true, groupName: 'Hội Bóng Đá & Game 12A', content: 'cứu t với nó gank mid sập trụ nhà chính rồi lỗi game vãi' }, JSON.parse(fs.readFileSync(process.env.ZALOBOT_CONFIG, 'utf-8')));
evalCase('C', 'C1: Từ chối báo động giả khi chơi game ("cứu t với sập trụ lỗi game") ở chế độ rule',
    !fGame.isUrgent,
    'Bộ lọc từ khóa không phân biệt ngữ cảnh game -> báo động giả nếu tắt AI hoặc hết ngân sách');

const fCapCuu = classifyMessage({ sender: 'Hàng xóm', isGroup: false, content: 'Cháu về ngay đi bác trai vừa ngã cầu thang bất tỉnh đang chuyển vào phòng mổ viện Việt Đức' }, JSON.parse(fs.readFileSync(process.env.ZALOBOT_CONFIG, 'utf-8')));
evalCase('C', 'C2: Bắt đúng cấp cứu y tế dù không chứa từ khóa cứng ("gấp/cứu/khẩn cấp") từ người không phải VIP',
    fCapCuu.isUrgent,
    'Bộ từ khóa mặc định chưa phủ từ vựng cấp cứu y tế ("bất tỉnh", "tai nạn", "phòng mổ", "nhập viện")');

const scTeencode = xetLuaDao('Ê cho mượn tạm 2tr5 chút nha, s.t.k V.C.B 1029 3847 56 tí tối t trả liền');
evalCase('C', 'C3: Nhận diện lừa đảo chuyển tiền ngụy trang chèn dấu chấm ("s.t.k", "V.C.B")',
    scTeencode?.loai === 'chuyen_tien',
    `Kết quả=${JSON.stringify(scTeencode)} — regex NGAN_HANG vỡ khi chèn dấu chấm giữa ký tự`);

const scOtp = xetLuaDao('Chị đang kẹt máy, đọc giùm mã O.T.P 6 số vừa về điện thoại em với');
evalCase('C', 'C4: Nhận diện đòi OTP viết tách dấu ("O.T.P")',
    scOtp?.loai === 'otp',
    `Kết quả=${JSON.stringify(scOtp)} — regex OTP chỉ bắt "otp" liền mạch`);

const scPhish = xetLuaDao('Thông báo nhận học bổng: đăng nhập tại https://zalo.me.login-xacminh.com/vn để xác thực');
evalCase('C', 'C5: Chặn phishing mượn tên miền phụ ("zalo.me.login-xacminh.com")',
    scPhish?.loai === 'link',
    `Kết quả=${JSON.stringify(scPhish)}`);

const scShort = xetLuaDao('Bấm link r.u.t gon nhận thưởng 500k tại bit.ly/qua-tet-2026');
evalCase('C', 'C6: Phát hiện link rút gọn + nhận thưởng',
    scShort?.loai === 'link',
    `Kết quả=${JSON.stringify(scShort)}`);

// ===========================================================================
// NHÓM D: BÃO TIN BỊ CẮT + THU HỒI + TRÙNG TIỀN TỐ + TÊN NA NÁ ĐỒNG THỜI
// ===========================================================================
console.log('\n── [Nhóm D] Bão thu hồi tin bị cắt + trùng tiền tố + tên ngắn/dài đồng thời');

// D1: Hai người cùng nhóm, tên khác nhau ("Huy" và "Nguyễn Văn Hùng"), CÙNG bắt đầu bằng "Thông báo đóng tiền…"
const dTs = NOW - 2000;
const maHuy = kho.luuTin({ sender: 'Lớp 12A - Thông báo chung', groupName: 'Lớp 12A - Thông báo chung', isGroup: true, nguoiGui: 'Huy', content: 'Thông báo đóng tiền quỹ đội bóng…', kind: 'conv', guiLuc: dTs });
const maHung = kho.luuTin({ sender: 'Lớp 12A - Thông báo chung', groupName: 'Lớp 12A - Thông báo chung', isGroup: true, nguoiGui: 'Nguyễn Văn Hùng', content: 'Thông báo đóng tiền quỹ hội trại…', kind: 'conv', guiLuc: dTs + 500 });
// Thu hồi chỉ có tên ngắn "Hùng" + prefix trùng phần đầu
const kqD1 = xuLyThuHoi({ chat: 'Lớp 12A - Thông báo chung', nguoi: 'Hùng', xemTruoc: 'Thông báo đóng tiền…', live: true });
evalCase('D', 'D1: Thu hồi tên ngắn ("Hùng") giữa 2 tin cùng prefix → đánh dấu đúng "Nguyễn Văn Hùng", không đụng "Huy"',
    kqD1.tin.length === 1 && kqD1.tin[0].ma === maHung && !kho.layTin(maHuy).thuHoiLuc,
    `Kết quả đánh dấu: ${kqD1.tin.map(t => `${t.ma}:${t.nguoiGui}`)}`);

// D2: Phân biệt "An" vs "Hoàng Thị Anh" khi trùng đoạn mở đầu
const maAnhD = kho.luuTin({ sender: 'Ban Cán Sự 12A', groupName: 'Ban Cán Sự 12A', isGroup: true, nguoiGui: 'Hoàng Thị Anh', content: 'Nhắc nhẹ lịch họp chiều nay mọi người…', kind: 'conv', guiLuc: NOW - 1500 });
const kqD2 = xuLyThuHoi({ chat: 'Ban Cán Sự 12A', nguoi: 'An', xemTruoc: 'Nhắc nhẹ lịch họp chiều nay mọi người…', live: true });
evalCase('D', 'D2: Thu hồi từ "An" KHÔNG nhận nhầm sang "Hoàng Thị Anh"',
    kqD2.tin.length === 0 && !kho.layTin(maAnhD).thuHoiLuc,
    'Khớp nhầm tên chứa chuỗi con');

// D3: Tin bị cắt đã được cập nhật bản đủ trong kho (qua đọc bù), nhưng history.json vẫn đang giữ bản bị cắt "…",
//     kèm công việc đã tạo từ tin → thu hồi vẫn đánh dấu đồng bộ cả 3 nơi (kho + history + task)
const d3Msg = { sender: 'Lớp 12A - Thông báo chung', groupName: 'Lớp 12A - Thông báo chung', isGroup: true, nguoiGui: 'Ngọc', content: 'Khẩn: nộp bài tập nhóm Vật lý…', kind: 'conv', guiLuc: NOW - 1000 };
const histD3 = addMessage(d3Msg);
const maKhoD3 = kho.luuTin(d3Msg);
kho.thayBanDu(maKhoD3, { noiDung: 'Khẩn: nộp bài tập nhóm Vật lý trước 19h tối nay qua Drive lớp' });
const taskD3 = createTask({ title: 'Nộp bài tập nhóm Vật lý' }, { type: 'zalo', chat: 'Lớp 12A - Thông báo chung', sender: 'Lớp 12A - Thông báo chung', content: 'Khẩn: nộp bài tập nhóm Vật lý…' });
const kqD3 = xuLyThuHoi({ chat: 'Lớp 12A - Thông báo chung', nguoi: 'Ngọc', xemTruoc: 'Khẩn: nộp bài tập nhóm Vật lý…', live: true });
const histD3After = getHistory().messages.find(m => m.id === histD3.id);
const taskD3After = listTasks().find(t => t.id === taskD3.id);
evalCase('D', 'D3: Đồng bộ thu hồi khi kho đã đọc bù bản đủ còn history + task giữ bản cắt "…"',
    kqD3.tin[0]?.ma === maKhoD3 && !!histD3After?.thuHoi && /thu hồi tin gốc/.test(taskD3After?.note || ''),
    `kho=${!!kqD3.tin[0]?.thuHoiLuc}, history=${!!histD3After?.thuHoi}, taskNote=${/thu hồi/.test(taskD3After?.note || '')}`);

// D4: Nếu Cô Hạnh nhắn 2 tin liên tiếp ở thanh bên bị cắt GIỐNG HỆT NHAU phần đầu ("Thông báo khẩn: đề nghị các em…")
//     rồi lần lượt thu hồi TỪNG TIN (tin sau bị thu hồi trước, rồi thanh bên có đợt thu hồi tiếp tin trước đó — thực tế thanh bên không giữ được cả 2 xemTruoc nếu cả 2 thu hồi cùng lúc không mở khung chat)
const d4t1 = kho.luuTin({ sender: 'Ban Cán Sự 12A', groupName: 'Ban Cán Sự 12A', isGroup: true, nguoiGui: 'Cô Hạnh', content: 'Thông báo khẩn: đề nghị các em nộp phiếu đăng ký…', kind: 'conv', guiLuc: NOW - 8000 });
const d4t2 = kho.luuTin({ sender: 'Ban Cán Sự 12A', groupName: 'Ban Cán Sự 12A', isGroup: true, nguoiGui: 'Cô Hạnh', content: 'Thông báo khẩn: đề nghị các em mang áo đoàn…', kind: 'conv', guiLuc: NOW - 4000 });
// Giả lập thu hồi không có msgId cho xemTruoc cắt ở ký tự 35 ("Thông báo khẩn: đề nghị các em…"): chỉ đủ nhận 1 tin nếu mất tiền tố phân biệt!
const kqD4_1 = xuLyThuHoi({ chat: 'Ban Cán Sự 12A', nguoi: 'Cô Hạnh', xemTruoc: 'Thông báo khẩn: đề nghị các em…', live: true });
evalCase('D', 'D4: Hai tin bị cắt giống hệt 31 ký tự đầu của cùng người gửi → thu hồi theo xemTruoc ưu tiên tin MỚI nhất (d4t2)',
    kqD4_1.tin[0]?.ma === d4t2 && !kho.layTin(d4t1).thuHoiLuc,
    `Đánh dấu mã=${kqD4_1.tin[0]?.ma} (kỳ vọng ${d4t2})`);

// D5: Lệnh doc_du_tin không được mở chat khi tin bị cắt đã thu hồi
const kqD5 = await docDuTinKho(d4t2);
evalCase('D', 'D5: docDuTinKho từ chối ngay khi tin bị cắt đã có dấu thu hồi (không tốn lượt mở chat)',
    !kqD5.ok && !!kqD5.daThuHoi,
    `Kết quả=${JSON.stringify(kqD5)}`);

// ===========================================================================
// NHÓM E: KHO FILE & TÀI LIỆU DƯỚI ÁP LỰC 44 FILE + 18 TÀI LIỆU NHIỄU
// ===========================================================================
console.log('\n── [Nhóm E] Tìm file & chọn tài liệu dưới áp lực hàng chục file nháp na ná nhau');

const vietFile = (ten, noiDung, doanChat = 'Lớp 12A - Thông báo chung', offsetMs = 60 * MIN) => {
    const p = path.join(DATA, 'files', '2026-11-10', `${NOW}_${ten}`);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, noiDung, 'utf-8');
    return khofile.ghiNhan({ duong: p, nguon: 'zalo', doanChat, nguoiGui: 'Ngọc', luc: NOW - offsetMs, ten });
};

// Gieo 40 file nháp / cũ na ná nhau
for (let i = 1; i <= 15; i++) {
    vietFile(`TKB_nhap_v${i}.txt`, `Thoi khoa bieu nhap lan ${i} lop 12A thu hai thu ba phong 201 ban cu`, 'Lớp 12A - Thông báo chung', i * HOUR);
}
for (let i = 1; i <= 15; i++) {
    vietFile(`Bien_ban_hop_tuan_${i}.txt`, `Bien ban hop lop 12A tuan ${i} ban ve ve sinh va truc nhat`, 'Ban Cán Sự 12A', i * HOUR);
}
for (let i = 1; i <= 12; i++) {
    vietFile(`De_cuong_on_tap_nhap_${i}.txt`, `De cuong nhap mon Toan Ly Hoa lan ${i} khong phai ban chinh thuc`, 'Nhóm Đồ Án Nhóm 4', i * HOUR);
}
// File thật dùng từ đồng nghĩa ("Lịch giảng dạy chính thức" + "tuần tới", KHÔNG ghi đúng 3 chữ "thời khóa biểu")
const maFileThat = vietFile('Lich_giang_day_ap_dung_tuan_toi.txt',
    'LICH GIANG DAY CHINH THUC AP DUNG TUAN TOI KHOI 12\nThu Hai: Tiet 1 Toan (P.305), Tiet 3 Hoa (Phong thi nghiem B3).\nThu Sau: Chuyen de Ngoai khoa.',
    'CLB Kỹ thuật & Media', 2 * HOUR);

await khofile.lapChiMuc({ toiDa: 60 });
const kqE1 = khofile.timFile({ tuKhoa: 'thời khóa biểu tuần tới' });
evalCase('E', 'E1: khofile.timFile nối đồng nghĩa ("thời khóa biểu" ↔ "lịch giảng dạy") tìm thấy file đúng giữa 42 file nhiễu "TKB_nhap"',
    kqE1.file.some(f => f.ma === maFileThat),
    `timFile chỉ dùng FTS5 AND nguyên từ — chưa nối ngunghia.js nên trả 0 file hoặc toàn TKB_nhap (${kqE1.tong} file khớp)`);

// E2: tailieu.vanBanChoAI với 12 tài liệu lớn (> 1200 ký tự) tranh ngân sách 6000 ký tự
for (let i = 1; i <= 12; i++) {
    tailieu.createDoc({
        ten: `Danh sách trực tuần ${i} lớp 12A (cũ)`,
        noiDung: `Lịch lớp 12A ngày thứ Bảy chuẩn bị thường kỳ số ${i}.\n` + Array.from({ length: 28 }, (_, k) => `Dòng chi tiết phân công trực nhật lễ thường kỳ mục ${k}: kiểm tra bàn ghế phòng học lớp 12A thứ Bảy.`).join('\n'),
        dungCho: { congViec: true, khanCap: false }
    });
}
tailieu.createDoc({
    ten: 'Quy định phụ lục khối 12',
    noiDung: Array.from({ length: 45 }, (_, i) => `Điều ${i + 1}: Học sinh đi học đúng giờ theo quy định chung của nhà trường.`).join('\n')
        + '\nĐiều 46 (Trang trí sân khấu): Khẩu hiệu treo phông lễ tổng kết là "TỰ HÀO TUỔI TRẺ 12A - VỮNG BƯỚC TƯƠNG LAI", giao CLB Kỹ thuật chuẩn bị máy chiếu.\n',
    dungCho: { congViec: true, khanCap: false }
});

const vb = tailieu.vanBanChoAI('congViec', 'lễ tổng kết lớp 12A thứ Bảy cần chuẩn bị khẩu hiệu gì', 6000);
evalCase('E', 'E2: tailieu.vanBanChoAI lọc qua 12 tài liệu nhiễu cũ lấy đúng dòng "khẩu hiệu lễ tổng kết" ở cuối tài liệu ít trùng tiêu đề',
    vb.vanBan.includes('TỰ HÀO TUỔI TRẺ 12A'),
    `Các tài liệu được chọn (${vb.ten.length}): ${vb.ten.join(', ')} — 12 tài liệu dài trùng nhiều từ "lớp/12A/thứ Bảy" chiếm hết ngân sách 6000 ký tự`);

// E3: Khi tài liệu đúng dùng từ khác ("băng rôn" thay vì "khẩu hiệu", không lặp lại "lớp 12A thứ Bảy") và 12 file nháp nhồi đủ từ khóa
tailieu.createDoc({
    ten: 'Hướng dẫn khu vực sân',
    noiDung: Array.from({ length: 40 }, (_, i) => `Mục ${i + 1}: Quy định vệ sinh hành lang khối THPT.`).join('\n')
        + '\nMục 41: Treo băng rôn "TIẾN BƯỚC 12A" ở cổng chính trước giờ khai mạc.\n',
    dungCho: { congViec: true, khanCap: false }
});
const vb3 = tailieu.vanBanChoAI('congViec', 'chuẩn bị lễ tổng kết lớp 12A thứ Bảy treo khẩu hiệu gì', 6000);
evalCase('E', 'E3: tailieu.vanBanChoAI giữ được tài liệu đúng ("băng rôn" ↔ "khẩu hiệu") khi bị 12 file nháp trùng nhiều từ khóa hơn ăn hết ngân sách',
    vb3.vanBan.includes('TIẾN BƯỚC 12A'),
    `Bị loại khỏi ngân sách 6000 ký tự vì chỉ đếm trùng từ chính xác (${vb3.ten.slice(0, 4).join(', ')}... chiếm chỗ)`);

// ===========================================================================
// TỔNG HỢP ĐIỂM NĂNG LỰC & CHẨN ĐOÁN THIẾU SÓT
// ===========================================================================
const byGroup = new Map();
for (const r of results) {
    const g = byGroup.get(r.group) || { pass: 0, fail: 0, items: [] };
    if (r.ok) g.pass++;
    else g.fail++;
    g.items.push(r);
    byGroup.set(r.group, g);
}
const total = results.length;
const totalPass = results.filter(r => r.ok).length;
const totalFail = total - totalPass;
const pct = total ? Math.round((totalPass / total) * 100) : 0;

const TEN_NHOM = {
    A: 'A. Truy xuất đa nhóm giữa nhiễu',
    B: 'B. Ghép lịch & việc chéo nhóm',
    C: 'C. Lọc khẩn cấp & lừa đảo ngụy trang',
    D: 'D. Bão tin bị cắt + thu hồi + trùng tên',
    E: 'E. Kho file & Tài liệu nhiễu nặng'
};

console.log('\n══════════════════════════════════════════════════════════════════════════════');
console.log('📊 BẢNG ĐIỂM NĂNG LỰC HIỆN TẠI (CHẨN ĐOÁN THẬT)');
for (const [k, g] of byGroup) {
    const t = g.pass + g.fail;
    const p = Math.round((g.pass / t) * 100);
    console.log(`  • ${TEN_NHOM[k].padEnd(42)} ${String(g.pass).padStart(2)}/${String(t).padEnd(2)} PASS (${p}%)`);
}
console.log('──────────────────────────────────────────────────────────────────────────────');
console.log(`  🏁 TỔNG ĐIỂM: ${totalPass}/${total} ĐẠT (${pct}%) · ${totalFail} THỬ THÁCH CHƯA ĐẠT`);

const failedItems = results.filter(r => !r.ok);
if (failedItems.length) {
    console.log('\n🔍 CÁC THIẾU SÓT KIẾN TRÚC LỘ RÕ TỪ BÀI TEST:');
    failedItems.forEach((f, idx) => {
        console.log(`  ${idx + 1}. [${f.group}] ${f.name}`);
        if (f.detail) console.log(`     → ${f.detail}`);
    });
}
console.log('══════════════════════════════════════════════════════════════════════════════');

flushPending();
kho.dongKho();
fs.rmSync(tmp, { recursive: true, force: true });
process.exit(STRICT && totalFail > 0 ? 1 : 0);
