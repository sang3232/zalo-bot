import fs from 'fs';
import net from 'net';
import path from 'path';
import dotenv from 'dotenv';
import { APP_ROOT, getHomeDir } from '../src/paths.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const force = args.includes('--force');

let targetArg = '';
for (let i = 0; i < args.length; i++) {
    if (args[i] === '--to' && args[i + 1]) {
        targetArg = args[++i];
    } else if (args[i].startsWith('--to=')) {
        targetArg = args[i].slice(5);
    }
}

const targetHome = targetArg ? path.resolve(targetArg) : path.resolve(getHomeDir());

const relToRoot = path.relative(APP_ROOT, targetHome);
if (!relToRoot || (!relToRoot.startsWith('..') && !path.isAbsolute(relToRoot))) {
    console.error(`[LỖI] Thư mục đích (${targetHome}) phải nằm NGOÀI thư mục mã nguồn (${APP_ROOT}).`);
    process.exit(1);
}

function docUiPort() {
    for (const p of [path.join(targetHome, '.env'), path.join(APP_ROOT, '.env')]) {
        if (!fs.existsSync(p)) continue;
        try {
            const parsed = dotenv.parse(fs.readFileSync(p, 'utf-8'));
            const port = Number(parsed.UI_PORT);
            if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
        } catch { /* bỏ qua .env hỏng */ }
    }
    const envPort = Number(process.env.UI_PORT);
    return Number.isInteger(envPort) && envPort > 0 && envPort <= 65535 ? envPort : 3939;
}

function congDangMo(port, timeoutMs = 800) {
    return new Promise((resolve) => {
        const sock = net.createConnection({ host: '127.0.0.1', port });
        let done = false;
        const finish = (val) => {
            if (done) return;
            done = true;
            sock.destroy();
            resolve(val);
        };
        sock.setTimeout(timeoutMs);
        sock.on('connect', () => finish(true));
        sock.on('timeout', () => finish(false));
        sock.on('error', () => finish(false));
    });
}

function formatMB(bytes) {
    return `${(bytes / 1048576).toFixed(2)} MB`;
}

function thongKeThuMuc(dir) {
    if (!fs.existsSync(dir)) return { files: 0, bytes: 0 };
    let st;
    try { st = fs.lstatSync(dir); } catch { return { files: 0, bytes: 0 }; }
    if (st.isFile()) return { files: 1, bytes: st.size };
    if (!st.isDirectory()) return { files: 0, bytes: 0 };

    let files = 0;
    let bytes = 0;
    const stack = [dir];
    while (stack.length) {
        const cur = stack.pop();
        let entries;
        try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
        for (const ent of entries) {
            const p = path.join(cur, ent.name);
            if (ent.isSymbolicLink()) continue;
            if (ent.isDirectory()) {
                stack.push(p);
            } else if (ent.isFile()) {
                try {
                    const fst = fs.statSync(p);
                    files++;
                    bytes += fst.size;
                } catch { /* bỏ qua file biến mất giữa chừng */ }
            }
        }
    }
    return { files, bytes };
}

function stampNow() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

function copyMotMuc({ nhan, loai, tu, den }, backupDir) {
    const res = {
        nhan, tu, den,
        tonTaiNguon: fs.existsSync(tu),
        srcFiles: 0, srcBytes: 0,
        dstFiles: 0, dstBytes: 0,
        copied: 0, skipped: 0, backedUp: 0, verifiedOk: true, errors: []
    };
    if (!res.tonTaiNguon) return res;

    const srcStat = thongKeThuMuc(tu);
    res.srcFiles = srcStat.files;
    res.srcBytes = srcStat.bytes;

    const saoChepFile = (srcFile, dstFile, relLabel) => {
        let sst;
        try { sst = fs.statSync(srcFile); } catch (e) { res.errors.push(`${relLabel}: ${e.message}`); return; }
        const daCo = fs.existsSync(dstFile);
        if (daCo && !force) {
            res.skipped++;
            return;
        }
        if (dryRun) {
            res.copied++;
            return;
        }
        try {
            fs.mkdirSync(path.dirname(dstFile), { recursive: true });
            if (daCo && force) {
                const bak = path.join(backupDir, nhan.replace(/[/\\]+$/, ''), relLabel);
                fs.mkdirSync(path.dirname(bak), { recursive: true });
                fs.copyFileSync(dstFile, bak);
                res.backedUp++;
            }
            fs.copyFileSync(srcFile, dstFile);
            try { fs.utimesSync(dstFile, sst.atime, sst.mtime); } catch { /* giữ mtime tốt nhất có thể */ }
            const dstSt = fs.statSync(dstFile);
            if (dstSt.size !== sst.size) {
                res.verifiedOk = false;
                res.errors.push(`${relLabel}: lệch dung lượng sau copy (${dstSt.size} != ${sst.size})`);
                return;
            }
            res.copied++;
        } catch (e) {
            res.verifiedOk = false;
            res.errors.push(`${relLabel}: ${e.message}`);
        }
    };

    if (loai === 'file') {
        saoChepFile(tu, den, path.basename(tu));
    } else {
        if (!dryRun) fs.mkdirSync(den, { recursive: true });
        const stack = [''];
        while (stack.length) {
            const relDir = stack.pop();
            const curSrc = relDir ? path.join(tu, relDir) : tu;
            const curDst = relDir ? path.join(den, relDir) : den;
            let entries;
            try {
                entries = fs.readdirSync(curSrc, { withFileTypes: true });
            } catch (e) {
                res.errors.push(`${relDir || '.'}: ${e.message}`);
                continue;
            }
            for (const ent of entries) {
                const rel = relDir ? path.join(relDir, ent.name) : ent.name;
                const srcPath = path.join(curSrc, ent.name);
                const dstPath = path.join(curDst, ent.name);
                if (ent.isSymbolicLink()) continue;
                if (ent.isDirectory()) {
                    if (!dryRun) fs.mkdirSync(dstPath, { recursive: true });
                    stack.push(rel);
                } else if (ent.isFile()) {
                    saoChepFile(srcPath, dstPath, rel);
                }
            }
        }
    }

    const dstStat = dryRun && !fs.existsSync(den) ? { files: 0, bytes: 0 } : thongKeThuMuc(den);
    res.dstFiles = dstStat.files;
    res.dstBytes = dstStat.bytes;
    return res;
}

const port = docUiPort();
const botDangChay = await congDangMo(port);
if (botDangChay) {
    if (dryRun) {
        console.warn(`⚠️  [Cảnh báo] Bot đang chạy trên cổng ${port} — hãy tắt bot trước khi chạy thật không có --dry-run.`);
    } else {
        console.error(`❌ [LỖI] Bot đang chạy trên cổng ${port} (kho.sqlite và user_data/ có thể đang bị khóa).`);
        console.error('   Vui lòng tắt ZaloBot hoàn toàn rồi chạy lại `npm run migrate-data`.');
        process.exit(1);
    }
}

const items = [
    { nhan: 'data/', loai: 'dir', tu: path.join(APP_ROOT, 'data'), den: path.join(targetHome, 'data') },
    { nhan: 'user_data/', loai: 'dir', tu: path.join(APP_ROOT, 'user_data'), den: path.join(targetHome, 'user_data') },
    { nhan: 'logs/', loai: 'dir', tu: path.join(APP_ROOT, 'logs'), den: path.join(targetHome, 'logs') },
    { nhan: 'config/config.json', loai: 'file', tu: path.join(APP_ROOT, 'config', 'config.json'), den: path.join(targetHome, 'config.json') },
    { nhan: '.env', loai: 'file', tu: path.join(APP_ROOT, '.env'), den: path.join(targetHome, '.env') }
];

const backupDir = path.join(targetHome, `_backup_${stampNow()}`);
console.log(`\n📦 Di chuyển dữ liệu ZaloBot ${dryRun ? '(XEM TRƯỚC --dry-run, KHÔNG ghi file)' : ''}`);
console.log(`   Nguồn (repo)       : ${APP_ROOT}`);
console.log(`   Đích (ZALOBOT_HOME): ${targetHome}`);
if (force && !dryRun) console.log(`   Bản dự phòng       : ${backupDir}`);
console.log('');

const ketQua = items.map(it => copyMotMuc(it, backupDir));

const col = (s, w) => String(s).padEnd(w);
console.log(`${col('Mục', 20)} | ${col('Nguồn (file / dung lượng)', 27)} | ${col('Đích (file / dung lượng)', 27)} | ${col(dryRun ? 'Sẽ copy / bỏ qua' : 'Đã copy / bỏ qua', 18)} | Trạng thái`);
console.log('-'.repeat(115));

let tongLoi = 0;
let tongCopied = 0;
for (const r of ketQua) {
    if (!r.tonTaiNguon) {
        console.log(`${col(r.nhan, 20)} | ${col('(không có ở repo)', 27)} | ${col(`${r.dstFiles} / ${formatMB(r.dstBytes)}`, 27)} | ${col('0 / 0', 18)} | Bỏ qua`);
        continue;
    }
    tongLoi += r.errors.length;
    tongCopied += r.copied;
    const srcTxt = `${r.srcFiles} / ${formatMB(r.srcBytes)}`;
    const dstTxt = dryRun ? '(chưa ghi)' : `${r.dstFiles} / ${formatMB(r.dstBytes)}`;
    const actTxt = `${r.copied} / ${r.skipped}${r.backedUp ? ` (bak:${r.backedUp})` : ''}`;
    const status = r.errors.length
        ? `❌ ${r.errors.length} lỗi`
        : (dryRun
            ? (r.skipped && !r.copied ? 'Đã có đủ ở đích (dùng --force để ghi đè)' : 'Sẵn sàng copy')
            : (r.copied === 0 && r.skipped > 0 ? 'Giữ nguyên bản đích (đã tồn tại)' : '✅ Khớp dung lượng'));
    console.log(`${col(r.nhan, 20)} | ${col(srcTxt, 27)} | ${col(dstTxt, 27)} | ${col(actTxt, 18)} | ${status}`);
}

if (tongLoi > 0) {
    console.error('\nChi tiết lỗi:');
    for (const r of ketQua) for (const e of r.errors) console.error(`  - [${r.nhan}] ${e}`);
    process.exit(1);
}

if (dryRun) {
    console.log('\nℹ️  Đây chỉ là bản xem trước (--dry-run). Không có file nào được tạo hoặc sửa.');
    console.log('   Chạy `npm run migrate-data` (thêm `-- --force` nếu muốn ghi đè có sao lưu) để thực hiện.');
} else {
    console.log(`\n✅ Hoàn tất sao chép (${tongCopied} file mới sang ${targetHome}).`);
    console.log('   Dữ liệu gốc trong thư mục mã nguồn vẫn ĐƯỢC GIỮ NGUYÊN (không tự xóa).');
    console.log('\n👉 Bước tiếp theo:');
    console.log('   1. Chạy thử: `npm start` (hoặc `start-zalobot.bat`)');
    console.log('   2. Kiểm tra giao diện quản lý: còn đủ tin nhắn, công việc, cài đặt và Zalo không yêu cầu quét lại QR.');
    console.log('   3. Sau khi chắc chắn chạy ổn định, bạn có thể tự xóa `data/`, `user_data/`, `logs/`, `config/config.json`, `.env` trong thư mục repo.');
}
