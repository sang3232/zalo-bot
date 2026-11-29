import { chromium } from 'playwright';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';
import { ganAnDaXem } from './andaxem.js';
import { loadConfig } from './config.js';

const tatGpu = () => { try { return loadConfig().tietKiem?.tatGpu !== false; } catch { return true; } };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const userDataDir = path.resolve(__dirname, '../user_data');

// Edge / Chromium cũ của bot còn giữ thư mục phiên (bot trước tắt đột ngột, hoặc lần mở trước hỏng giữa chừng)
const PHIEN_BI_GIU = /Opening in existing browser session|ProcessSingleton|SingletonLock|profile (?:is|appears to be) (?:already )?in use|user data directory is already in use/i;

/**
 * Đóng các tiến trình Edge / Chrome đang dùng ĐÚNG thư mục user_data của bot (so cả đường dẫn, không đụng trình
 * duyệt của Chủ nhân hay thư mục khác như "user_data_cu"). Chỉ trên Windows.
 * @returns {Promise<number>} số tiến trình đã đóng
 */
export function dongTrinhDuyetCuaBot(thuMuc = userDataDir) {
    if (process.platform !== 'win32') return Promise.resolve(0);
    const lenh = [
        '$p = [regex]::Escape($env:ZB_USER_DATA)',
        "$ds = Get-CimInstance Win32_Process | Where-Object { $_.Name -match '^(msedge|chrome|chromium)\\.exe$' -and $_.CommandLine -match ('--user-data-dir=\"?' + $p + '(\"|\\s|$)') }",
        'foreach ($x in $ds) { Stop-Process -Id $x.ProcessId -Force -ErrorAction SilentlyContinue }',
        '@($ds).Count'
    ].join('; ');
    return new Promise((resolve) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lenh], {
            windowsHide: true, timeout: 30000, env: { ...process.env, ZB_USER_DATA: thuMuc }
        }, (err, stdout) => resolve(err ? 0 : Number(String(stdout).trim()) || 0));
    });
}

/**
 * Khởi tạo Trình duyệt với Persistent Context để lưu phiên đăng nhập
 * @param {boolean} headless - Chạy ẩn hay hiện cửa sổ
 */
export async function initBrowser(headless = false) {
    // BROWSER_CHANNEL=msedge: dùng Edge có sẵn trên máy khi chưa tải Chromium của Playwright
    const channel = process.env.BROWSER_CHANNEL || undefined;
    console.log(`[Browser] Đang khởi động ${channel || 'Chromium'} (${headless ? 'Chế độ Chạy Ẩn Headless' : 'Chế độ Hiện Cửa Sổ'})...`);
    console.log(`[Browser] Dữ liệu phiên lưu tại: ${userDataDir}`);

    const moTrinhDuyet = () => chromium.launchPersistentContext(userDataDir, {
        channel,
        headless: headless,
        acceptDownloads: true,   // bot tự bấm "Lưu về máy" file có lịch (src/autoplan.js)
        // viewport: null → trang Zalo co giãn theo cửa sổ (trước đây khoá 1280×800: thanh cảnh báo + dải "Tải Zalo PC"
        // đẩy ô nhập tin ra ngoài cửa sổ, Chủ nhân không gõ được). Phóng to / thu nhỏ cửa sổ thoải mái.
        viewport: null,
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        // Bỏ --no-sandbox / --disable-setuid-sandbox: cờ của Linux, trên Windows chỉ làm hiện thanh cảnh báo
        // "unsupported command-line flag" và tắt lớp bảo vệ sandbox của trình duyệt
        chromiumSandbox: true,
        args: [
            '--disable-blink-features=AutomationControlled',
            '--disable-infobars',
            '--window-size=1366,900',
            // Tiết kiệm RAM (config.tietKiem.tatGpu, mặc định bật): Zalo Web chỉ có chữ + ảnh, vẽ bằng CPU đủ mượt —
            // tiến trình GPU của Edge chiếm ~400 MB. Không thêm --disable-features: sẽ ghi đè danh sách Playwright đã tắt sẵn.
            ...(tatGpu() ? ['--disable-gpu'] : [])
        ]
    });

    let context;
    try {
        context = await moTrinhDuyet();
    } catch (e) {
        if (!PHIEN_BI_GIU.test(e.message)) throw e;
        const n = await dongTrinhDuyetCuaBot();
        if (!n) throw e;
        console.log(`[Browser] Thư mục phiên đang bị ${n} tiến trình trình duyệt cũ của bot giữ — đã đóng, mở lại...`);
        await new Promise(r => setTimeout(r, 2000));
        context = await moTrinhDuyet();
    }

    // Lỗi sau khi đã mở trình duyệt (vd đổi Wi-Fi lúc page.goto, 30/10) → tự đóng trước khi báo lỗi. Trước đây
    // context chưa kịp trả ra nên index.js không đóng được, trình duyệt cũ giữ user_data và mọi lần thử sau đều hỏng.
    try {
        const pages = context.pages();
        const page = pages.length > 0 ? pages[0] : await context.newPage();

        // Ẩn "Đã xem" (src/andaxem.js): gắn TRƯỚC khi mở Zalo — Zalo có thể tự mở lại đoạn chat lần trước.
        // Tab Chủ nhân tự mở thêm trong cửa sổ bot cũng được gắn.
        await ganAnDaXem(page);
        context.on('page', (p) => { ganAnDaXem(p).catch(() => {}); });

        console.log('[Browser] Đang mở https://chat.zalo.me...');
        await page.goto('https://chat.zalo.me', { waitUntil: 'domcontentloaded', timeout: 45000 });

        return { context, page };
    } catch (e) {
        await context.close().catch(() => {});
        throw e;
    }
}
