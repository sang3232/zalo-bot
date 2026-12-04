import fs from 'fs';
import path from 'path';
import '../src/env.js';
import { getLogDir } from '../src/paths.js';

const args = process.argv.slice(2);
const loai = args.find(a => !a.startsWith('-')) === 'alerts' ? 'alerts.log' : 'app.log';
const follow = args.includes('--follow') || args.includes('-f');
const lineIdx = args.findIndex(a => a === '--lines' || a === '-n');
const maxLines = Math.max(1, Number(lineIdx >= 0 ? args[lineIdx + 1] : 50) || 50);

const file = path.join(getLogDir(), loai);
if (!fs.existsSync(file)) {
    console.log(`Chưa có file log tại: ${file}`);
    if (!follow) process.exit(0);
}

const inCuoi = (p) => {
    const raw = fs.readFileSync(p, 'utf-8');
    const lines = raw.split(/\r?\n/);
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const slice = lines.slice(-maxLines);
    if (slice.length) console.log(slice.join('\n'));
    return Buffer.byteLength(raw, 'utf-8');
};

let offset = fs.existsSync(file) ? inCuoi(file) : 0;

if (follow) {
    console.log(`--- Đang theo dõi ${file} (Ctrl+C để thoát) ---`);
    const poll = setInterval(() => {
        try {
            if (!fs.existsSync(file)) { offset = 0; return; }
            const st = fs.statSync(file);
            if (st.size < offset) offset = 0;
            if (st.size === offset) return;
            const fd = fs.openSync(file, 'r');
            try {
                const len = st.size - offset;
                const buf = Buffer.alloc(len);
                fs.readSync(fd, buf, 0, len, offset);
                offset = st.size;
                process.stdout.write(buf.toString('utf-8'));
            } finally {
                fs.closeSync(fd);
            }
        } catch { /* bỏ qua lần đọc trùng lúc đang ghi */ }
    }, 800);
    process.on('SIGINT', () => { clearInterval(poll); process.exit(0); });
}
