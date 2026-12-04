import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { APP_ROOT } from '../src/paths.js';

const QUY_TAC_BAT_BUOC = [
    'data/',
    'user_data/',
    'logs/',
    '.env',
    '.env.*',
    '!.env.example',
    'config/config.json',
    'config/*.local.json',
    'sao_luu/',
    '*.sqlite',
    '*.sqlite-*',
    '*.log'
];

const TEN_FILE_RIENG = new Set([
    'secrets.json', 'tasks.json', 'history.json', 'seen-messages.json',
    'ghi_nho.json', 'tai_lieu.json', 'an_da_xem.json', 'canh_phien.json',
    'du_lieu_mang.json', 'local_ai_queue.json', 'reminders-sent.json',
    'tro_ly.json', 'tro_ly_web.json', 'lich_nhac.json', 'thu_hoi_camdoc.json'
]);

const ENV_MAU = /(?:^|\/)\.env\.(?:example|sample|template)$/i;

function laFileNhayCam(relPath) {
    const p = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
    if (!p) return false;
    if (/^(?:data|user_data|logs|sao_luu)(?:\/|$)/i.test(p)) return true;
    if (/(?:^|\/)\.env(?:\.[^/]+)?$/i.test(p) && !ENV_MAU.test(p)) return true;
    if (/^config\/(?:config\.json|[^/]+\.local\.json)$/i.test(p)) return true;
    if (/\.(?:sqlite|sqlite-wal|sqlite-shm|db|log|gguf|onnx)$/i.test(p)) return true;
    const base = path.posix.basename(p).toLowerCase();
    if (TEN_FILE_RIENG.has(base)) return true;
    return false;
}

function docGitZ(args) {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
        cwd: APP_ROOT,
        encoding: 'utf-8',
        timeout: 15000
    });
}

let loi = 0;
const giFile = path.join(APP_ROOT, '.gitignore');
if (!fs.existsSync(giFile)) {
    console.error('❌ Thiếu file .gitignore trong thư mục repo!');
    loi++;
} else {
    const lines = new Set(fs.readFileSync(giFile, 'utf-8').split(/\r?\n/).map(s => s.trim()).filter(Boolean));
    const thieu = QUY_TAC_BAT_BUOC.filter(r => !lines.has(r));
    if (thieu.length) {
        console.error('❌ .gitignore đang thiếu quy tắc bảo vệ:', thieu.join(', '));
        loi++;
    } else {
        console.log(`✅ .gitignore có đủ ${QUY_TAC_BAT_BUOC.length} quy tắc chặn dữ liệu cá nhân.`);
    }
}

const trackedRaw = docGitZ(['ls-files', '-z']);
const tracked = trackedRaw.split('\0').filter(Boolean);
const trackedNhayCam = tracked.filter(laFileNhayCam);
if (trackedNhayCam.length) {
    console.error('❌ Phát hiện file nhạy cảm ĐANG BỊ GIT THEO DÕI (git ls-files):');
    for (const f of trackedNhayCam) console.error(`   - ${f}`);
    loi++;
} else {
    console.log(`✅ git ls-files sạch (${tracked.length} file được theo dõi, không có file nhạy cảm).`);
}

const statusRaw = docGitZ(['status', '--porcelain=v1', '-z']);
const parts = statusRaw.split('\0');
const sapCommit = [];
for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const p1 = entry.slice(3);
    if (p1 && laFileNhayCam(p1)) sapCommit.push(`${xy} ${p1}`);
    if (xy.startsWith('R') || xy.startsWith('C')) {
        const p2 = parts[++i];
        if (p2 && laFileNhayCam(p2)) sapCommit.push(`${xy} ${p2}`);
    }
}
if (sapCommit.length) {
    console.error('❌ Phát hiện file nhạy cảm SẮP BỊ COMMIT / CHƯA ĐƯỢC IGNORE (git status):');
    for (const s of sapCommit) console.error(`   - ${s}`);
    loi++;
} else {
    console.log('✅ git status sạch, không có file nhạy cảm chưa ignore hoặc sắp bị commit.');
}

const tonTaiTrongRepo = ['data', 'user_data', 'logs', 'config/config.json', '.env']
    .filter(rel => fs.existsSync(path.join(APP_ROOT, rel)));
if (tonTaiTrongRepo.length) {
    console.log(`ℹ️  Lưu ý: vẫn còn bản dữ liệu cũ trên đĩa trong repo (${tonTaiTrongRepo.join(', ')}) — đang được .gitignore chặn.`);
}

if (loi > 0) {
    console.error('\n🚫 Repo CHƯA SẠCH — không nên git commit/push lúc này.');
    process.exit(1);
}
console.log('\n🎉 Repo sạch 100%, an toàn để commit / push!');
