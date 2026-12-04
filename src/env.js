import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { APP_ROOT, getEnvPath } from './paths.js';

/**
 * Nạp biến môi trường theo thứ tự ưu tiên:
 *   - Biến môi trường hệ thống / process luôn giữ nguyên (override: false mặc định của dotenv)
 *   - Bước A: đọc file .env tại ZALOBOT_HOME (hoặc ZALOBOT_ENV_FILE) nếu tồn tại
 *   - Bước B: nếu repo vẫn còn .env (trước khi di chuyển xong), nạp thêm các khóa chưa có (override: false)
 */
export function napEnv() {
    const envPath = getEnvPath();
    if (fs.existsSync(envPath)) {
        dotenv.config({ path: envPath });
    }
    const legacyEnv = path.join(APP_ROOT, '.env');
    if (path.resolve(legacyEnv) !== path.resolve(envPath) && fs.existsSync(legacyEnv)) {
        dotenv.config({ path: legacyEnv, override: false });
    }
}

napEnv();
