import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { fileURLToPath } from 'url';

/**
 * Tự chạy bot khi đăng nhập Windows (Cài đặt → công tắc). Bật = tạo lối tắt trong thư mục Startup của người dùng,
 * trỏ tới cmd.exe chạy tools\tu-khoi-dong.cmd ở cửa sổ thu nhỏ; tắt = xoá đúng lối tắt đó. Không cần quyền admin,
 * không đụng Registry / Task Scheduler. Lối tắt gọi cmd.exe (luôn có) nên khi ổ chứa bot bị rút, Windows không hiện
 * hộp thoại "lối tắt hỏng" — cmd chỉ tự thoát.
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GOC = path.resolve(__dirname, '..');
const KICH_BAN = path.join(GOC, 'tools', 'tu-khoi-dong.cmd');
const TEN_LOI_TAT = 'Zalo Monitor (zalobot).lnk';

export class AutostartError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

export const thuMucStartup = () => path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
const loiTat = () => path.join(thuMucStartup(), TEN_LOI_TAT);

// Đường dẫn đi qua biến môi trường, không ghép vào câu lệnh → tên thư mục có dấu cách / ký tự lạ vẫn an toàn
function chayPowerShell(lenh, env) {
    return new Promise((resolve, reject) => {
        execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', lenh], {
            windowsHide: true, timeout: 30000, env: { ...process.env, ...env }
        }, (err, stdout, stderr) => (err ? reject(new Error(String(stderr || err.message).trim().slice(0, 300))) : resolve(String(stdout).trim())));
    });
}

/** @returns {Promise<{ hoTro: boolean, bat: boolean, dungBanNay?: boolean, dich?: string }>} */
export async function trangThaiTuKhoiDong() {
    if (process.platform !== 'win32') return { hoTro: false, bat: false };
    const lt = loiTat();
    if (!fs.existsSync(lt)) return { hoTro: true, bat: false };
    const dich = await chayPowerShell('$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:ZB_LNK); "$($s.TargetPath) $($s.Arguments)"', { ZB_LNK: lt })
        .catch(() => '');
    // Lối tắt có thể do một bản bot khác (ổ khác) tạo → báo để Chủ nhân biết bản nào sẽ tự chạy
    return { hoTro: true, bat: true, dungBanNay: dich.toLowerCase().includes(KICH_BAN.toLowerCase()), dich };
}

export async function datTuKhoiDong(bat) {
    if (process.platform !== 'win32') throw new AutostartError('Tự khởi động chỉ hỗ trợ Windows');
    const lt = loiTat();
    if (!bat) {
        fs.rmSync(lt, { force: true });
        return trangThaiTuKhoiDong();
    }
    if (!fs.existsSync(KICH_BAN)) throw new AutostartError('Thiếu tools\\tu-khoi-dong.cmd trong thư mục bot', 500);
    fs.mkdirSync(thuMucStartup(), { recursive: true });
    await chayPowerShell([
        '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:ZB_LNK)',
        '$s.TargetPath = $env:ComSpec',
        '$s.Arguments = \'/c "\' + $env:ZB_CMD + \'"\'',
        '$s.WorkingDirectory = $env:ZB_DIR',
        '$s.WindowStyle = 7',
        "$s.Description = 'Tu chay Zalo Monitor khi dang nhap Windows'",
        '$s.Save()'
    ].join('; '), { ZB_LNK: lt, ZB_CMD: KICH_BAN, ZB_DIR: GOC });
    return trangThaiTuKhoiDong();
}
