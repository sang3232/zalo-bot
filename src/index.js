// Nạp .env TRƯỚC mọi module khác (một số module đọc biến môi trường ngay khi được import)
import './env.js';
import fs from 'fs';
import path from 'path';
import { exec } from 'child_process';
import { APP_ROOT, getHomeDir } from './paths.js';
import { initBrowser } from './browser.js';
import { checkLoginStatus, waitForLogin } from './auth.js';
import { startMessageListener } from './listener.js';
import { ganTrang, khoiDongLichTuDong, docAnhMyDocumentsBoLo, xepHang } from './autoplan.js';
import { batDauNhacLich } from './reminders.js';
import { khoiDongSoanViec } from './soanviec.js';
import { khoiDongGhiNho } from './ghinho.js';
import { khoiDongKho, batDauPhien, ketThucPhien } from './kho.js';
import { nhapTuAppLog } from './aiusage.js';
import { khoiDongKhoFile } from './khofile.js';
import { khoiDongBanTin } from './bantin.js';
import { khoiDongDOMWatchdog, dungDOMWatchdog, layBaoCaoDOMWatchdog } from './domwatchdog.js';
import { batDauCanhPhien, dungCanhPhien, baoCanQuetQR, baoDaKetNoiLai } from './canhphien.js';
import { khoiDongGiamSatMang, dungGiamSatMang, ganTrangMang, goTrangMang, baoDangMatKetNoi, baoDaKetNoiZalo, layTrangThaiMang, quanSatMangTrang, thoiGianChoDong } from './ketnoimang.js';
import { datHamKhoiDongLai, batDauLichKhoiDongLai } from './khoidonglai.js';
import { khoiDongNgayLe } from './ngayle.js';
import { khoiDongTuDongXoaSuKien } from './sukien.js';
import { khoiDongOnThi } from './onthi.js';
import { khoiDongDonLoiNhac } from './tracnghiem.js';
import { loadConfig } from './filter.js';
import { handleMessage } from './pipeline.js';
import { xuLyThuHoi } from './thuhoi.js';
import { coTheTuMo } from './andaxem.js';
import { docBuKhoangVang, docBuSauKhiVang } from './docbu.js';
import { khoiDongQuetLai } from './docdu.js';
import { ganTrangTietKiem } from './tietkiem.js';
import { getAiStatus } from './ai.js';
import { khoiDongLocalAi, dungLocalAi } from './localai.js';
import { startServer } from './server.js';
import { bus } from './bus.js';
import { logger } from './logger.js';

// Tham số dòng lệnh: --headless=true|false, --ui-only (chỉ giao diện, không mở Zalo), --open (mở trình duyệt)
const args = process.argv.slice(2);
const headlessArg = args.find(a => a.startsWith('--headless='));
let isHeadless = process.env.HEADLESS === 'true';
if (headlessArg) {
    isHeadless = headlessArg.split('=')[1] === 'true';
}
const uiOnly = args.includes('--ui-only');
const openUi = args.includes('--open');
const UI_PORT = Number(process.env.UI_PORT) || 3939;
// Mã thoát riêng khi bot đã chạy ở cửa sổ khác (start-zalobot.bat dựa vào mã này để không tự khởi động lại)
const EXIT_ALREADY_RUNNING = 2;

console.log(`
╔══════════════════════════════════════════════════════════════╗
║              ZALO WEB EMERGENCY MONITOR                      ║
║   Theo dõi Zalo · Báo động tin khẩn · Lịch & công việc       ║
╚══════════════════════════════════════════════════════════════╝
`);

// FIX: Số lần thử reconnect tối đa
const MAX_RETRIES = 10;
const RETRY_DELAY_MS = 5000;
// Lỗi mạng (đổi Wi-Fi, mất mạng, 30/10): chờ mạng giãn dần, KHÔNG tính vào MAX_RETRIES
const LOI_MANG = /ERR_NETWORK_CHANGED|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_IO_SUSPENDED|ERR_ADDRESS_UNREACHABLE|ERR_CONNECTION_(?:RESET|REFUSED|TIMED_OUT|CLOSED|ABORTED)|ERR_TIMED_OUT|ERR_PROXY_CONNECTION_FAILED/;
const CHO_MANG_MS = [10000, 20000, 40000, 60000, 120000, 300000];
const HEARTBEAT_MS = 60000;
const HEARTBEAT_TIMEOUT_MS = 15000;

const botStatus = { state: 'starting', detail: '', since: Date.now() };
function setBotStatus(state, detail = '') {
    Object.assign(botStatus, { state, detail, since: Date.now(), domHealth: layBaoCaoDOMWatchdog(), mang: layTrangThaiMang() });
    bus.emit('status', { ...botStatus });
}

async function main() {
    const homeDir = getHomeDir();
    logger.info(`📁 Thư mục dữ liệu (ZALOBOT_HOME): ${homeDir}`);
    const relHome = path.relative(APP_ROOT, path.resolve(homeDir));
    const ngoaiRepo = !!relHome && (relHome.startsWith('..') || path.isAbsolute(relHome));
    if (ngoaiRepo) {
        const legacyData = path.join(APP_ROOT, 'data');
        const legacyUser = path.join(APP_ROOT, 'user_data');
        if ((fs.existsSync(legacyData) && !fs.existsSync(path.join(homeDir, 'data', 'kho.sqlite')))
            || (fs.existsSync(legacyUser) && !fs.existsSync(path.join(homeDir, 'user_data')))) {
            logger.warn('Phát hiện dữ liệu cũ còn trong thư mục mã nguồn — chạy `npm run migrate-data` để chuyển sang ZALOBOT_HOME.');
        }
    }
    const config = loadConfig();
    const ai = getAiStatus(config);
    logger.info(`Từ khóa khẩn cấp  : ${config.urgentKeywords?.length || 0} từ khóa`);
    logger.info(`Người gửi VIP     : ${config.vipSenders?.join(', ') || 'Chưa thiết lập'}`);
    logger.info(`Phân tích AI      : ${!ai.enabled ? 'Tắt' : ai.hasKey ? `Bật (${ai.model})` : 'Bật nhưng chưa có API key OpenRouter → dùng bộ lọc từ khóa'}`);
    logger.info(`Thời gian Cooldown: ${config.cooldownMinutes ?? 3} phút`);

    let browserContext = null;
    let page = null;
    let retryCount = 0;
    let heartbeatTimer = null;
    // FIX: Mỗi phiên trình duyệt có một "thế hệ" riêng. Handler close/crash/heartbeat của phiên cũ
    //      bị bỏ qua, nên việc đóng browser cũ không kích hoạt thêm một lượt reconnect nữa.
    let generation = 0;
    let reconnecting = false;
    let shuttingDown = false;
    let trinhDuyetBatDauLuc = 0;   // lúc mở trình duyệt hiện tại (src/khoidonglai.js: chạy liền 7 ngày thì mở lại)
    let tinCuoiLuc = 0;            // lúc có tin gần nhất (không khởi động lại trình duyệt khi vừa có tin)

    // FIX: Đăng ký ngay từ đầu (Ctrl+C trong lúc chờ quét QR / đang reconnect vẫn đóng trình duyệt an toàn)
    const thoatAnToan = async (tinHieu) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logger.info(`Đang đóng trình duyệt và dừng bot an toàn (${tinHieu})...`);
        dungGiamSatMang();
        ketThucPhien('tắt bot');
        await dungLocalAi().catch(() => {});
        await teardown();
        process.exit(0);
    };
    process.on('SIGINT', () => { thoatAnToan('SIGINT'); });
    process.on('SIGTERM', () => { thoatAnToan('SIGTERM'); });
    process.on('SIGHUP', () => { thoatAnToan('SIGHUP'); });
    process.on('exit', () => { ketThucPhien('bot thoát'); });

    // FIX: Bắt lỗi unhandled để bot không chết yên lặng
    process.on('unhandledRejection', (reason) => {
        logger.error('⚠️ Lỗi không xử lý (Unhandled Rejection):', String(reason));
    });

    process.on('uncaughtException', (err) => {
        logger.error('⚠️ Lỗi nghiêm trọng (Uncaught Exception):', err.message);
    });

    // Giao diện quản lý — chỉ mở trên chính máy này (127.0.0.1)
    try {
        await startServer({
            port: UI_PORT,
            getBotStatus: () => ({ ...botStatus, mang: layTrangThaiMang() }),
            onTestMessage: (msg) => handleMessage({ ...msg, isTest: true })
        });
    } catch (e) {
        if (e.code === 'EADDRINUSE') {
            logger.error(`Cổng ${UI_PORT} đang được dùng — có thể bot đã chạy ở một cửa sổ khác. Mở http://127.0.0.1:${UI_PORT}/ để xem.`);
            process.exit(EXIT_ALREADY_RUNNING);
        }
        throw e;
    }
    const uiUrl = `http://127.0.0.1:${UI_PORT}/`;
    logger.info(`🖥️  Giao diện quản lý: ${uiUrl}`);
    if (openUi && process.platform === 'win32') {
        exec(`start "" "${uiUrl}"`);
    }

    // Kho tin nhắn lâu dài (lần đầu nạp tin cũ từ lịch sử + log) — trợ lý tra cứu tin theo khoảng thời gian
    try {
        khoiDongKho({ giuNgay: config.kho?.giuNgay });
        nhapTuAppLog();
        khoiDongKhoFile();
        khoiDongBanTin();
        await khoiDongLocalAi();
    } catch (e) {
        logger.error('[Kho] Không mở được kho tin nhắn — bot vẫn chạy, trợ lý không tra được tin', e.message);
    }

    // Nhắc lịch + hộp file thả tay chạy độc lập với Zalo Web (Zalo rớt mạng / --ui-only vẫn nhắc đúng giờ)
    batDauNhacLich();
    khoiDongLichTuDong();
    khoiDongSoanViec();   // soạn chi tiết cho công việc tạo từ Zalo (việc cần làm, nguồn, thông tin từ tài liệu, gộp việc trùng)
    khoiDongGhiNho();     // sổ ghi nhớ từng đoạn chat (tóm tắt, việc đang mở, lưu ý khi xét tin khẩn)
    khoiDongNgayLe();     // tự thêm các ngày lễ trong năm vào lịch theo vị trí của bạn (làm gợi ý cho AI)
    khoiDongTuDongXoaSuKien(); // tự động quét và xoá sự kiện đã kết thúc
    try {
        khoiDongOnThi();       // Góc ôn thi: nhắc ôn nhanh, dọn câu hỏi / việc ôn sau hôm thi
        khoiDongDonLoiNhac();  // lời nhắc từ câu hỏi nhanh hết hạn thì xoá khỏi hồ sơ (sự kiện đã qua, sang năm học mới)
    } catch (e) {
        logger.error('[Ôn thi] Không khởi động được', e.message);
    }

    khoiDongGiamSatMang({
        onTrangThaiDoi: (mang) => {
            botStatus.mang = mang;
            bus.emit('status', { ...botStatus });
        },
        onHoiPhucSauMatMang: ({ tu, sauMs }) => {
            if (uiOnly || shuttingDown || reconnecting) return;
            setTimeout(async () => {
                if (shuttingDown || reconnecting || !page || page.isClosed()) return;
                try {
                    const obs = await quanSatMangTrang(page);
                    if (obs.zaloBaoMatMang || sauMs >= 3 * 60000) {
                        await xepHang(async () => {
                            if (shuttingDown || reconnecting || !page || page.isClosed()) return;
                            logger.info('[Mất Internet] Tải lại nhẹ trang Zalo Web để nối lại WebSocket sau khi có mạng…');
                            await page.reload({ waitUntil: 'domcontentloaded', timeout: thoiGianChoDong(30000, { minMs: 20000, maxMs: 60000 }) }).catch(() => {});
                            await new Promise(r => setTimeout(r, thoiGianChoDong(4000, { minMs: 1800, maxMs: 8000 })));
                        });
                    }
                    if (loadConfig().anDaXem?.docBu !== false && coTheTuMo().ok) {
                        docBuKhoangVang({
                            tu: tu - 15000,
                            den: Date.now(),
                            lyDo: 'vừa khôi phục sau mất Internet',
                            toiThieuMs: 60000
                        });
                    }
                } catch (e) {
                    logger.warn(`[Mất Internet] Lỗi hậu hồi phục: ${e.message}`);
                }
            }, thoiGianChoDong(5000, { minMs: 2200, maxMs: 9000 })).unref?.();
        }
    });

    if (uiOnly) {
        setBotStatus('ui-only', 'Chạy với --ui-only: không mở Zalo Web');
        logger.info('Chế độ chỉ giao diện (--ui-only): không mở Zalo Web. Nhấn Ctrl+C để dừng.');
        return;
    }

    // Đóng phiên trình duyệt hiện tại và vô hiệu hóa mọi handler của nó
    async function teardown() {
        dungDOMWatchdog();
        dungCanhPhien();
        goTrangMang();
        ketThucPhien('mất kết nối Zalo');
        generation++;
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;

        const ctx = browserContext;
        browserContext = null;
        page = null;
        if (ctx) {
            try { await ctx.close(); } catch (e) {}
        }
    }

    // Theo dõi page crash/close + heartbeat để tự động reconnect
    function watchSession(currentPage) {
        const gen = generation;
        const isStale = () => gen !== generation || shuttingDown;

        currentPage.on('crash', () => {
            if (isStale()) return;
            logger.error('💥 Trang Zalo Web bị CRASH! Đang thử kết nối lại...');
            attemptReconnect();
        });

        currentPage.on('close', () => {
            if (isStale()) return;
            logger.warn('⚠️ Tab Zalo Web bị đóng! Đang thử mở lại...');
            attemptReconnect();
        });

        // Heartbeat kiểm tra trang còn sống không (có timeout để phát hiện cả trang bị treo)
        heartbeatTimer = setInterval(async () => {
            if (isStale() || reconnecting) return;
            try {
                const hbTimeout = thoiGianChoDong(HEARTBEAT_TIMEOUT_MS, { minMs: 10000, maxMs: 30000 });
                await Promise.race([
                    currentPage.evaluate(() => document.title),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Heartbeat timeout')), hbTimeout))
                ]);
            } catch (e) {
                if (isStale()) return;
                logger.error('💔 Mất kết nối với trang Zalo Web! Đang thử kết nối lại...');
                attemptReconnect();
            }
        }, HEARTBEAT_MS);
    }

    // Ghi phiên chạy vào kho; bot vắng ≥ 30 phút từ lần trước → báo (tin trong khoảng đó bot không có)
    function baoKhoangVang() {
        let vang = null;
        try {
            vang = batDauPhien();
        } catch (e) {
            logger.warn(`[Kho] Không ghi được phiên chạy: ${e.message}`);
        }
        if (!vang) return null;
        const pad = n => String(n).padStart(2, '0');
        const moTa = t => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
        const docBu = loadConfig().anDaXem?.docBu !== false;
        const body = `Từ ${moTa(vang.tu)} đến ${moTa(vang.den)} bot không đọc Zalo — ${docBu ? 'bot sẽ mở các đoạn chat có tin trong khoảng này để đọc bù (không gửi "đã xem"), nếu đã chặn được "đã xem" trên máy này.' : 'tin nhắn trong khoảng này không có trong kho, trợ lý không tra được.'}`;
        logger.warn(`[Kho] ⏸️ ${body}`);
        bus.emit('notice', { kind: 'gap', title: '⏸️ Bot đã tắt một thời gian', body, at: Date.now() });
        return vang;
    }

    // Kết nối một lần. Trả về true nếu thành công, 'mang' nếu hỏng vì mạng, false nếu lỗi khác.
    async function connectOnce() {
        try {
            setBotStatus('connecting', 'Đang mở Zalo Web');
            const browser = await initBrowser(isHeadless);
            browserContext = browser.context;
            page = browser.page;
            trinhDuyetBatDauLuc = Date.now();

            // 1. Kiểm tra trạng thái đăng nhập
            const authStatus = await checkLoginStatus(page);

            if (!authStatus.isLoggedIn) {
                baoCanQuetQR({ headless: isHeadless });   // kêu còi + báo giao diện (tối đa 1 lần / giờ) — src/canhphien.js
                if (isHeadless) {
                    logger.warn('Bạn chưa đăng nhập và đang chạy ở chế độ ẩn (HEADLESS=true).');
                    logger.warn('Vui lòng tắt bot rồi chạy quet-qr.bat (hoặc npm run dev) để quét mã QR.');
                }
                setBotStatus('qr', isHeadless
                    ? 'Bot đang chạy ẩn nên không quét được — tắt bot rồi mở quet-qr.bat'
                    : 'Mở cửa sổ Chromium và quét mã bằng app Zalo trên điện thoại');
                // Chờ người dùng quét mã QR
                await waitForLogin(page, 120000);
            } else {
                logger.info('✅ Đã tìm thấy phiên đăng nhập Zalo Web hợp lệ!');
            }

            // 2. Bắt đầu lắng nghe tin nhắn
            setBotStatus('connecting', 'Đang ghi nhớ tin nhắn cũ (không báo động tin cũ)');
            await startMessageListener(page, (...a) => { tinCuoiLuc = Date.now(); return handleMessage(...a); }, { onThuHoi: xuLyThuHoi });
            watchSession(page);
            ganTrang(page);   // file tải về trong trình duyệt của bot → lịch tự động
            ganTrangTietKiem(page).catch(() => {});   // đồng hồ dữ liệu + tải lại trang khi phình to (src/tietkiem.js)
            khoiDongDOMWatchdog(page);
            // Zalo đăng xuất giữa chừng / giao diện Zalo đổi → kêu còi + báo (trước đây bot im lặng) — src/canhphien.js
            batDauCanhPhien(page, {
                khiDangXuat: (lyDo) => setBotStatus('qr', lyDo),
                khiDangNhapLai: () => { attemptReconnect().catch(() => {}); }
            });

            // Reset retry count khi kết nối thành công
            retryCount = 0;
            baoDaKetNoiZalo();
            ganTrangMang(page).catch(() => {});
            setBotStatus('running');
            baoDaKetNoiLai();
            logger.info('🟢 Bot đang chạy và giám sát tin nhắn Zalo 24/7. Nhấn Ctrl+C để dừng.');
            const vang = baoKhoangVang();
            // Chưa mở chat nào → mở My Documents (tin gửi vào đó: chữ đầy đủ, ảnh, file) + đọc bù ảnh 24 giờ qua
            setTimeout(() => { docAnhMyDocumentsBoLo().catch(() => {}); }, 3000);
            // Bot vừa vắng → mở các đoạn chat có tin trong khoảng vắng, đọc bù vào kho (src/docbu.js)
            docBuSauKhiVang(vang);
            // Tin bị cắt chưa có bản đủ (hết lượt mở, khớp hỏng...) → 5 phút quét lại một lần (src/docdu.js)
            khoiDongQuetLai();
            return true;
        } catch (err) {
            if (shuttingDown) return false;   // Ctrl+C lúc đang chờ QR / đang kết nối: trình duyệt bị đóng có chủ đích
            logger.error('Lỗi hệ thống', err.message);
            return LOI_MANG.test(err.message) ? 'mang' : false;
        }
    }

    // FIX: Chỉ cho phép MỘT luồng reconnect tại một thời điểm. Trước đây sự kiện 'close', heartbeat
    //      và handler của trang cũ cùng gọi reconnect song song → 2 Chromium mở chung thư mục user_data
    //      ("profile is already in use") và đóng browser của nhau → đốt hết 10 lượt thử trong ~30 giây.
    async function attemptReconnect(loiMang = false) {
        if (reconnecting || shuttingDown) return;
        reconnecting = true;
        let lanChoMang = 0;
        try {
            while (!shuttingDown) {
                let cho = thoiGianChoDong(RETRY_DELAY_MS, { minMs: 3000, maxMs: 12000 });
                if (loiMang) {
                    cho = CHO_MANG_MS[Math.min(lanChoMang++, CHO_MANG_MS.length - 1)];
                    baoDangMatKetNoi('Không kết nối được tới Zalo Web');
                    setBotStatus('reconnecting', `Mất mạng — thử lại sau ${cho / 1000} giây`);
                    logger.info(`📶 Mạng có vấn đề — chờ ${cho / 1000} giây rồi kết nối lại (không tính vào ${MAX_RETRIES} lượt thử)`);
                } else {
                    retryCount++;
                    if (retryCount > MAX_RETRIES) {
                        setBotStatus('stopped', `Đã thử kết nối lại ${MAX_RETRIES} lần không thành công`);
                        logger.error(`❌ Đã thử kết nối lại ${MAX_RETRIES} lần mà không thành công. Bot dừng lại.`);
                        process.exit(1);
                    }
                    setBotStatus('reconnecting', `Lần thử ${retryCount}/${MAX_RETRIES}`);
                    logger.info(`🔄 Thử kết nối lại lần ${retryCount}/${MAX_RETRIES} sau ${Math.round(cho / 100) / 10} giây...`);
                }

                // Đóng hẳn browser cũ (giải phóng user_data) trước khi mở lại
                await teardown();
                await new Promise(resolve => setTimeout(resolve, cho));

                const kq = await connectOnce();
                if (kq === true) return;
                loiMang = kq === 'mang';
                if (!loiMang) lanChoMang = 0;
            }
        } finally {
            reconnecting = false;
        }
    }

    // Đóng ÊM trình duyệt của bot rồi mở lại: Edge thay bản vá đã tải nếu không còn cửa sổ Edge nào khác (src/khoidonglai.js)
    async function khoiDongLaiTrinhDuyet(lyDo = 'theo yêu cầu') {
        if (reconnecting || shuttingDown) return false;
        reconnecting = true;
        let kq = false;
        try {
            logger.info(`♻️ Khởi động lại trình duyệt của bot: ${lyDo}`);
            setBotStatus('reconnecting', `Khởi động lại trình duyệt (${lyDo})`);
            await teardown();
            await new Promise(resolve => setTimeout(resolve, 4000));   // chờ Edge thoát hẳn để kịp thay bản cập nhật
            kq = await connectOnce();
        } finally {
            reconnecting = false;
        }
        if (kq === true) return true;
        attemptReconnect(kq === 'mang').catch(() => {});
        return false;
    }
    datHamKhoiDongLai(khoiDongLaiTrinhDuyet);
    batDauLichKhoiDongLai({
        layTrangThai: () => ({ dangChay: botStatus.state === 'running' && !reconnecting && !shuttingDown, batDauLuc: trinhDuyetBatDauLuc, tinCuoiLuc })
    });

    const lanDau = await connectOnce();
    if (lanDau !== true) {
        await attemptReconnect(lanDau === 'mang');
    }
}

main().catch(err => {
    logger.error('Lỗi khởi động', err?.message || String(err));
    process.exit(1);
});
