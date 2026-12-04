import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import { taoBoTest } from './helper.js';
import {
    APP_ROOT, getHomeDir, getEnvPath, getDataDir, getConfigPath,
    getUserDataDir, getLogDir, getOcrModelsDir, getPaths, ensureDirs
} from '../src/paths.js';

const { test, ketThuc } = taoBoTest('Phân giải đường dẫn ZALOBOT_HOME & di chuyển dữ liệu (paths.js, env.js, config.js)');

const ALL_KEYS = [
    'ZALOBOT_HOME', 'ZALOBOT_ENV_FILE', 'ZALOBOT_DATA_DIR',
    'ZALOBOT_CONFIG', 'ZALOBOT_USER_DATA_DIR', 'ZALOBOT_LOG_DIR',
    'ZALOBOT_OCR_MODELS_DIR', 'CUSTOM_VAR_FROM_ENV'
];
const savedEnv = Object.fromEntries(ALL_KEYS.map(k => [k, process.env[k]]));

const clearEnv = () => {
    for (const k of ALL_KEYS) delete process.env[k];
};
const restoreEnv = () => {
    for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
    }
};
const ngoaiRepo = (p) => {
    const rel = path.relative(APP_ROOT, path.resolve(p));
    return !!rel && (rel.startsWith('..') || path.isAbsolute(rel));
};

const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-paths-test-'));

try {
    // ── 1. Mặc định (không đặt biến môi trường) → toàn bộ trỏ NGOÀI repo
    clearEnv();
    const expectedHome = process.platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ZaloBot')
        : path.join(os.homedir(), '.local', 'share', 'zalobot');
    test('Mặc định getHomeDir() khớp chuẩn hệ điều hành', getHomeDir(), expectedHome);

    const defPaths = getPaths();
    for (const [ten, p] of [
        ['home', defPaths.home],
        ['env', defPaths.env],
        ['data', defPaths.data],
        ['config', defPaths.config],
        ['userData', defPaths.userData],
        ['logs', defPaths.logs],
        ['ocrModels', defPaths.ocrModels]
    ]) {
        test(`Mặc định ${ten} nằm ngoài APP_ROOT`, ngoaiRepo(p), true);
    }

    // ── 2. Đặt ZALOBOT_HOME=/tmp/test-home → mọi đường dẫn con đều nằm trong đó
    clearEnv();
    process.env.ZALOBOT_HOME = '/tmp/test-home';
    test('ZALOBOT_HOME=/tmp/test-home → getHomeDir()', getHomeDir(), '/tmp/test-home');
    test('ZALOBOT_HOME → env', getEnvPath(), path.join('/tmp/test-home', '.env'));
    test('ZALOBOT_HOME → data', getDataDir(), path.join('/tmp/test-home', 'data'));
    test('ZALOBOT_HOME → config', getConfigPath(), path.join('/tmp/test-home', 'config.json'));
    test('ZALOBOT_HOME → userData', getUserDataDir(), path.join('/tmp/test-home', 'user_data'));
    test('ZALOBOT_HOME → logs', getLogDir(), path.join('/tmp/test-home', 'logs'));
    test('ZALOBOT_HOME → ocrModels', getOcrModelsDir(), path.join('/tmp/test-home', 'data', 'ocr_models'));

    // ── 3. Biến riêng lẻ luôn thắng ZALOBOT_HOME
    process.env.ZALOBOT_DATA_DIR = path.join(tmpBase, 'custom-data');
    process.env.ZALOBOT_CONFIG = path.join(tmpBase, 'custom-cfg.json');
    process.env.ZALOBOT_LOG_DIR = path.join(tmpBase, 'custom-logs');
    process.env.ZALOBOT_USER_DATA_DIR = path.join(tmpBase, 'custom-ud');
    process.env.ZALOBOT_ENV_FILE = path.join(tmpBase, 'custom.env');
    test('Ưu tiên ZALOBOT_DATA_DIR > ZALOBOT_HOME', getDataDir(), path.join(tmpBase, 'custom-data'));
    test('Ưu tiên ZALOBOT_CONFIG > ZALOBOT_HOME', getConfigPath(), path.join(tmpBase, 'custom-cfg.json'));
    test('Ưu tiên ZALOBOT_LOG_DIR > ZALOBOT_HOME', getLogDir(), path.join(tmpBase, 'custom-logs'));
    test('Ưu tiên ZALOBOT_USER_DATA_DIR > ZALOBOT_HOME', getUserDataDir(), path.join(tmpBase, 'custom-ud'));
    test('Ưu tiên ZALOBOT_ENV_FILE > ZALOBOT_HOME', getEnvPath(), path.join(tmpBase, 'custom.env'));
    test('ocrModels đi theo ZALOBOT_DATA_DIR khi chưa đặt ZALOBOT_OCR_MODELS_DIR', getOcrModelsDir(), path.join(tmpBase, 'custom-data', 'ocr_models'));
    process.env.ZALOBOT_OCR_MODELS_DIR = path.join(tmpBase, 'custom-ocr');
    test('Ưu tiên ZALOBOT_OCR_MODELS_DIR > ZALOBOT_DATA_DIR', getOcrModelsDir(), path.join(tmpBase, 'custom-ocr'));

    // ── 4. ensureDirs() tạo đủ home/data/logs trong ZALOBOT_HOME tạm
    clearEnv();
    const ensureHome = path.join(tmpBase, 'ensured-home');
    process.env.ZALOBOT_HOME = ensureHome;
    ensureDirs();
    test('ensureDirs() tạo home, data, logs', [
        fs.existsSync(ensureHome),
        fs.existsSync(path.join(ensureHome, 'data')),
        fs.existsSync(path.join(ensureHome, 'logs'))
    ], [true, true, true]);

    // ── 5. config.js tự copy từ config.example.json sang <ZALOBOT_HOME>/config.json & env.js nạp <ZALOBOT_HOME>/.env
    const freshHome = path.join(tmpBase, 'fresh-home');
    fs.mkdirSync(freshHome, { recursive: true });
    fs.writeFileSync(path.join(freshHome, '.env'), 'CUSTOM_VAR_FROM_ENV=ok_tu_home\nUI_PORT=4949\n', 'utf-8');
    const childEnv = { ...process.env };
    for (const k of ALL_KEYS) delete childEnv[k];
    childEnv.ZALOBOT_HOME = freshHome;

    const childOut = execFileSync(process.execPath, [
        '--input-type=module', '-e',
        "import './src/env.js'; import { loadConfig } from './src/config.js'; const c = loadConfig(); console.log(JSON.stringify({ envVal: process.env.CUSTOM_VAR_FROM_ENV, hasKw: Array.isArray(c.urgentKeywords) && c.urgentKeywords.length > 0 }));"
    ], { cwd: APP_ROOT, env: childEnv, encoding: 'utf-8', timeout: 15000 }).trim().split(/\r?\n/).pop();
    const parsedChild = JSON.parse(childOut);
    test('env.js nạp đúng .env từ ZALOBOT_HOME', parsedChild.envVal, 'ok_tu_home');
    test('config.js tự copy config.example.json sang <ZALOBOT_HOME>/config.json', [
        fs.existsSync(path.join(freshHome, 'config.json')),
        parsedChild.hasKw
    ], [true, true]);

    // ── 6. tools/chuyen-du-lieu.mjs --dry-run không tạo hay sửa bất kỳ file nào ở đích
    const dryDest = path.join(tmpBase, 'dry-run-dest');
    const dryOut = execFileSync(process.execPath, [
        path.join(APP_ROOT, 'tools/chuyen-du-lieu.mjs'), '--dry-run', '--to', dryDest
    ], { cwd: APP_ROOT, encoding: 'utf-8', timeout: 20000 });
    test('migrate --dry-run chạy sạch (exit 0) và in báo cáo xem trước', dryOut.includes('--dry-run'), true);
    test('migrate --dry-run không tạo thư mục đích', fs.existsSync(dryDest), false);
} finally {
    restoreEnv();
    fs.rmSync(tmpBase, { recursive: true, force: true });
}

ketThuc();
