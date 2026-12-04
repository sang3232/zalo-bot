import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** Thư mục gốc mã nguồn (repo) */
export const APP_ROOT = path.resolve(__dirname, '..');

/**
 * Thư mục gốc chứa toàn bộ dữ liệu cá nhân của bot:
 *   1. Biến môi trường ZALOBOT_HOME (nếu đặt)
 *   2. Mặc định Windows: %LOCALAPPDATA%\ZaloBot
 *   3. Mặc định macOS / Linux: ~/.local/share/zalobot
 */
export function getHomeDir() {
    const envHome = process.env.ZALOBOT_HOME?.trim();
    if (envHome) return envHome;
    if (process.platform === 'win32') {
        return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ZaloBot');
    }
    return path.join(os.homedir(), '.local', 'share', 'zalobot');
}

export function getEnvPath() {
    return process.env.ZALOBOT_ENV_FILE?.trim() || path.join(getHomeDir(), '.env');
}

export function getDataDir() {
    return process.env.ZALOBOT_DATA_DIR?.trim() || path.join(getHomeDir(), 'data');
}

export function getConfigPath() {
    return process.env.ZALOBOT_CONFIG?.trim() || path.join(getHomeDir(), 'config.json');
}

export function getUserDataDir() {
    return process.env.ZALOBOT_USER_DATA_DIR?.trim() || path.join(getHomeDir(), 'user_data');
}

export function getLogDir() {
    return process.env.ZALOBOT_LOG_DIR?.trim() || path.join(getHomeDir(), 'logs');
}

export function getOcrModelsDir() {
    return process.env.ZALOBOT_OCR_MODELS_DIR?.trim() || path.join(getDataDir(), 'ocr_models');
}

/** Tập hợp toàn bộ đường dẫn đang dùng (tiện cho log khởi động, /api/state và kiểm thử) */
export function getPaths() {
    return {
        appRoot: APP_ROOT,
        home: getHomeDir(),
        env: getEnvPath(),
        data: getDataDir(),
        config: getConfigPath(),
        userData: getUserDataDir(),
        logs: getLogDir(),
        ocrModels: getOcrModelsDir()
    };
}

/** Tạo trước các thư mục dữ liệu cơ bản (home, data, logs) nếu chưa tồn tại */
export function ensureDirs() {
    const home = getHomeDir();
    const data = getDataDir();
    const logs = getLogDir();
    for (const d of [home, data, logs]) {
        fs.mkdirSync(d, { recursive: true });
    }
    return { home, data, logs };
}
