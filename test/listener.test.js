import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import { taoBoTest } from './helper.js';

/**
 * Chạy listener + nút tải file + lấy ảnh trên test/zalo_mau.html (khung dựng theo lần soi
 * Zalo Web thật 01/10/2026) trong trình duyệt ẩn. Không đụng tới Zalo thật.
 */

// Thư mục dữ liệu + cài đặt tạm — phải đặt TRƯỚC khi nạp src/autoplan.js (schedule.js đọc lúc nạp)
process.env.ZALOBOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-data-'));
process.env.ZALOBOT_CONFIG = path.join(process.env.ZALOBOT_DATA_DIR, 'config.json');
const ghiConfig = (anDaXem = {}) => {
    fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
        ai: { enabled: false }, reminders: { enabled: false }, khoFile: { docAnhBangGLM: false },
        autoSchedule: { enabled: true, ocrInlineImages: true, visionFallback: false, scheduleFromText: false },
        anDaXem: { enabled: true, tuMoChat: false, ...anDaXem }
    }));
    const t = new Date(Date.now() + Math.floor(Math.random() * 100000));   // loadConfig cache theo giờ sửa file
    fs.utimesSync(process.env.ZALOBOT_CONFIG, t, t);
};
ghiConfig();
const { startMessageListener, _noiBo: listenerNoiBo } = await import('../src/listener.js');
const { ganTrang, ghiNhanTin, _noiBo } = await import('../src/autoplan.js');
const { ganAnDaXem, trangThaiAnDaXem } = await import('../src/andaxem.js');
const { docBuKhoangVang } = await import('../src/docbu.js');
const kho = await import('../src/kho.js');
const { chromium } = createRequire(import.meta.url)('playwright');

const { test, ketThuc } = taoBoTest('Listener trên trang mẫu theo DOM Zalo Web thật (listener.js, autoplan.js, andaxem.js)');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nghi = ms => new Promise(r => setTimeout(r, ms));

let browser = null;
for (const channel of [...new Set([process.env.BROWSER_CHANNEL, undefined, 'msedge'])]) {
    try {
        // Không phân giải tên miền nào: yêu cầu "đã xem" giả của trang mẫu không bao giờ ra tới Zalo thật
        browser = await chromium.launch({ channel, headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
        break;
    } catch (e) { /* thử kênh khác */ }
}
if (!browser) {
    console.log('  ⏭️  Không mở được trình duyệt (chưa có Chromium/Edge) — bỏ qua test này');
    process.exit(0);
}

try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    test('Ẩn "Đã xem": gắn được bộ chặn vào tab (CDP Fetch)', await ganAnDaXem(page), true);
    await page.goto(pathToFileURL(path.join(__dirname, 'zalo_mau.html')).href);
    await page.waitForFunction(() => window.__sanSang === true);

    const nhan = [];
    const thuHoi = [];
    await startMessageListener(page, (msg) => { nhan.push(msg); }, { onThuHoi: (ev) => { thuHoi.push(ev); } });   // chờ trang "yên" ≥ 5 giây mới sẵn sàng
    test('Lúc bắt đầu: tin có sẵn và thanh bên chỉ vào bộ nhớ đệm', nhan.length, 0);

    // Lấy tin mới phát sinh sau một thao tác
    async function sau(thaoTac, cho = 300) {
        const truoc = nhan.length;
        await thaoTac();
        await nghi(cho);
        return nhan.slice(truoc);
    }

    // --- Khung chat (đang mở "Lớp 12A") ---
    let m = await sau(() => page.evaluate(() => themTin({ ten: 'Cô Lan', chu: 'Mai 8h họp phụ huynh' })));
    test('Tin mới trong nhóm: 1 tin', m.length, 1);
    test('Tin mới trong nhóm: nội dung sạch (không giờ gửi, "Đã gửi", cảm xúc)', m[0]?.content, 'Mai 8h họp phụ huynh');
    test('Tin mới trong nhóm: sender = tên đoạn chat (header-title)', m[0]?.sender, 'Lớp 12A');
    test('Tin mới trong nhóm: người gửi thật', m[0]?.nguoiGui, 'Cô Lan');
    test('Tin mới trong nhóm: là nhóm (ảnh đại diện ghép ở thanh bên)', [m[0]?.isGroup, m[0]?.isSelf, m[0]?.kind], [true, false, 'chat']);
    test('Tin mới trong nhóm: có mã tin', /^bb_msg_id_\d+$/.test(m[0]?.msgId || ''), true);

    m = await sau(() => page.evaluate(() => themTin({ chu: 'Nhớ mang sổ liên lạc' })));
    test('Tin nối tiếp không ghi tên → lần ngược ra người gửi', m[0]?.nguoiGui, 'Cô Lan');

    m = await sau(() => page.evaluate(() => themTin({ me: true, chu: 'Dạ em nhận' })));
    test('Tin của mình: isSelf + sender "Tôi (ở …)"', [m[0]?.isSelf, m[0]?.sender, m[0]?.nguoiGui], [true, 'Tôi (ở Lớp 12A)', 'Tôi']);

    m = await sau(() => page.evaluate(() => themTin({ chu: 'Em hỏi cô ạ' })));
    test('Sau tin của mình, tin không tên không gán nhầm cho Cô Lan', m[0]?.nguoiGui, '');

    const TEN_FILE = 'Lịch thi học kỳ 1 (bản cuối).pdf';
    m = await sau(() => page.evaluate((ten) => themTin({ ten: 'Cô Lan', file: { ten, size: '1.2 MB' } }), TEN_FILE));
    test('Thẻ file: tên đầy đủ từ thuộc tính title + dung lượng', m[0]?.file, { ten: TEN_FILE, dungLuong: '1.2 MB' });
    test('Thẻ file: nội dung không lẫn "Đã có trên Cloud" / "Nhấn để xem trước"', m[0]?.content, `${TEN_FILE}\n1.2 MB`);

    // --- Tin trả lời (trích dẫn) ---
    m = await sau(() => page.evaluate(() => themTin({ ten: 'Hùng', chu: 'Cô ơi mấy giờ ạ',
        quote: { nguoi: 'Cô Lan', chu: 'Mai 8h họp phụ huynh', cliMsgId: '1794300000000', dom: 'khoi' } })));
    test('Tin trả lời: nội dung chỉ còn chữ của tin trả lời (bỏ khối trích dẫn)', m[0]?.content, 'Cô ơi mấy giờ ạ');
    test('Tin trả lời: biết đang trả lời ai, chữ gì, mã tin gốc', m[0]?.traLoi,
        { nguoi: 'Cô Lan', chu: 'Mai 8h họp phụ huynh', maZalo: '1794300000000', luc: 1794300000000 });
    m = await sau(() => page.evaluate(() => themTin({ ten: 'Hùng', chu: 'Dạ em hiểu rồi',
        quote: { nguoi: 'Cô Lan', chu: 'Nhớ mang sổ liên lạc', dom: 'chu' } })));
    test('Tin trả lời: không có khối "quote" mà chữ trích nằm đầu bubble → vẫn bỏ được', m[0]?.content, 'Dạ em hiểu rồi');
    test('Tin trả lời: không có mã tin gốc vẫn giữ người + chữ', [m[0]?.traLoi?.nguoi, m[0]?.traLoi?.chu, m[0]?.traLoi?.maZalo], ['Cô Lan', 'Nhớ mang sổ liên lạc', undefined]);
    m = await sau(() => page.evaluate(() => themTin({ ten: 'Hùng', chu: 'Chỉ có khối trích, không dữ liệu React',
        quote: { nguoi: 'Cô Lan', chu: 'Tin gốc', dom: 'khoi', react: false } })));
    test('Tin trả lời: chỉ có khối trích dẫn trên bubble → đọc người + chữ từ khối', [m[0]?.content, m[0]?.traLoi?.nguoi, m[0]?.traLoi?.chu],
        ['Chỉ có khối trích, không dữ liệu React', 'Cô Lan', 'Tin gốc']);
    m = await sau(() => page.evaluate(() => themTin({ ten: 'Hùng', chu: 'Tin thường' })));
    test('Tin thường: không có traLoi', m[0] && !('traLoi' in m[0]), true);

    let idAnh = '';
    m = await sau(async () => { idAnh = await page.evaluate(() => themTin({ ten: 'Hùng', anh: 1 })); });
    test('Tin ảnh: không có chữ vẫn báo "[Hình ảnh]" kèm số ảnh', [m[0]?.content, m[0]?.soAnh, m[0]?.msgId], ['[Hình ảnh]', 1, idAnh]);

    m = await sau(() => page.evaluate(() => themTin({ ten: 'Cô Lan', chu: 'Tin chèn vào khối hôm qua' }, 0)));
    test('Tin nằm dưới thanh ngày cũ (30/09) → không báo', m.length, 0);

    m = await sau(() => page.evaluate(() => {
        const d = new Date(Date.now() - 3 * 3600000);
        return themTin({ ten: 'Cô Lan', chu: 'Tin cũ Zalo render lại', gio: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` });
    }));
    test('Giờ gửi đã qua 3 tiếng (dù dưới "Hôm nay") → không báo', m.length, 0);

    m = await sau(() => page.evaluate(() => thaTim()));
    test('Thả cảm xúc vào tin cũ → không báo', m.length, 0);

    m = await sau(async () => {
        await page.evaluate(() => themTin({ ten: 'Cô Lan', chu: 'ok' }));
        await page.evaluate(() => themTin({ chu: 'ok' }));
    });
    test('Hai tin "ok" giống hệt → vẫn là hai tin (khác mã tin)', m.length, 2);

    m = await sau(() => page.evaluate(() => themNhieuTin(8)));
    test('8 tin cùng lúc (Zalo render lịch sử) → không báo', m.length, 0);

    m = await sau(() => page.evaluate(() => themTin({ ten: 'Cô Lan', chu: 'Tin gửi 2 tiếng trước, Zalo render lại', guiLuc: Date.now() - 2 * 3600000 })));
    test('Giờ gửi thật (id / dữ liệu tin) đã qua 2 tiếng → không báo, dù nằm cuối và dưới "Hôm nay"', m.length, 0);

    m = await sau(() => page.evaluate(async () => {
        await themTin({ me: true, chu: 'Em hỏi thêm' });
        return themTin({ ten: '', dName: 'Thầy Bình', chu: 'Thầy trả lời nhé' });
    }));
    test('Tên người gửi lấy từ dữ liệu tin (dName) khi Zalo không hiện khối tên', m.map(x => x.nguoiGui).at(-1), 'Thầy Bình');
    test('Tin có giờ gửi thật', m.every(x => x.guiLuc > Date.now() - 60000), true);

    m = await sau(() => page.evaluate(() => chenTinPhiaTren(3)), 500);
    test('Cuộn lên: Zalo chèn từng tin cũ của hôm nay lên TRÊN tin đang có → không báo', m.length, 0);

    m = await sau(() => page.evaluate(() => themTin({ ten: 'Cô Lan', chu: 'Tin mới thật sau khi cuộn' })));
    test('Sau khi cuộn lên, tin mới thật (nối vào cuối) vẫn báo', m.map(x => x.content), ['Tin mới thật sau khi cuộn']);

    // --- Thanh bên: React đổi chữ trong dòng có sẵn ---
    m = await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { chu: 'Con ơi về nhà gấp' })), 900);
    test('Thanh bên: tin mới ở chat 1-1 đang đóng', m.map(x => [x.sender, x.nguoiGui, x.content, x.isGroup, x.kind]), [['Mẹ', 'Mẹ', 'Con ơi về nhà gấp', false, 'conv']]);

    m = await sau(() => page.evaluate(() => doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Deadline thứ 6 tuần sau' })), 900);
    test('Thanh bên: nhóm (có tên người gửi) → isGroup + người gửi thật', m.map(x => [x.sender, x.nguoiGui, x.content, x.isGroup]), [['Nhóm Dự án', 'Hùng', 'Deadline thứ 6 tuần sau', true]]);

    m = await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: 'Tin này khung chat đã báo' })), 900);
    test('Thanh bên: đoạn chat đang mở → không báo trùng', m.length, 0);

    m = await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: 'Bạn', chu: 'Dạ con về liền' })), 900);
    test('Thanh bên: "Bạn: …" là tin của mình', m.map(x => [x.isSelf, x.sender, x.content]), [[true, 'Tôi (ở Mẹ)', 'Dạ con về liền']]);

    m = await sau(() => page.evaluate(() => doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Tin cũ cuộn tới', khoaGio: 'STR_DAY', soGio: '2' })), 900);
    test('Thanh bên: nhãn giờ "2 ngày" → không báo', m.length, 0);

    m = await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: '', chu: 'Mẹ nhắn 2 phút trước', khoaGio: 'STR_MINS', soGio: '2' })), 900);
    test('Thanh bên: nhãn "2 phút" vẫn tính là mới', m.length, 1);

    m = await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: '', chu: 'Mẹ nhắn 5 phút trước', khoaGio: 'STR_MINS', soGio: '5' })), 900);
    test('Thanh bên: nhãn "5 phút" → tin cũ render lại, không báo', m.length, 0);

    // Nhiều bên cùng nhắn một lúc: 3 dòng thanh bên đổi trong cùng một lượt quét + khung chat đang mở có tin
    m = await sau(() => page.evaluate(async () => {
        doiXemTruoc('Mẹ', { nguoi: '', chu: 'Mẹ nhắn cùng lúc' });
        doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Hùng nhắn cùng lúc' });
        doiXemTruoc('Chị Hoa', { chu: 'Chị Hoa nhắn cùng lúc' });
        await themTin({ ten: 'Cô Lan', chu: 'Cô Lan nhắn cùng lúc' });
    }), 900);
    test('Nhiều bên nhắn cùng lúc → đủ 4 tin, đúng người gửi, mỗi tin một lần',
        m.map(x => `${x.kind}|${x.nguoiGui}|${x.content}`).sort(),
        ['chat|Cô Lan|Cô Lan nhắn cùng lúc', 'conv|Chị Hoa|Chị Hoa nhắn cùng lúc', 'conv|Hùng|Hùng nhắn cùng lúc', 'conv|Mẹ|Mẹ nhắn cùng lúc']);

    // Log thật 20/10: Zalo sửa chữ dòng xem trước của CÙNG một tin (tên @nhắc hiện chậm), rồi "thu hồi"
    m = await sau(() => page.evaluate(() => doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Cả lớp nộp bài cho Cô @...' })), 900);
    test('Thanh bên: tin bị Zalo cắt "..." → ghi một lần, đánh dấu "…"', m.map(x => x.content), ['Cả lớp nộp bài cho Cô @…']);
    m = await sau(() => page.evaluate(() => doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Cả lớp nộp bài cho Cô @Lan ...' })), 900);
    test('Thanh bên: Zalo chỉ sửa chữ (hiện tên @nhắc) → không ghi lặp', m.length, 0);
    m = await sau(() => page.evaluate(() => doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Tin nhắn đã được thu hồi' })), 900);
    test('Thanh bên: "Tin nhắn đã được thu hồi" → không phải tin mới', m.length, 0);
    m = await sau(() => page.evaluate(() => doiXemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Mai họp lúc 9h nha' })), 900);
    test('Thanh bên: tin khác thật sau đó → vẫn ghi', m.map(x => x.content), ['Mai họp lúc 9h nha']);

    // Chat với chính mình: Chủ nhân đặt VIP "My Documents" để tự báo động từ điện thoại
    m = await sau(() => page.evaluate(() => doiXemTruoc('My Documents', { nguoi: 'Bạn', chu: 'Báo động thử từ điện thoại' })), 900);
    test('Thanh bên My Documents: "Bạn: …" vẫn báo, sender = My Documents (để khớp VIP)', m.map(x => [x.sender, x.isSelf, x.nguoiGui, x.isGroup]), [['My Documents', false, 'Tôi', false]]);

    // --- Tin bị thu hồi (thuhoi.js) ---
    test('Thanh bên: tin "nộp bài cho Cô @Lan" ở trên bị thu hồi → đã báo kèm chữ của tin đó',
        thuHoi.map(e => [e.chat, e.nguoi, e.xemTruoc.startsWith('Cả lớp nộp bài cho Cô @Lan'), e.live]), [['Nhóm Dự án', 'Hùng', true, true]]);
    thuHoi.length = 0;
    const idSeThuHoi = await page.evaluate(() => themTin({ ten: 'Cô Lan', chu: 'Thứ 7 học bù tiết 3' }));
    await nghi(300);
    m = await sau(() => page.evaluate((id) => thuHoiTin(id), idSeThuHoi), 500);
    test('Khung chat: tin bị thu hồi tại chỗ → báo đúng mã tin + đoạn chat', thuHoi.map(e => [e.chat, e.msgId, e.live]), [['Lớp 12A', idSeThuHoi, true]]);
    test('… không thành tin mới', m.length, 0);
    const idCuaMinh = await page.evaluate(() => themTin({ me: true, chu: 'Tin mình tự thu hồi' }));
    await nghi(300);
    await page.evaluate((id) => thuHoiTin(id), idCuaMinh);
    await nghi(500);
    test('Tin của chính mình bị thu hồi → không báo', thuHoi.length, 1);
    await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: '', chu: 'Con nhớ mua sữa nhé' })), 900);
    m = await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: '', chu: 'Tin nhắn đã được thu hồi' })), 900);
    test('Thanh bên: dòng xem trước đổi thành "đã thu hồi" → báo kèm chữ của tin trước đó', thuHoi.slice(1).map(e => [e.chat, e.nguoi, e.xemTruoc, e.msgId]), [['Mẹ', 'Mẹ', 'Con nhớ mua sữa nhé', '']]);
    test('… không thành tin mới', m.length, 0);
    thuHoi.length = 0;
    await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: '', chu: 'Con nhớ khoá cửa cẩn thận nha' })), 900);
    m = await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: '', chu: 'Tin nhắn đã được…' })), 900);
    test('Thanh bên: thu hồi bị Zalo cắt "…" ("Tin nhắn đã được…") → vẫn báo thu hồi + không báo tin mới',
        [m.length, thuHoi.map(e => [e.chat, e.nguoi, e.xemTruoc, e.live])],
        [0, [['Mẹ', 'Mẹ', 'Con nhớ khoá cửa cẩn thận nha', true]]]);
    m = await sau(() => page.evaluate(() => doiXemTruoc('Mẹ', { nguoi: '', chu: 'Tin nhắn đã được gửi qua email rồi' })), 900);
    test('Thanh bên: tin thật bắt đầu bằng "Tin nhắn đã được gửi…" vẫn nhận như tin mới', m.map(x => x.content), ['Tin nhắn đã được gửi qua email rồi']);
    const khungDoc = await page.evaluate(() => window.__zaloBotDocKhungChat());
    test('Đọc khung chat (cho đọc bù): có mã tin + giờ gửi, tin đã thu hồi được đánh dấu',
        [khungDoc.length > 5, khungDoc.every(x => /^bb_msg_id_/.test(x.msgId) && x.guiLuc > 0), khungDoc.find(x => x.msgId === idSeThuHoi)?.thuHoi], [true, true, true]);

    // --- Nút tải file + lấy ảnh (autoplan.js) ---
    ganTrang(page);
    const taiDuoc = await _noiBo.taiTuDong({ ten: TEN_FILE });
    test('Tải file: bấm được nút "Lưu về máy" (ẩn tới khi rê chuột) và file về máy', taiDuoc, true);
    const daLuu = fs.readdirSync(path.join(process.env.ZALOBOT_DATA_DIR, 'files'), { recursive: true }).some(f => String(f).endsWith('Lịch thi học kỳ 1 (bản cuối).pdf'));
    test('Tải file: lưu trong data/files/<ngày>/', daLuu, true);
    test('Tải file: thẻ không có trong khung chat → false', await _noiBo.taiTuDong({ ten: 'khong_co.pdf' }), false);
    // Thẻ trong khung chat ghi dung lượng quá giới hạn → không bấm tải (17/11: tự mở chat đã tải lỡ video 300 MB)
    await page.evaluate(() => themTin({ ten: 'Hùng', file: { ten: 'Video lớp 10.mp4', size: '300.62 MB' } }));
    await page.evaluate(() => themTin({ ten: 'Hùng', file: { ten: 'Báo cáo nặng.docx', size: '68.2 MB' } }));
    await nghi(300);
    const soFileTruoc = fs.readdirSync(path.join(process.env.ZALOBOT_DATA_DIR, 'files'), { recursive: true }).length;
    test('Tải file: video 300 MB (chưa biết dung lượng trước, đọc trên thẻ) → không tải', await _noiBo.taiTuDong({ ten: 'Video lớp 10.mp4' }), false);
    test('Tải file: docx 68 MB > 20 MB → không tải', await _noiBo.taiTuDong({ ten: 'Báo cáo nặng.docx', soByte: 0 }), false);
    test('… không có file nào được lưu thêm', fs.readdirSync(path.join(process.env.ZALOBOT_DATA_DIR, 'files'), { recursive: true }).length, soFileTruoc);

    const anh = await _noiBo.layAnhTrongTin(idAnh);
    test('Lấy ảnh blob: 1 ảnh PNG', [anh.length, anh[0]?.mime, Buffer.from(anh[0]?.b64 || '', 'base64').subarray(1, 4).toString()], [1, 'image/png', 'PNG']);

    // --- Đổi đoạn chat: lịch sử render lại không bị coi là tin mới ---
    m = await sau(() => page.evaluate(() => doiDoanChat('Mẹ')), 600);
    test('Đổi sang đoạn chat khác → lịch sử không báo', m.length, 0);

    m = await sau(() => page.evaluate(() => doiDoanChat('My Documents')), 600);
    test('Mở My Documents → lịch sử không báo', m.length, 0);
    await nghi(2600);   // hết khoảng "vừa đổi đoạn chat"
    m = await sau(() => page.evaluate(() => themTin({ me: true, chu: 'Mai 9h khám răng' }, 0)));
    test('Khung chat My Documents: tin của mình không bị coi là "tin của tôi"', m.map(x => [x.sender, x.isSelf, x.nguoiGui, x.isGroup]), [['My Documents', false, 'Tôi', false]]);

    // --- Ẩn "Đã xem" trong trình duyệt thật (andaxem.js) ---
    const loiMang = [];
    page.on('requestfailed', r => loiMang.push([new URL(r.url()).pathname, r.failure()?.errorText || '']));
    const guiThu = (duong) => page.evaluate((url) => fetch(url, { method: 'POST', mode: 'no-cors', body: 'x' }).then(() => 'di', () => 'loi'), `https://tt-chat2-wpa.chat.zalo.me${duong}?zpw_ver=663`);
    test('Yêu cầu "đã xem" bị trình duyệt chặn', await guiThu('/api/message/seenv2'), 'loi');
    await nghi(200);
    test('… lỗi là ERR_BLOCKED_BY_CLIENT (chặn trước khi ra mạng)', /^net::ERR_BLOCKED_BY_CLIENT/.test(loiMang.find(([p]) => p === '/api/message/seenv2')?.[1] || ''), true);
    test('… đếm + xác nhận chặn được trên máy này', [trangThaiAnDaXem().tong, trangThaiAnDaXem().daXacNhan], [1, true]);
    await guiThu('/api/message/deliveredv2');
    await nghi(200);
    test('Yêu cầu "đã nhận" không bị chặn (chỉ hỏng vì test không có mạng)', loiMang.find(([p]) => p === '/api/message/deliveredv2')?.[1], 'net::ERR_NAME_NOT_RESOLVED');
    test('"Đã nhận" không tính là đã chặn', trangThaiAnDaXem().tong, 1);

    // --- Bot tự mở đoạn chat có ảnh / file mới (autoplan.js) ---
    const tieuDe = () => page.evaluate(() => document.getElementById('tieuDe').textContent.trim());
    const daXem = () => page.evaluate(() => ({ ...window.daXem }));
    const fileDaLuu = () => fs.readdirSync(path.join(process.env.ZALOBOT_DATA_DIR, 'files'), { recursive: true }).map(String);
    // Dòng thanh bên đổi → listener báo tin 'conv' → chuyển cho autoplan (như pipeline.js)
    async function xemTruoc(ten, opts) {
        const tin = await sau(() => page.evaluate(([ten, opts]) => doiXemTruoc(ten, opts), [ten, opts]), 900);
        for (const t of tin) ghiNhanTin(t);
        return tin;
    }

    m = await xemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Hình ảnh' });
    test('Thanh bên: ảnh ở đoạn chat đang đóng → tin "Hình ảnh" (conv)', m.map(x => [x.kind, x.content]), [['conv', 'Hình ảnh']]);
    await _noiBo.choTuMoXong();
    test('Công tắc tự mở chat đang tắt → không mở', [await tieuDe(), (await daXem()).gui], ['My Documents', 0]);

    ghiConfig({ tuMoChat: true, khongTuMo: ['Chị Hoa'] });
    const TEN_FILE_2 = 'De cuong on tap.pdf';
    await page.evaluate((ten) => { tinCho['Nhóm Dự án'] = [{ ten: 'Hùng', anh: 1 }, { ten: 'Hùng', file: { ten, size: '200 KB' } }]; }, TEN_FILE_2);
    const anhTruoc = fileDaLuu().filter(f => f.includes('_anh_')).length;
    const tong0 = trangThaiAnDaXem().tong;
    await xemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: '[2 hình ảnh]' });
    ghiNhanTin({ sender: 'Nhóm Dự án', groupName: 'Nhóm Dự án', nguoiGui: 'Hùng', isGroup: true, kind: 'conv', content: TEN_FILE_2, file: { ten: TEN_FILE_2, dungLuong: '' } });
    await _noiBo.choTuMoXong();
    test('Tự mở: lấy ảnh mới trong đoạn chat (lưu vào data/files)', fileDaLuu().filter(f => f.includes('_anh_')).length - anhTruoc, 1);
    test('Tự mở: tải file chỉ thấy ở thanh bên', fileDaLuu().some(f => f.endsWith(TEN_FILE_2)), true);
    test('Tự mở: Zalo gửi "đã xem" một lần và bị chặn', [(await daXem()).gui, (await daXem()).loi, trangThaiAnDaXem().tong - tong0], [1, 1, 1]);
    test('Tự mở: xong thì quay về My Documents', await tieuDe(), 'My Documents');

    await xemTruoc('Mẹ', { nguoi: 'Bạn', chu: 'Hình ảnh' });
    await _noiBo.choTuMoXong();
    test('Ảnh do chính mình gửi (thanh bên "Bạn: …") → không mở', [await tieuDe(), (await daXem()).gui], ['My Documents', 1]);

    await xemTruoc('Chị Hoa', { chu: 'Hình ảnh' });
    await _noiBo.choTuMoXong();
    test('Đoạn chat trong danh sách "không tự mở" → không mở', [await tieuDe(), (await daXem()).gui], ['My Documents', 1]);

    // Chủ nhân đang để đoạn chat khác mở trong cửa sổ bot (không thao tác) → mở xong quay lại đúng đoạn chat đó
    await page.evaluate(() => doiDoanChat('Mẹ'));
    await nghi(2600);
    await page.evaluate(() => { tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', anh: 1 }]; });
    await xemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: 'Hình ảnh' });
    await _noiBo.choTuMoXong();
    test('Đang mở đoạn chat khác → tự mở xong quay lại đoạn chat đó', await tieuDe(), 'Mẹ');
    for (let i = 0; i < 20 && (await daXem()).loi < (await daXem()).gui; i++) await nghi(100);   // lỗi fetch về trang chậm hơn một nhịp
    test('… "đã xem" của cả hai lần mở đều bị chặn', [(await daXem()).gui, (await daXem()).loi], [3, 3]);

    // Mở chat mà Zalo không gửi "đã xem" nào (tin đã đọc trên điện thoại / Zalo đổi cách gửi)
    await page.evaluate(() => { khongGuiDaXem.push('Lớp 12A', 'Mẹ'); tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', anh: 1 }]; });
    await xemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: '[3 hình ảnh]' });
    await _noiBo.choTuMoXong();
    let s = trangThaiAnDaXem();
    test('1 lần mở không thấy "đã xem" để chặn → vẫn tự mở', [s.khongThayLienTiep, s.tuMo.ok], [1, true]);
    await page.evaluate(() => { tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', anh: 1 }]; });
    await xemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: '[5 hình ảnh]' });
    await _noiBo.choTuMoXong();
    s = trangThaiAnDaXem();
    test('2 lần liền → tạm dừng tự mở chat', [s.tuMo.ok, !!s.tamDung], [false, true]);
    const mo0 = (await daXem()).mo;
    await page.evaluate(() => { tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', anh: 1 }]; });
    await xemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: '[4 hình ảnh]' });
    await _noiBo.choTuMoXong();
    test('Đang tạm dừng → không mở nữa', [await tieuDe(), (await daXem()).mo], ['Mẹ', mo0]);
    await guiThu('/api/message/seenv2');
    test('Chặn được lần nữa → hết tạm dừng', trangThaiAnDaXem().tuMo.ok, true);

    // Ảnh thứ hai trong cùng nhóm: thanh bên lại ghi "Hình ảnh" (sau một tin khác) → vẫn là tin mới, vẫn tự mở
    // (thật: chống trùng dòng "Hình ảnh" 2 phút; test rút còn 1 giây)
    listenerNoiBo.datChongTrungAnh(1000);
    await page.evaluate(() => { tinCho['Nhóm Dự án'] = [{ ten: 'Hùng', anh: 1 }]; });
    await xemTruoc('Nhóm Dự án', { nguoi: 'Lan', chu: 'ok anh' });
    await _noiBo.choTuMoXong();
    const moTruocAnh2 = (await daXem()).mo;
    m = await xemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: 'Hình ảnh' });
    test('Ảnh thứ hai trong ngày ("Hình ảnh" lặp lại) vẫn được báo', m.map(x => x.content), ['Hình ảnh']);
    await _noiBo.choTuMoXong();
    test('… và bot tự mở để đọc (rồi quay lại đoạn chat đang mở)', [(await daXem()).mo - moTruocAnh2 >= 1, await tieuDe()], [true, 'Mẹ']);

    // Chủ nhân vừa bấm trong cửa sổ bot → bot chờ, không tự chuyển chat
    await page.evaluate(() => { window.__zbLanChamCuoi = Date.now(); tinCho['Nhóm Dự án'] = [{ ten: 'Hùng', anh: 1 }]; });
    const gui0 = (await daXem()).gui;
    const mo1 = (await daXem()).mo;
    await xemTruoc('Nhóm Dự án', { nguoi: 'Hùng', chu: '[2 hình ảnh]' });
    await _noiBo.choTuMoXong();
    test('Chủ nhân đang dùng cửa sổ bot → chưa mở', [await tieuDe(), (await daXem()).mo], ['Mẹ', mo1]);

    // Hai đoạn chat trùng tên → không mở (tránh mở nhầm)
    await page.evaluate(() => {
        window.__zbLanChamCuoi = 0;
        document.getElementById('dsHoiThoai').insertAdjacentHTML('beforeend', hoiThoaiHtml({ ten: 'Chị Hoa', chu: 'Chào em' }));
    });
    ghiConfig({ tuMoChat: true });
    await xemTruoc('Chị Hoa', { chu: '[2 hình ảnh]' });
    await _noiBo.choTuMoXong();
    test('Hai đoạn chat trùng tên → không mở', [await tieuDe(), (await daXem()).mo, (await daXem()).gui], ['Mẹ', mo1, gui0]);

    // --- Đọc bù khoảng bot vắng (docbu.js) ---
    const VANG_TU = Date.now() - 3 * 3600000;
    const VANG_DEN = Date.now() - 10 * 60000;
    await page.evaluate(({ tu, den }) => {
        khongGuiDaXem.length = 0;
        // Mọi đoạn chat có tin cuối 5 ngày trước, trừ Lớp 12A (1 giờ trước, còn tin chưa đọc)
        for (const m of document.querySelectorAll('.msg-item')) datNhanGio(m.querySelector('.conv-item-title__name').textContent.trim(), '5', 'STR_DAY');
        datNhanGio('Lớp 12A', '1', 'STR_HOURS');
        danhDauChuaDoc('Lớp 12A');
        const P = 60000;
        lichSuCu['Lớp 12A'] = [
            { ten: 'Cô Lan', chu: 'Tin trước khi bot tắt 1', guiLuc: tu - 120 * P },
            { ten: 'Cô Lan', chu: 'Tin trước khi bot tắt 2', guiLuc: tu - 60 * P },
            { ten: 'Cô Lan', chu: 'Đọc bù 1: thứ 7 kiểm tra 15 phút', guiLuc: tu + 10 * P },
            { ten: 'Hùng', dName: 'Hùng', chu: 'Đọc bù 2: nhớ mang máy tính', guiLuc: tu + 20 * P },
            { ten: 'Cô Lan', anh: 1, guiLuc: tu + 30 * P },
            { ten: 'Cô Lan', chu: 'Đọc bù 3', guiLuc: tu + 40 * P },
            { ten: 'Hùng', chu: 'Đọc bù 4', guiLuc: tu + 50 * P },
            { ten: 'Cô Lan', file: { ten: 'Lich thi HK1.pdf', size: '120 KB' }, guiLuc: tu + 60 * P },
            { ten: 'Cô Lan', chu: 'Đọc bù 5', guiLuc: tu + 70 * P },
            { ten: 'Hùng', chu: 'Đọc bù 6', guiLuc: tu + 80 * P },
            { ten: 'Cô Lan', chu: 'Đọc bù 7', guiLuc: den - 5 * P },
            { ten: 'Cô Lan', chu: 'Tin sau khi bot chạy lại', guiLuc: den + 2 * P }
        ];
    }, { tu: VANG_TU, den: VANG_DEN });
    const anhTruocBu = fileDaLuu().filter(f => f.includes('_anh_')).length;
    const chanTruocBu = trangThaiAnDaXem().tong;
    const kqBu = await docBuKhoangVang({ tu: VANG_TU, den: VANG_DEN });
    test('Đọc bù: chỉ mở đoạn chat có tin sau lúc bot tắt (theo nhãn giờ ở thanh bên)', kqBu?.chat.map(c => c.ten), ['Lớp 12A']);
    test('Đọc bù: cuộn lên tải tin cũ, chép đủ 9 tin trong khoảng vắng', kqBu?.soTin, 9);
    const daBu = kho.timTin({ doanChat: 'Lớp 12A', tu: VANG_TU, den: VANG_DEN, gioiHan: 50 }).tin;
    test('… vào kho với nguồn "đọc bù", đúng người gửi',
        [daBu.length, daBu.every(t => t.nguon === 'doc_bu'), daBu.find(t => t.noiDung.startsWith('Đọc bù 2'))?.nguoiGui], [9, true, 'Hùng']);
    test('… tin trước lúc bot tắt / sau lúc bot chạy lại không chép', [kho.timTin({ tuKhoa: 'truoc khi bot tat' }).tong, kho.timTin({ tuKhoa: 'sau khi bot chay lai' }).tong], [0, 0]);
    test('… đọc ảnh gửi trong khoảng vắng', fileDaLuu().filter(f => f.includes('_anh_')).length - anhTruocBu, 1);
    test('… tải file gửi trong khoảng vắng', fileDaLuu().some(f => f.endsWith('Lich thi HK1.pdf')), true);
    test('… "đã xem" khi mở bị chặn', trangThaiAnDaXem().tong > chanTruocBu, true);
    test('… xong quay lại đoạn chat đang mở trước đó', await tieuDe(), 'Mẹ');
    test('… ghi lại lần đọc bù cho trợ lý / bản tin', kho.docBuTrong(VANG_TU, VANG_DEN)[0]?.soTin, 9);
    const kqBu2 = await docBuKhoangVang({ tu: VANG_TU, den: VANG_DEN });
    test('Đọc bù lần nữa → không chép trùng', kqBu2?.soTin, 0);

    // Kho đang giữ bản bị cắt "…" (thanh bên / log cũ) của một tin trong khoảng → đọc bù thay bằng bản đủ
    const DU_8 = 'Đọc bù 8: tối nay họp nhóm lúc 8 giờ ở thư viện tầng 2, mang laptop';
    await page.evaluate(({ tu, chu }) => {
        const ls = lichSuCu['Lớp 12A'];
        ls.splice(ls.findIndex(o => o.chu === 'Đọc bù 6') + 1, 0, { ten: 'Hùng', dName: 'Hùng', chu, guiLuc: tu + 85 * 60000 });
    }, { tu: VANG_TU, chu: DU_8 });
    const maCat8 = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Hùng', content: 'Đọc bù 8: tối nay họp nhóm…', kind: 'conv', guiLuc: VANG_TU + 85 * 60000 });
    const kqBu3 = await docBuKhoangVang({ tu: VANG_TU, den: VANG_DEN });
    test('Đọc bù: tin trong kho bị cắt "…" → thay bằng bản đủ, không chép thêm',
        [kqBu3?.soTin, kqBu3?.soSua, kho.layTin(maCat8)?.noiDung, kho.layTin(maCat8)?.biCat, kho.timTin({ tuKhoa: 'thu vien tang 2' }).tong], [0, 1, DU_8, false, 1]);

    // --- Đọc đủ tin bị cắt ở đoạn chat đang đóng (docdu.js + pipeline.js) ---
    const { handleMessage } = await import('../src/pipeline.js');
    const { _noiBo: docDuNoiBo, docDuTinKho } = await import('../src/docdu.js');
    const { xuLyThuHoi } = await import('../src/thuhoi.js');
    const { getHistory } = await import('../src/history.js');
    docDuNoiBo.datGop(300);
    const DAI = 'Cả lớp chú ý: thứ 6 tuần này kiểm tra 1 tiết môn Sử, ôn từ bài 5 đến bài 9, mang theo bút chì và máy tính cầm tay';
    await page.evaluate((chu) => { tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', dName: 'Cô Lan', chu }]; window.__zbLanChamCuoi = 0; }, DAI);
    const chanTruocDu = trangThaiAnDaXem().tong;
    m = await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: 'Cả lớp chú ý: thứ 6 tuần này kiểm…' })), 900);
    test('Thanh bên: dòng xem trước bị cắt → tin "conv" kết thúc "…"', m.map(x => [x.kind, x.content.endsWith('…')]), [['conv', true]]);
    const t0 = Date.now();
    await handleMessage(m[0]);
    const daDu = kho.timTin({ doanChat: 'Lớp 12A', tuKhoa: 'but chi may tinh cam tay' }).tin;
    test('Đọc đủ: pipeline chờ bot mở chat → kho có bản đủ, hết dấu bị cắt', [daDu.length, daDu[0]?.noiDung, daDu[0]?.biCat, daDu[0]?.nguon], [1, DAI, false, 'zalo']);
    test('… chờ không quá lâu', Date.now() - t0 < 15000, true);
    await _noiBo.choTuMoXong();   // bot quay về chỗ cũ sau khi đã trả bản đủ
    test('… "đã xem" khi mở bị chặn, xong quay lại đoạn chat đang mở', [trangThaiAnDaXem().tong > chanTruocDu, await tieuDe()], [true, 'Mẹ']);

    // Tin cũ trong kho còn bị cắt → trợ lý (lệnh doc_du_tin) lấy bản đủ
    const DAI2 = 'Nhắc lại: nộp bản thảo dự án trước 21 giờ thứ 5, gửi file Word qua email của cô';
    await page.evaluate((chu) => { tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', dName: 'Cô Lan', chu }]; }, DAI2);
    const maCu = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Cô Lan', content: 'Nhắc lại: nộp bản thảo dự án…', kind: 'conv', guiLuc: Date.now() });
    const kqTL = await docDuTinKho(maCu, { choMs: 15000 });
    test('Trợ lý đọc đủ tin cũ bị cắt', [kqTL.ok, kqTL.noiDung, kho.layTin(maCu).biCat], [true, DAI2, false]);
    await _noiBo.choTuMoXong();

    // Tin bị cắt vừa gửi tới ở thanh bên rồi bị thu hồi ngay trong lúc chờ đọc đủ → huỷ chờ, không mở chat, không AI/báo động, giữ bản cắt + thu hồi
    docDuNoiBo.datGop(1500);
    thuHoi.length = 0;
    const moTruocTH = (await daXem()).mo;
    m = await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: 'Lịch đổi tiết ngoại khóa sáng mai các…' })), 900);
    const tThuHoi0 = Date.now();
    const choPipelineTH = handleMessage(m[0]);
    await nghi(120);
    await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: 'Tin nhắn đã được thu hồi' })), 900);
    const kqTH = thuHoi.length ? xuLyThuHoi(thuHoi.at(-1)) : { tin: [] };
    const qdTH = await choPipelineTH;
    const matMs = Date.now() - tThuHoi0;
    await nghi(500);   // đợi qua gopMs còn lại nếu timer chưa huỷ → xác minh docdu không mở chat
    const tinCatTH = kho.timTin({ doanChat: 'Lớp 12A', tuKhoa: 'lich doi tiet ngoai khoa' }).tin[0];
    const histTH = getHistory().messages.find(x => x.content === 'Lịch đổi tiết ngoại khóa sáng mai các…');
    const kqDocLaiTH = await docDuTinKho(tinCatTH?.ma);
    test('Tin bị cắt + thu hồi lúc đang chờ: huỷ đọc đủ sớm, không mở chat, không báo động',
        [kqTH.tin.length, qdTH.recalled, qdTH.alerted, matMs < 1600, (await daXem()).mo - moTruocTH],
        [1, true, false, true, 0]);
    test('… giữ nguyên bản cắt kèm dấu thu hồi trong kho + lịch sử; docDuTinKho từ chối ngay',
        [tinCatTH?.biCat, !!tinCatTH?.thuHoiLuc, !!histTH?.thuHoi, kqDocLaiTH.ok, !!kqDocLaiTH.daThuHoi, (await daXem()).mo - moTruocTH],
        [true, true, true, false, true, 0]);
    docDuNoiBo.datGop(300);

    // Tin trả lời bị cắt: trong khung chat chữ trích dẫn đứng TRƯỚC (listener không tách được) → vẫn khớp, bản đủ bỏ phần trích
    const TL_DU = '@Hùng mai 7 giờ tập trung ở cổng trường nhé, nhớ mang áo đồng phục';
    await page.evaluate((chu) => {
        tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', dName: 'Cô Lan', chu, quote: { nguoi: 'Hùng', chu: 'Cô ơi mai mấy giờ ạ', dom: 'chu', react: false } }];
    }, TL_DU);
    m = await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: '@Hùng mai 7 giờ tập trung ở cổng…' })), 900);
    await handleMessage(m[0]);
    await _noiBo.choTuMoXong();
    const tlDu = kho.timTin({ doanChat: 'Lớp 12A', tuKhoa: 'ao dong phuc' }).tin[0];
    test('Đọc đủ tin trả lời: chữ trích dẫn đứng trước vẫn khớp, bản đủ chỉ là chữ tin trả lời', [tlDu?.noiDung, tlDu?.biCat], [TL_DU, false]);

    // Quét lại: các tin bị cắt chưa có bản đủ (vd lúc tới đã hết lượt mở) → MỘT lần mở sửa hết tin của đoạn chat đó
    const { quetLaiTinBiCat } = await import('../src/docdu.js');
    const Q1 = 'Quét lại 1: chiều nay 3 giờ họp ban cán sự tại phòng Đoàn, lớp trưởng nhớ mang sổ';
    const Q2 = 'Quét lại 2: hạn nộp tiền quỹ lớp là thứ 6, mỗi bạn 50 nghìn, nộp cho thủ quỹ';
    await page.evaluate(([a, b]) => { tinCho['Lớp 12A'] = [{ ten: 'Cô Lan', dName: 'Cô Lan', chu: a }, { ten: 'Hùng', dName: 'Hùng', chu: b }]; window.__zbLanChamCuoi = 0; }, [Q1, Q2]);
    const maQ1 = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Cô Lan', content: 'Quét lại 1: chiều nay 3 giờ họp ban…', kind: 'conv', guiLuc: Date.now() - 60000 });
    const maQ2 = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Hùng', content: 'Quét lại 2: hạn nộp tiền quỹ lớp là…', kind: 'conv', guiLuc: Date.now() - 30000 });
    const moTruocQ = (await daXem()).mo;
    const kqQ = await quetLaiTinBiCat();
    await _noiBo.choTuMoXong();
    // mo đếm cả lần bấm quay về chat cũ: 1 lần mở + 1 lần quay về = 2
    test('Quét lại tin bị cắt: một lần mở, sửa cả 2 tin', [kqQ.chat, kho.layTin(maQ1).noiDung, kho.layTin(maQ2).noiDung, (await daXem()).mo - moTruocQ], ['Lớp 12A', Q1, Q2, 2]);
    test('Quét lại: không còn tin bị cắt nào → không mở chat', [(await quetLaiTinBiCat()).lyDo, (await daXem()).mo - moTruocQ], ['không còn tin bị cắt cần đọc lại', 2]);
    // Mở chat vì một tin mới bị cắt → sửa kèm tin bị cắt cũ hơn của cùng chat đang có trong khung
    const K_CU = 'Sửa kèm: tin cũ bị cắt từ trước về lịch trực nhật tuần sau của tổ 3';
    const K_MOI = 'Sửa kèm: tin mới nhắc cả lớp đọc trước bài 12 trang 45 sách giáo khoa';
    await page.evaluate(([a, b]) => { tinCho['Lớp 12A'] = [{ ten: 'Hùng', dName: 'Hùng', chu: a }, { ten: 'Cô Lan', dName: 'Cô Lan', chu: b }]; }, [K_CU, K_MOI]);
    const maKCu = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Hùng', content: 'Sửa kèm: tin cũ bị cắt từ trước về…', kind: 'conv', guiLuc: Date.now() - 1000 });
    m = await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: 'Sửa kèm: tin mới nhắc cả lớp đọc trước…' })), 900);
    await handleMessage(m[0]);
    await _noiBo.choTuMoXong();
    test('Đọc đủ: sửa kèm tin bị cắt cũ hơn của cùng chat (không tốn thêm lượt mở)',
        [kho.layTin(maKCu).noiDung, kho.timTin({ doanChat: 'Lớp 12A', tuKhoa: 'sach giao khoa' }).tin[0]?.noiDung], [K_CU, K_MOI]);

    await page.evaluate(() => { window.__zbLanChamCuoi = Date.now(); });
    kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: true, nguoiGui: 'Cô Lan', content: 'Một tin khác bị cắt…', kind: 'conv', guiLuc: Date.now() });
    test('Quét lại: Chủ nhân đang dùng cửa sổ bot → không mở', (await quetLaiTinBiCat()).lyDo, 'Chủ nhân đang dùng cửa sổ Zalo của bot');
    await page.evaluate(() => { window.__zbLanChamCuoi = 0; });

    // Tin bình chọn hệ thống ở thanh bên ("X tham gia cuộc bình…"): không bị gán nhầm nguoiGui = tên nhóm & gộp doc_du_tin 1 lần mở
    const { docDuNhieuTinKho } = await import('../src/docdu.js');
    docDuNoiBo.xoaNhoThu();
    m = await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: '', chu: 'Bạn An tham gia cuộc bình…' })), 900);
    test('Thanh bên tin sự kiện bình chọn: giữ isGroup=true, nguoiGui không bị điền thành tên nhóm',
        [m[0]?.isGroup, m[0]?.nguoiGui], [true, '']);

    const VOTE_1 = 'Bạn An đã tham gia cuộc bình chọn Chốt áo lớp 12A';
    const VOTE_2 = 'Bạn Bình tham gia cuộc bình chọn Chốt áo lớp 12A';
    await page.evaluate(([v1, v2]) => {
        tinCho['Lớp 12A'] = [
            { ten: 'Bí thư', dName: 'Bí thư', poll: { cauHoi: 'Chốt áo lớp 12A?', luaChon: ['Mẫu xanh (12 phiếu)', 'Mẫu đen (8 phiếu)'] } },
            { ten: '', dName: '', chu: v1 },
            { ten: '', dName: '', chu: v2 }
        ];
    }, [VOTE_1, VOTE_2]);
    // Giả lập đúng các dòng cũ bị lưu nhầm nguoiGui = tên nhóm & isGroup = false như trong kho thực tế
    const maP1 = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: false, nguoiGui: 'Lớp 12A', content: 'Bạn An tham gia cuộc bình…', kind: 'conv', guiLuc: Date.now() - 2000 });
    const maP2 = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: false, nguoiGui: 'Lớp 12A', content: 'Bạn Bình tham gia cuộc bình…', kind: 'conv', guiLuc: Date.now() - 1000 });
    const maP3 = kho.luuTin({ sender: 'Lớp 12A', groupName: 'Lớp 12A', isGroup: false, nguoiGui: 'Lớp 12A', content: 'Bạn Chi tham gia cuộc bình…', kind: 'conv', guiLuc: Date.now() });
    const moTruocPoll = (await daXem()).mo;
    const kqBatchPoll = await docDuNhieuTinKho([maP1, maP2, maP3], { choMs: 15000 });
    const kqRetryP3 = await docDuTinKho(maP3, { choMs: 15000 });
    await _noiBo.choTuMoXong();
    const moSauPoll = (await daXem()).mo - moTruocPoll;
    test('docDuNhieuTinKho + docDuTinKho: mở nhóm ĐÚNG 1 lần (2 lần bấm = vào + ra), sửa bản đủ & trả kèm thẻ bình chọn',
        [
            moSauPoll,
            kho.layTin(maP1).noiDung,
            kho.layTin(maP2).noiDung,
            kqBatchPoll[2]?.ok,
            kqRetryP3.ok,
            Boolean(kqRetryP3.binhChon?.some(s => s.includes('Chốt áo lớp 12A?')))
        ],
        [2, VOTE_1, VOTE_2, false, false, true]);

    // Công tắc tắt → không mở chat, xử lý bằng bản bị cắt
    ghiConfig({ docDuTinBiCat: false });
    const mo2 = (await daXem()).mo;
    m = await sau(() => page.evaluate(() => doiXemTruoc('Lớp 12A', { nguoi: 'Cô Lan', chu: 'Thông báo mới về lịch học bù vào…' })), 900);
    await handleMessage(m[0]);
    test('Công tắc "Đọc đủ tin bị cắt" tắt → không mở chat', [(await daXem()).mo, kho.timTin({ tuKhoa: 'lich hoc bu vao' }).tin[0]?.biCat], [mo2, true]);
} finally {
    await browser.close();
}

ketThuc();
