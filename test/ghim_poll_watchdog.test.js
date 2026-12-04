import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import { taoBoTest } from './helper.js';

/**
 * Kiểm thử 3 tính năng mới:
 * 1. Bắt Tin Ghim (Pinned) & Bình chọn (Poll) trong nhóm
 * 2. Lọc media, file trêu chọc / meme / không quan trọng vào nhóm Rác
 * 3. Tự giám sát khi Zalo Web đổi giao diện (DOM Watchdog)
 */

process.env.ZALOBOT_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-data-ghim-poll-'));
process.env.ZALOBOT_CONFIG = path.join(process.env.ZALOBOT_DATA_DIR, 'config.json');
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ai: { enabled: false }, reminders: { enabled: false },
    autoSchedule: { enabled: true, scheduleFromText: true },
    khoFile: { enabled: true, maxMB: 50, docAnhBangGLM: false }
}));

const { startMessageListener } = await import('../src/listener.js');
const { kiemTraSucKhoeDOM, layBaoCaoDOMWatchdog } = await import('../src/domwatchdog.js');
const { phanTichFileDua } = await import('../src/tinhieudua.js');
const { ghiNhan, timFile, thongKeFile, lapChiMuc } = await import('../src/khofile.js');
const { moKho } = await import('../src/kho.js');
const { bus } = await import('../src/bus.js');
const { chromium } = createRequire(import.meta.url)('playwright');

const { test, ketThuc } = taoBoTest('Tin Ghim, Bình chọn (Poll), Lọc Rác & DOM Watchdog');
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const nghi = ms => new Promise(r => setTimeout(r, ms));

let browser = null;
for (const channel of [...new Set([process.env.BROWSER_CHANNEL, undefined, 'msedge'])]) {
    try {
        browser = await chromium.launch({ channel, headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND'] });
        break;
    } catch { /* thử kênh khác */ }
}
if (!browser) {
    console.log('  ⏭️  Không mở được trình duyệt — bỏ qua test Playwright');
    process.exit(0);
}

try {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(pathToFileURL(path.join(__dirname, 'zalo_mau.html')).href);
    await page.waitForFunction(() => window.__sanSang === true);

    // ========================================================
    // 1. DOM WATCHDOG (Tự giám sát khi Zalo Web đổi giao diện)
    // ========================================================
    console.log('\n── 1. DOM Watchdog');
    const healthReport = await kiemTraSucKhoeDOM(page);
    test('DOM Watchdog trên trang Zalo mẫu đạt điểm cao (>= 80%)', healthReport.diem >= 80, true);
    test('DOM Watchdog xác nhận trạng thái ok', healthReport.trangThai, 'ok');
    test('DOM Watchdog không thiếu bộ chọn trọng yếu nào', healthReport.thieuTrongYeu.length, 0);

    // Thử phá huỷ một bộ chọn trọng yếu (giả lập Zalo đổi class)
    await page.evaluate(() => {
        const header = document.getElementById('tieuDe');
        if (header) {
            header.setAttribute('id', 'tieuDe_doi_class_moi');
            header.className = 'zalo_random_class_xyz';
        }
    });
    const brokenReport = await kiemTraSucKhoeDOM(page);
    test('Khi mất bộ chọn tieuDe -> trạng thái chuyển sang dom_changed', brokenReport.trangThai, 'dom_changed');
    test('Danh sách thiếu bộ chọn trọng yếu có tieuDe', brokenReport.thieuTrongYeu.includes('tieuDe'), true);
    test('Có thông điệp cảnh báo nhắc chạy npm run soi-zalo', brokenReport.canhBao.includes('soi-zalo'), true);

    // Khôi phục lại tieuDe
    await page.evaluate(() => {
        const header = document.getElementById('tieuDe_doi_class_moi');
        if (header) {
            header.setAttribute('id', 'tieuDe');
            header.className = 'header-title flx flx-al-c flex-1';
        }
    });
    const restoredReport = await kiemTraSucKhoeDOM(page);
    test('Sau khi khôi phục bộ chọn -> trạng thái trở lại ok', restoredReport.trangThai, 'ok');

    // Màn hình chào khi chưa mở đoạn chat nào (còn danh sách hội thoại nhưng chưa có tieuDe/khungTinNhan/tinNhan)
    await page.evaluate(() => {
        const chatPane = document.getElementById('chatViewContainer');
        window.__bakWatchdog = chatPane ? [chatPane, chatPane.parentNode, chatPane.nextSibling] : null;
        chatPane?.remove();
    });
    const welcomeReport = await kiemTraSucKhoeDOM(page);
    test('Mất cả 3 phần khung chat khi còn danh sách hội thoại → chua_mo_chat (không báo giả dom_changed)',
        [welcomeReport.trangThai, welcomeReport.ok, welcomeReport.canhBao],
        ['chua_mo_chat', true, '']);
    await page.evaluate(() => {
        if (window.__bakWatchdog) {
            const [el, p, next] = window.__bakWatchdog;
            if (p && !el.isConnected) p.insertBefore(el, next || null);
        }
        delete window.__bakWatchdog;
    });
    test('Khôi phục khung chat sau trạng thái chua_mo_chat -> ok', (await kiemTraSucKhoeDOM(page)).trangThai, 'ok');

    // ========================================================
    // 2. BẮT TIN GHIM (PINNED) VÀ BÌNH CHỌN (POLL)
    // ========================================================
    console.log('\n── 2. Tin Ghim (Pinned) & Bình chọn (Poll)');
    const nhan = [];
    await startMessageListener(page, (msg) => { nhan.push(msg); });

    async function sau(thaoTac, cho = 500) {
        const truoc = nhan.length;
        await thaoTac();
        await nghi(cho);
        return nhan.slice(truoc);
    }

    // 2.1. Đổi nội dung thanh ghim đầu nhóm (Pin bar)
    let m = await sau(() => page.evaluate(() => {
        window.doiGhim('Thông báo: Lịch thi chuyển sang thứ 2 tuần sau ngày 23/11 lúc 8h', 'Cô Lan');
    }), 800);
    test('Thanh ghim đầu nhóm cập nhật -> nhận được tin ghim', m.length >= 1, true);
    const tinGhim = m.find(x => x.isPinned);
    test('Tin ghim có isPinned = true', !!tinGhim, true);
    test('Nội dung tin ghim giữ nguyên tiền tố ghim', tinGhim?.content?.includes('Lịch thi chuyển sang thứ 2'), true);
    test('Người gửi của tin ghim đúng là Cô Lan', tinGhim?.nguoiGui, 'Cô Lan');

    // 2.2. Bắt thẻ tin được ghim trong chat
    m = await sau(() => page.evaluate(() => {
        return window.themTin({
            ten: 'Cô Lan',
            chu: 'Nhắc lại cả lớp mang đồng phục khi thi',
            isPinned: true
        });
    }), 600);
    test('Tin nhắn đánh dấu ghim trong khung chat -> isPinned = true', m[0]?.isPinned, true);

    // 2.3. Bắt thẻ khảo sát / bình chọn (Poll) trong nhóm
    m = await sau(() => page.evaluate(() => {
        return window.themTin({
            ten: 'Bí thư',
            poll: {
                cauHoi: 'Chốt ngày đi dã ngoại cuối kỳ?',
                luaChon: ['Thứ 7 ngày 21/11 (18 phiếu - Đã chốt)', 'Chủ nhật ngày 22/11 (5 phiếu)'],
                trangThai: 'Đã chốt kết quả',
                daChot: true
            }
        });
    }), 600);
    test('Bắt được thẻ bình chọn (Poll) -> kind = poll', m[0]?.kind, 'poll');
    test('Dữ liệu poll có câu hỏi và các lựa chọn', m[0]?.poll?.cauHoi, 'Chốt ngày đi dã ngoại cuối kỳ?');
    test('Poll nhận diện đúng trạng thái daChot = true', m[0]?.poll?.daChot, true);
    test('Nội dung tin bình chọn format rõ ràng kèm phương án', m[0]?.content?.includes('Thứ 7 ngày 21/11'), true);

    // ========================================================
    // 3. LỌC ẢNH / VIDEO / FILE TRÊU CHỌC / MEME VÀO NHÓM RÁC
    // ========================================================
    console.log('\n── 3. Lọc Media & File Rác / Trêu chọc');

    // 3.1. Phân tích qua phanTichFileDua
    const f1 = phanTichFileDua({ tenFile: 'so_do_chia_tai_san_10_ty.docx' });
    test('Tên file phóng đại 10 tỷ -> laRac = true', [f1.laRac, f1.loai], [true, 'meme']);

    const f2 = phanTichFileDua({ tenFile: 'troi_mua_nghi_hoc.pdf' });
    test('Tên file trời mưa nghỉ học -> laRac = true', f2.laRac, true);

    const f3 = phanTichFileDua({
        tenFile: 'anh_123.jpg',
        textKem: 'Haha xem cái ảnh dìm này đi cười xỉu luôn 🤡🤣'
    });
    test('Ảnh kèm lời nhắn troll cười cợt -> laRac = true', f3.laRac, true);

    const f4 = phanTichFileDua({
        tenFile: 'de_cuong_on_tap.pdf',
        textKem: 'Haha đùa tí thôi chứ mai nộp bài tập này thật đó nhớ làm nhé 😂'
    });
    test('Lời nhắn đùa nhưng có "quay xe" sang nộp bài thật -> laRac = false (bảo vệ lịch thật)', f4.laRac, false);

    // 3.2. Phân loại trong Kho file (khofile.js)
    moKho();
    const filesDir = path.join(process.env.ZALOBOT_DATA_DIR, 'files', '2026-11');
    fs.mkdirSync(filesDir, { recursive: true });

    // Tạo 1 file bình thường và 1 file rác
    const duongThat = path.join(filesDir, 'Lich_thi_HK1.txt');
    fs.writeFileSync(duongThat, 'Lịch thi học kỳ 1 môn Toán ngày 20/11/2026 lúc 8h sáng phòng A201', 'utf-8');
    const maThat = ghiNhan({ duong: duongThat, nguon: 'zalo', ten: 'Lich_thi_HK1.txt' });

    const duongRac = path.join(filesDir, 'ban_giao_gia_tai_10_ty.docx');
    fs.writeFileSync(duongRac, 'File chia tài sản gia tộc trêu nhau haha', 'utf-8');
    const maRac = ghiNhan({ duong: duongRac, nguon: 'zalo', ten: 'ban_giao_gia_tai_10_ty.docx' });

    // Chạy lập chỉ mục
    await lapChiMuc({ toiDa: 10 });

    const d = moKho();
    const rowThat = d.prepare('SELECT * FROM file WHERE id = ?').get(maThat);
    const rowRac = d.prepare('SELECT * FROM file WHERE id = ?').get(maRac);

    test('File nghiêm túc được xử lý bình thường (trang_thai != rac)', rowThat.trang_thai !== 'rac', true);
    test('File trêu chọc được tự động chuyển vào nhóm rác (trang_thai = rac)', rowRac.trang_thai, 'rac');
    test('Loại file rác được gán là meme', rowRac.loai, 'meme');

    // Kiểm tra tìm kiếm trong timFile
    const timMacDinh = timFile({ tuKhoa: '' });
    test('timFile mặc định loại bỏ file rác', timMacDinh.file.some(f => f.ma === maRac), false);
    test('timFile mặc định vẫn thấy file nghiêm túc', timMacDinh.file.some(f => f.ma === maThat), true);

    const timCoRac = timFile({ tuKhoa: '', baoGomRac: true });
    test('timFile khi bật baoGomRac = true thì tìm thấy cả file rác', timCoRac.file.some(f => f.ma === maRac), true);

    const timChiRac = timFile({ trangThai: 'rac' });
    test('timFile lọc riêng trangThai = rac trả về đúng file rác', timChiRac.file.every(f => f.trangThai === 'rac'), true);

    const stats = thongKeFile();
    test('thongKeFile có thống kê số lượng file rac', stats.rac >= 1, true);

    ketThuc();
} finally {
    if (browser) await browser.close();
    try { fs.rmSync(process.env.ZALOBOT_DATA_DIR, { recursive: true, force: true }); } catch {}
}
