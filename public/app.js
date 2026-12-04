'use strict';

/* ================= Tiện ích ================= */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const field = (form, name) => form.elements.namedItem(name);

// Tạo phần tử DOM. Chữ luôn được chèn dạng text node (không dùng innerHTML)
// → nội dung tin nhắn Zalo hay công việc do AI tạo không thể chèn mã HTML/JS vào trang.
function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
        if (value === undefined || value === null || value === false) continue;
        if (key === 'class') el.className = value;
        else if (key === 'dataset') Object.assign(el.dataset, value);
        else el.setAttribute(key, value === true ? '' : String(value));
    }
    for (const child of children.flat()) {
        if (child === undefined || child === null || child === false || child === '') continue;
        el.append(child instanceof Node ? child : String(child));
    }
    return el;
}

const pad = (n) => String(n).padStart(2, '0');
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const WEEKDAYS = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const PRIORITY_LABEL = { high: 'Cao', medium: 'Trung bình', low: 'Thấp' };
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };
const BOT_STATES = {
    starting: ['Đang khởi động', 'warn'],
    connecting: ['Đang mở Zalo Web', 'warn'],
    qr: ['Chờ quét mã QR', 'warn'],
    running: ['Đang giám sát Zalo', 'ok'],
    reconnecting: ['Đang kết nối lại', 'warn'],
    stopped: ['Đã dừng', 'danger'],
    'ui-only': ['Chỉ giao diện', 'muted']
};

function parseDue(due) {
    if (!due) return null;
    const [datePart, timePart] = due.split('T');
    const [y, m, d] = datePart.split('-').map(Number);
    if (!timePart) return new Date(y, m - 1, d, 23, 59);
    const [hh, mm] = timePart.split(':').map(Number);
    return new Date(y, m - 1, d, hh, mm);
}
const dueDay = (due) => (due ? due.slice(0, 10) : null);
const isOverdue = (task) => task.status !== 'done' && task.source?.type !== 'holiday' && !!(task.dueEnd || task.due) && parseDue(task.dueEnd || task.due) < new Date();

function formatDue(due, dueEnd = null) {
    if (!due) return 'Không hạn';
    const [datePart, timePart] = due.split('T');
    const [y, m, d] = datePart.split('-');
    const today = new Date();
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    let label = `${d}/${m}${Number(y) !== today.getFullYear() ? `/${y}` : ''}`;
    if (datePart === dateKey(today)) label = 'Hôm nay';
    else if (datePart === dateKey(tomorrow)) label = 'Ngày mai';
    const base = timePart ? `${label} ${timePart}` : label;
    if (!dueEnd || dueEnd === due) return base;
    if (dueDay(dueEnd) === datePart && dueEnd.includes('T')) return `${base}–${dueEnd.slice(11)}`;
    return `${base} → ${formatDue(dueEnd)}`;
}

function formatTime(ts) {
    const d = new Date(ts);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return dateKey(d) === dateKey(new Date()) ? time : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${time}`;
}

// localStorage chỉ dùng cho tuỳ chọn nhỏ của trình duyệt này (âm thanh, sáng/tối)
const prefs = {
    get(key, fallback) {
        try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); }
        catch { return fallback; }
    },
    set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* bỏ qua */ }
    }
};

function applyTheme(mode) {
    const choice = ['light', 'dark', 'auto'].includes(mode) ? mode : 'auto';
    if (choice === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = choice;
    $$('#themeSwitch button[data-theme-choice]').forEach(btn => {
        const active = btn.dataset.themeChoice === choice;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

function normText(s) {
    return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgEl(tag, attrs = {}, ...children) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (v !== undefined && v !== null && v !== false) el.setAttribute(k, String(v));
    }
    for (const c of children.flat()) {
        if (c !== undefined && c !== null && c !== false) el.append(c);
    }
    return el;
}

// Bộ biểu tượng nét 24×24 (thay emoji: cùng một kiểu, theo màu chữ, rõ ở cả nền sáng lẫn tối).
// Mỗi mục: đường "d" của <path>, hoặc "c:cx,cy,r" (hình tròn), "r:x,y,w,h,rx" (hình chữ nhật)
const ICONS = {
    edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'],
    x: ['M18 6 6 18', 'M6 6l12 12'],
    trash: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'],
    sparkles: ['M11 3.5l1.8 4.7 4.7 1.8-4.7 1.8L11 16.5l-1.8-4.7L4.5 10l4.7-1.8z', 'M18.5 14.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z'],
    subtasks: ['M8 5h13', 'M13 12h8', 'M13 19h8', 'M3 3v13a3 3 0 0 0 3 3h4', 'M3 9a3 3 0 0 0 3 3h4'],
    detach: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
    refresh: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'],
    folder: ['M3 7.5a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    plus: ['M12 5v14', 'M5 12h14'],
    filePlus: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M12 11v6', 'M9 14h6'],
    file: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h6'],
    sheet: ['r:3,3,18,18,2', 'M3 9h18', 'M3 15h18', 'M9 3v18'],
    slide: ['r:3,4,18,13,2', 'M8 21h8', 'M12 17v4'],
    undo: ['M9 14 4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'],
    chat: ['M21 12a8.5 8.5 0 0 1-12.4 7.6L3 21l1.4-5.1A8.5 8.5 0 1 1 21 12z'],
    task: ['M9 11l3 3 8-8', 'M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11'],
    clip: ['M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5'],
    globe: ['c:12,12,9', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'],
    image: ['r:3,3,18,18,2.5', 'c:8.5,8.5,1.5', 'M21 15l-5-5L5 21'],
    calendar: ['r:3,4.5,18,16.5,2', 'M16 2.5v4', 'M8 2.5v4', 'M3 10h18'],
    bell: ['M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9', 'M10.3 21a1.9 1.9 0 0 0 3.4 0'],
    alert: ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4', 'M12 17h.01'],
    scissors: ['c:6,6,3', 'c:6,18,3', 'M20 4 8.1 15.9', 'M14.5 14.5 20 20', 'M8.1 8.1 12 12'],
    book: ['M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z', 'M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z'],
    shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', 'M12 8v4', 'M12 16h.01'],
    user: ['c:12,8,4', 'M4 21a8 8 0 0 1 16 0'],
    merge: ['c:18,18,3', 'c:6,6,3', 'M6 21V9a9 9 0 0 0 9 9'],
    link: ['M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7', 'M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7'],
    search: ['c:11,11,7', 'M21 21l-4.3-4.3'],
    news: ['M4 5h12v14H6a2 2 0 0 1-2-2z', 'M16 9h4v8a2 2 0 0 1-2 2', 'M7.5 9h5', 'M7.5 12.5h5', 'M7.5 16h3'],
    flag: ['M5 21V4', 'M5 4h11l-2 4 2 4H5'],
    check: ['M20 6 9 17l-5-5'],
    repeat: ['M17 2l4 4-4 4', 'M3 11V9a3 3 0 0 1 3-3h15', 'M7 22l-4-4 4-4', 'M21 13v2a3 3 0 0 1-3 3H3'],
    hand: ['M18 11V6a2 2 0 0 0-4 0v5', 'M14 10V4a2 2 0 0 0-4 0v6', 'M10 10.5V6a2 2 0 0 0-4 0v8', 'M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.9-6-2.4l-3.6-3.6a2 2 0 0 1 2.8-2.8L7 15'],
    help: ['c:12,12,9', 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3', 'M12 17h.01'],
    inbox: ['M22 12h-6l-2 3h-4l-2-3H2', 'M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z'],
    upload: ['M12 20V9', 'M7 14l5-5 5 5', 'M5 4h14'],
    note: ['M8 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-3', 'M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4Z'],
    external: ['M15 3h6v6', 'M10 14 21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
    clock: ['c:12,12,9', 'M12 7v5l3 2'],
    stop: ['r:6,6,12,12,2'],
    arrow: ['M5 12h14', 'M13 6l6 6-6 6'],
    ban: ['c:12,12,9', 'M5.6 5.6l12.8 12.8'],
    child: ['M6 4v7a4 4 0 0 0 4 4h9', 'M15 11l4 4-4 4'],
    video: ['r:3,6,13,12,2', 'M16 10.5l5-3v9l-5-3'],
    download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
    star: ['M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5L12 17.8 6.2 21l1.1-6.5L2.6 9.9l6.5-.9Z']
};
function ico(name, cls = '') {
    const svg = svgEl('svg', { class: cls ? `ico ${cls}` : 'ico', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    for (const p of ICONS[name] || ICONS.help) {
        if (p.startsWith('c:')) {
            const [cx, cy, r] = p.slice(2).split(',');
            svg.append(svgEl('circle', { cx, cy, r }));
        } else if (p.startsWith('r:')) {
            const [x, y, width, height, rx] = p.slice(2).split(',');
            svg.append(svgEl('rect', { x, y, width, height, rx }));
        } else {
            svg.append(svgEl('path', { d: p }));
        }
    }
    return svg;
}
// Nút biểu tượng (chỉ có hình) — luôn kèm title + aria-label cho người dùng bàn phím / trình đọc màn hình
function iconBtn(icon, label, dataset, { danger = false, cls = '', title = label } = {}) {
    return h('button', { type: 'button', class: `icon-btn${danger ? ' danger' : ''}${cls ? ` ${cls}` : ''}`, title, 'aria-label': label, dataset }, ico(icon));
}
// Nút đang chạy: khoá nút, hiện vòng quay + chữ; trả về hàm trả nút về đúng như cũ (giữ cả biểu tượng)
function nutBan(btn, text = '') {
    const cu = [...btn.childNodes].map(n => n.cloneNode(true));
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.replaceChildren(h('span', { class: 'spin', 'aria-hidden': 'true' }), text);
    return () => {
        btn.disabled = false;
        btn.removeAttribute('aria-busy');
        btn.replaceChildren(...cu);
    };
}

const fmtUsd = (v) => {
    const n = Number(v) || 0;
    if (n === 0) return '$0.0000';
    return n >= 1 ? `$${n.toFixed(2)}` : n >= 0.01 ? `$${n.toFixed(3)}` : `$${n.toFixed(4)}`;
};

/* ================= Trạng thái ================= */
const startDay = new Date();
const state = {
    config: null,
    ai: null,
    localAi: null,
    aiUsage: null,
    duLieuMang: null,
    mang: null,
    bot: null,
    tasks: [],
    messages: [],
    alerts: [],
    docs: [],
    memory: { daCo: [], chuaCo: [] },
    calMonth: new Date(startDay.getFullYear(), startDay.getMonth(), 1),
    selectedDate: dateKey(startDay),
    taskFilter: 'open',
    taskGroupMode: prefs.get('taskGroupMode', 'grouped'),
    taskSearch: '',
    mergeMode: false,
    mergeIds: new Set(),
    ovMsgQuery: '',
    ovMsgMode: 'all',
    editingId: null,
    editingDocId: null,
    pendingDocFiles: [],     // file dán / thả / chọn, chờ bấm "Lưu tài liệu": { id, file, ten, thumb }
    openDetails: new Set(),   // công việc đang mở "Chi tiết & nguồn" — giữ mở khi danh sách vẽ lại
    openSubtasks: new Set(),  // công việc chưa có việc con nhưng đang mở khung "Việc con"
    closedSubtasks: new Set(), // công việc có việc con đang thu gọn khung "Việc con"
    settingsDirty: false,
    kho: null,                // thống kê kho tin (src/kho.js)
    khoFile: null,            // thống kê kho file (src/khofile.js)
    daBoQua: 0,               // số tin của đoạn chat cấm đọc đã bỏ qua
    anDaXem: null,            // trạng thái chặn "đã xem" (src/andaxem.js)
    docBu: null,              // đọc bù khoảng vắng (src/docbu.js)
    choDuyet: [],             // đề xuất của trợ lý chờ duyệt
    canPhanHoi: [],           // tin cần Chủ nhân phản hồi (src/bantin.js)
    quiz: { cauHoi: [], choTraLoi: 0, daTraLoi: 0 }, // câu hỏi trắc nghiệm (src/tracnghiem.js)
    onThi: { baiThi: [], sapToi: 0 },                  // Góc ôn thi (src/onthi.js)
    quizFilter: 'all'
};

/* ================= Gọi API ================= */
async function api(method, url, body) {
    const options = { method, credentials: 'same-origin', headers: {} };
    if (method !== 'GET') {
        options.headers['Content-Type'] = 'application/json';
        options.body = JSON.stringify(body ?? {});
    }
    let res;
    try {
        res = await fetch(url, options);
    } catch {
        throw new Error('Không kết nối được bot. Bot có đang chạy không?');
    }
    if (res.status === 401) {
        reloadForSession();
        throw new Error('Phiên đã hết hạn, đang tải lại trang…');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
    return data;
}

// Cookie phiên được cấp khi tải trang; nếu mất thì tải lại trang (chỉ một lần, tránh lặp vô hạn)
function reloadForSession() {
    let canReload = false;
    try {
        canReload = !sessionStorage.getItem('zb-reloaded');
        if (canReload) sessionStorage.setItem('zb-reloaded', '1');
    } catch {
        canReload = false;
    }
    if (canReload) location.reload();
}

/* ================= Thông báo ================= */
function toast(message, tone = 'info', ms = 4000, { onClick = null } = {}) {
    const el = h('div', { class: `toast toast-${tone}${onClick ? ' is-action' : ''}`, role: 'status' }, message,
        onClick ? h('button', { type: 'button', class: 'toast-act' }, 'Mở') : null);
    if (onClick) el.addEventListener('click', () => { onClick(); el.remove(); });
    $('#toasts').append(el);
    setTimeout(() => {
        el.classList.add('is-leaving');
        setTimeout(() => el.remove(), 300);
    }, ms);
}

let audioCtx = null;
function ensureAudio() {
    try {
        audioCtx ||= new AudioContext();
        if (audioCtx.state === 'suspended') audioCtx.resume();
    } catch { audioCtx = null; }
}

function playAlarm() {
    ensureAudio();
    if (!audioCtx) return;
    const t0 = audioCtx.currentTime;
    [880, 1175, 1568].forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        const start = t0 + i * 0.22;
        osc.type = 'square';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.2);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.21);
    });
}

function notifyAlert(alert) {
    toast(`Tin khẩn · ${alert.sender}: ${alert.content}`, 'danger', 10000);
    if (prefs.get('uiSound', true)) playAlarm();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
        try {
            new Notification(`Tin khẩn từ ${alert.sender}`, { body: alert.content.slice(0, 180), tag: alert.id });
        } catch { /* bỏ qua */ }
    }
}

// Nhắc lịch / đã lên lịch từ file, ảnh / file cần tải (src/reminders.js, src/autoplan.js)
function playChime() {
    ensureAudio();
    if (!audioCtx) return;
    const t0 = audioCtx.currentTime;
    [659, 880].forEach((freq, i) => {
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        const start = t0 + i * 0.3;
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.15, start + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.5);
        osc.connect(gain).connect(audioCtx.destination);
        osc.start(start);
        osc.stop(start + 0.55);
    });
}

function notifyNotice(notice) {
    const isReminder = notice.kind === 'reminder';
    const text = notice.body ? `${notice.title}: ${notice.body}` : notice.title;
    const tone = {
        reminder: 'warn', conflict: 'warn', cancelled: 'warn', 'need-file': 'info', merged: 'info', subtasks: 'ok', gap: 'warn', watch: 'warn', digest: 'ok', 'file-doc': 'ok',
        'an-da-xem': 'warn', 'thu-hoi': 'warn', 'lua-dao': 'danger', 'giai-tan': 'warn', 'doc-bu': 'ok', 'on-thi': 'info', 'local-ai-catchup': 'ok',
        'cach-ly': 'info', 'cach-ly-nguy': 'danger',
        'mat-mang': 'danger', 'co-mang': 'ok',
        'phien-zalo': 'danger', 'phien-zalo-on': 'ok', 'trinh-duyet': 'ok', 'trinh-duyet-cho': 'warn'
    }[notice.kind] || 'ok';
    const moThi = notice.kind === 'on-thi' && notice.onThi ? () => moBaiThi(notice.onThi, { lam: true }) : null;
    const moCachLy = String(notice.kind).startsWith('cach-ly') ? () => showView('files') : null;
    toast(text, tone, isReminder || moThi || ['conflict', 'gap', 'watch', 'an-da-xem', 'thu-hoi', 'lua-dao', 'giai-tan', 'cach-ly-nguy', 'phien-zalo', 'mat-mang', 'trinh-duyet-cho'].includes(notice.kind) ? 20000 : 10000, { onClick: moThi || moCachLy });
    if ((isReminder || moThi || notice.kind === 'watch') && prefs.get('uiSound', true)) playChime();
    // Zalo bị đăng xuất / giao diện Zalo đổi / mất mạng: bot đang "mù" → kêu như tin khẩn
    if ((notice.kind === 'phien-zalo' || notice.kind === 'mat-mang') && prefs.get('uiSound', true)) playAlarm();
    if (String(notice.kind).startsWith('trinh-duyet')) loadTrinhDuyet();
    if (notice.kind === 'digest' && agent.loaded) loadSessions();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
        try {
            new Notification(notice.title, { body: String(notice.body || '').slice(0, 180), tag: `${notice.kind}-${notice.taskId || notice.at}` });
        } catch { /* bỏ qua */ }
    }
}

/* ================= Hiển thị: trạng thái ================= */
function renderStatus() {
    const mang = state.mang || state.bot?.mang || null;
    let [label, tone] = BOT_STATES[state.bot?.state] || ['Không rõ', 'muted'];
    let detail = state.bot?.detail || '';
    if (state.bot?.state === 'running' && (mang?.trangThai === 'offline' || mang?.trangThai === 'zalo_down')) {
        tone = mang.trangThai === 'offline' ? 'danger' : 'warn';
        label = mang.trangThai === 'offline' ? 'Mất Internet (Zalo tạm ngưng)' : 'Mất kết nối tới Zalo';
        detail = mang.lyDo || detail;
    }
    $('#botDot').dataset.tone = tone;
    $('#botText').textContent = label;
    $('#botText').title = detail;

    const ai = state.ai;
    const la = state.localAi;
    let aiLabel = 'AI: tắt';
    let aiTone = 'muted';
    if (la?.active) {
        if (ai?.enabled && ai?.lastError) { aiLabel = 'AI: có lỗi gần đây'; aiTone = 'danger'; }
        else if (ai?.hasKey) { aiLabel = 'AI: Bonsai + OpenRouter'; aiTone = 'ok'; }
        else { aiLabel = `AI: ${la.model || 'bonsai-2.5-27b'}`; aiTone = 'ok'; }
    } else if (ai?.enabled && !ai.hasKey) { aiLabel = 'AI: chưa có API key'; aiTone = 'warn'; }
    else if (ai?.enabled && ai.lastError) { aiLabel = 'AI: có lỗi gần đây'; aiTone = 'danger'; }
    else if (ai?.enabled) { aiLabel = `AI: ${ai.model}`; aiTone = 'ok'; }
    $('#aiDot').dataset.tone = aiTone;
    $('#aiText').textContent = aiLabel;
    $('#aiText').title = ai?.lastError || '';

    const localRow = $('#localAiRow');
    if (localRow) {
        localRow.hidden = !la?.active;
        if (la?.active) {
            let lTone = 'ok';
            let lText = `Bonsai: ${la.serverRunning ? 'đang nạp VRAM' : 'sẵn sàng'}`;
            if (la.draining) {
                lTone = 'warn';
                lText = `Bonsai: đang chạy bù (${la.queuedMessages || 0} chờ)`;
            } else if (!la.allowed) {
                lTone = la.manualPaused ? 'muted' : 'warn';
                const q = la.queuedMessages ? ` · ${la.queuedMessages} chờ` : '';
                lText = `Bonsai: ${la.primaryReason || 'tạm dừng'}${q}`;
            } else if (la.serverRunning && la.snap?.gpuTempC != null) {
                lText += ` (${la.snap.gpuTempC}°C)`;
            } else if (la.queuedMessages) {
                lText += ` · ${la.queuedMessages} chờ`;
            }
            $('#localAiDot').dataset.tone = lTone;
            $('#localAiText').textContent = lText;
            $('#localAiText').title = (la.reasons || []).map(r => r.detail ? `${r.label}: ${r.detail}` : r.label).join('\n');
        }
    }

    // DOM Watchdog status
    const dom = state.bot?.domHealth;
    let domLabel = 'DOM: …';
    let domTone = 'muted';
    if (dom?.trangThai === 'ok') {
        domLabel = `DOM: Khớp ${dom.diem}%`;
        domTone = 'ok';
    } else if (dom?.trangThai === 'chua_mo_chat') {
        domLabel = 'DOM: Chờ mở chat';
        domTone = 'ok';
    } else if (dom?.trangThai === 'chua_dang_nhap') {
        domLabel = 'DOM: Chờ đăng nhập';
        domTone = 'muted';
    } else if (dom?.trangThai === 'degraded') {
        domLabel = `DOM: Cảnh báo (${dom.diem}%)`;
        domTone = 'warn';
    } else if (dom?.trangThai === 'dom_changed') {
        domLabel = 'DOM: Đổi cấu trúc!';
        domTone = 'danger';
    } else if (dom?.trangThai) {
        domLabel = `DOM: ${dom.trangThai}`;
    }
    const domDotEl = $('#domDot');
    if (domDotEl) domDotEl.dataset.tone = domTone;
    const domTextEl = $('#domText');
    if (domTextEl) {
        domTextEl.textContent = domLabel;
        domTextEl.title = dom?.canhBao || '';
    }

    // Trạng thái Internet / kết nối tới Zalo (src/ketnoimang.js)
    let netTone = 'muted';
    let netLabel = 'Internet: đang kiểm tra…';
    if (mang?.trangThai === 'offline') {
        netTone = 'danger';
        netLabel = 'Internet: MẤT KẾT NỐI';
    } else if (mang?.trangThai === 'zalo_down') {
        netTone = 'warn';
        netLabel = 'Internet: Có (Zalo lỗi)';
    } else if (mang?.trangThai === 'online') {
        netTone = 'ok';
        const choDongBat = state.config?.anDaXem?.thoiGianChoDong !== false;
        const heSoStr = choDongBat && mang.nhipCho?.heSo != null && mang.nhipCho.muc !== 'chua_ro'
            ? ` · chờ ${mang.nhipCho.heSo}x` : '';
        netLabel = mang.doTreMs != null ? `Internet: ổn định (${mang.doTreMs} ms${heSoStr})` : 'Internet: ổn định';
    }
    const netDotEl = $('#netDot');
    if (netDotEl) netDotEl.dataset.tone = netTone;
    const netTextEl = $('#netText');
    if (netTextEl) {
        const choDongBat = state.config?.anDaXem?.thoiGianChoDong !== false;
        const nhipText = mang?.nhipCho?.muc && mang.nhipCho.muc !== 'chua_ro'
            ? `Tốc độ: ${mang.nhipCho.nhan} (${choDongBat ? `hệ số chờ động ${mang.nhipCho.heSo}x` : 'đang dùng mức cố định 1x'})` : '';
        netTextEl.textContent = netLabel;
        netTextEl.title = [
            mang?.lyDo,
            nhipText,
            mang?.matTuLuc ? `Mất từ: ${formatTime(mang.matTuLuc)}` : '',
            mang?.kiemTraCuoi ? `Kiểm tra lúc: ${formatTime(mang.kiemTraCuoi)}` : '',
            mang?.chiTiet ? `Chi tiết: ${mang.chiTiet}` : ''
        ].filter(Boolean).join(' · ');
    }

    const pill = $('#keyPill');
    pill.textContent = ai?.hasKey ? `Đã lưu: ${ai.maskedKey}${ai.keyFromEnv ? ' (từ .env)' : ''}` : 'Chưa có key';
    pill.dataset.tone = ai?.hasKey ? 'ok' : 'warn';

    renderLocalAi();
    renderBanner();
}

function renderLocalAi() {
    const card = $('#localAiCard');
    if (!card) return;
    const la = state.localAi;
    card.hidden = !la?.enabled;
    if (!la?.enabled) return;

    const badgeEl = $('#localAiBadge');
    const subEl = $('#localAiSub');
    const metricsEl = $('#localAiMetrics');
    const pauseBtn = $('#localAiPauseBtn');
    const unloadBtn = $('#localAiUnloadBtn');
    const drainBtn = $('#localAiDrainBtn');

    if (!la.active) {
        badgeEl.dataset.tone = 'muted';
        badgeEl.textContent = 'Bị ghi đè env';
        subEl.textContent = la.primaryReason || 'Đang dùng OPENROUTER_BASE_URL';
    } else if (la.draining) {
        badgeEl.dataset.tone = 'warn';
        badgeEl.textContent = 'Đang chạy bù';
        subEl.textContent = `Đang xử lý lại ${la.queuedMessages || 0} tin thường xếp hàng…`;
    } else if (!la.allowed) {
        badgeEl.dataset.tone = la.manualPaused ? 'muted' : 'warn';
        badgeEl.textContent = la.manualPaused ? 'Đang tạm dừng' : 'Đang nhường máy';
        subEl.textContent = (la.reasons || []).map(r => r.detail ? `${r.label} (${r.detail})` : r.label).join(' · ') || la.primaryReason || 'Tạm dừng';
    } else if (la.serverRunning) {
        badgeEl.dataset.tone = 'ok';
        badgeEl.textContent = 'Đang chạy GPU';
        subEl.textContent = `Model ${la.model} đang nạp VRAM (PID ${la.serverPid}, ưu tiên ${la.priority || 'below_normal'})`;
    } else {
        badgeEl.dataset.tone = 'ok';
        badgeEl.textContent = 'Sẵn sàng (ngủ đông)';
        subEl.textContent = `Model ${la.model} sẽ tự nạp khi có việc và tự trả VRAM lúc nhàn rỗi`;
    }

    const parts = [];
    const s = la.snap;
    if (s) {
        if (s.gpuFreeMB != null && s.gpuTotalMB != null) parts.push(`VRAM trống: ${s.gpuFreeMB}/${s.gpuTotalMB} MB`);
        if (s.gpuTempC != null) parts.push(`Nhiệt GPU: ${s.gpuTempC}°C`);
        if (s.acOnline != null) parts.push(s.acOnline ? 'Đang cắm sạc AC' : 'Đang dùng pin');
        if (s.batteryPct != null) parts.push(`Pin: ${s.batteryPct}%`);
        if (s.micActive || s.camActive) parts.push(`${s.micActive ? 'Mic' : ''}${s.micActive && s.camActive ? '/' : ''}${s.camActive ? 'Cam' : ''} đang bật`);
    }
    parts.push(`Hàng đợi chạy bù: ${la.queuedMessages || 0} tin`);
    metricsEl.textContent = parts.join(' · ');

    if (pauseBtn) pauseBtn.textContent = la.manualPaused ? 'Tiếp tục Bonsai' : 'Tạm dừng';
    if (unloadBtn) unloadBtn.hidden = !la.serverRunning;
    if (drainBtn) drainBtn.hidden = !(la.queuedMessages > 0 && la.allowed && !la.draining);
}

function renderBanner() {
    const banner = $('#botBanner');
    const detail = state.bot?.detail ? ` ${state.bot.detail}.` : '';
    const messages = {
        qr: ['warn', `Bot đang chờ quét mã QR Zalo.${detail}`],
        reconnecting: ['warn', `Mất kết nối Zalo Web, đang thử lại…${detail}`],
        stopped: ['danger', 'Bot đã dừng giám sát Zalo. Hãy chạy lại start-zalobot.bat.'],
        'ui-only': ['muted', 'Đang chạy chế độ chỉ giao diện: không đọc tin nhắn Zalo. Dùng ô "Thử bộ lọc" để kiểm tra.']
    };
    const entry = messages[state.bot?.state];
    banner.hidden = !entry;
    if (entry) {
        banner.dataset.tone = entry[0];
        banner.textContent = entry[1];
    }

    // Cảnh báo DOM Watchdog nếu Zalo Web đổi cấu trúc
    const domBanner = $('#domBanner');
    if (domBanner) {
        const dom = state.bot?.domHealth;
        if (dom?.trangThai === 'dom_changed' || dom?.trangThai === 'degraded') {
            domBanner.hidden = false;
            domBanner.dataset.tone = dom.trangThai === 'dom_changed' ? 'danger' : 'warn';
            const titleEl = $('#domBannerTitle');
            const descEl = $('#domBannerDesc');
            if (titleEl) titleEl.textContent = dom.trangThai === 'dom_changed' ? 'Zalo Web có thể đã đổi giao diện' : 'Một số bộ chọn DOM không khớp';
            if (descEl) descEl.textContent = dom.canhBao || 'Kiểm tra lại bộ chọn hoặc chạy npm run soi-zalo để cập nhật.';
        } else {
            domBanner.hidden = true;
        }
    }

    // Banner cảnh báo mất Internet / không kết nối được tới Zalo
    const netBanner = $('#netBanner');
    if (netBanner) {
        const mang = state.mang || state.bot?.mang || null;
        if (mang?.trangThai === 'offline' || mang?.trangThai === 'zalo_down') {
            netBanner.hidden = false;
            netBanner.dataset.tone = mang.trangThai === 'offline' ? 'danger' : 'warn';
            const titleEl = $('#netBannerTitle');
            const descEl = $('#netBannerDesc');
            if (titleEl) {
                titleEl.textContent = mang.trangThai === 'offline'
                    ? 'Mất kết nối Internet — Zalo Web không nhận được tin nhắn mới'
                    : 'Máy có Internet nhưng không kết nối được tới Zalo';
            }
            if (descEl) {
                const tu = mang.matTuLuc ? `Mất từ ${formatTime(mang.matTuLuc)}. ` : '';
                const duoi = mang.trangThai === 'offline'
                    ? 'Sau khi có mạng lại, bot sẽ tự kiểm tra và đọc bù tin bị lỡ.'
                    : 'Có thể máy chủ Zalo hoặc đường truyền tới Zalo đang gián đoạn.';
                descEl.textContent = `${tu}${duoi}${mang.chiTiet ? ` (${mang.chiTiet})` : ''}`;
            }
        } else {
            netBanner.hidden = true;
        }
    }
}

function setConnection(ok) {
    $('#connDot').dataset.tone = ok ? 'ok' : 'danger';
    $('#connText').textContent = ok ? 'Máy chủ: đã kết nối' : 'Máy chủ: mất kết nối, đang thử lại…';
}

/* ================= Hiển thị: tổng quan ================= */
const emptyItem = (text) => h('li', { class: 'empty' }, text);

function badge(text, cls = '', icon = null) {
    return h('span', { class: `badge ${cls}` }, icon ? ico(icon) : null, text);
}

function alertItem(alert) {
    return h('li', { class: 'feed-item is-alert' },
        h('div', { class: 'feed-meta' },
            h('span', { class: 'feed-time' }, formatTime(alert.at)),
            h('strong', {}, alert.sender),
            alert.isTest && badge('Thử'),
            alert.source === 'ai' && badge('AI', 'tone-ai')),
        h('p', { class: 'feed-text' }, alert.content),
        h('p', { class: 'feed-reason' }, alert.reason));
}

// Dòng xem trước bị Zalo cắt ("…" cuối tin)
const BI_CAT_RE = /(?:…|\.\.\.)\s*$/;

// Tin trả lời (trích dẫn) một tin trước: khối trích dẫn; kho có tin gốc thì bấm để xem tin gốc + ngữ cảnh
function replyQuote(tl) {
    if (!tl || !(tl.nguoi || tl.chu)) return null;
    const noiDung = [h('strong', {}, `↪ ${tl.nguoi || '?'}`), h('span', {}, tl.chu || '…')];
    return tl.ma
        ? h('button', { type: 'button', class: 'reply-quote is-link', dataset: { source: `T:${tl.ma}` }, title: 'Xem tin gốc' }, ...noiDung)
        : h('div', { class: 'reply-quote', title: 'Tin gốc chưa có trong kho (bot chưa thấy tin đó)' }, ...noiDung);
}

const ANH_DUOI_RE = /^(png|jpe?g|webp|gif|bmp)$/i;
const RE_TIN_ANH_TEXT = /^\[?(?:\d+\s+)?(?:hình ảnh|hinh anh|ảnh|anh|image|photo)\]?$/i;

function imageGallery(anhList, meta = {}) {
    if (!Array.isArray(anhList) || !anhList.length) return null;
    const items = anhList.map((a, idx) => ({
        ma: a.ma,
        url: a.url || `/api/files/${a.ma}/anh`,
        ten: a.ten || `Ảnh #${a.ma || idx + 1}`,
        kichThuoc: Number(a.kichThuoc) || 0,
        tomTat: a.tomTat || '',
        sender: meta.sender || '',
        chat: meta.chat || '',
        luc: meta.luc || null,
        recalledAt: meta.recalledAt || null,
        maKho: meta.maKho || null
    }));
    const wrap = h('div', { class: `msg-gallery${meta.compact ? ' is-compact' : ''}` });
    items.forEach((item, idx) => {
        const img = h('img', { src: item.url, alt: item.ten, loading: 'lazy' });
        img.addEventListener('error', () => {
            btn.classList.add('is-broken');
            img.replaceWith(h('span', { class: 'msg-img-broken' }, ico('image'), 'Không đọc được ảnh'));
        }, { once: true });
        const btn = h('button', {
            type: 'button',
            class: `msg-img-btn${item.recalledAt ? ' is-recalled' : ''}`,
            title: item.recalledAt
                ? `${item.ten} (đã thu hồi lúc ${formatTime(item.recalledAt)} — bấm để phóng to)`
                : `${item.ten} — bấm để phóng to`
        },
            img,
            item.recalledAt ? h('span', { class: 'msg-img-tag' }, '↩️ Đã thu hồi') : null);
        btn.addEventListener('click', () => openImageModal(items, idx));
        wrap.append(btn);
    });
    return wrap;
}

function messageMedia(m, { compact = false } = {}) {
    const recalledAt = m.thuHoi || m.thuHoiLuc || null;
    const sender = m.nguoiGui || m.sender || '';
    const chat = m.doanChat || m.groupName || m.sender || '';
    const luc = m.guiLuc || m.luc || m.at || null;
    const maKho = m.maKho || m.ma || null;
    if (Array.isArray(m.anh) && m.anh.length) {
        return imageGallery(m.anh, { sender, chat, luc, recalledAt, maKho, compact });
    }
    const text = String(m.noiDung ?? m.content ?? '').trim();
    const laTinAnh = Number(m.soAnh) > 0 || RE_TIN_ANH_TEXT.test(text);
    if (!laTinAnh) return null;
    if (recalledAt) {
        return h('p', { class: 'msg-img-missing is-recalled' }, ico('image'), 'Tin có ảnh đã bị thu hồi trước khi bot kịp lưu ảnh gốc.');
    }
    return h('p', { class: 'msg-img-missing' }, ico('image'), 'Ảnh chưa lưu được (Zalo chỉ cho đọc ảnh khi đoạn chat từng mở hoặc bật Tự mở chat).');
}

function messageItem(msg) {
    return h('li', { class: `feed-item${msg.urgent ? ' is-urgent' : ''}`, title: msg.reason || '' },
        h('div', { class: 'feed-meta' },
            h('span', { class: 'feed-time' }, formatTime(msg.at)),
            h('strong', {}, msg.sender),
            msg.isGroup && msg.groupName && msg.groupName !== msg.sender && h('span', { class: 'muted' }, `· ${msg.groupName}`),
            msg.isTest && badge('Thử'),
            msg.urgent && badge(msg.alerted ? 'Đã báo động' : 'Khẩn', 'tone-danger'),
            msg.source === 'ai' && badge('AI', 'tone-ai'),
            msg.thuHoi && h('span', { class: 'badge tone-warn', title: `Người gửi thu hồi lúc ${formatTime(msg.thuHoi)} — đây là bản bot lưu lúc tin tới` }, ico('undo'), 'Đã thu hồi'),
            msg.luaDao && h('span', { class: 'badge tone-danger', title: msg.luaDao }, ico('shield'), 'Nghi lừa đảo'),
            msg.daDocDu && h('span', { class: 'badge', title: 'Zalo cắt dòng xem trước — bot đã mở chat lấy bản đủ' }, ico('book'), 'Đã đọc đủ'),
            !msg.daDocDu && BI_CAT_RE.test(msg.content || '') && (msg.thuHoi
                ? h('span', { class: 'badge', title: 'Zalo cắt dòng xem trước trước khi người gửi thu hồi — không thể lấy thêm bản đủ' }, ico('scissors'), 'Bị cắt (chỉ còn xem trước)')
                : h('span', { class: 'badge', title: 'Zalo cắt dòng xem trước — bot chưa lấy được bản đủ (Cài đặt → Đọc đủ tin bị cắt, hoặc Đọc bù khoảng này)' }, ico('scissors'), 'Bị cắt'))),
        replyQuote(msg.traLoi),
        h('p', { class: `feed-text${msg.thuHoi ? ' is-recalled' : ''}` }, msg.content),
        messageMedia(msg),
        msg.luaDao && h('p', { class: 'feed-reason' }, msg.luaDao),
        msg.urgent && msg.reason && h('p', { class: 'feed-reason' }, msg.reason));
}

function renderStats() {
    const today = dateKey(new Date());
    const isToday = (ts) => dateKey(new Date(ts)) === today;
    const open = state.tasks.filter(t => t.status !== 'done' && t.source?.type !== 'holiday');
    const alertsToday = state.alerts.filter(a => isToday(a.at)).length;
    const overdue = open.filter(isOverdue).length;
    $('#statMessages').textContent = state.messages.filter(m => isToday(m.at)).length;
    $('#statAlerts').textContent = alertsToday;
    $('#statOpen').textContent = open.length;
    $('#statOverdue').textContent = overdue;
    // Trạng thái hiện bằng hình (ô đỏ), không chỉ bằng con số
    $('#statOverdue').closest('.stat')?.classList.toggle('is-hot', overdue > 0);
    $('#statAlerts').closest('.stat')?.classList.toggle('is-warm', alertsToday > 0);
    renderAgenda(open);
}

// "Sắp tới" trên Tổng quan: việc quá hạn + hôm nay + 7 ngày tới, nhóm theo ngày; bấm một dòng → mở ngày đó trên Lịch
function renderAgenda(open = state.tasks.filter(t => t.status !== 'done' && t.source?.type !== 'holiday')) {
    const list = $('#agendaList');
    if (!list) return;
    const now = new Date();
    const today = dateKey(now);
    const limit = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 7));
    const rows = sortTasks(open.filter(t => t.due && (isOverdue(t) || dueDay(t.due) <= limit)));
    const shown = rows.slice(0, 9);
    const groupOf = (t) => {
        if (isOverdue(t)) return ['late', 'Quá hạn'];
        const day = dueDay(t.due) < today ? today : dueDay(t.due);   // việc nhiều ngày đang diễn ra → xếp vào hôm nay
        if (day === today) return [day, 'Hôm nay'];
        const [y, m, d] = day.split('-').map(Number);
        const date = new Date(y, m - 1, d);
        const tomorrow = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
        return [day, day === tomorrow ? 'Ngày mai' : `${WEEKDAYS[date.getDay()]}, ${pad(d)}/${pad(m)}`];
    };
    const nodes = [];
    let lastGroup = null;
    for (const t of shown) {
        const [key, label] = groupOf(t);
        if (key !== lastGroup) {
            nodes.push(h('li', { class: `agenda-day${key === 'late' ? ' is-late' : ''}` }, label));
            lastGroup = key;
        }
        const time = t.due.includes('T') ? t.due.slice(11, 16) : '';
        const chat = t.source?.chat || t.source?.group || '';
        const parent = t.parentId ? taskById(t.parentId) : null;
        const phan = [chat, key === 'late' ? formatDue(t.due, t.dueEnd) : ''].filter(Boolean).join(' · ');
        const sub = parent || phan
            ? [parent ? h('span', { class: 'agenda-parent', title: `Việc con của "${parent.title}"` }, ico('child'), parent.title) : null, parent && phan ? ' · ' : null, phan || null].filter(Boolean)
            : null;
        nodes.push(h('li', {},
            h('button', { type: 'button', class: `agenda-row${key === 'late' ? ' is-late' : ''}`, dataset: { agendaDate: dueDay(t.due) }, title: 'Mở ngày này trên Lịch' },
                h('span', { class: `agenda-time${time ? '' : ' is-allday'}` }, time || 'Cả ngày'),
                h('span', { class: 'agenda-main' },
                    h('span', { class: 'agenda-title' }, t.title),
                    sub ? h('span', { class: 'agenda-sub' }, ...sub) : null),
                h('span', { class: `prio-dot prio-${t.priority}`, title: `Ưu tiên: ${PRIORITY_LABEL[t.priority] || t.priority}` }))));
    }
    if (!nodes.length) nodes.push(emptyItem('Không có việc nào trong 7 ngày tới'));
    list.replaceChildren(...nodes);
    const sub = $('#agendaSub');
    if (sub) sub.textContent = rows.length > shown.length ? `${shown.length} / ${rows.length} việc — quá hạn, hôm nay và 7 ngày tới` : 'Việc quá hạn, hôm nay và 7 ngày tới';
}

function renderOverview() {
    const now = new Date();
    $('#todayText').textContent = `${WEEKDAYS[now.getDay()]}, ${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
    renderStats();

    const alerts = state.alerts.slice(-30).reverse();
    $('#alertList').replaceChildren(...(alerts.length ? alerts.map(alertItem) : [emptyItem('Chưa có cảnh báo nào')]));

    const q = normText(state.ovMsgQuery.trim());
    const mode = state.ovMsgMode || 'all';
    const filtered = state.messages.filter(m => {
        if (mode === 'urgent' && !m.urgent) return false;
        if (mode === 'image' && !((Array.isArray(m.anh) && m.anh.length) || Number(m.soAnh) > 0 || RE_TIN_ANH_TEXT.test(String(m.content || '').trim()))) return false;
        if (mode === 'recalled' && !m.thuHoi) return false;
        if (!q) return true;
        const hay = normText(`${m.sender || ''} ${m.groupName || ''} ${m.content || ''} ${m.reason || ''}`);
        return hay.includes(q);
    });
    const messages = filtered.slice(-60).reverse();
    const ovCount = $('#ovMsgCount');
    if (ovCount) {
        ovCount.textContent = (q || mode !== 'all')
            ? `Khớp ${filtered.length} / ${state.messages.length} tin gần đây`
            : `Cập nhật trực tiếp (${state.messages.length})`;
    }
    $('#messageList').replaceChildren(...(messages.length
        ? messages.map(messageItem)
        : [emptyItem((q || mode !== 'all')
            ? 'Không có tin nào khớp bộ lọc hiện tại'
            : 'Chưa có tin nhắn mới. Tin sẽ hiện ở đây ngay khi Zalo nhận được.')]));
}

function meterSvg(pct, tone = '') {
    const w = Math.max(0, Math.min(100, Number(pct) || 0));
    return svgEl('svg', { viewBox: '0 0 100 8', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${w}%` },
        svgEl('rect', { class: 'svg-track', x: 0, y: 0, width: 100, height: 8, rx: 4 }),
        svgEl('rect', { class: `svg-fill${tone ? ` ${tone}` : ''}`, x: 0, y: 0, width: w, height: 8, rx: 4 }));
}

// Dữ liệu mạng của trình duyệt bot (src/tietkiem.js)
const TEN_LOAI_DU_LIEU = { anh: 'Ảnh', video: 'Video / âm thanh', tai_file: 'Tải file', tin_nhan: 'Tin nhắn', ma_trang: 'Mã trang Zalo', khac: 'Khác' };
const MB = (b) => (Number(b) || 0) >= 1048576 * 10 ? `${Math.round(b / 1048576)} MB` : `${((Number(b) || 0) / 1048576).toFixed(1)} MB`;
function renderDuLieuMang() {
    const d = state.duLieuMang;
    if (!$('#duLieuCard')) return;
    if (!d) { $('#duLieuHomNayBadge').textContent = 'Chưa có số liệu'; return; }
    const hn = d.homNay || { nhan: 0, gui: 0, theoLoai: {} };
    $('#duLieuHomNayBadge').textContent = `Hôm nay ↓ ${MB(hn.nhan)} · ↑ ${MB(hn.gui)}`;
    $('#duLieuLoai').replaceChildren(...Object.entries(hn.theoLoai || {}).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])
        .map(([k, v]) => h('span', { class: 'chip' }, `${TEN_LOAI_DU_LIEU[k] || k}: ${MB(v)}`)));
    const ngay = (d.ngay || []).slice(0, 7);
    const max = Math.max(1, ...ngay.map(x => x.nhan + x.gui));
    $('#duLieuNgay').replaceChildren(...ngay.map(x => {
        const thanh = h('i');
        thanh.style.width = `${Math.round((x.nhan + x.gui) / max * 100)}%`;   // CSSOM — CSP chặn thuộc tính style viết sẵn
        return h('li', {},
            h('span', { class: 'muted small' }, x.ngay.slice(8) + '/' + x.ngay.slice(5, 7)),
            h('span', { class: 'data-bar' }, thanh),
            h('span', { class: 'small' }, MB(x.nhan + x.gui)));
    }));
    const t = d.trangZalo || {};
    $('#duLieuTrang').textContent = t.heapMB
        ? `Bộ nhớ JS trang Zalo: ${t.heapMB} MB${t.lanTaiLai ? ` · đã tự tải lại ${t.lanTaiLai} lần` : ''}`
        : '';
}

// Khung biểu đồ đổi bề rộng (xoay màn hình, kéo cửa sổ) → vẽ lại; bỏ qua thay đổi nhỏ để không vẽ liên tục
let roBieuDo = null;
let beRongBieuDo = 0;
function theoDoiBeRongBieuDo(khung, w) {
    beRongBieuDo = w;
    if (roBieuDo || !('ResizeObserver' in window)) return;
    roBieuDo = new ResizeObserver(([en]) => {
        const moi = Math.round(en.contentRect.width);
        if (moi > 0 && Math.abs(moi - beRongBieuDo) > 24) renderAiUsage();
    });
    roBieuDo.observe(khung);
}

function renderAiUsage() {
    const card = $('#aiUsageCard');
    if (!card) return;
    const u = state.aiUsage;
    const badgeEl = $('#aiBudgetBadge');
    const warnEl = $('#aiBudgetWarn');
    if (!u) {
        badgeEl.textContent = 'Chưa có số liệu';
        badgeEl.removeAttribute('data-tone');
        warnEl.hidden = true;
        return;
    }

    const dailyPct = u.budget?.dailyPct;
    const monthlyPct = u.budget?.monthlyPct;
    const blocked = !!u.budget?.blocked;
    if (blocked) {
        badgeEl.dataset.tone = 'danger';
        badgeEl.textContent = 'Đã chạm ngân sách';
    } else if ((dailyPct || 0) >= 80 || (monthlyPct || 0) >= 80) {
        badgeEl.dataset.tone = 'warn';
        badgeEl.textContent = 'Gần chạm giới hạn';
    } else {
        badgeEl.dataset.tone = 'ok';
        badgeEl.textContent = 'Trong ngân sách';
    }

    warnEl.hidden = !blocked;
    if (blocked) warnEl.textContent = u.budget?.lyDo || 'Đã chạm giới hạn ngân sách AI';

    const dailyTone = dailyPct >= 100 ? 'tone-danger' : dailyPct >= 80 ? 'tone-warn' : 'tone-ok';
    const monthlyTone = monthlyPct >= 100 ? 'tone-danger' : monthlyPct >= 80 ? 'tone-warn' : 'tone-ok';

    $('#aiTodayCost').textContent = u.budget?.dailyUsd > 0
        ? `${fmtUsd(u.today?.cost)} / ${fmtUsd(u.budget.dailyUsd)}`
        : fmtUsd(u.today?.cost);
    $('#aiDailyMeter').replaceChildren(meterSvg(
        dailyPct ?? (u.today?.cost > 0 ? 15 : 0),
        u.budget?.dailyUsd > 0 ? dailyTone : 'tone-ai'
    ));
    const todayTokens = (u.today?.promptTokens || 0) + (u.today?.completionTokens || 0);
    $('#aiTodayMeta').textContent = `${Number(u.today?.calls || 0).toLocaleString('vi-VN')} lượt · ${todayTokens.toLocaleString('vi-VN')} token${dailyPct !== null && dailyPct !== undefined ? ` (${dailyPct}%)` : ' (∞)'}`;

    $('#aiMonthCost').textContent = u.budget?.monthlyUsd > 0
        ? `${fmtUsd(u.month?.cost)} / ${fmtUsd(u.budget.monthlyUsd)}`
        : fmtUsd(u.month?.cost);
    $('#aiMonthlyMeter').replaceChildren(meterSvg(
        monthlyPct ?? (u.month?.cost > 0 ? 15 : 0),
        u.budget?.monthlyUsd > 0 ? monthlyTone : 'tone-ai'
    ));
    const monthTokens = (u.month?.promptTokens || 0) + (u.month?.completionTokens || 0);
    $('#aiMonthMeta').textContent = `${Number(u.month?.calls || 0).toLocaleString('vi-VN')} lượt · ${monthTokens.toLocaleString('vi-VN')} token${monthlyPct !== null && monthlyPct !== undefined ? ` (${monthlyPct}%)` : ' (∞)'}`;

    const totalCostEl = $('#aiTotalCost');
    totalCostEl.textContent = fmtUsd(u.total?.cost);
    totalCostEl.title = `${Number(u.total?.calls || 0).toLocaleString('vi-VN')} lượt tích luỹ`;
    $('#aiAvgLatency').textContent = u.month?.avgLatencyMs ? `${Number(u.month.avgLatencyMs).toLocaleString('vi-VN')} ms` : '—';
    $('#aiMonthErrors').textContent = String(u.month?.errors || 0);

    // Biểu đồ chi phí 14 ngày gần nhất bằng SVG thuần (tuân thủ CSP nghiêm ngặt)
    const days = u.daily || [];
    const maxCost = Math.max(0.0001, ...days.map(d => Number(d.cost) || 0));
    const hasCost = days.some(d => (Number(d.cost) || 0) > 0);
    $('#aiChartMax').textContent = hasCost ? `Cao nhất: ${fmtUsd(maxCost)}/ngày` : 'Chưa phát sinh chi phí';

    // Cột mảnh, đầu bo 4px bám đường nền; lưới mờ có nhãn giá trị; rê chuột → chú thích (vùng bắt rộng hơn cột);
    // hôm nay tô đậm, các ngày khác nhạt hơn; có bảng ẩn cho trình đọc màn hình. Một chuỗi số liệu → không cần chú giải.
    // Vẽ theo đúng bề rộng khung (chữ trục giữ cỡ thật trên điện thoại, không bị thu nhỏ theo viewBox)
    const khung = $('#aiDailyChart');
    const W = Math.max(280, Math.min(960, Math.round(khung.clientWidth || 440)));
    theoDoiBeRongBieuDo(khung, W);
    const H = W < 420 ? 140 : 128;
    const padL = 34;
    const padBottom = 18;
    const padTop = 8;
    const plotH = H - padBottom - padTop;
    const n = Math.max(1, days.length);
    const step = (W - padL) / n;
    const barW = Math.max(6, Math.min(22, Math.floor(step * 0.56)));
    const todayKey = dateKey(new Date());
    const niceMax = (() => {
        const raw = maxCost;
        const mag = 10 ** Math.floor(Math.log10(raw));
        return [1, 2, 2.5, 5, 10].map(k => k * mag).find(v => v >= raw) || raw;
    })();
    const yOf = (v) => H - padBottom - (v / niceMax) * plotH;
    const ddmm = (ngay) => `${ngay.slice(8, 10)}/${ngay.slice(5, 7)}`;
    const chartChildren = [];
    // Lưới: đường nền + nửa + đỉnh, nhãn bên trái
    for (const v of [niceMax / 2, niceMax]) {
        chartChildren.push(svgEl('line', { class: 'svg-grid', x1: padL, x2: W, y1: Math.round(yOf(v)) + 0.5, y2: Math.round(yOf(v)) + 0.5 }));
        chartChildren.push(svgEl('text', { class: 'svg-label', x: padL - 6, y: yOf(v) + 3.5, 'text-anchor': 'end' }, fmtUsd(v).replace(/0+$/, '').replace(/\.$/, '')));
    }
    chartChildren.push(svgEl('line', { class: 'svg-base', x1: padL, x2: W, y1: H - padBottom + 0.5, y2: H - padBottom + 0.5 }));

    days.forEach((d, idx) => {
        const cost = Number(d.cost) || 0;
        const barH = cost > 0 ? Math.max(3, (cost / niceMax) * plotH) : 0;
        const x = padL + idx * step + (step - barW) / 2;
        const y = H - padBottom - barH;
        const r = Math.min(4, barW / 2, barH);
        const cls = d.ngay === todayKey ? 'svg-bar is-today' : 'svg-bar';
        // Hình cột: đáy vuông bám đường nền, đỉnh bo
        const path = barH > 0
            ? `M${x},${H - padBottom} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${H - padBottom} Z`
            : '';
        const bar = barH > 0
            ? svgEl('path', { class: cls, d: path })
            : svgEl('rect', { class: 'svg-bar is-empty', x, y: H - padBottom - 1.5, width: barW, height: 1.5 });
        const col = svgEl('rect', {
            class: 'svg-col', x: padL + idx * step, y: padTop, width: step, height: plotH + padTop,
            tabindex: '0', role: 'img',
            'aria-label': `${ddmm(d.ngay)}: ${fmtUsd(cost)}, ${d.calls} lượt${d.errors ? `, ${d.errors} lỗi` : ''}`,
            'data-tip-ngay': ddmm(d.ngay), 'data-tip-cost': fmtUsd(cost), 'data-tip-calls': String(d.calls || 0), 'data-tip-err': String(d.errors || 0),
            'data-tip-x': String(x + barW / 2), 'data-tip-y': String(Math.min(y, H - padBottom - 2))
        });
        // Mỗi cột vẫn có <rect> để đếm (test) — cột rỗng dùng rect mảnh, cột có số liệu kèm rect trong suốt bắt chuột
        chartChildren.push(svgEl('g', {}, col, bar,
            d.errors > 0 ? svgEl('circle', { class: 'svg-err-dot', cx: x + barW / 2, cy: Math.max(4, y - 6), r: 3 }) : null));
        if (idx === 0 || idx === Math.floor(n / 2) || idx === n - 1) {
            const anchor = idx === 0 ? 'start' : idx === n - 1 ? 'end' : 'middle';
            const lx = idx === 0 ? x : idx === n - 1 ? x + barW : x + barW / 2;
            chartChildren.push(svgEl('text', { class: 'svg-label', x: lx, y: H - 3, 'text-anchor': anchor }, ddmm(d.ngay)));
        }
    });
    const tip = h('div', { class: 'chart-tip', hidden: true });
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Biểu đồ chi phí AI 14 ngày gần nhất' }, chartChildren);
    const table = h('table', { class: 'sr-only' },
        h('caption', {}, 'Chi phí AI theo ngày'),
        h('tr', {}, h('th', {}, 'Ngày'), h('th', {}, 'Chi phí'), h('th', {}, 'Lượt'), h('th', {}, 'Lỗi')),
        days.map(d => h('tr', {}, h('td', {}, ddmm(d.ngay)), h('td', {}, fmtUsd(d.cost)), h('td', {}, String(d.calls || 0)), h('td', {}, String(d.errors || 0)))));
    const showTip = (e) => {
        const c = e.target.closest?.('.svg-col');
        if (!c) { tip.hidden = true; svg.querySelectorAll('.is-hover').forEach(b => b.classList.remove('is-hover')); return; }
        const box = svg.getBoundingClientRect();
        const sx = box.width / W;
        const err = Number(c.dataset.tipErr);
        tip.replaceChildren(h('strong', {}, c.dataset.tipCost), ` · ${c.dataset.tipNgay}`, h('br'), `${c.dataset.tipCalls} lượt${err ? ` · ${err} lỗi` : ''}`);
        tip.style.left = `${Number(c.dataset.tipX) * sx}px`;
        tip.style.top = `${Number(c.dataset.tipY) * sx}px`;
        tip.hidden = false;
        svg.querySelectorAll('.is-hover').forEach(b => b.classList.remove('is-hover'));
        c.nextElementSibling?.classList.add('is-hover');
    };
    svg.addEventListener('pointermove', showTip);
    svg.addEventListener('focusin', showTip);
    svg.addEventListener('pointerleave', () => { tip.hidden = true; svg.querySelectorAll('.is-hover').forEach(b => b.classList.remove('is-hover')); });
    svg.addEventListener('focusout', () => { tip.hidden = true; });
    $('#aiDailyChart').replaceChildren(svg, tip, table);

    // Phân bổ theo tính năng (tháng hiện tại)
    const tags = (u.byTag || []).slice(0, 6);
    const maxTagCost = Math.max(0.0001, ...tags.map(t => Number(t.cost) || 0));
    $('#aiTagBreakdown').replaceChildren(...tags.map(t => {
        const pct = t.cost > 0 ? Math.max(4, Math.round((t.cost / maxTagCost) * 100)) : 0;
        return h('div', { class: 'ai-tag-chip' },
            h('div', { class: 'ai-tag-head' },
                h('strong', { title: t.tag }, t.tag),
                h('span', { class: 'muted small' }, fmtUsd(t.cost))),
            h('div', { class: 'ai-tag-meter' }, meterSvg(pct, 'tone-ai')),
            h('span', { class: 'ai-tag-meta' }, `${t.calls} lượt · ${Number(t.tokens || 0).toLocaleString('vi-VN')} tok`));
    }));
}

function renderTestResult(decision) {
    const box = $('#testResult');
    let title;
    let tone;
    if (decision.alerted) { title = 'Khẩn cấp — đã báo động'; tone = 'danger'; }
    else if (decision.urgent && decision.coolingDown) { title = 'Khẩn cấp, nhưng đang trong thời gian giãn cách'; tone = 'warn'; }
    else if (decision.urgent && decision.outsideSchedule) { title = 'Khẩn cấp, nhưng ngoài khung giờ cảnh báo'; tone = 'warn'; }
    else { title = 'Tin bình thường — không báo động'; tone = 'ok'; }

    box.dataset.tone = tone;
    // replaceChildren() biến null thành chữ "null" → lọc bỏ phần tử không có
    box.replaceChildren(...[
        h('strong', {}, title),
        decision.reason && h('p', {}, decision.reason),
        decision.luaDao && h('p', { class: 'tone-danger lua-dao-note' }, `Nghi lừa đảo: ${decision.luaDao}`),
        h('p', { class: 'muted small' }, decision.source === 'ai' ? 'Quyết định bởi AI (OpenRouter)' : 'Quyết định bởi bộ lọc từ khóa / VIP'),
        decision.task && h('p', { class: 'small' }, `Đã tạo công việc: ${decision.task.title} · ${formatDue(decision.task.due)}`)
    ].filter(Boolean));
    box.hidden = false;
}

/* ================= Hiển thị: công việc ================= */
// Nguồn của công việc do bot ghi lúc tạo (không do AI viết): đoạn chat, người gửi, giờ gửi, tin gốc
function sourceInfo(task) {
    const s = task.source || {};
    const hasMerged = Array.isArray(s.mergedFrom) && s.mergedFrom.length > 0;
    if ((!s.type || s.type === 'manual') && !hasMerged) return null;
    const chat = s.chat || s.group || s.sender || '';
    const person = s.nguoiGui || (s.type === 'lich' ? s.sender : '');
    const kind = {
        zalo: 'AI đọc tin',
        alert: 'Cảnh báo khẩn',
        tro_ly: hasMerged ? 'Gộp việc bằng AI' : 'Trợ lý đề xuất, bạn đã duyệt',
        lich: s.kind === 'anh' ? 'Ảnh' : s.file ? `File "${s.file}"` : 'Hội thoại',
        manual: hasMerged ? 'Gộp việc bằng AI' : ''
    }[s.type] || (hasMerged ? 'Gộp việc bằng AI' : '');
    const at = Number(s.luc) || Date.parse(task.createdAt);
    return {
        text: [kind, hasMerged && `gộp ${s.mergedFrom.length} việc cũ`, chat && `đoạn chat ${chat}`, person && person !== chat && person, at && formatTime(at)].filter(Boolean).join(' · '),
        quote: s.content || ''
    };
}

// Việc được nối "liên quan" (soanviec.js) còn tồn tại
const linkedTasks = (task) => (task.lienQuan || []).map(id => state.tasks.find(t => t.id === id)).filter(Boolean);

function detailsBlock(task) {
    const ct = task.chiTiet;
    const src = sourceInfo(task);
    const linked = linkedTasks(task);
    const mergedFrom = Array.isArray(task.source?.mergedFrom) ? task.source.mergedFrom : [];
    if (!ct && !src && !linked.length && !mergedFrom.length) return null;
    const row = (label, value) => (value ? [h('dt', {}, label), h('dd', {}, value)] : []);
    const bullets = (items, cls) => (items?.length ? h('ul', { class: cls }, items.map(x => h('li', {}, x))) : null);
    const sourceRows = [
        ...row('Đã gộp từ', bullets(mergedFrom.map(m => `"${m.title}"${m.due ? ` · ${formatDue(m.due, m.dueEnd)}` : ''}${m.chat ? ` · ${m.chat}` : ''}`))),
        ...row('Liên quan', bullets(linked.map(t => `${t.title} · ${formatDue(t.due)}${t.status === 'done' ? ' · đã xong' : ''}`))),
        ...(src ? [
            ...row('Nguồn', h('span', { class: 'ct-source' }, src.text)),
            ...row('Tin gốc', src.quote ? h('p', { class: 'ct-quote' }, src.quote) : null)
        ] : [])
    ];

    if (!ct) {
        const details = h('details', { dataset: { taskId: task.id } }, h('summary', {}, src ? 'Nguồn' : 'Liên quan'), h('dl', { class: 'ct-grid' }, sourceRows));
        details.open = state.openDetails.has(task.id);
        return h('div', { class: 'task-details' }, details);
    }

    const made = `${formatTime(Date.parse(ct.luc))} · đọc ${ct.soTinHoiThoai || 0} tin hội thoại${ct.coGhiNho ? ' + ghi nhớ đoạn chat' : ''}${ct.taiLieu?.length ? ` + tài liệu: ${ct.taiLieu.join(', ')}` : ''}`;
    const details = h('details', { dataset: { taskId: task.id } },
        h('summary', {}, 'Chi tiết & nguồn'),
        h('dl', { class: 'ct-grid' },
            row('Thời gian', ct.thoiGian),
            row('Địa điểm', ct.diaDiem),
            row('Liên quan', ct.nguoiLienQuan),
            row('Chuẩn bị', bullets(ct.chuanBi)),
            row('Từ tài liệu', ct.tuTaiLieu?.length ? bullets(ct.tuTaiLieu.map(x => `${x.ten}: ${x.thongTin}`)) : null),
            row('Còn thiếu', bullets(ct.conThieu, 'ct-warn')),
            row('AI đã sửa', bullets(ct.daDoi)),
            sourceRows,
            row('AI soạn lúc', made)));
    details.open = state.openDetails.has(task.id);
    return h('div', { class: 'task-details' },
        ct.tomTat ? h('p', { class: 'ct-summary' }, ct.tomTat) : null,
        ct.canLam?.length ? h('div', {}, h('span', { class: 'ct-label' }, 'Cần làm'), h('ol', { class: 'ct-steps' }, ct.canLam.map(x => h('li', {}, x)))) : null,
        details);
}

const taskById = (id) => (id ? state.tasks.find(t => t.id === id) || null : null);
const subtasksOf = (parentId) => sortTasks(state.tasks.filter(t => t.parentId === parentId));
const effectiveSubtaskMode = (task) => {
    if (task?.subtaskMode === 'auto' || task?.subtaskMode === 'manual') return task.subtaskMode;
    return state.config?.taskDetails?.defaultSubtaskMode === 'manual' ? 'manual' : 'auto';
};

function subtasksBox(task, children) {
    const doneCount = children.filter(c => c.status === 'done').length;
    const pct = children.length ? Math.round((doneCount / children.length) * 100) : 0;
    const mode = effectiveSubtaskMode(task);
    const parentHasAllDone = children.length > 0 && doneCount === children.length;

    const candidates = sortTasks(state.tasks.filter(t =>
        t.source?.type !== 'holiday' && !t.parentId && t.id !== task.id && t.status !== 'done' && !state.tasks.some(ch => ch.parentId === t.id)
    ));

    return h('div', { class: 'subtasks-box', dataset: { subtasksBox: task.id } },
        h('div', { class: 'subtasks-head' },
            h('div', { class: 'subtask-progress' },
                h('span', {}, children.length ? `Việc con: ${doneCount}/${children.length} (${pct}%)` : 'Chưa có việc con'),
                children.length > 0 && h('div', { class: 'subtask-progress-bar' }, meterSvg(pct, parentHasAllDone ? 'tone-ok' : ''))),
            h('div', { class: 'subtask-head-actions' },
                h('button', {
                    type: 'button',
                    class: `btn btn-xs${mode === 'auto' ? ' tone-primary' : ''}`,
                    dataset: { action: 'toggle-subtask-mode', id: task.id },
                    title: mode === 'auto'
                        ? 'Chế độ Tự động: việc lớn tự chuyển Đang làm / Đã xong theo việc con. Bấm để đổi sang Thủ công.'
                        : 'Chế độ Thủ công: việc con chỉ để theo dõi tiến độ. Bấm để bật Tự động.'
                }, mode === 'auto' ? [ico('repeat'), 'Tự xong theo việc con'] : [ico('hand'), 'Thủ công']),
                h('button', {
                    type: 'button',
                    class: 'btn btn-xs',
                    dataset: { action: 'ai-subtasks', id: task.id },
                    title: 'Dùng AI chia công việc này thành các bước việc con cụ thể'
                }, ico('sparkles'), 'AI chia việc'))),
        children.length > 0 && h('ul', { class: 'subtask-list' },
            children.map(c => {
                const cOverdue = isOverdue(c);
                const cCheck = h('input', {
                    type: 'checkbox', class: 'task-check',
                    'aria-label': `Đánh dấu xong việc con: ${c.title}`,
                    dataset: { action: 'toggle', id: c.id }
                });
                cCheck.checked = c.status === 'done';
                const cPicking = state.mergeMode;
                const cSelected = cPicking && state.mergeIds.has(c.id);
                const cMergeBox = cPicking ? h('input', { type: 'checkbox', dataset: { mergePick: c.id }, 'aria-label': `Chọn gộp: ${c.title}` }) : null;
                if (cMergeBox) cMergeBox.checked = cSelected;
                return h('li', {
                    class: `subtask-item prio-${c.priority}${c.status === 'done' ? ' is-done' : ''}${cSelected ? ' is-merge-selected' : ''}`,
                    dataset: { subtaskId: c.id }
                },
                    cCheck,
                    h('div', { class: 'subtask-main' },
                        h('span', { class: 'subtask-title' }, c.title),
                        c.due && badge(cOverdue ? `Quá hạn · ${formatDue(c.due, c.dueEnd)}` : formatDue(c.due, c.dueEnd), cOverdue ? 'tone-danger' : ''),
                        c.priority !== 'medium' && badge(PRIORITY_LABEL[c.priority] || c.priority, `prio-${c.priority}`),
                        c.status === 'doing' && badge('Đang làm', 'tone-primary')),
                    h('div', { class: 'subtask-actions' },
                        cPicking && h('label', { class: 'merge-pick', title: 'Chọn việc con này để gộp' }, cMergeBox, h('span', {}, 'Chọn')),
                        iconBtn('sparkles', 'Soạn chi tiết AI', { action: 'details', id: c.id }),
                        iconBtn('edit', 'Sửa việc con', { action: 'edit', id: c.id }),
                        iconBtn('detach', 'Tách khỏi việc lớn', { action: 'detach', id: c.id }, { title: 'Tách thành việc độc lập' }),
                        iconBtn('trash', 'Xoá việc con', { action: 'delete', id: c.id }, { danger: true })));
            })),
        h('form', { class: 'subtask-add-form', autocomplete: 'off', dataset: { subtaskAdd: task.id } },
            h('input', { name: 'title', maxlength: 200, placeholder: '+ Thêm việc con…', required: true, 'aria-label': `Thêm việc con cho ${task.title}` }),
            h('input', { type: 'date', name: 'date', 'aria-label': 'Hạn việc con' }),
            h('button', { type: 'submit', class: 'btn btn-sm btn-primary' }, 'Thêm')),
        candidates.length > 0 && h('div', { class: 'subtask-attach-row' },
            h('select', { class: 'subtask-attach-select', dataset: { attachParent: task.id }, 'aria-label': `Gắn việc có sẵn làm việc con của ${task.title}` },
                h('option', { value: '' }, '＋ Gắn việc có sẵn làm việc con…'),
                candidates.slice(0, 40).map(x => h('option', { value: x.id }, `${x.title}${x.due ? ` (${formatDue(x.due)})` : ''}`)))));
}

function taskItem(task, compact = false, { showParentBadge = false } = {}) {
    const overdue = isOverdue(task);
    const check = h('input', { type: 'checkbox', class: 'task-check', 'aria-label': 'Đánh dấu đã xong', dataset: { action: 'toggle', id: task.id } });
    check.checked = task.status === 'done';
    const source = task.source || {};
    const picking = !compact && state.mergeMode;
    const selected = picking && state.mergeIds.has(task.id);
    const mergeBox = picking ? h('input', { type: 'checkbox', dataset: { mergePick: task.id }, 'aria-label': `Chọn gộp: ${task.title}` }) : null;
    if (mergeBox) mergeBox.checked = selected;
    const parent = task.parentId ? taskById(task.parentId) : null;
    const children = (!compact && !task.parentId) ? subtasksOf(task.id) : [];
    const doneChildren = children.filter(c => c.status === 'done').length;
    const showBox = !compact && !task.parentId && ((children.length > 0 && !state.closedSubtasks.has(task.id)) || state.openSubtasks.has(task.id));
    const isHoliday = source.type === 'holiday';

    return h('li', { class: `task-item prio-${task.priority}${task.status === 'done' ? ' is-done' : ''}${selected ? ' is-merge-selected' : ''}${isHoliday ? ' is-holiday' : ''}`, dataset: { taskRow: task.id } },
        check,
        h('div', { class: 'task-body' },
            h('div', { class: 'task-title' }, task.title),
            h('div', { class: 'task-meta' },
                (parent && (compact || showParentBadge || state.taskGroupMode === 'flat')) && h('span', { class: 'badge tone-primary badge-parent', title: `Việc con của "${parent.title}"` }, ico('child'), parent.title),
                !compact && !task.parentId && children.length > 0 && badge(`${doneChildren}/${children.length} việc con`, doneChildren === children.length ? 'tone-ok' : 'tone-primary', 'subtasks'),
                !compact && !task.parentId && children.length > 0 && effectiveSubtaskMode(task) === 'manual' && badge('Thủ công'),
                badge(overdue ? `Quá hạn · ${formatDue(task.due, task.dueEnd)}` : formatDue(task.due, task.dueEnd), overdue ? 'tone-danger' : '', overdue ? 'clock' : null),
                !compact && badge(PRIORITY_LABEL[task.priority] || task.priority, `prio-${task.priority}`),
                task.status === 'doing' && badge('Đang làm', 'tone-primary'),
                !compact && Array.isArray(source.mergedFrom) && source.mergedFrom.length ? badge(`Gộp ${source.mergedFrom.length} việc`, 'tone-primary', 'merge') : null,
                source.type === 'zalo' && h('span', { class: 'badge tone-ai', title: source.content || '' }, ico('chat'), ['Zalo', source.sender || source.chat || source.group].filter(Boolean).join(' · ')),
                source.type === 'alert' && h('span', { class: 'badge tone-danger', title: source.content || '' }, ico('bell'), source.sender || 'Cảnh báo'),
                source.type === 'lich' && h('span', { class: 'badge tone-ai', title: source.content || '' },
                    ico(source.kind === 'anh' ? 'image' : source.file ? 'clip' : 'calendar'),
                    `${source.kind === 'anh' ? 'Ảnh' : source.file ? source.file : 'Zalo'}${source.sender ? ` · ${source.sender}` : ''}`),
                source.type === 'tro_ly' && h('span', { class: 'badge tone-ai', title: source.content || '' }, ico('sparkles'), `Trợ lý${source.chat ? ` · ${source.chat}` : ''}`),
                source.type === 'holiday' && h('span', { class: 'badge tone-holiday', title: source.amLich || task.note || '' },
                    ico('flag'), `${source.laNgayNghi ? 'Nghỉ lễ' : 'Ngày lễ'}${source.quocGia ? ` · ${source.quocGia}` : ''}`),
                source.isTest && badge('Thử'),
                !compact && linkedTasks(task).length ? badge(`${linkedTasks(task).length} việc liên quan`, '', 'link') : null),
            !compact && task.note && h('p', { class: 'task-note' }, task.note),
            !compact && detailsBlock(task),
            showBox && subtasksBox(task, children)),
        h('div', { class: 'task-actions' },
            picking && h('label', { class: 'merge-pick', title: 'Chọn công việc này để gộp' }, mergeBox, h('span', {}, 'Chọn')),
            !compact && !task.parentId && iconBtn('subtasks', 'Việc con', { action: 'subtasks', id: task.id }, {
                cls: showBox ? 'is-active-sub' : '',
                title: children.length ? `Việc con (${doneChildren}/${children.length})` : 'Thêm / chia việc con'
            }),
            !compact && task.parentId && iconBtn('detach', 'Tách khỏi việc lớn', { action: 'detach', id: task.id }, { title: 'Tách khỏi việc lớn thành việc độc lập' }),
            !compact && iconBtn('sparkles', 'Soạn chi tiết bằng AI', { action: 'details', id: task.id }, {
                title: task.chiTiet ? 'Soạn lại chi tiết bằng AI (đọc lại hội thoại + tài liệu)' : 'Soạn chi tiết bằng AI (việc cần làm, thông tin từ tài liệu)'
            }),
            iconBtn('edit', 'Sửa', { action: 'edit', id: task.id }),
            iconBtn('trash', 'Xoá', { action: 'delete', id: task.id }, { danger: true })));
}

function sortTasks(list) {
    const dueValue = (t) => (t.due ? parseDue(t.due).getTime() : Number.POSITIVE_INFINITY);
    return [...list].sort((a, b) =>
        (a.status === 'done') - (b.status === 'done')
        || (dueValue(a) === dueValue(b) ? 0 : dueValue(a) < dueValue(b) ? -1 : 1)
        || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        || String(b.createdAt).localeCompare(String(a.createdAt)));
}

function renderTasks() {
    const today = dateKey(new Date());
    const query = state.taskSearch.trim().toLowerCase();
    const matches = (t) => {
        if (t.source?.type === 'holiday') return false;
        const sDay = dueDay(t.due);
        const eDay = dueDay(t.dueEnd) || sDay;
        switch (state.taskFilter) {
            case 'open': if (t.status === 'done') return false; break;
            case 'today': if (!sDay || sDay > today || today > eDay) return false; break;
            case 'overdue': if (!isOverdue(t)) return false; break;
            case 'done': if (t.status !== 'done') return false; break;
            default: break;
        }
        if (!query) return true;
        return `${t.title} ${t.note} ${t.source?.sender || ''} ${t.source?.chat || ''} ${t.chiTiet?.tomTat || ''} ${(t.chiTiet?.canLam || []).join(' ')}`
            .toLowerCase().includes(query);
    };

    const isFlat = state.taskGroupMode === 'flat';
    const nonHolidayTasks = state.tasks.filter(t => t.source?.type !== 'holiday');
    const matched = nonHolidayTasks.filter(matches);
    let list;
    let orphanChildIds = new Set();
    if (isFlat) {
        list = matched;
    } else {
        const matchedIds = new Set(matched.map(t => t.id));
        const parentIds = new Set(nonHolidayTasks.filter(t => !t.parentId).map(t => t.id));
        list = matched.filter(t => {
            if (!t.parentId) return true;
            const orphanMatched = !parentIds.has(t.parentId) || !matchedIds.has(t.parentId);
            if (orphanMatched) orphanChildIds.add(t.id);
            return orphanMatched;
        });
    }

    const emptyText = query ? 'Không tìm thấy việc nào' : {
        open: 'Không còn việc nào chưa xong',
        today: 'Hôm nay không có việc nào',
        overdue: 'Không có việc quá hạn',
        done: 'Chưa có việc nào xong',
        all: 'Chưa có công việc. Bấm "+ Thêm việc" để tạo.'
    }[state.taskFilter];

    $('#taskList').replaceChildren(...(list.length
        ? sortTasks(list).map(t => taskItem(t, false, { showParentBadge: isFlat || orphanChildIds.has(t.id) }))
        : [emptyItem(emptyText)]));
    $$('#taskFilter button').forEach(b => b.classList.toggle('is-active', b.dataset.filter === state.taskFilter));
    $$('#taskGroupSwitch button[data-group-mode]').forEach(b => b.classList.toggle('is-active', b.dataset.groupMode === state.taskGroupMode));
}

function renderTaskBadge() {
    const count = state.tasks.filter(t => t.status !== 'done' && t.source?.type !== 'holiday').length;
    const el = $('#taskCount');
    el.textContent = count;
    el.hidden = count === 0;
}

function populateTaskFormHierarchy(task = null) {
    const form = $('#taskForm');
    const parentSel = field(form, 'parentId');
    const modeSel = field(form, 'subtaskMode');
    const modeRow = $('#subtaskModeRow');
    if (!parentSel || !modeSel) return;

    const hasChildren = !!(task && state.tasks.some(t => t.parentId === task.id));
    const candidates = sortTasks(state.tasks.filter(t => !t.parentId && t.id !== task?.id && t.source?.type !== 'holiday'));
    parentSel.replaceChildren(
        h('option', { value: '' }, '— Không (việc độc lập / việc lớn) —'),
        ...candidates.map(p => h('option', { value: p.id }, p.title))
    );
    parentSel.value = task?.parentId || '';
    parentSel.disabled = hasChildren;
    parentSel.title = hasChildren ? 'Công việc đang có việc con không thể chuyển thành việc con của việc khác' : '';
    modeSel.value = task?.subtaskMode || '';
    if (modeRow) modeRow.hidden = !!parentSel.value;
}

function openTaskForm(task = null, presetDate = null) {
    const form = $('#taskForm');
    state.editingId = task?.id || null;
    $('#taskFormTitle').textContent = task ? 'Sửa công việc' : 'Thêm công việc';
    const [datePart, timePart] = (task?.due || '').split('T');
    const [endDatePart, endTimePart] = (task?.dueEnd || '').split('T');
    field(form, 'title').value = task?.title || '';
    field(form, 'note').value = task?.note || '';
    field(form, 'date').value = datePart || presetDate || '';
    field(form, 'time').value = timePart || '';
    if (field(form, 'endDate')) field(form, 'endDate').value = endDatePart || '';
    if (field(form, 'endTime')) field(form, 'endTime').value = endTimePart || '';
    field(form, 'priority').value = task?.priority || 'medium';
    field(form, 'status').value = task?.status || 'todo';
    populateTaskFormHierarchy(task);
    form.hidden = false;
    showView('tasks');
    field(form, 'title').focus();
}

function closeTaskForm() {
    $('#taskForm').hidden = true;
    $('#taskForm').reset();
    state.editingId = null;
}

function upsertTask(task, render = true) {
    if (!task) return;
    const index = state.tasks.findIndex(t => t.id === task.id);
    if (index === -1) state.tasks.push(task);
    else state.tasks[index] = task;
    if (render) renderTaskViews();
}

function syncTasksFromResponse(data) {
    if (!data || typeof data !== 'object') return;
    if (Array.isArray(data.deletedIds) && data.deletedIds.length) {
        const delSet = new Set(data.deletedIds);
        state.tasks = state.tasks.filter(t => !delSet.has(t.id));
    }
    if (data.parent) upsertTask(data.parent, false);
    if (data.task) upsertTask(data.task, false);
    if (Array.isArray(data.subtasks)) for (const st of data.subtasks) upsertTask(st, false);
    if (Array.isArray(data.children)) for (const c of data.children) upsertTask(c, false);
    renderTaskViews();
}

function removeTask(id) {
    state.tasks = state.tasks.filter(t => t.id !== id);
    renderTaskViews();
}

function renderMergeBar() {
    const bar = $('#mergeBar');
    if (!bar) return;
    const valid = new Set(state.tasks.map(t => t.id));
    for (const id of [...state.mergeIds]) if (!valid.has(id)) state.mergeIds.delete(id);
    bar.hidden = !state.mergeMode;
    $('#mergeModeBtn')?.classList.toggle('is-active', state.mergeMode);
    const n = state.mergeIds.size;
    const runBtn = $('#mergeRunBtn');
    if (runBtn) {
        runBtn.disabled = n < 2;
        if (!runBtn.hasAttribute('aria-busy')) runBtn.replaceChildren(ico('sparkles'), `AI gộp thành 1 việc (${n})`);
    }
}

function renderTaskViews() {
    renderTaskBadge();
    renderStats();
    renderCalendar();
    renderMergeBar();
    renderTasks();
    renderMemory();
    renderOnThi();   // buổi ôn là việc con: tích xong là thẻ bài thi đổi ngay
}

/* ================= Hiển thị: lịch ================= */
function sortDayTasks(list) {
    const dueValue = (t) => (t.due ? parseDue(t.due).getTime() : Number.POSITIVE_INFINITY);
    return [...list].sort((a, b) => {
        const aHol = a.source?.type === 'holiday' ? 1 : 0;
        const bHol = b.source?.type === 'holiday' ? 1 : 0;
        if (aHol !== bHol) return bHol - aHol;
        return (a.status === 'done') - (b.status === 'done')
            || (dueValue(a) === dueValue(b) ? 0 : dueValue(a) < dueValue(b) ? -1 : 1)
            || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
            || String(b.createdAt).localeCompare(String(a.createdAt));
    });
}

function tasksByDay() {
    const map = new Map();
    const pushDay = (key, t) => {
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(t);
    };
    for (const task of state.tasks) {
        const startDayStr = dueDay(task.due);
        if (!startDayStr) continue;
        const endDayStr = dueDay(task.dueEnd);
        if (!endDayStr || endDayStr <= startDayStr) {
            pushDay(startDayStr, task);
            continue;
        }
        const [sy, sm, sd] = startDayStr.split('-').map(Number);
        const [ey, em, ed] = endDayStr.split('-').map(Number);
        const start = new Date(sy, sm - 1, sd);
        const end = new Date(ey, em - 1, ed);
        for (let i = 0, cur = new Date(start); cur <= end && i < 60; i++, cur.setDate(cur.getDate() + 1)) {
            pushDay(dateKey(cur), i === 0 ? task : { ...task, _spanFollow: true });
        }
    }
    for (const [k, list] of map.entries()) map.set(k, sortDayTasks(list));
    return map;
}

function holidayDayItem(item) {
    const s = item.source || {};
    return h('div', { class: 'holiday-day-card', dataset: { holidayId: item.id } },
        h('div', { class: 'holiday-day-top' },
            h('span', { class: 'holiday-badge-icon' }, ico('flag')),
            h('div', { class: 'holiday-day-title-wrap' },
                h('div', { class: 'holiday-day-title' }, item.title),
                h('div', { class: 'task-meta' },
                    h('span', { class: 'badge tone-holiday' }, s.laNgayNghi ? 'Nghỉ lễ chính thức' : 'Ngày kỷ niệm / văn hoá'),
                    s.amLich && h('span', { class: 'badge' }, `Âm lịch: ${s.amLich}`),
                    s.quocGia && h('span', { class: 'badge' }, s.quocGia === 'VN' ? 'Việt Nam' : s.quocGia),
                    item.dueEnd && h('span', { class: 'badge' }, formatDue(item.due, item.dueEnd))
                )
            )
        ),
        item.note && h('p', { class: 'holiday-day-note' }, item.note)
    );
}

function renderCalendar() {
    const month = state.calMonth;
    $('#calTitle').textContent = `Tháng ${month.getMonth() + 1}, ${month.getFullYear()}`;
    const offset = (month.getDay() + 6) % 7; // Lịch bắt đầu từ Thứ Hai
    const byDay = tasksByDay();
    const todayKey = dateKey(new Date());
    const cells = [];

    for (let i = 0; i < 42; i++) {
        const day = new Date(month.getFullYear(), month.getMonth(), 1 - offset + i);
        const key = dateKey(day);
        const dayTasks = byDay.get(key) || [];
        const classes = ['cal-cell'];
        if (day.getMonth() !== month.getMonth()) classes.push('is-other');
        if (key === todayKey) classes.push('is-today');
        if (key === state.selectedDate) classes.push('is-selected');

        cells.push(h('button', {
            type: 'button',
            class: classes.join(' '),
            dataset: { date: key },
            'aria-label': `${WEEKDAYS[day.getDay()]} ${day.getDate()}/${day.getMonth() + 1}: ${dayTasks.length} việc`,
            'aria-pressed': key === state.selectedDate ? 'true' : 'false'
        },
            h('span', { class: 'cal-day' }, day.getDate()),
            h('span', { class: 'cal-chips' },
                dayTasks.slice(0, 3).map(t => h('span', {
                    class: `chip prio-${t.priority}${t.status === 'done' ? ' is-done' : ''}${t._spanFollow ? ' is-span' : ''}${t.source?.type === 'holiday' ? ' is-holiday' : ''}`,
                    title: `${t.title}${t.dueEnd ? ` (${formatDue(t.due, t.dueEnd)})` : ''}`
                }, `${!t._spanFollow && t.due.includes('T') ? `${t.due.slice(11)} ` : ''}${t._spanFollow ? '↔ ' : ''}${t.title}`)),
                dayTasks.length > 3 && h('span', { class: 'chip more' }, `+${dayTasks.length - 3} việc`)),
            dayTasks.length > 0 && h('span', { class: 'cal-dots' }, dayTasks.slice(0, 4).map(t => h('i', { class: t.source?.type === 'holiday' ? 'is-holiday' : `prio-${t.priority}` })))
        ));
    }

    $('#calGrid').replaceChildren(...cells);
    renderDayPanel(byDay);
}

function renderDayPanel(byDay = tasksByDay()) {
    const [y, m, d] = state.selectedDate.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    $('#dayTitle').textContent = `${WEEKDAYS[date.getDay()]}, ${pad(d)}/${pad(m)}/${y}`;
    const list = byDay.get(state.selectedDate) || [];
    const holidays = list.filter(t => t.source?.type === 'holiday');
    const tasks = list.filter(t => t.source?.type !== 'holiday');

    const nodes = [];
    if (holidays.length > 0) {
        nodes.push(...holidays.map(holidayDayItem));
    }
    if (tasks.length > 0) {
        nodes.push(...tasks.map(t => taskItem(t, true)));
    } else if (holidays.length === 0) {
        nodes.push(emptyItem('Không có việc nào trong ngày này'));
    }
    $('#dayTasks').replaceChildren(...nodes);
}

function shiftMonth(delta) {
    state.calMonth = new Date(state.calMonth.getFullYear(), state.calMonth.getMonth() + delta, 1);
    renderCalendar();
}

/* ================= Tài liệu cho AI ================= */
function docItem(doc) {
    const toggle = h('input', { type: 'checkbox', 'aria-label': `Bật / tắt tài liệu ${doc.ten}`, dataset: { docAction: 'toggle', id: doc.id } });
    toggle.checked = doc.bat;
    const more = doc.soKyTu > doc.xemTruoc.length;
    return h('li', { class: `doc-item${doc.bat ? '' : ' is-off'}` },
        h('div', { class: 'doc-head' },
            h('label', { class: 'switch', title: doc.bat ? 'Đang dùng — bấm để tạm tắt' : 'Đang tắt — AI không đọc tài liệu này' }, toggle, h('strong', {}, doc.ten)),
            h('div', { class: 'task-actions' },
                iconBtn('edit', 'Sửa', { docAction: 'edit', id: doc.id }, { title: 'Xem / sửa nội dung' }),
                iconBtn('trash', 'Xoá', { docAction: 'delete', id: doc.id }, { danger: true }))),
        h('div', { class: 'task-meta' },
            doc.dungCho?.congViec ? badge('Soạn công việc', 'tone-primary') : null,
            doc.dungCho?.khanCap ? badge('Xét tin khẩn', 'tone-danger') : null,
            !doc.dungCho?.congViec && !doc.dungCho?.khanCap ? badge('Chưa chọn dùng cho việc gì') : null,
            badge(`${doc.soKyTu.toLocaleString('vi-VN')} ký tự`),
            doc.nguon?.file ? badge(doc.nguon.file, '', 'clip') : null,
            doc.nguon?.cachDoc ? h('span', { class: 'muted small' }, doc.nguon.cachDoc) : null,
            h('span', { class: 'muted small' }, `Cập nhật ${formatTime(Date.parse(doc.capNhatLuc))}`)),
        h('pre', { class: 'doc-preview' }, `${doc.xemTruoc}${more ? '…' : ''}`));
}

function renderDocs() {
    const count = $('#docCount');
    count.textContent = state.docs.length;
    count.hidden = state.docs.length === 0;
    $('#docList').replaceChildren(...(state.docs.length
        ? state.docs.map(docItem)
        : [emptyItem('Chưa có tài liệu nào. Thêm thời khoá biểu hoặc ghi chú về các nhóm chat để AI hiểu ngữ cảnh của bạn.')]));
}

function resetDocForm() {
    const form = $('#docForm');
    form.reset();
    state.editingDocId = null;
    state.pendingDocFiles = [];
    renderDocFiles();
    $('#docFormTitle').textContent = 'Thêm tài liệu';
    $('#docFormHint').textContent = 'Dán chữ vào ô, hoặc dán / thả file để bot tự trích chữ';
    $('#docCancel').hidden = true;
    $('#docDrop').hidden = false;
}

async function editDoc(id) {
    const pending = state.pendingDocFiles.length;
    if (pending && !confirm(`Bỏ ${pending} file đang chờ lưu để sửa tài liệu này?`)) return;
    try {
        const { doc } = await api('GET', `/api/docs/${id}`);
        const form = $('#docForm');
        state.editingDocId = doc.id;
        state.pendingDocFiles = [];
        renderDocFiles();
        field(form, 'ten').value = doc.ten;
        field(form, 'noiDung').value = doc.noiDung;
        field(form, 'congViec').checked = !!doc.dungCho?.congViec;
        field(form, 'khanCap').checked = !!doc.dungCho?.khanCap;
        $('#docDrop').hidden = true;
        $('#docFormTitle').textContent = 'Sửa tài liệu';
        $('#docFormHint').textContent = doc.nguon?.file ? `Chữ trích từ "${doc.nguon.file}" — sửa chỗ trích sai rồi lưu` : 'Sửa nội dung rồi lưu';
        $('#docCancel').hidden = false;
        form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        field(form, 'noiDung').focus({ preventScroll: true });
    } catch (err) {
        toast(err.message, 'danger');
    }
}

/* ================= Ghi nhớ đoạn chat ================= */
const chatOfTask = (t) => t.source?.chat || t.source?.group || t.source?.sender || '';

function memoryItem(g) {
    const viecMo = state.tasks.filter(t => t.status !== 'done' && t.source?.type !== 'holiday' && chatOfTask(t) === g.chat);
    return h('li', { class: 'doc-item' },
        h('div', { class: 'doc-head' },
            h('strong', {}, g.chat),
            h('div', { class: 'task-actions' },
                iconBtn('refresh', 'Cập nhật ghi nhớ', { memAction: 'refresh', chat: g.chat }, { title: 'Cập nhật ngay bằng các tin mới' }),
                iconBtn('trash', 'Xoá ghi nhớ', { memAction: 'delete', chat: g.chat }, { danger: true, title: 'Xoá ghi nhớ (lần sau AI tóm tắt lại từ đầu)' }))),
        h('div', { class: 'task-meta' },
            badge(`Cập nhật ${formatTime(Date.parse(g.capNhatLuc))}`),
            badge(`${g.soLan} lần · ${g.soTin} tin`),
            viecMo.length ? badge(`${viecMo.length} việc đang mở`, 'tone-primary') : null),
        g.tomTat ? h('p', { class: 'ct-summary' }, g.tomTat) : null,
        g.dangMo?.length ? h('div', {}, h('span', { class: 'ct-label' }, 'Đang mở'), h('ul', { class: 'ct-steps' }, g.dangMo.map(x => h('li', {}, x)))) : null,
        g.luuY ? h('p', { class: 'ct-warn small' }, ico('alert'), ` Lưu ý khi xét tin khẩn: ${g.luuY}`) : null,
        viecMo.length ? h('div', {}, h('span', { class: 'ct-label' }, 'Việc bot đã ghi từ đoạn chat này'),
            h('ul', { class: 'ct-steps' }, viecMo.map(t => h('li', {}, `${t.title} · ${formatDue(t.due)}`)))) : null);
}

function renderMemory() {
    const { daCo = [], chuaCo = [] } = state.memory || {};
    const count = $('#memoryCount');
    count.textContent = daCo.length;
    count.hidden = daCo.length === 0;
    $('#memoryList').replaceChildren(...(daCo.length
        ? daCo.map(memoryItem)
        : [emptyItem('Chưa có ghi nhớ nào. AI tự tóm tắt một đoạn chat sau khoảng 10 tin mới, hoặc bấm "Tạo ghi nhớ" bên dưới.')]));
    $('#memoryNewCard').hidden = chuaCo.length === 0;
    $('#memoryNewList').replaceChildren(...chuaCo.slice(0, 30).map(c => h('li', { class: 'task-item' },
        h('div', { class: 'task-body' },
            h('div', { class: 'task-title' }, c.chat),
            h('div', { class: 'task-meta' }, badge(`${c.soTin} tin`), h('span', { class: 'muted small' }, `tin cuối ${formatTime(c.tinCuoiLuc)}`))),
        h('button', { type: 'button', class: 'btn', dataset: { memAction: 'refresh', chat: c.chat } }, 'Tạo ghi nhớ'))));
}

function readDataUrl(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Không đọc được file trên máy'));
        reader.readAsDataURL(file);
    });
}
const readFileBase64 = (file) => readDataUrl(file).then(url => url.split(',')[1] || '');

// Loại file bot trích được chữ (giống src/docs.js) — kiểm trước để khỏi gửi file lớn lên rồi mới bị từ chối
const DOC_FILE_EXT = /\.(txt|csv|md|json|log|pdf|docx|xlsx?|pptx|png|jpe?g|webp|bmp)$/i;
const IMAGE_EXT_OF = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/bmp': 'bmp' };
const MAX_DOC_FILE_BYTES = 15 * 1048576;
const formatSize = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * Thêm file vào danh sách chờ lưu. Ảnh dán từ clipboard (Win+Shift+S, chụp màn hình) không có tên thật
 * ("image.png") → đặt tên theo giờ dán, tên tài liệu gợi ý "Ảnh dán 21:30 24/10".
 */
function addDocFiles(files, { pasted = false } = {}) {
    let added = 0;
    for (let file of files) {
        if (!file) continue;
        let ten = '';
        if (pasted && file.type.startsWith('image/') && (!file.name || /^image\.\w+$/i.test(file.name))) {
            const ext = IMAGE_EXT_OF[file.type];
            if (!ext) {
                toast(`Không nhận ảnh dạng ${file.type} — hãy lưu thành .png hoặc .jpg`, 'warn', 5000);
                continue;
            }
            const now = new Date();
            const stamp = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
            file = new File([file], `anh-dan-${dateKey(now)}-${stamp}${added ? `-${added + 1}` : ''}.${ext}`, { type: file.type });
            ten = `Ảnh dán ${pad(now.getHours())}:${pad(now.getMinutes())} ${pad(now.getDate())}/${pad(now.getMonth() + 1)}${added ? ` (${added + 1})` : ''}`;
        }
        if (!DOC_FILE_EXT.test(file.name)) {
            toast(`"${file.name}": bot không đọc được loại file này`, 'warn', 5000);
            continue;
        }
        if (file.size > MAX_DOC_FILE_BYTES) {
            toast(`"${file.name}" quá 15 MB`, 'warn', 5000);
            continue;
        }
        if (!file.size) {
            toast(`"${file.name}" rỗng`, 'warn');
            continue;
        }
        if (state.pendingDocFiles.some(p => p.file.name === file.name && p.file.size === file.size)) continue;
        const item = { id: crypto.randomUUID(), file, ten, thumb: null };
        state.pendingDocFiles.push(item);
        added++;
        if (file.type.startsWith('image/') && file.size <= 8 * 1048576) {
            readDataUrl(file).then(url => { item.thumb = url; renderDocFiles(); }).catch(() => { /* không có ảnh xem trước cũng được */ });
        }
    }
    renderDocFiles();
    if (added) toast(`Đã thêm ${added} file — bấm "Lưu tài liệu" để bot đọc`, 'ok', 3000);
    return added;
}

function renderDocFiles() {
    const list = $('#docFiles');
    list.hidden = state.pendingDocFiles.length === 0;
    list.replaceChildren(...state.pendingDocFiles.map(p => h('li', { class: 'file-chip' },
        p.thumb ? h('img', { src: p.thumb, alt: '' }) : h('span', { class: 'file-icon', 'aria-hidden': 'true' }, ico('file')),
        h('span', { class: 'file-name', title: p.file.name }, p.ten || p.file.name),
        h('span', { class: 'muted small' }, formatSize(p.file.size)),
        iconBtn('x', `Bỏ ${p.file.name}`, { fileId: p.id }, { title: 'Bỏ file này' }))));
}

/* ================= Trợ lý ================= */
const agent = {
    tab: 'chat',
    sessions: [],
    sessionId: null,      // cuộc đang xem (null = cuộc mới, tạo khi gửi câu đầu)
    session: null,        // { id, tieuDe, luot: [...] }
    actions: new Map(),   // mã → hành động đề xuất của cuộc đang xem
    asking: null,         // câu đang chờ trả lời: { phien, hoi, buoc: [], chu: '', anh: [] }
    anhCho: [],           // ảnh sắp gửi kèm câu hỏi: { id, ten, mime, b64 }
    hoSo: [],             // hồ sơ "về bạn" / người quen
    hoSoSua: null,        // mã mục đang sửa
    loaded: false,
    chatsAt: 0            // lúc tải danh sách đoạn chat (gợi ý ô nhập)
};

const SOURCE_ICON = { T: 'chat', V: 'task', TL: 'file', F: 'clip', W: 'globe' };
const SOURCE_KIND = { T: 'Tin nhắn', V: 'Công việc', TL: 'Tài liệu', F: 'File', W: 'Trang web' };
const SOURCE_CODE = /^(T|V|TL|F):[\w-]{1,40}$/;
const ACTION_ICON = { tao_viec: 'plus', sua_viec: 'edit', xong_viec: 'check', them_tai_lieu: 'filePlus', sap_xep_file: 'folder', theo_doi: 'bell', ghi_ho_so: 'user' };
const MAX_ANH_HOI = 4;
const MAX_ANH_MB = 8;
const KIEU_ANH = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const ganFiles = (p) => String(p || '').replace(/^files\//, '');

// Đề xuất sắp xếp file: "trước → sau", mỗi file một ô tích (bỏ tích = không chuyển file đó)
function sortList(a) {
    const muc = a.thamSo?.muc || [];
    const cho = a.trangThai === 'cho';
    return h('div', { class: 'sort-box' },
        cho && muc.length > 1 ? h('p', { class: 'muted small' }, `${muc.length} file — bỏ tích những file không muốn chuyển. Không file nào bị xoá; làm xong hoàn tác được.`) : null,
        h('ul', { class: 'sort-list' }, muc.map(m => h('li', { class: m.loai === 'trung_lap' ? 'is-dup' : null },
            cho ? h('input', { type: 'checkbox', checked: true, dataset: { chon: m.ma }, 'aria-label': `Chuyển ${ganFiles(m.tu)}` }) : null,
            h('div', { class: 'sort-body' },
                h('span', { class: 'sort-from', title: m.tu }, ganFiles(m.tu)),
                h('span', { class: 'sort-to', title: m.den }, `→ ${ganFiles(m.den)}`),
                m.lyDo ? h('span', { class: 'muted small' }, m.lyDo) : null)))));
}
const ACTION_STATE = { cho: 'Chờ duyệt', dang_lam: 'Đang làm…', da_lam: 'Đã làm', bo: 'Đã bỏ', loi: 'Lỗi' };
const SUGGESTIONS = [
    'Hôm nay có tin nào quan trọng?',
    'Tóm tắt các nhóm hôm qua',
    'Việc nào sắp tới hạn trong tuần này?',
    'Có lịch kiểm tra / họp nào sắp tới không?',
    'Tìm tin nhắc tới hoá đơn trong tháng này'
];

// Chữ AI trả lời → phần tử DOM (không dùng innerHTML): đoạn, gạch đầu dòng, **đậm**, mã nguồn → nút số
function inlineNodes(text, cite) {
    const out = [];
    let last = 0;
    for (const m of text.matchAll(/\*\*([^*\n]+)\*\*|\[(T|V|TL|F|W):([\w-]+)\]/g)) {
        if (m.index > last) out.push(text.slice(last, m.index));
        out.push(m[1] !== undefined ? h('strong', {}, m[1]) : cite(`${m[2]}:${m[3]}`));
        last = m.index + m[0].length;
    }
    if (last < text.length) out.push(text.slice(last));
    return out;
}

function richText(text, cite) {
    const blocks = [];
    let list = null;
    for (const raw of String(text || '').split('\n')) {
        const line = raw.trimEnd();
        const item = line.match(/^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/);
        if (item) {
            const tag = item[1] ? 'ol' : 'ul';
            if (!list || list.tagName.toLowerCase() !== tag) {
                list = h(tag);
                blocks.push(list);
            }
            list.append(h('li', {}, inlineNodes(item[2], cite)));
            continue;
        }
        list = null;
        if (!line.trim()) continue;
        // "#"–"###": mục; "####" (hoặc một dòng chỉ có **chữ đậm**): tiêu đề con, vd tên đoạn chat trong bản tin
        const head = line.match(/^(#{1,4})\s+(.*)$/);
        const dam = !head && line.match(/^\*\*([^*\n]+)\*\*:?$/);
        if (head) blocks.push(h(head[1].length === 4 ? 'h4' : 'h3', {}, inlineNodes(head[2], cite)));
        else if (dam) blocks.push(h('h4', {}, dam[1]));
        else blocks.push(h('p', {}, inlineNodes(line, cite)));
    }
    return blocks;
}

// Nguồn web: link http(s) thật → mở tab mới (không gửi kèm địa chỉ trang bot).
// Trang bot chấm NGUY HIỂM (kiểm tra trong sandbox) → KHÔNG làm thành link để khỏi bấm nhầm; ĐÁNG NGỜ / CẦN LƯU Ý → link kèm cảnh báo.
const MUC_LINK = { nguy_hiem: 'NGUY HIỂM', dang_ngo: 'ĐÁNG NGỜ', luu_y: 'CẦN LƯU Ý' };
const laWeb = (info) => info?.loai === 'web' && /^https?:\/\//i.test(String(info.url || ''));
const laLinkWeb = (info) => laWeb(info) && info.mucDo !== 'nguy_hiem';
const laWebNguyHiem = (info) => laWeb(info) && info.mucDo === 'nguy_hiem';
const canhBaoWeb = (info) => (MUC_LINK[info?.mucDo] ? `⚠️ Bot đánh giá trang này ${MUC_LINK[info.mucDo]} — ` : '');
const mienCua = (url) => { try { return new URL(url).hostname; } catch { return String(url || ''); } };

// Mỗi mã nguồn lệnh đã thật sự trả → nút số [1], [2]...; mã AI tự đặt (không có trong kết quả tra) → [?]
function citeFactory(luot) {
    const nums = new Map();
    const cite = (code) => {
        const info = luot.nguon?.[code];
        if (!info) return h('span', { class: 'cite-bad', title: `${code}: AI ghi mã này nhưng nó không có trong kết quả tra — có thể AI tự đặt` }, '[?]');
        if (!nums.has(code)) nums.set(code, nums.size + 1);
        if (laWebNguyHiem(info)) return h('span', { class: 'cite cite-danger', title: `⚠️ NGUY HIỂM — bot không tạo link để bạn khỏi bấm nhầm: ${info.nhan} (${mienCua(info.url)})` }, String(nums.get(code)));
        if (laLinkWeb(info)) return h('a', { class: `cite${info.mucDo ? ' cite-warn' : ''}`, href: info.url, target: '_blank', rel: 'noopener noreferrer', title: `${canhBaoWeb(info)}Trang web: ${info.nhan}` }, String(nums.get(code)));
        return h('button', { type: 'button', class: 'cite', title: `${SOURCE_KIND[code.split(':')[0]] || 'Nguồn'}: ${info.nhan}`, dataset: { source: code } }, String(nums.get(code)));
    };
    return { cite, nums };
}

function stepsView(buoc) {
    return h('details', { class: 'steps' },
        h('summary', {}, ico('search'), `Đã tra ${buoc.length} bước${buoc.some(b => !b.ok) ? ' · có bước lỗi' : ''}`),
        h('ol', {}, buoc.map(b => h('li', { class: b.ok ? null : 'is-bad' }, b.moTa || b.lenh, b.tomTat ? h('span', { class: 'step-note' }, b.tomTat) : null))));
}

function thoughtBox(nghi, { active = false, open = false, giay = 0, localAi = false, onToggle = null } = {}) {
    const label = active
        ? `${localAi ? 'Bonsai đang suy nghĩ' : 'Đang suy nghĩ'}…${giay > 0 ? ` ${giay.toFixed(1)}s` : ''}`
        : `Đã suy nghĩ${giay > 0 ? ` · ${giay.toFixed(1)}s` : ''}`;
    const pre = h('pre', { class: 'thought-body' }, nghi);
    const box = h('details', { class: `thought${active ? ' is-live' : ''}`, open: !!open },
        h('summary', {},
            active ? h('span', { class: 'thought-pulse', 'aria-hidden': 'true' }) : ico('sparkles'),
            h('span', {}, label)),
        pre);
    if (onToggle) box.addEventListener('toggle', () => onToggle(box.open));
    return box;
}

function actionDetails(a) {
    const t = a.thamSo || {};
    const rows = [];
    const add = (label, value, clip = false) => {
        if (value === undefined || value === null || value === '') return;
        rows.push(h('dt', {}, label), h('dd', { class: clip ? 'clip' : null }, String(value)));
    };
    if (a.loai === 'tao_viec') {
        add('Việc', t.title);
        add('Hạn', formatDue(t.due));
        add('Ưu tiên', PRIORITY_LABEL[t.priority]);
        add('Ghi chú', t.note, true);
    } else if (a.loai === 'sua_viec') {
        const p = t.patch || {};
        add('Tên mới', p.title);
        if ('due' in p) add('Hạn mới', formatDue(p.due));
        add('Ghi chú mới', p.note, true);
        add('Ưu tiên mới', PRIORITY_LABEL[p.priority]);
    } else if (a.loai === 'theo_doi') {
        add('Cụm từ', t.tuKhoa);
        add('Đoạn chat', t.doanChat || 'mọi đoạn chat');
    } else if (a.loai === 'sap_xep_file') {
        return sortList(a);
    } else if (a.loai === 'ghi_ho_so') {
        add('Loại', t.loai === 'toi' ? 'Về bạn' : 'Người quen');
        add(t.loai === 'toi' ? 'Chủ đề' : 'Tên', t.ten);
        add('Vai trò', t.vaiTro);
        add('Ghi chú', t.noiDung, true);
    } else if (a.loai === 'them_tai_lieu') {
        add('Tên', t.ten);
        add('Nội dung', t.noiDung, true);
        if (t.khanCap) add('Dùng khi', 'cả lúc xét tin khẩn');
    }
    return rows.length ? h('dl', { class: 'action-detail' }, rows) : null;
}

function actionCard(a) {
    return h('li', { class: `action-card is-${a.trangThai}` },
        h('div', { class: 'action-head' },
            h('span', { class: 'action-title' }, ico(ACTION_ICON[a.loai] || 'sparkles'), a.moTa),
            a.trangThai === 'cho'
                ? h('div', { class: 'action-buttons' },
                    h('button', { type: 'button', class: 'btn btn-sm btn-primary', dataset: { actionId: a.ma, duyet: '1' } }, 'Duyệt'),
                    h('button', { type: 'button', class: 'btn btn-sm', dataset: { actionId: a.ma, duyet: '0' } }, 'Bỏ'))
                : badge(ACTION_STATE[a.trangThai] || a.trangThai, { da_lam: 'tone-ok', loi: 'tone-danger' }[a.trangThai] || '')),
        actionDetails(a),
        a.ketQua && a.trangThai !== 'cho' ? h('p', { class: `action-result ${a.trangThai === 'loi' ? 'ct-warn' : 'muted'}` }, a.ketQua.replace(/\s*\[(?:T|V|TL|F):[\w-]+\]/g, '')) : null,
        a.loai === 'sap_xep_file' && a.trangThai === 'da_lam' ? h('div', {}, h('button', { type: 'button', class: 'btn btn-sm', dataset: { undoLo: `hd-${a.ma}` } }, 'Hoàn tác lô này')) : null,
        h('span', { class: 'muted small' }, `Đề xuất lúc ${formatTime(a.taoLuc)}`));
}

// Bản tin: "câu hỏi" là tiêu đề bản tin do bot tạo, không phải Chủ nhân hỏi → vẽ thành dải tiêu đề
const laBanTin = (luot) => !!agent.session?.laBanTin || /^📰|^Bản tin /.test(String(luot.hoi || ''));

function turnHead(label, icon, meta = []) {
    return h('header', { class: 'turn-head' },
        h('span', { class: 'turn-avatar', 'aria-hidden': 'true' }, ico(icon)),
        h('strong', {}, label),
        meta.length ? h('span', { class: 'turn-meta' }, ...meta) : null);
}

function turnView(luot) {
    const { cite, nums } = citeFactory(luot);
    const answer = h('div', { class: 'answer' }, richText(luot.traLoi, cite));   // điền nums trước khi vẽ danh sách nguồn
    const acts = (luot.hanhDong || []).map(ma => agent.actions.get(ma)).filter(Boolean);
    const banTin = laBanTin(luot);
    const meta = [
        h('span', {}, formatTime(luot.luc)),
        luot.soLuotGoi ? h('span', { title: `${luot.soLuotGoi} lượt gọi AI · ${luot.giay}s` }, `$${Number(luot.chiPhi || 0).toFixed(4)}`) : null,
        luot.dungVi ? h('span', { class: 'meta-warn', title: luot.dungVi }, 'Dừng sớm') : null,
        luot.maKhongRo ? h('span', { class: 'meta-warn', title: 'Những chỗ [?] là mã nguồn AI ghi nhưng không có trong kết quả tra' }, `${luot.maKhongRo} nguồn chưa xác minh`) : null
    ].filter(Boolean);
    return h('div', { class: `turn${banTin ? ' is-digest' : ''}` },
        banTin
            ? h('div', { class: 'turn-banner' }, ico('news'), String(luot.hoi || '').replace(/^📰\s*/, ''))
            : h('div', { class: 'turn-q' }, anhTrongCauHoi(luot.anh), luot.hoi),
        h('article', { class: 'turn-a' },
            turnHead(banTin ? 'Bản tin' : 'Trợ lý', banTin ? 'news' : 'sparkles', meta),
            luot.buoc?.length ? stepsView(luot.buoc) : null,
            luot.nghi ? thoughtBox(luot.nghi, { giay: Number(luot.nghiGiay) || 0 }) : null,
            answer,
            acts.length ? h('ul', { class: 'action-list' }, acts.map(actionCard)) : null,
            nums.size ? h('details', { class: 'sources' },
                h('summary', {}, ico('book'), `Nguồn · ${nums.size}`),
                h('ol', { class: 'source-list' }, [...nums].map(([code, n]) => h('li', {},
                    laWebNguyHiem(luot.nguon[code])
                        ? h('span', { class: 'source-danger', title: `NGUY HIỂM — không mở: ${luot.nguon[code].url}` },
                            h('span', { class: 'source-num' }, String(n)),
                            ico('alert'),
                            h('span', { class: 'source-label' }, `NGUY HIỂM · ${mienCua(luot.nguon[code].url)} — đừng mở`))
                    : laLinkWeb(luot.nguon[code])
                        ? h('a', { class: luot.nguon[code].mucDo ? 'source-warn' : null, href: luot.nguon[code].url, target: '_blank', rel: 'noopener noreferrer', title: `${canhBaoWeb(luot.nguon[code])}${luot.nguon[code].url}` },
                            h('span', { class: 'source-num' }, String(n)),
                            ico(luot.nguon[code].mucDo ? 'alert' : 'globe'),
                            h('span', { class: 'source-label' }, `${luot.nguon[code].mucDo ? `${MUC_LINK[luot.nguon[code].mucDo]} · ` : ''}${luot.nguon[code].nhan} ↗`))
                        : h('button', { type: 'button', dataset: { source: code } },
                            h('span', { class: 'source-num' }, String(n)),
                            ico(SOURCE_ICON[code.split(':')[0]] || 'file'),
                            h('span', { class: 'source-label' }, luot.nguon[code].nhan)))))) : null));
}

// Ảnh Chủ nhân gửi kèm câu hỏi: ảnh nhỏ (đã gửi: lấy từ Kho file; đang gửi: dữ liệu trong máy)
function anhTrongCauHoi(ds) {
    if (!ds?.length) return null;
    return h('div', { class: 'q-anh' }, ds.map(a => typeof a === 'object'
        ? h('img', { src: `data:${a.mime};base64,${a.b64}`, alt: a.ten || 'Ảnh gửi kèm' })
        : h('button', { type: 'button', class: 'q-anh-btn', dataset: { source: `F:${a}` }, title: 'Xem ảnh trong Kho file' },
            h('img', { src: `/api/files/${a}/anh`, alt: `Ảnh F:${a}`, loading: 'lazy' }))));
}

// Chữ đang chạy: mã nguồn chưa xác minh được → hiện dấu chấm mờ, xong mới thành nút
const citeCho = () => h('span', { class: 'cite-wait', title: 'Nguồn — hiện khi trả lời xong' }, '·');

function tinhGiayNghi(a) {
    const tongMs = a.nghiMs + (a.nghiTuLuc ? Math.max(0, Date.now() - a.nghiTuLuc) : 0);
    return tongMs / 1000;
}

function createAskingDom(a) {
    const qImgWrap = anhTrongCauHoi(a.anh);
    const liveSteps = h('ul', { class: 'live-steps', hidden: true });
    const thoughtPulse = h('span', { class: 'thought-pulse', 'aria-hidden': 'true' });
    const thoughtSpark = ico('sparkles');
    thoughtSpark.style.display = 'none';
    const thoughtLabel = h('span', {});
    const thoughtPre = h('pre', { class: 'thought-body' });
    const thoughtBoxEl = h('details', { class: 'thought', hidden: true, open: !!a.moNghi },
        h('summary', {}, thoughtPulse, thoughtSpark, thoughtLabel),
        thoughtPre);
    thoughtBoxEl.addEventListener('toggle', () => { a.moNghi = thoughtBoxEl.open; });

    const answerEl = h('div', { class: 'answer', hidden: true });
    const thinkingText = document.createTextNode('');
    const thinkingEl = h('span', { class: 'thinking' }, h('i'), h('i'), h('i'), thinkingText);

    const article = h('article', { class: 'turn-a is-thinking' },
        turnHead('Trợ lý', 'sparkles'),
        liveSteps,
        thoughtBoxEl,
        answerEl,
        thinkingEl);
    const root = h('div', { class: 'turn' },
        h('div', { class: 'turn-q' }, qImgWrap, a.hoi),
        article);

    return {
        root, article, liveSteps, thoughtBoxEl, thoughtPulse, thoughtSpark,
        thoughtLabel, thoughtPre, answerEl, thinkingEl, thinkingText,
        stepsKey: '', nghiLen: -1, lastNghi: '', chuRendered: null, lastLabel: '', lastStatus: ''
    };
}

function updateAskingDom(a) {
    const ui = a._ui || (a._ui = createAskingDom(a));
    const dangNghi = !a.chu && !a.dangChay && !a.dung;
    const giayNghi = tinhGiayNghi(a);

    ui.article.className = `turn-a${a.chu ? ' is-streaming' : ' is-thinking'}`;

    const stepsKey = `${a.buoc.length}|${a.dangChay?.lenh || ''}|${a.dangChay?.moTa || ''}`;
    if (stepsKey !== ui.stepsKey) {
        ui.stepsKey = stepsKey;
        ui.liveSteps.hidden = !a.buoc.length && !a.dangChay;
        ui.liveSteps.replaceChildren(
            ...a.buoc.map(b => h('li', { class: b.ok ? null : 'is-bad' }, ico(b.ok ? 'check' : 'alert'), b.moTa || b.lenh)),
            ...(a.dangChay ? [h('li', { class: 'is-running' }, h('span', { class: 'step-spin', 'aria-hidden': 'true' }), a.dangChay.moTa || a.dangChay.lenh)] : [])
        );
    }

    if (a.nghi) {
        ui.thoughtBoxEl.hidden = false;
        ui.thoughtBoxEl.classList.toggle('is-live', dangNghi);
        ui.thoughtPulse.style.display = dangNghi ? '' : 'none';
        ui.thoughtSpark.style.display = dangNghi ? 'none' : '';
        const label = dangNghi
            ? `${a.localAi ? 'Bonsai đang suy nghĩ' : 'Đang suy nghĩ'}…${giayNghi >= 0.1 ? ` ${giayNghi.toFixed(1)}s` : ''}`
            : `Đã suy nghĩ${giayNghi > 0 ? ` · ${giayNghi.toFixed(1)}s` : ''}`;
        if (label !== ui.lastLabel) {
            ui.lastLabel = label;
            ui.thoughtLabel.textContent = label;
        }
        if (a.nghi !== ui.lastNghi) {
            const pre = ui.thoughtPre;
            const ganCuoi = !a.moNghi || (pre.scrollHeight - pre.scrollTop - pre.clientHeight < 48);
            if (ui.nghiLen > 0 && a.nghi.length > ui.nghiLen && a.nghi.startsWith(ui.lastNghi)) {
                pre.append(a.nghi.slice(ui.nghiLen));
            } else {
                pre.textContent = a.nghi;
            }
            ui.nghiLen = a.nghi.length;
            ui.lastNghi = a.nghi;
            if (dangNghi && a.moNghi && ganCuoi) pre.scrollTop = pre.scrollHeight;
        }
    } else {
        ui.thoughtBoxEl.hidden = true;
    }

    if (a.chu) {
        ui.answerEl.hidden = false;
        ui.thinkingEl.hidden = true;
        if (a.chu !== ui.chuRendered) {
            ui.chuRendered = a.chu;
            ui.answerEl.replaceChildren(...richText(a.chu, citeCho));
        }
    } else {
        ui.answerEl.hidden = true;
        const hienStatus = !a.nghi || !dangNghi;
        ui.thinkingEl.hidden = !hienStatus;
        if (hienStatus) {
            const giayTxt = giayNghi >= 0.5 ? ` (${giayNghi.toFixed(1)}s)` : '';
            const status = a.dung
                ? ' Đang dừng…'
                : a.dangChay
                    ? ' Đang thực hiện lệnh tra cứu…'
                    : a.buoc.length
                        ? `${a.localAi ? ' Bonsai' : ''} đang tổng hợp & suy nghĩ tiếp…${giayTxt}`
                        : a.anh?.length
                            ? ` Đang xem ảnh & suy nghĩ…${giayTxt}`
                            : `${a.localAi ? ' Bonsai đang suy nghĩ…' : ' Đang suy nghĩ…'}${giayTxt}`;
            if (status !== ui.lastStatus) {
                ui.lastStatus = status;
                ui.thinkingText.nodeValue = status;
            }
        }
    }
    return ui.root;
}

function renderAgentLog({ scroll = false } = {}) {
    const log = $('#agentLog');
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const luot = agent.session?.luot || [];
    const a = agent.asking && agent.asking.phien === agent.sessionId ? agent.asking : null;
    if (a && a._ui && a._ui.root.parentNode === log && log.children.length === luot.length + 1) {
        updateAskingDom(a);
        if (scroll || nearBottom) log.scrollTop = log.scrollHeight;
        return;
    }
    const items = luot.map(turnView);
    if (a) items.push(updateAskingDom(a));
    if (!items.length) {
        items.push(h('div', { class: 'agent-empty' },
            h('span', { class: 'agent-empty-icon', 'aria-hidden': 'true' }, ico('sparkles')),
            h('strong', {}, 'Hỏi trợ lý về tin nhắn, việc, lịch, tài liệu'),
            h('span', {}, 'Trợ lý tra kho tin bot đã đọc, ghi nhớ từng đoạn chat, công việc và tài liệu của bạn. Mỗi ý có số nguồn — bấm vào để xem tin gốc.'),
            h('span', { class: 'small' }, 'Trợ lý không gửi tin Zalo, không xoá file; muốn tạo / sửa việc thì nó đề xuất để bạn duyệt.')));
    }
    log.replaceChildren(...items);
    // Mở cuộc / có câu trả lời mới: tới ĐẦU lượt cuối để đọc từ đầu. Đang hỏi (xem từng bước tra) hoặc đang ở cuối: xuống cuối.
    const cuoi = log.lastElementChild;
    if (scroll && !a && cuoi) log.scrollTop += cuoi.getBoundingClientRect().top - log.getBoundingClientRect().top - 8;
    else if (scroll || nearBottom) log.scrollTop = log.scrollHeight;
    const empty = !luot.length && !a;
    $('#agentSuggest').replaceChildren(...(empty ? SUGGESTIONS.map(q => h('button', { type: 'button', class: 'suggest', dataset: { suggest: q } }, q)) : []));
}

function renderAgentInfo() {
    const k = state.kho;
    const v = k?.vangGanNhat;
    $('#agentInfo').textContent = k
        ? `Kho: ${Number(k.soTin || 0).toLocaleString('vi-VN')} tin · ${k.soDoanChat || 0} đoạn chat${k.tuLuc ? ` · từ ${formatTime(k.tuLuc)}` : ''}`
            + `${v?.tu ? ` · Bot vắng gần nhất: ${formatTime(v.tu)} → ${formatTime(v.den)}` : ''}${state.config?.troLy?.enabled === false ? ' · Trợ lý đang tắt (Cài đặt)' : ''}`
        : 'Kho tin chưa sẵn sàng';
}

function renderSessions() {
    $('#agentSessions').replaceChildren(...(agent.sessions.length
        ? agent.sessions.map(s => h('li', { class: `session-item${s.id === agent.sessionId ? ' is-active' : ''}` },
            h('button', { type: 'button', class: 'session-open', dataset: { session: s.id }, title: s.tieuDe },
                h('span', { class: 'session-icon', 'aria-hidden': 'true' }, ico(s.laBanTin ? 'news' : 'chat')),
                h('span', { class: 'session-text' },
                    h('strong', {}, String(s.tieuDe || '').replace(/^📰\s*/, '')),
                    h('span', {}, `${formatTime(s.capNhatLuc)} · ${s.soLuot} câu`))),
            iconBtn('trash', `Xoá cuộc trò chuyện ${s.tieuDe}`, { sessionDelete: s.id }, { danger: true, title: 'Xoá cuộc trò chuyện' })))
        : [emptyItem('Chưa có cuộc nào')]));
}

// Đề xuất chờ duyệt không nằm trong cuộc đang xem (của cuộc khác, hoặc câu hỏi lỗi giữa chừng)
function renderPending() {
    const inline = new Set((agent.session?.luot || []).flatMap(l => l.hanhDong || []));
    const list = state.choDuyet.filter(a => !inline.has(a.ma));
    $('#agentPending').hidden = list.length === 0;
    $('#agentPendingList').replaceChildren(...list.map(actionCard));
}

function renderAgentBadge() {
    const el = $('#agentCount');
    el.textContent = state.choDuyet.length;
    el.hidden = state.choDuyet.length === 0;
}

function renderAgent(opts) {
    renderAgentBadge();
    renderPending();
    renderAgentLog(opts);
    renderAgentInfo();
}

function setAgentTab(tab) {
    agent.tab = tab;
    $('#agentChatPane').hidden = tab !== 'chat';
    $('#agentSearchPane').hidden = tab !== 'search';
    $('#agentProfilePane').hidden = tab !== 'profile';
    $$('#agentTabs button').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
    if (tab === 'search') loadChats();
    if (tab === 'profile') {
        loadHoSo();
        loadQuiz();
    }
}

async function loadSessions() {
    try {
        agent.sessions = (await api('GET', '/api/agent/sessions')).sessions || [];
    } catch (err) {
        toast(err.message, 'danger');
    }
    renderSessions();
}

async function openSession(id) {
    agent.sessionId = id || null;
    agent.session = null;
    agent.actions = new Map();
    renderSessions();
    if (!id) {
        renderAgent({ scroll: true });
        return;
    }
    try {
        const { session, hanhDong } = await api('GET', `/api/agent/sessions/${id}`);
        if (agent.sessionId !== id) return;   // đã chuyển cuộc khác trong lúc chờ
        agent.session = session;
        agent.actions = new Map((hanhDong || []).map(a => [a.ma, a]));
    } catch (err) {
        toast(err.message, 'danger');
        if (agent.sessionId === id) agent.sessionId = null;
        loadSessions();
    }
    renderSessions();
    renderAgent({ scroll: true });
}

// Đang trả lời: nút Gửi thành nút Dừng (giữ phần chữ đã hiện)
function setAskBusy(busy) {
    const btn = $('#agentSend');
    btn.disabled = false;
    btn.classList.toggle('is-stop', busy);
    btn.setAttribute('aria-label', busy ? 'Dừng trả lời' : 'Gửi câu hỏi');
    btn.replaceChildren(...(busy ? [ico('stop'), 'Dừng'] : ['Gửi', ico('arrow')]));
}

async function stopAgent() {
    const a = agent.asking;
    if (!a || a.dung) return;
    if (!a.phien) {
        toast('Trợ lý chưa bắt đầu — đợi một giây rồi bấm Dừng lại', 'info', 3000);
        return;
    }
    a.dung = true;
    renderAgentLog();
    try {
        await api('POST', `/api/agent/stop/${a.phien}`);
    } catch (err) {
        a.dung = false;
        toast(err.message, 'danger');
    }
}

/* ----- Ảnh gửi kèm câu hỏi ----- */
function renderAnhCho() {
    const box = $('#agentAnh');
    box.hidden = agent.anhCho.length === 0;
    box.replaceChildren(...agent.anhCho.map(a => h('span', { class: 'anh-cho' },
        h('img', { src: `data:${a.mime};base64,${a.b64}`, alt: a.ten }),
        h('button', { type: 'button', class: 'anh-bo', title: `Bỏ ảnh ${a.ten}`, 'aria-label': `Bỏ ảnh ${a.ten}`, dataset: { anhBo: a.id } }, ico('x')))));
}

function docThanhBase64(file) {
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result).split(',')[1] || '');
        r.onerror = () => reject(new Error(`Không đọc được ${file.name}`));
        r.readAsDataURL(file);
    });
}

async function themAnhCho(files) {
    for (const file of files) {
        if (!KIEU_ANH.includes(file.type)) { toast(`"${file.name || 'file'}" không phải ảnh PNG / JPG / WEBP / GIF`, 'warn'); continue; }
        if (file.size > MAX_ANH_MB * 1048576) { toast(`Ảnh "${file.name}" lớn quá ${MAX_ANH_MB} MB`, 'warn'); continue; }
        if (agent.anhCho.length >= MAX_ANH_HOI) { toast(`Mỗi câu hỏi gửi tối đa ${MAX_ANH_HOI} ảnh`, 'warn'); break; }
        try {
            const b64 = await docThanhBase64(file);
            agent.anhCho.push({ id: `${Date.now()}-${Math.random()}`, ten: file.name && !/^image\.\w+$/i.test(file.name) ? file.name : `anh-dan-${agent.anhCho.length + 1}.${file.type.split('/')[1]}`, mime: file.type, b64 });
        } catch (err) {
            toast(err.message, 'danger');
        }
    }
    renderAnhCho();
}

async function askAgent(question) {
    const anh = agent.anhCho.slice();
    const hoi = String(question || '').trim() || (anh.length ? 'Ảnh này có gì? Có việc gì mình cần làm không?' : '');
    if (!hoi) return;
    if (agent.asking) {
        toast('Trợ lý đang trả lời câu trước — đợi chút', 'warn');
        return;
    }
    if (state.config?.troLy?.enabled === false) {
        toast('Trợ lý đang tắt — bật trong Cài đặt → Trợ lý & kho tin nhắn', 'warn', 6000);
        return;
    }
    const box = field($('#agentForm'), 'q');
    box.value = '';
    agent.anhCho = [];
    renderAnhCho();
    const batDauHoi = Date.now();
    agent.asking = {
        phien: agent.sessionId,
        hoi,
        buoc: [],
        chu: '',
        nghi: '',
        nghiBatDau: batDauHoi,
        nghiMs: 0,
        nghiTuLuc: batDauHoi,
        moNghi: false,
        trangThai: 'suy_nghi',
        localAi: !!state.localAi?.enabled && state.localAi?.canRun !== false,
        dangChay: null,
        anh
    };
    setAskBusy(true);
    renderAgent({ scroll: true });
    const demNghiTimer = setInterval(() => {
        const cur = agent.asking;
        if (!cur || cur.chu || cur.dung) return;
        if (cur.phien === agent.sessionId && cur._ui && cur._ui.root.parentNode === $('#agentLog')) {
            updateAskingDom(cur);
        }
    }, 200);
    try {
        const kq = await api('POST', '/api/agent/ask', {
            cau_hoi: hoi, ...(agent.sessionId ? { phien: agent.sessionId } : {}),
            ...(anh.length ? { anh: anh.map(({ ten, mime, b64 }) => ({ ten, mime, b64 })) } : {})
        });
        const dangXemCuocMoi = !agent.sessionId || agent.sessionId === agent.asking?.phien;
        agent.asking = null;
        if (dangXemCuocMoi || agent.sessionId === kq.phienId) await openSession(kq.phienId);
        else toast('Trợ lý đã trả lời trong một cuộc khác — mở ở danh sách bên trái', 'info', 5000);
        loadSessions();
    } catch (err) {
        agent.asking = null;
        if (!box.value.trim()) box.value = hoi;   // trả câu hỏi lại ô nhập để hỏi lại
        if (anh.length && !agent.anhCho.length) { agent.anhCho = anh; renderAnhCho(); }
        renderAgent();
        toast(err.message, 'danger', 8000);
    } finally {
        clearInterval(demNghiTimer);
        setAskBusy(false);
    }
}

// Chữ chạy: gộp các mẩu chữ đến dồn dập, vẽ lại tối đa mỗi khung hình
let henVeChu = 0;
function veChuSau() {
    if (henVeChu) return;
    henVeChu = requestAnimationFrame(() => {
        henVeChu = 0;
        if (agent.asking && agent.asking.phien === agent.sessionId) renderAgentLog();
    });
}

/* ----- Hồ sơ "về bạn" / "ai là ai" & Trắc nghiệm nhanh ----- */
async function loadQuiz() {
    try {
        state.quiz = await api('GET', '/api/quiz');
    } catch (err) {
        toast(err.message, 'danger');
    }
    renderQuiz();
}

async function refreshQuiz(btn = null) {
    if (btn) btn.disabled = true;
    try {
        state.quiz = await api('POST', '/api/quiz/refresh');
        renderQuiz();
        toast('Đã quét câu hỏi mới từ tin nhắn & công việc', 'ok', 2500);
    } catch (err) {
        toast(err.message, 'danger');
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function submitQuizAnswer(id, payload) {
    try {
        const res = await api('POST', `/api/quiz/${encodeURIComponent(id)}/answer`, payload);
        if (res.status) state.quiz = res.status;
        renderQuiz();
        if (!$('#agentProfilePane').hidden) loadHoSo();
        if (res.daTaoViec?.title) {
            toast(`Đã xác nhận việc thật & thêm vào lịch: ${res.daTaoViec.title}`, 'ok', 4000);
        } else if (res.daDongViec?.length) {
            toast(`Đã lưu câu trả lời & tự đóng ${res.daDongViec.length} việc không tham gia`, 'ok', 4000);
        } else {
            toast('Đã lưu câu trả lời', 'ok', 2000);
        }
    } catch (err) {
        toast(err.message, 'danger', 6000);
    }
}

const boEmojiDau = (s) => String(s || '').replace(/^(?:\p{Extended_Pictographic}|\p{Emoji_Presentation})\uFE0F?\s*/u, '');

const MON_HOC_UI = [
    'Toán', 'Ngữ văn', 'Tiếng Anh', 'Tin học', 'Vật lý', 'Hoá học', 'Sinh học', 'Lịch sử',
    'Địa lý', 'KTPL', 'Công nghệ', 'GDCD', 'GDQP', 'Thể dục', 'Âm nhạc', 'Mỹ thuật'
];
const normMonUi = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().trim();

function parseMonPickerState(raw, ctx = {}) {
    const stateMap = new Map();
    const findName = (tok) => {
        const nt = normMonUi(tok);
        if (!nt) return null;
        return MON_HOC_UI.find(m => normMonUi(m) === nt) || MON_HOC_UI.find(m => normMonUi(m).split(/\s+/).pop() === nt) || null;
    };
    for (const part of String(raw || '').split(/[|\n]+/)) {
        const np = normMonUi(part);
        const isExcl = /^(?:khong hoc|khong tham gia|bo mon|bo|tru|ngoai tru|mien)\b/.test(np);
        const cleaned = part.replace(/^\s*(?:Học|Đang học|Không học|Trừ|Bỏ|Các môn)\s*:?\s*/iu, '');
        for (const seg of cleaned.split(/[,;+&/]+/)) {
            const name = findName(seg);
            if (name) stateMap.set(name, isExcl ? 'khong' : 'hoc');
        }
    }
    if (!stateMap.size && Array.isArray(ctx.monGoiY)) {
        for (const g of ctx.monGoiY) {
            const name = findName(g);
            if (name) stateMap.set(name, 'hoc');
        }
    }
    return stateMap;
}

function formatMonPickerValue(stateMap) {
    const hoc = [];
    const khong = [];
    for (const m of MON_HOC_UI) {
        if (stateMap.get(m) === 'hoc') hoc.push(m);
        else if (stateMap.get(m) === 'khong') khong.push(m);
    }
    return [hoc.length ? `Học: ${hoc.join(', ')}` : '', khong.length ? `Không học: ${khong.join(', ')}` : ''].filter(Boolean).join(' | ');
}

function quizItemEl(q, compact = false) {
    const isAnswered = q.trangThai === 'da_tra_loi';
    const isSkipped = q.trangThai === 'bo_qua';
    const ctx = q.nguCanh && typeof q.nguCanh === 'object' ? q.nguCanh : {};
    const chips = (q.goiY || []).map(opt => {
        const selected = isAnswered && q.traLoi === opt.giaTri;
        return h('button', {
            type: 'button',
            class: `quiz-chip${selected ? ' is-selected' : ''}`,
            title: opt.ghiChu || undefined,
            dataset: { quizId: q.id, quizChon: opt.giaTri }
        }, boEmojiDau(opt.nhan) || opt.giaTri);
    });

    let monPickerEl = null;
    let monInitialVal = (isAnswered || q.hoiLai) ? q.traLoi : '';
    if (q.id === 'toi:mon_hoc') {
        const monState = parseMonPickerState(q.traLoi, ctx);
        const hintKhongChac = new Set((ctx.monKhongChac || []).map(normMonUi));
        if (!monInitialVal && monState.size) monInitialVal = formatMonPickerValue(monState);
        const capNhatBtn = (btn, st) => {
            btn.classList.toggle('is-hoc', st === 'hoc');
            btn.classList.toggle('is-khong', st === 'khong');
            const mName = btn.dataset.monName;
            btn.textContent = st === 'hoc' ? `✓ ${mName}` : st === 'khong' ? `✕ ${mName}` : mName;
        };
        const subBtns = MON_HOC_UI.map(mName => {
            const st = monState.get(mName) || '';
            const btn = h('button', {
                type: 'button',
                class: `quiz-sub-btn${hintKhongChac.has(normMonUi(mName)) ? ' is-hint' : ''}`,
                title: 'Bấm để đổi: Chưa chọn → Học (✓) → Không học (✕)',
                dataset: { monName: mName }
            }, mName);
            capNhatBtn(btn, st);
            btn.addEventListener('click', () => {
                const cur = monState.get(mName) || '';
                const next = cur === '' ? 'hoc' : cur === 'hoc' ? 'khong' : '';
                if (next) monState.set(mName, next);
                else monState.delete(mName);
                capNhatBtn(btn, next);
                const form = btn.closest('.quiz-item')?.querySelector(`form[data-quiz-form="${q.id}"] input[name="val"]`);
                if (form) form.value = formatMonPickerValue(monState);
            });
            return btn;
        });
        monPickerEl = h('div', { class: 'quiz-sub-picker' },
            h('span', { class: 'muted small' }, 'Chọn nhanh từng môn (bấm 1 lần = ✓ Học, 2 lần = ✕ Không học) rồi bấm Lưu:'),
            h('div', { class: 'quiz-sub-grid' }, ...subBtns));
    }

    const inputEl = q.nhom === 'ban_than'
        ? h('form', { class: 'quiz-custom', dataset: { quizForm: q.id } },
            h('input', {
                type: 'text',
                name: 'val',
                maxlength: '300',
                value: monInitialVal,
                placeholder: q.id === 'toi:ten'
                    ? 'Gõ tên / biệt danh của bạn (cách nhau dấu phẩy)…'
                    : q.id === 'toi:nhom'
                        ? 'Hoặc gõ tên nhóm / CLB (cách nhau dấu phẩy)…'
                        : q.id === 'toi:truong_he'
                            ? 'VD: THPT Chuyên ABC · Khối 10 · Chuyên Toán · Hệ Phổ thông'
                            : q.id === 'toi:mon_hoc'
                                ? 'VD: Học: Toán, Văn, Anh, Tin, Lý, Hóa, Sinh, Sử | Không học: Địa lý'
                                : 'Hoặc gõ câu trả lời khác…',
                'aria-label': q.tieuDe
            }),
            h('button', { type: 'submit', class: 'btn btn-sm btn-primary' }, 'Lưu'))
        : null;

    const matchedOpt = isAnswered ? (q.goiY || []).find(o => o.giaTri === q.traLoi) : null;
    const statusBadge = isAnswered
        ? badge(q.nhom === 'su_kien'
            ? (boEmojiDau(matchedOpt?.nhan) || { co: 'Có tham gia', mot_phan: 'Một phần', khong: 'Không tham gia', chua_ro: 'Chưa rõ' }[q.traLoi] || q.traLoi)
            : q.nhom === 'nghi_dua'
                ? (boEmojiDau(matchedOpt?.nhan) || { that: 'Việc thật', dua: 'Nói đùa', chua_ro: 'Chưa rõ' }[q.traLoi] || q.traLoi)
                : q.nhom === 'manh_moi'
                    ? (boEmojiDau(matchedOpt?.nhan) || { tao_viec: 'Đã tạo việc', khong_hoc: 'Không học môn này', bo_qua: 'Đã bỏ qua' }[q.traLoi] || q.traLoi)
                    : q.traLoi, 'tone-ok', 'check')
        : isSkipped
            ? badge('Đã bỏ qua')
            : badge('Chờ trả lời', 'tone-primary');

    const kindBadge = q.nhom === 'ban_than'
        ? badge('Về bạn', '', 'user')
        : q.nhom === 'nghi_dua'
            ? badge('Thật hay đùa?', 'tone-warn', 'help')
            : q.nhom === 'manh_moi'
                ? badge('Kiểm tra manh mối', 'tone-warn', 'help')
                : ctx.kieu === 'cong_viec'
                    ? badge('Công việc', '', 'task')
                    : badge('Sự kiện', '', 'calendar');

    const hasContextBox = Boolean(ctx.trichDan || ctx.ghiChu || (Array.isArray(ctx.viecLienQuan) && ctx.viecLienQuan.length > 1));
    const subItems = Array.isArray(ctx.viecLienQuan) && ctx.viecLienQuan.length > 1
        ? (compact ? ctx.viecLienQuan.slice(0, 3) : ctx.viecLienQuan)
        : [];

    const hasFooter = (q.nguon && q.nguon.length) || ctx.maTin || ctx.maViec;

    return h('div', { class: `quiz-item${isAnswered ? ' is-answered' : ''}${isSkipped ? ' is-skipped' : ''}` },
        h('div', { class: 'quiz-head' },
            h('div', { class: 'quiz-title-wrap' },
                h('div', { class: 'quiz-title-row' }, kindBadge, h('strong', {}, q.tieuDe)),
                q.moTa ? h('p', { class: `quiz-desc muted small${compact ? ' is-compact' : ''}` }, q.moTa) : null),
            h('div', { class: 'toolbar' },
                q.ngay ? badge(formatDue(q.ngay), '', 'calendar') : null,
                statusBadge,
                isSkipped
                    ? h('button', { type: 'button', class: 'btn btn-sm', dataset: { quizId: q.id, quizState: 'cho' } }, 'Hỏi lại')
                    : h('button', { type: 'button', class: 'btn btn-sm', dataset: { quizId: q.id, quizState: 'bo_qua' } }, 'Bỏ qua'))),
        hasContextBox ? h('div', { class: 'quiz-context' },
            ctx.trichDan ? h('div', { class: 'quiz-quote' }, ico('chat'), h('span', {}, ctx.trichDan)) : null,
            ctx.ghiChu ? h('div', { class: 'quiz-note muted small' }, ico('note'), h('span', {}, ctx.ghiChu)) : null,
            subItems.length ? h('div', { class: 'quiz-subitems muted small' },
                `Gồm ${ctx.viecLienQuan.length} mục: ${subItems.join(' · ')}${compact && ctx.viecLienQuan.length > 3 ? '…' : ''}`) : null) : null,
        chips.length ? h('div', { class: 'quiz-options' }, ...chips) : null,
        monPickerEl,
        inputEl,
        loiNhacEl(q),
        hasFooter ? h('div', { class: 'quiz-sources' },
            q.nguon?.length ? [h('span', { class: 'muted small' }, 'Nguồn:'), ...q.nguon.map(s => badge(s))] : null,
            ctx.maTin ? h('button', { type: 'button', class: 'link-btn', dataset: { source: `T:${ctx.maTin}` } }, 'Xem tin gốc') : null,
            ctx.maViec ? h('button', { type: 'button', class: 'link-btn', dataset: { source: `V:${ctx.maViec}` } }, 'Xem công việc') : null) : null);
}

// Lời nhắc cho AI mà câu trả lời đã tạo (mục hồ sơ có hạn dùng): xem, sửa chữ, đổi ngày hết hạn ngay tại câu hỏi
const loiNhacDangSua = new Set();
function loiNhacEl(q) {
    if (q.hoiLai) {
        return h('p', { class: 'quiz-hoi-lai small' }, ico('repeat'),
            h('span', {}, `Lời nhắc cũ đã hết hạn — câu trả lời trước: «${q.traLoi}». Vẫn đúng thì bấm Lưu.`));
    }
    const m = q.loiNhac;
    if (!m) return null;
    if (loiNhacDangSua.has(q.id)) {
        const het = h('input', { type: 'date', name: 'hetHan', value: m.hetHan ? dateKey(new Date(m.hetHan)) : '', 'aria-label': 'Ngày hết hạn' });
        const maiMai = h('input', { type: 'checkbox', name: 'maiMai' });
        maiMai.checked = !m.hetHan;
        het.disabled = !m.hetHan;
        return h('form', { class: 'loi-nhac-form', dataset: { loiNhacForm: String(m.ma), quiz: q.id } },
            h('label', {}, 'Lời nhắc cho AI', h('textarea', { name: 'noiDung', rows: '2', maxlength: '500', required: true }, m.noiDung)),
            h('div', { class: 'loi-nhac-han' },
                h('label', { class: 'inline-field' }, 'Hết hạn', het),
                h('label', { class: 'check-inline' }, maiMai, 'Không hết hạn')),
            h('div', { class: 'exam-controls' },
                h('button', { type: 'submit', class: 'btn btn-sm btn-primary' }, 'Lưu'),
                h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { loiNhacHuy: q.id } }, 'Huỷ')));
    }
    return h('div', { class: 'loi-nhac' },
        ico('note'),
        h('span', { class: 'loi-nhac-text' }, h('span', { class: 'muted' }, 'Lời nhắc cho AI: '), m.noiDung),
        h('span', { class: 'muted small' }, m.hetHan ? `hết hạn ${ngayDayDu(m.hetHan)}` : 'không hết hạn'),
        m.daSuaTay ? badge('Bạn đã sửa', 'tone-ok') : null,
        h('button', { type: 'button', class: 'link-btn', dataset: { loiNhacSua: q.id }, 'aria-label': `Sửa lời nhắc: ${m.noiDung}` }, 'Sửa'));
}

function renderQuiz() {
    const qState = state.quiz || { cauHoi: [], choTraLoi: 0, daTraLoi: 0 };
    const all = qState.cauHoi || [];
    const pending = all.filter(q => q.trangThai === 'cho');

    const ovCard = $('#quizOverviewCard');
    const ovList = $('#quizOverviewList');
    const ovBadge = $('#quizOverviewBadge');
    if (ovCard && ovList && ovBadge) {
        ovCard.hidden = pending.length === 0;
        ovBadge.textContent = `${pending.length} chờ`;
        const banThan = pending.filter(q => q.nhom === 'ban_than');
        const others = pending.filter(q => q.nhom !== 'ban_than');
        const ovItems = others.length && banThan.length
            ? [...banThan.slice(0, 4), ...others.slice(0, 2)]
            : pending.slice(0, 5);
        ovList.replaceChildren(...ovItems.map(q => quizItemEl(q, true)));
    }

    const profList = $('#quizProfileList');
    const profBadge = $('#quizProfileBadge');
    if (profList && profBadge) {
        profBadge.textContent = pending.length ? `${pending.length} chờ` : `${qState.daTraLoi || 0} đã trả lời`;
        const shown = state.quizFilter === 'pending' ? pending : all;
        $$('#quizProfileFilter button[data-quiz-filter]').forEach(b => b.classList.toggle('is-active', b.dataset.quizFilter === state.quizFilter));
        profList.replaceChildren(...(shown.length
            ? shown.map(q => quizItemEl(q, false))
            : [emptyItem(state.quizFilter === 'pending'
                ? 'Bạn đã trả lời hết các câu hỏi đang chờ'
                : 'Chưa có câu hỏi nào — bấm "Quét câu mới" để tìm từ tin nhắn & công việc.')]));
    }
}

async function loadHoSo() {
    try {
        agent.hoSo = (await api('GET', '/api/ho-so')).items || [];
    } catch (err) {
        toast(err.message, 'danger');
    }
    renderHoSo();
}

function hoSoItem(p) {
    return h('li', { class: 'profile-item' },
        h('div', { class: 'profile-text' },
            p.loai === 'nguoi'
                ? [h('strong', {}, p.ten), p.vaiTro ? h('span', { class: 'profile-role' }, p.vaiTro) : null,
                    p.biDanh?.length ? h('span', { class: 'muted small' }, `Còn gọi: ${p.biDanh.join(', ')}`) : null]
                : [p.ten ? h('strong', {}, p.ten) : null],
            p.noiDung ? h('span', { class: 'profile-note' }, p.noiDung) : null,
            h('span', { class: 'muted small' }, [
                p.nguon === 'tro_ly' ? 'Trợ lý đề xuất, bạn duyệt' : p.nguon === 'trac_nghiem' ? `Từ câu hỏi nhanh${p.daSuaTay ? ', bạn đã sửa' : ''}` : 'Bạn ghi',
                formatTime(p.capNhatLuc),
                p.hetHan ? `hết hạn ${ngayDayDu(p.hetHan)}` : null
            ].filter(Boolean).join(' · '))),
        h('div', { class: 'profile-actions' },
            iconBtn('edit', `Sửa ${p.ten || 'mục này'}`, { hoSoSua: p.ma }, { title: 'Sửa' }),
            iconBtn('trash', `Xoá ${p.ten || 'mục này'}`, { hoSoXoa: p.ma }, { danger: true, title: 'Xoá' })));
}

function renderHoSo() {
    const toi = agent.hoSo.filter(p => p.loai === 'toi');
    const nguoi = agent.hoSo.filter(p => p.loai === 'nguoi');
    $('#hoSoToi').replaceChildren(...(toi.length ? toi.map(hoSoItem) : [emptyItem('Chưa có — VD: "Học lớp 12A trường …", "Thứ 7 học thêm Toán 18h"')]));
    $('#hoSoNguoi').replaceChildren(...(nguoi.length ? nguoi.map(hoSoItem) : [emptyItem('Chưa có ai — thêm tay hoặc bấm "Gợi ý từ tin nhắn"')]));
}

function hoSoForm(p = null) {
    const form = $('#hoSoForm');
    agent.hoSoSua = p ? p.ma : null;
    field(form, 'loai').value = p?.loai || field(form, 'loai').value || 'nguoi';
    field(form, 'loai').disabled = !!p;
    field(form, 'ten').value = p?.ten || '';
    field(form, 'vaiTro').value = p?.vaiTro || '';
    field(form, 'biDanh').value = (p?.biDanh || []).join(', ');
    field(form, 'noiDung').value = p?.noiDung || '';
    field(form, 'hetHan').value = p?.hetHan ? dateKey(new Date(p.hetHan)) : '';
    $('#hoSoFormTitle').textContent = p ? `Sửa: ${p.ten || 'về bạn'}` : 'Thêm vào hồ sơ';
    $('#hoSoHuy').hidden = !p;
    hoSoLoai();
}

// Loại "về bạn": không có vai trò / tên khác; "tên" là chủ đề
function hoSoLoai() {
    const form = $('#hoSoForm');
    const toi = field(form, 'loai').value === 'toi';
    $$('#hoSoForm [data-ho-so-chi="nguoi"]').forEach(el => { el.hidden = toi; });
    form.querySelector('[data-ho-so-nhan="ten"]').textContent = toi ? 'Chủ đề (không bắt buộc)' : 'Tên người';
    form.querySelector('[data-ho-so-nhan="noiDung"]').textContent = toi ? 'Điều cần nhớ về bạn' : 'Ghi chú';
    field(form, 'ten').placeholder = toi ? 'VD: Lớp · Lịch học thêm' : 'VD: Cô Lan';
    field(form, 'noiDung').placeholder = toi ? 'VD: Học lớp 12A, thứ 7 học thêm Toán 18h' : 'VD: dạy Văn, hay nhắn buổi tối';
}

function bindHoSoEvents() {
    const form = $('#hoSoForm');
    field(form, 'loai').addEventListener('change', hoSoLoai);
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = {
            loai: field(form, 'loai').value, ten: field(form, 'ten').value, noiDung: field(form, 'noiDung').value,
            hetHan: field(form, 'hetHan').value || null,
            ...(field(form, 'loai').value === 'nguoi' ? { vaiTro: field(form, 'vaiTro').value, biDanh: field(form, 'biDanh').value } : {})
        };
        try {
            if (agent.hoSoSua) await api('PUT', `/api/ho-so/${agent.hoSoSua}`, body);
            else {
                const { gop } = await api('POST', '/api/ho-so', body);
                if (gop) toast('Đã có người này — đã bổ sung vào mục cũ', 'info');
            }
            toast('Đã lưu hồ sơ', 'ok', 2000);
            hoSoForm(null);
            loadHoSo();
        } catch (err) {
            toast(err.message, 'danger', 6000);
        }
    });
    $('#hoSoHuy').addEventListener('click', () => hoSoForm(null));
    $('#agentProfilePane').addEventListener('click', async (e) => {
        const sua = e.target.closest('button[data-ho-so-sua]');
        if (sua) {
            hoSoForm(agent.hoSo.find(p => p.ma === Number(sua.dataset.hoSoSua)));
            field(form, 'noiDung').focus();
            return;
        }
        const xoa = e.target.closest('button[data-ho-so-xoa]');
        if (!xoa) return;
        const p = agent.hoSo.find(x => x.ma === Number(xoa.dataset.hoSoXoa));
        if (!p || !confirm(`Xoá "${p.ten || p.noiDung}" khỏi hồ sơ?`)) return;
        try {
            await api('DELETE', `/api/ho-so/${p.ma}`);
            if (agent.hoSoSua === p.ma) hoSoForm(null);
            loadHoSo();
        } catch (err) {
            toast(err.message, 'danger');
        }
    });
    $('#hoSoGoiY').addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang đọc tin nhắn…');
        try {
            const kq = await api('POST', '/api/ho-so/goi-y');
            if (!kq.phienId) toast(kq.thongBao || 'Chưa có gợi ý nào', 'info', 6000);
            else {
                toast(`Có ${kq.soGoiY} gợi ý — duyệt từng mục trong cuộc "Gợi ý hồ sơ"`, 'ok', 6000);
                setAgentTab('chat');
                await loadSessions();
                openSession(kq.phienId);
            }
        } catch (err) {
            toast(err.message, 'danger', 8000);
        } finally {
            xong();
        }
    });
    hoSoLoai();
}

function capNhatHanhDong(hd) {
    if (!hd?.ma) return;
    if (agent.actions.has(hd.ma) || (agent.sessionId && hd.phien === agent.sessionId)) agent.actions.set(hd.ma, hd);
    state.choDuyet = state.choDuyet.filter(a => a.ma !== hd.ma);
    if (hd.trangThai === 'cho') state.choDuyet.unshift(hd);
    if (hd.loai === 'sap_xep_file') {
        if (hd.trangThai === 'cho') files.daLam.delete(hd.ma);
        else files.daLam.set(hd.ma, hd);
        renderFilePending();
        if (hd.trangThai === 'da_lam' && $('#view-files').classList.contains('is-active')) loadFiles();
    }
    renderAgentBadge();
    renderPending();
    renderAgentLog();
}

/* ----- Tra cứu tin ----- */
async function loadChats(force = false) {
    if (!force && Date.now() - agent.chatsAt < 60000) return;
    agent.chatsAt = Date.now();
    try {
        const { chats } = await api('GET', '/api/chats');
        $('#chatList').replaceChildren(...(chats || []).map(c => h('option', { value: c.ten }, `${c.laNhom ? 'Nhóm' : 'Chat riêng'} · ${c.soTin} tin`)));
    } catch { agent.chatsAt = 0; }
}

function storedMessageItem(t) {
    return h('li', { class: `feed-item${t.khan ? ' is-urgent' : ''}`, title: t.lyDo || '' },
        h('div', { class: 'feed-meta' },
            h('span', { class: 'feed-time' }, formatTime(t.luc)),
            h('strong', {}, t.nguoiGui || '?'),
            (t.laNhom || t.nguoiGui !== t.doanChat) ? h('span', { class: 'muted' }, `· ${t.doanChat}`) : null,
            t.khan ? badge(t.daBaoDong ? 'Đã báo động' : 'Khẩn', 'tone-danger') : null,
            (t.biCat || BI_CAT_RE.test(t.noiDung || '')) ? (t.thuHoiLuc
                ? h('span', { class: 'badge', title: 'Zalo cắt dòng xem trước trước khi người gửi thu hồi — không thể đọc bù hay lấy thêm bản đủ' }, ico('scissors'), 'Bị cắt (chỉ còn xem trước)')
                : h('span', { class: 'badge', title: 'Zalo cắt dòng xem trước — bấm "Đọc bù" khoảng này trong Cài đặt, hoặc hỏi trợ lý, để lấy bản đủ' }, ico('scissors'), 'Bị cắt')) : null,
            t.fileTen ? badge(t.fileTen, '', 'clip') : null,
            t.thuHoiLuc ? h('span', { class: 'badge tone-warn', title: `Người gửi thu hồi lúc ${formatTime(t.thuHoiLuc)} — đây là bản bot lưu lúc tin tới` }, ico('undo'), 'Đã thu hồi') : null,
            t.luaDao ? h('span', { class: 'badge tone-danger', title: t.luaDao }, ico('shield'), 'Nghi lừa đảo') : null,
            t.nguon && t.nguon !== 'zalo' ? (t.nguon === 'doc_bu' ? badge('Đọc bù', '', 'inbox') : badge(t.nguon === 'log' ? 'Nạp từ log' : 'Nạp từ lịch sử')) : null),
        replyQuote(t.traLoi),
        h('p', { class: `feed-text${t.thuHoiLuc ? ' is-recalled' : ''}` }, t.noiDung),
        messageMedia(t),
        t.luaDao ? h('p', { class: 'feed-reason' }, t.luaDao) : null,
        h('div', { class: 'feed-actions' },
            h('button', { type: 'button', class: 'link-btn', dataset: { source: `T:${t.ma}` } }, 'Xem ngữ cảnh'),
            h('button', { type: 'button', class: 'link-btn', dataset: { askMa: t.ma, askChat: t.doanChat, askLuc: formatTime(t.luc) } }, 'Hỏi trợ lý về tin này')));
}

const msgSearch = { page: 1, limit: 30, tong: 0 };

function camDocRecallItem(t) {
    return h('li', { class: 'feed-item' },
        h('div', { class: 'feed-meta' },
            h('span', { class: 'feed-time' }, formatTime(t.thuHoiLuc)),
            h('strong', {}, t.nguoiGui || '?'),
            t.chat && t.chat !== t.nguoiGui ? h('span', { class: 'muted' }, `· ${t.chat}`) : null,
            badge('Cấm đọc', 'tone-danger'),
            h('span', { class: 'badge tone-warn' }, ico('undo'), 'Đã thu hồi')),
        h('p', { class: 'feed-text is-recalled' }, t.noiDung || '[Hình ảnh]'),
        Array.isArray(t.anh) && t.anh.length
            ? imageGallery(t.anh.map((url, idx) => ({ ma: idx + 1, url, ten: `Ảnh thu hồi #${idx + 1}` })), { sender: t.nguoiGui, chat: t.chat, luc: t.thuHoiLuc, recalledAt: t.thuHoiLuc, compact: true })
            : null);
}

async function loadCamDocRecalls(showBox) {
    const box = $('#recalledCamDocBox');
    const list = $('#recalledCamDocList');
    if (!box || !list) return;
    if (!showBox) { box.hidden = true; return; }
    try {
        const { items } = await api('GET', '/api/recalls/camdoc');
        const ds = Array.isArray(items) ? items : [];
        box.hidden = ds.length === 0;
        list.replaceChildren(...ds.map(camDocRecallItem));
    } catch {
        box.hidden = true;
    }
}

async function searchMessages(form, resetPage = false) {
    if (resetPage) msgSearch.page = 1;
    const limit = Math.max(10, Math.min(Number(field(form, 'limit')?.value) || 30, 200));
    msgSearch.limit = limit;
    const offset = Math.max(0, (msgSearch.page - 1) * limit);

    const p = new URLSearchParams();
    for (const k of ['chat', 'nguoi', 'q', 'tu', 'den']) {
        const v = field(form, k).value.trim();
        if (v) p.set(k, v);
    }
    if (field(form, 'order').value === 'old') p.set('order', 'old');
    if (field(form, 'khan').checked) p.set('khan', '1');
    if (field(form, 'anh')?.checked) p.set('anh', '1');
    if (field(form, 'thuhoi').checked) p.set('thuhoi', '1');
    loadCamDocRecalls(field(form, 'thuhoi').checked);
    p.set('limit', String(limit));
    p.set('offset', String(offset));
    const info = $('#msgSearchInfo');
    const list = $('#msgSearchList');
    const pag = $('#msgSearchPagination');
    info.textContent = 'Đang tìm…';
    try {
        const r = await api('GET', `/api/messages?${p}`);
        if (r.doanChatKhop && !r.doanChatKhop.length) {
            msgSearch.tong = 0;
            if (pag) pag.hidden = true;
            info.textContent = `Không có đoạn chat nào tên giống "${p.get('chat')}"`;
            list.replaceChildren(emptyItem('Thử tên khác — gõ vài chữ đầu, không dấu cũng được'));
            return;
        }
        msgSearch.tong = Number(r.tong) || 0;
        const chats = (r.doanChatKhop || []).map(c => c.ten);
        const fromIdx = r.tin.length ? offset + 1 : 0;
        const toIdx = offset + r.tin.length;
        info.textContent = msgSearch.tong > 0
            ? `${msgSearch.tong.toLocaleString('vi-VN')} tin (hiện ${fromIdx}–${toIdx})${chats.length ? ` · trong ${chats.join(', ')}` : ''}`
            : '0 tin';
        list.replaceChildren(...(r.tin.length ? r.tin.map(storedMessageItem) : [emptyItem('Không có tin nào khớp')]));
        if (pag) {
            const totalPages = Math.max(1, Math.ceil(msgSearch.tong / limit));
            pag.hidden = totalPages <= 1;
            $('#msgPageInfo').textContent = `Trang ${msgSearch.page} / ${totalPages}`;
            $('#msgPrevBtn').disabled = msgSearch.page <= 1;
            $('#msgNextBtn').disabled = msgSearch.page >= totalPages;
        }
    } catch (err) {
        info.textContent = err.message;
        if (pag) pag.hidden = true;
        toast(err.message, 'danger');
    }
}

/* ----- Phóng to ảnh (Lightbox) ----- */
const lightbox = { items: [], index: 0 };

function renderImageModal() {
    const cur = lightbox.items[lightbox.index];
    if (!cur) return;
    const img = $('#imageModalImg');
    img.src = cur.url;
    img.alt = cur.ten || 'Ảnh';
    $('#imageModalTitle').textContent = cur.ten || `Ảnh #${cur.ma || lightbox.index + 1}`;
    const recEl = $('#imageModalRecalled');
    recEl.hidden = !cur.recalledAt;
    if (cur.recalledAt) {
        recEl.title = `Người gửi thu hồi lúc ${formatTime(cur.recalledAt)} — ảnh vẫn được bot giữ lại`;
    }
    const subParts = [
        cur.sender,
        cur.chat && cur.chat !== cur.sender ? cur.chat : '',
        cur.luc ? formatTime(cur.luc) : '',
        cur.kichThuoc ? formatSize(cur.kichThuoc) : ''
    ].filter(Boolean);
    $('#imageModalSub').textContent = subParts.join(' · ');

    const dl = $('#imageModalDownload');
    dl.href = `${cur.url}${cur.url.includes('?') ? '&' : '?'}download=1`;
    dl.setAttribute('download', cur.ten || `anh-${cur.ma || 'zalo'}`);

    const multi = lightbox.items.length > 1;
    $('#imageModalPrev').hidden = !multi;
    $('#imageModalNext').hidden = !multi;
    $('#imageModalPrev').disabled = lightbox.index <= 0;
    $('#imageModalNext').disabled = lightbox.index >= lightbox.items.length - 1;
    $('#imageModalIndex').textContent = multi ? `${lightbox.index + 1} / ${lightbox.items.length}` : '';

    const note = $('#imageModalNote');
    note.hidden = !cur.tomTat;
    note.textContent = cur.tomTat || '';
}

function openImageModal(items, index = 0) {
    const ds = Array.isArray(items) ? items.filter(x => x && x.url) : [];
    if (!ds.length) return;
    lightbox.items = ds;
    lightbox.index = Math.max(0, Math.min(Number(index) || 0, ds.length - 1));
    renderImageModal();
    $('#imageModal').hidden = false;
}

function closeImageModal() {
    const modal = $('#imageModal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    $('#imageModalImg').src = '';
    lightbox.items = [];
    lightbox.index = 0;
}

function stepImageModal(delta) {
    if (!lightbox.items.length) return;
    const next = Math.max(0, Math.min(lightbox.index + delta, lightbox.items.length - 1));
    if (next === lightbox.index) return;
    lightbox.index = next;
    renderImageModal();
}

function bindImageModalEvents() {
    $('#imageModalClose')?.addEventListener('click', closeImageModal);
    $('#imageModalBackdrop')?.addEventListener('click', closeImageModal);
    $('#imageModalPrev')?.addEventListener('click', () => stepImageModal(-1));
    $('#imageModalNext')?.addEventListener('click', () => stepImageModal(1));
    $('#imageModalAsk')?.addEventListener('click', () => {
        const cur = lightbox.items[lightbox.index];
        if (!cur) return;
        closeImageModal();
        showView('agent');
        setAgentTab('chat');
        const box = field($('#agentForm'), 'q');
        box.value = `Hãy xem và tóm tắt nội dung ảnh [F:${cur.ma}]${cur.chat ? ` trong "${cur.chat}"` : ''}${cur.recalledAt ? ' (tin gốc đã bị thu hồi)' : ''}.`;
        box.focus();
    });
    document.addEventListener('keydown', (e) => {
        const modal = $('#imageModal');
        if (!modal || modal.hidden) return;
        if (e.key === 'Escape') { e.stopImmediatePropagation(); closeImageModal(); }
        else if (e.key === 'ArrowLeft') stepImageModal(-1);
        else if (e.key === 'ArrowRight') stepImageModal(1);
    });
}

/* ----- Ngăn xem nguồn ----- */
function closeSource() {
    $('#sourceDrawer').hidden = true;
}

async function openSource(code) {
    if (!SOURCE_CODE.test(code)) return;
    const loai = code.slice(0, code.indexOf(':'));
    const ma = code.slice(code.indexOf(':') + 1);
    const body = $('#sourceBody');
    $('#sourceTitle').textContent = { T: 'Tin nhắn', V: 'Công việc', TL: 'Tài liệu', F: 'File' }[loai];
    body.replaceChildren(h('span', { class: 'thinking' }, h('i'), h('i'), h('i'), ' Đang mở…'));
    $('#sourceDrawer').hidden = false;
    try {
        if (loai === 'T') {
            const q = await api('GET', `/api/messages/${ma}/context`);
            const ctxItem = (t, focus = false) => h('li', { class: `ctx-item${focus ? ' is-focus' : ''}` },
                h('div', { class: 'feed-meta' },
                    h('span', { class: 'feed-time' }, formatTime(t.luc)),
                    h('strong', {}, t.nguoiGui || '?'),
                    t.khan ? badge('Khẩn', 'tone-danger') : null,
                    t.fileTen ? badge(t.fileTen, '', 'clip') : null,
                    t.thuHoiLuc ? h('span', { class: 'badge tone-warn', title: `Người gửi thu hồi lúc ${formatTime(t.thuHoiLuc)}` }, ico('undo'), 'Đã thu hồi') : null),
                replyQuote(t.traLoi),          // bấm → mở ngữ cảnh quanh tin gốc
                h('p', { class: t.thuHoiLuc ? 'is-recalled' : '' }, t.noiDung),
                messageMedia(t, { compact: true }));
            // Tin trả lời tin đang xem mà nằm ngoài khoảng ±10 tin
            const xa = (q.traLoi || []).filter(t => ![...q.truoc, q.goc, ...q.sau].some(x => x.ma === t.ma));
            body.replaceChildren(...[
                h('p', { class: 'muted small' }, `${q.goc.laNhom ? 'Nhóm' : 'Chat riêng'} · ${q.goc.doanChat}`),
                h('ul', { class: 'ctx-list' }, [...q.truoc, q.goc, ...q.sau].map(t => ctxItem(t, t.ma === q.goc.ma))),
                xa.length ? h('p', { class: 'muted small' }, `↪ ${xa.length} tin trả lời tin này ở xa hơn:`) : null,
                xa.length ? h('ul', { class: 'ctx-list' }, xa.map(t => ctxItem(t))) : null,
                h('p', { class: 'muted small' }, 'Bot chỉ có tin nó thấy lúc đang chạy; tin đọc từ thanh bên Zalo có thể bị cắt "…".')
            ].filter(Boolean));
            body.querySelector('.is-focus')?.scrollIntoView({ block: 'center' });
            return;
        }
        const r = await api('GET', `/api/sources/${code}`);
        if (r.loai === 'viec') {
            const task = state.tasks.find(t => t.id === r.task.id) || r.task;
            body.replaceChildren(
                h('ul', { class: 'task-list' }, taskItem(task)),
                h('div', {}, h('button', { type: 'button', class: 'btn', dataset: { gotoTask: task.title } }, 'Mở trong trang Công việc')));
        } else if (r.loai === 'file') {
            const f = r.file;
            const thumb = ANH_DUOI_RE.test(f.duoi || '') ? imageGallery([{ ma: f.ma, ten: f.ten, duoi: f.duoi, kichThuoc: f.kichThuoc, tomTat: f.tomTat, url: `/api/files/${f.ma}/anh` }], { sender: f.nguoiGui, chat: f.doanChat, luc: f.nhanLuc, recalledAt: f.thuHoiLuc || null }) : null;
            body.replaceChildren(
                h('ul', { class: 'doc-list' }, (() => { const it = fileItem(f); it.querySelector('details')?.remove(); return it; })()),
                thumb,
                f.xemTruoc ? h('pre', { class: 'doc-preview tall' }, `${f.xemTruoc}${f.soKyTu > f.xemTruoc.length ? '\n…' : ''}`) : h('p', { class: 'muted small' }, f.lyDo || 'File chưa có chữ'),
                h('div', {}, h('button', { type: 'button', class: 'btn', dataset: { gotoFile: f.ten } }, 'Mở trang Kho file')));
        } else if (r.loai === 'tai_lieu') {
            const d = r.doc;
            body.replaceChildren(
                h('strong', {}, d.ten),
                h('div', { class: 'task-meta' }, badge(`${Number(d.soKyTu).toLocaleString('vi-VN')} ký tự`), d.nguon?.file ? badge(d.nguon.file, '', 'clip') : null, d.bat ? null : badge('Đang tắt')),
                h('pre', { class: 'doc-preview tall' }, `${d.xemTruoc}${d.soKyTu > d.xemTruoc.length ? '\n…' : ''}`),
                h('div', {}, h('button', { type: 'button', class: 'btn', dataset: { gotoDoc: d.id } }, 'Mở trang Tài liệu')));
        }
    } catch (err) {
        body.replaceChildren(h('p', { class: 'ct-warn' }, err.message));
    }
}

function bindAgentEvents() {
    $('#agentTabs').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-tab]');
        if (btn) setAgentTab(btn.dataset.tab);
    });
    $('#agentForm').addEventListener('submit', (e) => {
        e.preventDefault();
        if (agent.asking) {
            stopAgent();
            return;
        }
        askAgent(field(e.currentTarget, 'q').value);
    });
    $('#agentAnhInput').addEventListener('change', (e) => {
        themAnhCho([...e.target.files]);
        e.target.value = '';
    });
    $('#agentAnh').addEventListener('click', (e) => {
        const bo = e.target.closest('button[data-anh-bo]');
        if (!bo) return;
        agent.anhCho = agent.anhCho.filter(a => a.id !== bo.dataset.anhBo);
        renderAnhCho();
    });
    // Dán ảnh (Ctrl+V ảnh chụp màn hình) vào ô hỏi; chữ thì để trình duyệt dán như thường
    field($('#agentForm'), 'q').addEventListener('paste', (e) => {
        const anh = [...(e.clipboardData?.items || [])].filter(i => i.kind === 'file' && KIEU_ANH.includes(i.type)).map(i => i.getAsFile()).filter(Boolean);
        if (!anh.length) return;
        e.preventDefault();
        themAnhCho(anh);
    });
    $('#agentForm').addEventListener('dragover', (e) => {
        if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
        e.preventDefault();
        e.currentTarget.classList.add('is-drop');
    });
    $('#agentForm').addEventListener('dragleave', (e) => e.currentTarget.classList.remove('is-drop'));
    $('#agentForm').addEventListener('drop', (e) => {
        e.currentTarget.classList.remove('is-drop');
        const files = [...(e.dataTransfer?.files || [])];
        if (!files.length) return;
        e.preventDefault();
        themAnhCho(files);
    });
    bindHoSoEvents();
    // Enter gửi, Shift+Enter xuống dòng (bỏ qua lúc bộ gõ đang ghép chữ)
    field($('#agentForm'), 'q').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
            e.preventDefault();
            $('#agentForm').requestSubmit();
        }
    });
    $('#agentSuggest').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-suggest]');
        if (btn) askAgent(btn.dataset.suggest);
    });
    $('#agentNew').addEventListener('click', () => {
        openSession(null);
        field($('#agentForm'), 'q').focus();
    });
    $('#agentSessions').addEventListener('click', async (e) => {
        const open = e.target.closest('button[data-session]');
        if (open) {
            openSession(open.dataset.session);
            return;
        }
        const del = e.target.closest('button[data-session-delete]');
        if (!del) return;
        const s = agent.sessions.find(x => x.id === del.dataset.sessionDelete);
        if (!s || !confirm(`Xoá cuộc trò chuyện "${s.tieuDe}"?`)) return;
        try {
            await api('DELETE', `/api/agent/sessions/${s.id}`);
            if (agent.sessionId === s.id) openSession(null);
            loadSessions();
        } catch (err) {
            toast(err.message, 'danger');
        }
    });
    $('#msgSearchForm').addEventListener('submit', (e) => {
        e.preventDefault();
        searchMessages(e.currentTarget, true);
    });
    field($('#msgSearchForm'), 'limit')?.addEventListener('change', () => {
        searchMessages($('#msgSearchForm'), true);
    });
    $('#msgPrevBtn')?.addEventListener('click', () => {
        if (msgSearch.page <= 1) return;
        msgSearch.page--;
        searchMessages($('#msgSearchForm'), false);
    });
    $('#msgNextBtn')?.addEventListener('click', () => {
        if (msgSearch.page * msgSearch.limit >= msgSearch.tong) return;
        msgSearch.page++;
        searchMessages($('#msgSearchForm'), false);
    });
    $('#clearCamDocRecallsBtn')?.addEventListener('click', async () => {
        try {
            await api('DELETE', '/api/recalls/camdoc');
            await loadCamDocRecalls(false);
            toast('Đã xoá danh sách tin thu hồi Cấm đọc', 'ok', 2500);
        } catch (err) { toast(err.message, 'danger'); }
    });

    // Duyệt / Bỏ đề xuất (thẻ trong hội thoại và thẻ "Chờ bạn duyệt")
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-action-id]');
        if (!btn) return;
        const duyet = btn.dataset.duyet === '1';
        const card = btn.closest('.action-card');
        const tich = card ? [...card.querySelectorAll('input[data-chon]')] : [];
        const chon = tich.filter(x => x.checked).map(x => Number(x.dataset.chon));
        if (duyet && tich.length && !chon.length) {
            toast('Chưa tích file nào — tích ít nhất một file, hoặc bấm Bỏ', 'warn');
            return;
        }
        const buttons = card ? [...card.querySelectorAll('button')] : [btn];
        buttons.forEach(b => { b.disabled = true; });
        try {
            const { hanhDong } = await api('POST', `/api/agent/actions/${btn.dataset.actionId}`, { duyet, ...(tich.length ? { chon } : {}) });
            capNhatHanhDong(hanhDong);
            if (!duyet) toast('Đã bỏ đề xuất', 'info', 2500);
            else if (hanhDong.trangThai === 'da_lam') toast(hanhDong.ketQua || 'Đã làm xong', 'ok', 5000);
            else toast(`Không làm được: ${hanhDong.ketQua}`, 'danger', 8000);
        } catch (err) {
            buttons.forEach(b => { b.disabled = false; });
            toast(err.message, 'danger');
        }
    });

    // Nút nguồn [1], danh sách nguồn, "Xem ngữ cảnh"; hỏi trợ lý về một tin; mở việc / tài liệu từ ngăn nguồn
    document.addEventListener('click', (e) => {
        const src = e.target.closest('button[data-source]');
        if (src) {
            openSource(src.dataset.source);
            return;
        }
        const ask = e.target.closest('button[data-ask-ma]');
        if (ask) {
            setAgentTab('chat');
            const box = field($('#agentForm'), 'q');
            box.value = `Tin [T:${ask.dataset.askMa}] trong "${ask.dataset.askChat}" lúc ${ask.dataset.askLuc} nói gì, có việc gì tôi cần làm không?`;
            box.focus();
            return;
        }
        const goTask = e.target.closest('button[data-goto-task]');
        if (goTask) {
            state.taskFilter = 'all';
            state.taskSearch = goTask.dataset.gotoTask;
            $('#taskSearch').value = state.taskSearch;
            renderTasks();
            closeSource();
            showView('tasks');
            return;
        }
        const goFile = e.target.closest('button[data-goto-file]');
        if (goFile) {
            closeSource();
            field($('#fileSearch'), 'q').value = goFile.dataset.gotoFile.replace(/\.[^.]+$/, '');
            showView('files');
            return;
        }
        const goDoc = e.target.closest('button[data-goto-doc]');
        if (goDoc) {
            closeSource();
            showView('docs');
            editDoc(goDoc.dataset.gotoDoc);
        }
    });
    $('#sourceClose').addEventListener('click', closeSource);
    // Hoàn tác một lô sắp xếp file
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-undo-lo]');
        if (!btn) return;
        if (!confirm('Trả các file của lô này về chỗ cũ?')) return;
        btn.disabled = true;
        try {
            const r = await api('POST', '/api/files/undo', { lo: btn.dataset.undoLo });
            toast(`Đã trả ${r.xong} file về chỗ cũ${r.loi.length ? ` — ${r.loi.length} file chưa trả được: ${r.loi.slice(0, 3).join('; ')}` : ''}`, r.loi.length ? 'warn' : 'ok', 8000);
            btn.textContent = 'Đã hoàn tác';
            files.daLam.delete(Number(btn.dataset.undoLo.slice(3)));   // "hd-<mã>"
            renderFilePending();
            if ($('#view-files').classList.contains('is-active')) loadFiles();
        } catch (err) {
            btn.disabled = false;
            toast(err.message, 'danger', 6000);
        }
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !$('#sourceDrawer').hidden) closeSource();
    });
}

/* ----- Cấm đọc + tự chạy cùng Windows (trang Cài đặt) ----- */
function renderBlockList() {
    const ds = state.config?.camDoc || [];
    $('#blockList').replaceChildren(...(ds.length
        ? ds.map(ten => h('li', { class: 'task-item' },
            h('div', { class: 'task-body' }, h('div', { class: 'task-title' }, ico('ban'), ten)),
            h('div', { class: 'task-actions' },
                h('button', { type: 'button', class: 'btn btn-sm btn-danger-ghost', title: 'Xoá tin trong kho, lịch sử, ghi nhớ và các dòng log của đoạn chat này (công việc giữ nguyên)', dataset: { blockPurge: ten } }, 'Xoá dữ liệu cũ'),
                h('button', { type: 'button', class: 'btn btn-sm', dataset: { blockRemove: ten } }, 'Bỏ chặn'))))
        : [emptyItem('Chưa cấm đoạn chat nào')]));
    const skipped = $('#blockSkipped');
    skipped.hidden = !state.daBoQua;
    skipped.textContent = `Đã bỏ qua ${state.daBoQua} tin từ lúc bot chạy`;
}

async function purgeBlocked(ten) {
    try {
        const { daXoa: x } = await api('POST', '/api/blocked/purge', { chat: ten });
        toast(`Đã xoá dữ liệu cũ của "${ten}": ${x.kho} tin trong kho, ${x.lichSu} mục lịch sử, ${x.ghiNho} ghi nhớ, ${x.dongLog} dòng log, ${x.canhBao} cảnh báo`, 'ok', 8000);
        agent.chatsAt = 0;
    } catch (err) {
        toast(err.message, 'danger', 6000);
    }
}

function renderAutostart(a) {
    const box = $('#autostartToggle');
    box.disabled = !a.hoTro;
    box.checked = !!a.bat;
    $('#autostartState').textContent = !a.hoTro ? 'Chỉ hỗ trợ Windows.'
        : !a.bat ? 'Đang tắt — mở bot bằng start-zalobot.bat khi cần.'
            : a.dungBanNay ? 'Đang bật — đăng nhập Windows là bot tự chạy (cửa sổ thu nhỏ).'
                : `Đang bật nhưng lối tắt trỏ tới một bản bot khác (${a.dich || '?'}). Tắt rồi bật lại để trỏ về bản này.`;
}

async function loadAutostart() {
    try {
        renderAutostart((await api('GET', '/api/autostart')).autostart);
    } catch (err) {
        $('#autostartState').textContent = err.message;
    }
}

// Trình duyệt Edge của bot: bản vá đang chờ (src/khoidonglai.js)
function renderTrinhDuyet(edge) {
    const el = $('#browserUpdState');
    if (!el) return;
    el.textContent = !edge?.coEdge ? 'Bot không dùng Edge cài trên máy (hoặc không đọc được thư mục Edge).'
        : edge.choCapNhat ? `Edge đã tải bản ${edge.banMoiNhat || 'mới'} nhưng chưa thay được — đóng hết cửa sổ Edge rồi bấm nút dưới.`
            : `Edge đang ở bản mới nhất đã tải (${edge.banMoiNhat || '?'}).`;
    el.dataset.tone = edge?.choCapNhat ? 'warn' : '';
}

async function loadTrinhDuyet() {
    try {
        renderTrinhDuyet((await api('GET', '/api/trinh-duyet')).edge);
    } catch (err) {
        const el = $('#browserUpdState');
        if (el) el.textContent = err.message;
    }
}

function bindSettingsExtras() {
    $('#blockForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = field(e.currentTarget, 'chat');
        const ten = input.value.trim();
        if (!ten) {
            toast('Chọn hoặc gõ tên đoạn chat', 'warn');
            return;
        }
        try {
            const { config } = await api('PUT', '/api/config', { camDoc: [...(state.config?.camDoc || []), ten] });
            state.config = config;
            input.value = '';
            renderBlockList();
            toast(`Đã cấm đọc "${ten}" — bot bỏ qua tin mới của đoạn chat này`, 'ok', 5000);
            if (confirm(`Xoá luôn dữ liệu cũ bot đã lưu của "${ten}" (tin trong kho, lịch sử, ghi nhớ, dòng log)?\nCông việc đã tạo giữ nguyên. Không hoàn tác được.`)) await purgeBlocked(ten);
            agent.chatsAt = 0;
        } catch (err) {
            toast(err.message, 'danger');
        }
    });
    $('#blockList').addEventListener('click', async (e) => {
        const purge = e.target.closest('button[data-block-purge]');
        if (purge) {
            const ten = purge.dataset.blockPurge;
            if (!confirm(`Xoá dữ liệu cũ bot đã lưu của "${ten}" (tin trong kho, lịch sử, ghi nhớ, dòng log)?\nCông việc đã tạo giữ nguyên. Không hoàn tác được.`)) return;
            purge.disabled = true;
            await purgeBlocked(ten);
            purge.disabled = false;
            return;
        }
        const remove = e.target.closest('button[data-block-remove]');
        if (!remove) return;
        const ten = remove.dataset.blockRemove;
        try {
            const { config } = await api('PUT', '/api/config', { camDoc: (state.config?.camDoc || []).filter(x => x !== ten) });
            state.config = config;
            renderBlockList();
            toast(`Bỏ chặn "${ten}" — bot đọc lại tin mới của đoạn chat này`, 'ok', 4000);
            agent.chatsAt = 0;
        } catch (err) {
            toast(err.message, 'danger');
        }
    });
    // Ô giờ đọc bù nằm trong form Cài đặt nhưng không phải cài đặt → không bật "Có thay đổi chưa lưu"
    $('#docBuBox').addEventListener('input', (e) => e.stopPropagation());
    $('#docBuBox').addEventListener('change', (e) => e.stopPropagation());
    $('#docBuNhanh').addEventListener('click', (e) => {
        const b = e.target.closest('[data-doc-bu-gio]');
        if (!b) return;
        const chua = state.docBu?.khoangChuaDocBu;
        if (b.dataset.docBuGio === 'vang' && chua) datKhoangDocBu(chua.tu, chua.den);
        else datKhoangDocBu(Date.now() - Number(b.dataset.docBuGio) * 3600000, Date.now());
    });
    $('#docBuNow').addEventListener('click', async (e) => {
        const tu = tuOGio($('#docBuTu').value);
        const den = tuOGio($('#docBuDen').value);
        if (!Number.isFinite(tu) || !Number.isFinite(den)) { toast('Chọn đủ giờ "Từ" và "Đến"', 'warn'); return; }
        e.currentTarget.disabled = true;
        try {
            const { khoang, docBu } = await api('POST', '/api/doc-bu', { tu, den });
            state.docBu = docBu;
            renderDocBu();
            toast(`Đang đọc bù ${formatTime(khoang.tu)} → ${formatTime(khoang.den)} — xong sẽ báo`, 'info');
        } catch (err) {
            toast(err.message, 'danger');
            renderDocBu();
        }
    });
    $('#browserRestartBtn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
            await api('POST', '/api/trinh-duyet/khoi-dong-lai', {});
            toast('Đang khởi động lại trình duyệt của bot (khoảng 15 giây)…', 'info');
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            setTimeout(() => { btn.disabled = false; }, 15000);
        }
    });
    $('#autostartToggle').addEventListener('change', async (e) => {
        const box = e.currentTarget;
        const want = box.checked;
        box.disabled = true;
        try {
            const { autostart } = await api('PUT', '/api/autostart', { bat: want });
            renderAutostart(autostart);
            toast(want ? 'Đã bật tự chạy cùng Windows' : 'Đã tắt tự chạy cùng Windows', 'ok');
        } catch (err) {
            box.checked = !want;
            box.disabled = false;
            toast(err.message, 'danger', 6000);
        }
    });
    $('#backupDownloadBtn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
            const res = await fetch('/api/backup', { credentials: 'same-origin' });
            if (res.status === 401) { reloadForSession(); throw new Error('Phiên đã hết hạn…'); }
            if (!res.ok) throw new Error(`Lỗi ${res.status}`);
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `zalobot-backup-${dateKey(new Date())}.json`;
            document.body.append(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            toast('Đã tải bản sao lưu dữ liệu (JSON)', 'ok', 3000);
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            btn.disabled = false;
        }
    });
}

// Tải dữ liệu riêng của trang khi mở lần đầu
function onViewShown(name) {
    if (name === 'agent') {
        if (!agent.loaded) {
            agent.loaded = true;
            loadSessions();
        }
        loadChats();
    }
    if (name === 'settings') {
        loadAutostart();
        loadTrinhDuyet();
        loadChats();
        // mục lục Cài đặt: dò lại mục đang đọc khi vừa mở trang
        requestAnimationFrame(() => window.dispatchEvent(new Event('scroll')));
    }
    if (name === 'files') {
        loadFiles();
        loadQuarantine();
        loadChats();
    }
    if (name === 'onthi') taiOnThi();
}

/* ================= Góc ôn thi ================= */
// Bài thi lấy từ công việc (src/onthi.js). Lịch ôn = việc con có giờ; câu hỏi ôn sửa được; lời nhắc ôn nhanh và
// câu hỏi tự xoá sau hôm thi (đổi / tắt được từng bài).
const MON_THI = ['Toán', 'Ngữ văn', 'Tiếng Anh', 'Vật lý', 'Hoá học', 'Sinh học', 'Lịch sử', 'Địa lý', 'Tin học', 'GDCD', 'KTPL',
    'Công nghệ', 'GDQP', 'Thể dục', 'Âm nhạc', 'Mỹ thuật', 'Tiếng Pháp', 'Tiếng Nhật', 'Tiếng Trung', 'Tiếng Hàn'];
const onThi = {
    chiTiet: new Map(),   // viecId → { cauHoi, goiY } — tải khi cần (sửa câu, làm thử, gắn tài liệu)
    dangTai: new Set(),
    sua: new Set(),       // bài đang mở trình sửa câu hỏi
    cauMoi: new Set(),    // bài đang có ô "thêm câu" mới
    lam: new Map(),       // viecId → lượt làm thử { ds, i, chon, ketQua }
    timFile: new Map(),   // viecId → kết quả tìm file để gắn
    themMo: false,
    choVe: false
};

const ngayDayDu = (ms) => { const d = new Date(ms); return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`; };
const gioNgay = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())} ${WEEKDAYS[d.getDay()].toLowerCase()} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`; };
const oNgay = (ms) => (ms ? dateKey(new Date(ms)) : '');
const oLuc = (ms) => { if (!ms) return ''; const d = new Date(ms); return `${dateKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// Trạng thái buổi ôn lấy từ danh sách công việc đang có (đổi ngay khi tích), không đợi máy chủ báo lại
const trangThaiBuoi = (k) => state.tasks.find(t => t.id === k.id)?.status || k.status;

function demNguoc(b) {
    if (b.daQua) return ['Đã thi', ''];
    if (b.conNgay === 0) return ['Hôm nay', 'tone-danger'];
    if (b.conNgay === 1) return ['Mai', 'tone-warn'];
    return [`Còn ${b.conNgay} ngày`, b.conNgay <= 3 ? 'tone-warn' : 'tone-primary'];
}

function oNgayThi(b) {
    const d = parseDue(b.due);
    return h('div', { class: `exam-tile${b.daQua ? ' is-past' : ''}`, 'aria-hidden': 'true' },
        h('strong', {}, d ? pad(d.getDate()) : '?'),
        h('span', {}, d ? `T${d.getMonth() + 1}` : ''));
}

function renderOnThi() {
    const ds = state.onThi?.baiThi || [];
    const sapToi = ds.filter(b => !b.daQua);
    const dem = $('#onThiCount');
    if (dem) {
        dem.hidden = !sapToi.length;
        dem.textContent = sapToi.length;
    }
    renderOnThiTongQuan(sapToi);
    const list = $('#onThiList');
    if (!list) return;
    // Đang gõ trong một ô của trang → vẽ lại sau khi rời ô (không làm mất chữ đang gõ)
    const dangGo = document.activeElement;
    if (dangGo && list.contains(dangGo) && dangGo.matches('input:not([type="checkbox"]):not([type="radio"]), textarea, select')) {
        onThi.choVe = true;
        return;
    }
    onThi.choVe = false;
    const nhom = [];
    if (sapToi.length) nhom.push(...sapToi.map(theBaiThi));
    const daQua = ds.filter(b => b.daQua);
    if (daQua.length) {
        nhom.push(h('p', { class: 'section-title' }, 'Đã thi — còn giữ câu hỏi ôn'));
        nhom.push(...daQua.map(theBaiThi));
    }
    if (!nhom.length) {
        nhom.push(h('div', { class: 'card exam-empty' },
            h('span', { class: 'empty-ico' }, ico('book')),
            h('strong', {}, 'Chưa thấy bài thi nào sắp tới'),
            h('p', { class: 'muted' }, 'Bot nhận ra bài thi từ công việc có chữ như "kiểm tra 1 tiết", "thi giữa kỳ", "kiểm tra 15 phút Toán". Việc nào bot chưa nhận ra thì bấm "Thêm bài thi".')));
    }
    list.replaceChildren(...nhom);
    renderOnThiThem();
}

function renderOnThiTongQuan(sapToi) {
    const card = $('#onThiCard');
    if (!card) return;
    const gan = sapToi.filter(b => b.conNgay !== null && b.conNgay <= 14).slice(0, 4);
    card.hidden = !gan.length;
    if (!gan.length) return;
    $('#onThiOvList').replaceChildren(...gan.map(b => {
        const [nhan, tone] = demNguoc(b);
        const daOn = b.keHoach.filter(k => trangThaiBuoi(k) === 'done').length;
        const phu = [b.mon, b.soCau ? `${b.soCau} câu ôn` : 'chưa có câu ôn', b.keHoach.length ? `ôn ${daOn}/${b.keHoach.length} buổi` : 'chưa có lịch ôn'].filter(Boolean).join(' · ');
        return h('li', {},
            h('button', { type: 'button', class: 'exam-row', dataset: { onThiMo: b.viecId }, title: 'Mở trong Ôn thi' },
                oNgayThi(b),
                h('span', { class: 'exam-row-main' }, h('span', { class: 'agenda-title' }, b.tieuDe), h('span', { class: 'agenda-sub' }, phu)),
                badge(nhan, tone)));
    }));
}

function chonMon(b) {
    const ds = [...MON_THI];
    if (b.mon && !ds.includes(b.mon)) ds.unshift(b.mon);
    const sel = h('select', { dataset: { onThiTruong: 'mon', viec: b.viecId }, 'aria-label': 'Môn' },
        h('option', { value: '' }, 'Chưa rõ'),
        ds.map(m => h('option', { value: m }, m)));
    sel.value = b.mon || '';
    return sel;
}

function theBaiThi(b) {
    const [nhan, tone] = demNguoc(b);
    const ct = onThi.chiTiet.get(b.viecId);
    return h('article', { class: `card exam-card${b.daQua ? ' is-past' : ''}`, id: `thi-${b.viecId}`, dataset: { exam: b.viecId } },
        h('header', { class: 'exam-head' },
            oNgayThi(b),
            h('div', { class: 'exam-title' },
                h('h2', {}, b.tieuDe),
                h('div', { class: 'task-meta' },
                    badge(nhan, tone, b.daQua ? 'check' : 'clock'),
                    h('span', { class: 'muted small' }, b.lucThi ? gioNgay(b.lucThi) : formatDue(b.due, b.dueEnd)),
                    b.chat ? badge(b.chat, 'tone-primary', 'chat') : null,
                    b.danhDauTay ? badge('Bạn thêm vào') : null)),
            h('div', { class: 'exam-actions' },
                iconBtn('external', 'Mở công việc', { gotoTask: b.tieuDe }, { title: 'Mở công việc này' }),
                b.daQua ? null : iconBtn('ban', 'Không phải bài thi', { onThiKhong: b.viecId }, { title: 'Không phải bài thi — bỏ khỏi Ôn thi' }))),
        h('div', { class: 'exam-grid' },
            h('section', { class: 'exam-sec' },
                h('h3', {}, 'Môn & phạm vi'),
                h('div', { class: 'exam-fields' },
                    h('label', {}, 'Môn', chonMon(b)),
                    h('label', {}, 'Phạm vi', h('input', { type: 'text', value: b.phamVi || '', maxlength: '160', placeholder: 'VD: bài 5–9, chương 2', dataset: { onThiTruong: 'phamVi', viec: b.viecId } })))),
            phanTaiLieu(b, ct)),
        phanLichOn(b),
        phanCauHoi(b, ct),
        phanHanDung(b));
}

function phanTaiLieu(b, ct) {
    const goiY = (ct?.goiY || []).filter(g => !b.taiLieu.some(t => t.loai === g.loai && String(t.ma) === String(g.ma)));
    const ketQua = onThi.timFile.get(b.viecId);
    return h('section', { class: 'exam-sec' },
        h('h3', {}, 'Tài liệu ôn'),
        b.taiLieu.length
            ? h('div', { class: 'exam-docs' }, b.taiLieu.map((t, i) => h('span', { class: 'exam-doc' },
                fileType(t.loai === 'TL' ? 'doc' : t.duoi),
                h('button', { type: 'button', class: 'link-btn', dataset: { source: `${t.loai}:${t.ma}` }, title: `${t.ten} · ${Number(t.soKyTu || 0).toLocaleString('vi-VN')} ký tự` }, t.ten),
                iconBtn('x', `Bỏ ${t.ten}`, { onThiBoTl: String(i), viec: b.viecId }, { title: 'Bỏ tài liệu này' }))))
            : h('p', { class: 'muted small' }, 'Chưa có đề cương — gắn vào để AI chia lịch ôn theo nội dung và soạn câu hỏi ôn.'),
        goiY.length
            ? h('div', { class: 'exam-suggest' }, h('span', { class: 'muted small' }, 'Gợi ý:'),
                goiY.slice(0, 4).map(g => h('button', { type: 'button', class: 'suggest', dataset: { onThiGan: `${g.loai}:${g.ma}`, viec: b.viecId }, title: g.lyDo || '' }, ico('plus'), g.ten)))
            : null,
        h('div', { class: 'exam-find' },
            h('input', { type: 'search', placeholder: 'Tìm file trong Kho file hoặc tài liệu…', maxlength: '120', dataset: { onThiTim: b.viecId }, 'aria-label': 'Tìm tài liệu để gắn' })),
        ketQua?.length
            ? h('div', { class: 'exam-suggest' }, ketQua.map(g => h('button', { type: 'button', class: 'suggest', dataset: { onThiGan: `${g.loai}:${g.ma}`, viec: b.viecId } }, ico('plus'), g.ten)))
            : ketQua ? h('p', { class: 'muted small' }, 'Không thấy file / tài liệu có chữ khớp') : null);
}

/** Còn ít nhất một buổi tối (lúc giờ ôn) trước ngày thi không */
function conBuoiOn(b) {
    const thi = parseDue(b.due);
    if (!thi) return false;
    const ngayThi = new Date(thi.getFullYear(), thi.getMonth(), thi.getDate());
    const [hh, mm] = String(b.gioOn || '20:00').split(':').map(Number);
    const now = new Date();
    for (let i = 0; i < 60; i++) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i);
        if (d >= ngayThi) return false;
        if (new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm).getTime() - 15 * 60000 > now.getTime()) return true;
    }
    return false;
}

function phanLichOn(b) {
    const buoi = h('select', { dataset: { onThiBuoi: b.viecId }, 'aria-label': 'Số buổi ôn' }, [1, 2, 3, 4, 5, 6, 7].map(n => h('option', { value: String(n) }, `${n} buổi`)));
    buoi.value = String(Math.min(7, Math.max(1, b.keHoach.length || 5)));
    const daOn = b.keHoach.filter(k => trangThaiBuoi(k) === 'done').length;
    return h('section', { class: 'exam-sec' },
        h('div', { class: 'exam-sec-head' },
            h('h3', {}, 'Lịch ôn'),
            b.keHoach.length ? h('span', { class: 'muted small' }, `Đã ôn ${daOn}/${b.keHoach.length} buổi`) : null),
        b.keHoach.length
            ? h('ul', { class: 'plan-list' }, b.keHoach.map(k => {
                const box = h('input', { type: 'checkbox', class: 'task-check', 'aria-label': `Đã ôn: ${k.title}`, dataset: { action: 'toggle', id: k.id } });
                const xong = trangThaiBuoi(k) === 'done';
                box.checked = xong;
                return h('li', { class: xong ? 'is-done' : '' }, box,
                    h('span', { class: 'plan-title' }, k.title),
                    h('span', { class: 'muted small' }, k.due ? formatDue(k.due) : ''));
            }))
            : null,
        b.daQua ? null : h('div', { class: 'exam-controls' },
            h('label', { class: 'inline-field' }, 'Giờ ôn', h('input', { type: 'time', value: b.gioOn || '20:00', dataset: { onThiGio: b.viecId } })),
            h('label', { class: 'inline-field' }, 'Số buổi', buoi),
            h('button', { type: 'button', class: `btn btn-sm${b.keHoach.length ? '' : ' btn-primary'}`, dataset: { onThiKeHoach: b.viecId } },
                ico(b.keHoach.length ? 'refresh' : 'calendar'), b.keHoach.length ? 'Lập lại lịch ôn' : 'Lên lịch ôn')),
        b.daQua ? null : !conBuoiOn(b) ? h('p', { class: 'muted small' }, `Đã qua ${b.gioOn || '20:00'} tối nay và không còn tối nào trước giờ thi — làm thử câu hỏi ôn, hoặc đổi giờ ôn muộn hơn nếu vẫn muốn ôn tối nay.`)
        : h('p', { class: 'muted small' }, b.taiLieu.length
            ? 'AI chia đề cương thành các buổi tối trước hôm thi. Mỗi buổi là một việc con có giờ: hiện trên Lịch, được nhắc đúng giờ. Lập lại thì giữ các buổi đã ôn.'
            : 'Chưa có đề cương nên bot chia đều theo phạm vi. Mỗi buổi là một việc con có giờ: hiện trên Lịch, được nhắc đúng giờ.'));
}

function phanCauHoi(b, ct) {
    const lam = onThi.lam.get(b.viecId);
    const dangSua = onThi.sua.has(b.viecId);
    const coTL = b.taiLieu.length > 0;
    return h('section', { class: 'exam-sec' },
        h('div', { class: 'exam-sec-head' },
            h('h3', {}, 'Câu hỏi ôn'),
            h('span', { class: 'muted small' }, b.soCau ? `${b.soCau} câu${b.soCauSua ? ` · ${b.soCauSua} câu bạn sửa / thêm` : ''}` : 'Chưa có câu nào')),
        h('div', { class: 'exam-controls' },
            b.soCau ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', dataset: { onThiLam: b.viecId } }, ico('check'), `Làm thử ${Math.min(5, b.soCau)} câu`) : null,
            b.daQua ? null : h('button', {
                type: 'button', class: 'btn btn-sm', dataset: { onThiSoan: b.viecId }, disabled: !coTL,
                title: coTL ? 'AI đọc tài liệu ôn và soạn câu trắc nghiệm (khoảng $0,002). Giữ câu bạn đã sửa / tự thêm.' : 'Gắn đề cương trước để AI soạn câu hỏi'
            }, ico('sparkles'), b.soCau ? 'Soạn lại bằng AI' : 'AI soạn câu hỏi'),
            h('button', { type: 'button', class: `btn btn-sm btn-ghost${dangSua ? ' is-active' : ''}`, dataset: { onThiSua: b.viecId }, 'aria-expanded': dangSua ? 'true' : 'false' },
                ico('edit'), dangSua ? 'Đóng trình sửa' : (b.soCau ? 'Sửa câu hỏi' : 'Tự thêm câu'))),
        lam ? khungLamThu(b, lam) : null,
        dangSua ? trinhSuaCau(b, ct) : null);
}

function khungLamThu(b, lam) {
    if (lam.xong) {
        const dung = lam.ketQua.filter(k => k.dung).length;
        return h('div', { class: 'qz-run is-done' },
            h('strong', { class: 'qz-score' }, `Đúng ${dung}/${lam.ketQua.length}`),
            h('p', { class: 'muted small' }, dung === lam.ketQua.length ? 'Làm đúng hết — giỏi lắm!' : 'Câu sai sẽ được hỏi trước ở lượt sau.'),
            h('div', { class: 'exam-controls' },
                dung < lam.ketQua.length ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', dataset: { onThiLamSai: b.viecId } }, ico('repeat'), 'Làm lại câu sai') : null,
                h('button', { type: 'button', class: 'btn btn-sm', dataset: { onThiLam: b.viecId } }, ico('refresh'), 'Lượt khác'),
                h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { onThiDong: b.viecId } }, 'Đóng')));
    }
    const c = lam.ds[lam.i];
    const daChon = lam.chon;
    return h('div', { class: 'qz-run' },
        h('div', { class: 'qz-top' },
            h('span', { class: 'muted small' }, `Câu ${lam.i + 1}/${lam.ds.length}`),
            h('button', { type: 'button', class: 'link-btn', dataset: { onThiDong: b.viecId } }, 'Dừng')),
        h('strong', { class: 'qz-q' }, c.cauHoi),
        h('div', { class: 'qz-opts' }, c.luaChon.map((x, i) => {
            const cls = daChon === null ? '' : i === c.dapAn ? ' is-right' : i === daChon ? ' is-wrong' : ' is-dim';
            return h('button', { type: 'button', class: `qz-opt${cls}`, dataset: { onThiChon: String(i), viec: b.viecId }, disabled: daChon !== null },
                h('span', { class: 'qz-key' }, 'ABCDEF'[i]), h('span', {}, x),
                daChon !== null && i === c.dapAn ? ico('check') : null,
                daChon !== null && i === daChon && i !== c.dapAn ? ico('x') : null);
        })),
        daChon !== null ? h('div', { class: `qz-explain ${daChon === c.dapAn ? 'is-right' : 'is-wrong'}` },
            h('strong', {}, daChon === c.dapAn ? 'Đúng' : `Chưa đúng — đáp án: ${'ABCDEF'[c.dapAn]}. ${c.luaChon[c.dapAn]}`),
            c.giaiThich ? h('p', {}, c.giaiThich) : null) : null,
        daChon !== null ? h('div', { class: 'exam-controls' },
            h('button', { type: 'button', class: 'btn btn-sm btn-primary', dataset: { onThiTiep: b.viecId } },
                lam.i + 1 < lam.ds.length ? ['Câu tiếp', ico('arrow')] : 'Xem kết quả')) : null);
}

function formCau(b, c = null) {
    const luaChon = c ? [...c.luaChon] : ['', '', '', ''];
    const ten = `dung-${c ? c.id : `moi-${b.viecId}`}`;
    const form = h('form', { class: 'q-edit', dataset: c ? { onThiCau: String(c.id), viec: b.viecId } : { onThiCauMoi: b.viecId } },
        h('div', { class: 'q-edit-head' },
            c ? badge(c.nguon === 'tay' ? 'Bạn thêm' : c.daSua ? 'AI soạn · bạn đã sửa' : 'AI soạn — kiểm lại', c.nguon === 'tay' || c.daSua ? 'tone-ok' : 'tone-ai') : badge('Câu mới', 'tone-primary'),
            c && (c.lanDung || c.lanSai) ? h('span', { class: 'muted small' }, `đúng ${c.lanDung} · sai ${c.lanSai}`) : null),
        h('label', {}, 'Câu hỏi', h('textarea', { name: 'cauHoi', rows: '2', maxlength: '500', required: true }, c?.cauHoi || '')),
        h('fieldset', { class: 'q-opts' },
            h('legend', {}, 'Lựa chọn — tích vào đáp án đúng'),
            luaChon.map((x, i) => {
                const r = h('input', { type: 'radio', name: ten, value: String(i), 'aria-label': `Đáp án đúng là ${'ABCDEF'[i]}` });
                r.checked = c ? c.dapAn === i : i === 0;
                return h('div', { class: 'q-opt' }, r, h('span', { class: 'qz-key' }, 'ABCDEF'[i]),
                    h('input', { type: 'text', name: 'luaChon', value: x, maxlength: '240', placeholder: `Lựa chọn ${'ABCDEF'[i]}` }));
            })),
        h('label', {}, 'Giải thích (không bắt buộc)', h('textarea', { name: 'giaiThich', rows: '2', maxlength: '600' }, c?.giaiThich || '')),
        h('div', { class: 'exam-controls' },
            h('button', { type: 'submit', class: 'btn btn-sm btn-primary' }, 'Lưu câu'),
            c ? h('button', { type: 'button', class: 'btn btn-sm btn-danger-ghost', dataset: { onThiXoaCau: String(c.id), viec: b.viecId } }, ico('trash'), 'Xoá')
                : h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { onThiHuyCau: b.viecId } }, 'Huỷ')));
    return form;
}

function trinhSuaCau(b, ct) {
    if (!ct) return h('p', { class: 'muted small' }, 'Đang tải câu hỏi…');
    return h('div', { class: 'q-editor' },
        onThi.cauMoi.has(b.viecId)
            ? formCau(b)
            : h('button', { type: 'button', class: 'btn btn-sm', dataset: { onThiThemCau: b.viecId } }, ico('plus'), 'Thêm câu'),
        ct.cauHoi.length ? ct.cauHoi.map(c => formCau(b, c)) : h('p', { class: 'muted small' }, 'Chưa có câu nào — tự thêm, hoặc gắn đề cương rồi bấm "AI soạn câu hỏi".'));
}

function phanHanDung(b) {
    return h('footer', { class: 'exam-foot' },
        h('div', { class: 'exam-foot-row' },
            ico('bell'),
            h('span', {}, 'Nhắc ôn nhanh'),
            b.nhacLuc
                ? [h('input', { type: 'datetime-local', value: oLuc(b.nhacLuc), dataset: { onThiNhac: b.viecId }, 'aria-label': 'Giờ nhắc ôn nhanh' }),
                    b.daNhac ? badge('Đã nhắc', 'tone-ok', 'check') : null,
                    h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { onThiTatNhac: b.viecId } }, 'Tắt')]
                : [h('span', { class: 'muted small' }, 'đang tắt'),
                    b.daQua ? null : h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { onThiBatNhac: b.viecId } }, 'Bật')],
            h('span', { class: 'muted small' }, 'Chỉ nhắc khi đã có câu hỏi ôn, một lần.')),
        h('div', { class: 'exam-foot-row' },
            ico('clock'),
            h('span', {}, 'Tự xoá câu hỏi, lời nhắc và buổi ôn chưa làm'),
            b.hetHan
                ? [h('input', { type: 'date', value: oNgay(b.hetHan), dataset: { onThiHan: b.viecId }, 'aria-label': 'Ngày tự xoá' }),
                    h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { onThiGiu: b.viecId }, title: 'Không tự xoá — giữ câu hỏi để ôn lại (vd ôn thi cuối kỳ)' }, 'Giữ mãi')]
                : [h('span', { class: 'muted small' }, 'không tự xoá (bạn chọn giữ)'),
                    h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { onThiHanLai: b.viecId } }, 'Tự xoá lại sau hôm thi')]));
}

/* Thêm bài thi: chọn trong các việc sắp tới mà bot chưa nhận là bài thi */
function renderOnThiThem() {
    const box = $('#onThiThemBox');
    if (!box) return;
    box.hidden = !onThi.themMo;
    $('#onThiThemBtn')?.setAttribute('aria-expanded', onThi.themMo ? 'true' : 'false');
    if (!onThi.themMo) return;
    const daCo = new Set((state.onThi?.baiThi || []).map(b => b.viecId));
    const homNay = dateKey(new Date());
    const ung = state.tasks
        .filter(t => t.due && t.status !== 'done' && !daCo.has(t.id) && !['holiday', 'on_thi'].includes(t.source?.type) && String(t.dueEnd || t.due).slice(0, 10) >= homNay)
        .sort((a, b) => String(a.due).localeCompare(String(b.due)));
    const sel = $('#onThiThemChon');
    sel.replaceChildren(h('option', { value: '' }, ung.length ? 'Chọn công việc là bài thi…' : 'Không có việc sắp tới nào khác'),
        ung.map(t => h('option', { value: t.id }, `${formatDue(t.due, t.dueEnd)} — ${t.title}`)));
}

async function taiChiTietOnThi(viecId, { veLai = true } = {}) {
    if (onThi.dangTai.has(viecId)) return onThi.chiTiet.get(viecId);
    onThi.dangTai.add(viecId);
    try {
        const kq = await api('GET', `/api/on-thi/${viecId}`);
        onThi.chiTiet.set(viecId, { cauHoi: kq.cauHoi || [], goiY: kq.goiY || [] });
        const ds = state.onThi?.baiThi || [];
        const i = ds.findIndex(b => b.viecId === viecId);
        if (i >= 0 && kq.baiThi) ds[i] = kq.baiThi;
        if (veLai) renderOnThi();
        return onThi.chiTiet.get(viecId);
    } catch (err) {
        toast(err.message, 'danger');
        return null;
    } finally {
        onThi.dangTai.delete(viecId);
    }
}

async function taiOnThi() {
    try {
        state.onThi = await api('GET', '/api/on-thi');
        renderOnThi();
        // gợi ý tài liệu cho bài chưa có đề cương
        for (const b of state.onThi.baiThi) if (!b.taiLieu.length && !b.daQua && !onThi.chiTiet.has(b.viecId)) taiChiTietOnThi(b.viecId);
    } catch (err) {
        toast(err.message, 'danger');
    }
}

async function suaBaiThi(viecId, patch, loiNhan = null) {
    try {
        const { baiThi } = await api('PUT', `/api/on-thi/${viecId}`, patch);
        const ds = state.onThi?.baiThi || [];
        const i = ds.findIndex(b => b.viecId === viecId);
        if (i >= 0) ds[i] = baiThi;
        renderOnThi();
        if (loiNhan) toast(loiNhan, 'ok', 2500);
        return baiThi;
    } catch (err) {
        toast(err.message, 'danger', 6000);
        renderOnThi();
        return null;
    }
}

function cauUuTien(ds, n = 5) {
    // câu sai nhiều / chưa làm lần nào hỏi trước, còn lại xáo ngẫu nhiên
    return [...ds]
        .map(c => ({ c, k: (c.lanSai - c.lanDung) * 2 + (c.lanDung + c.lanSai === 0 ? 1 : 0) + Math.random() }))
        .sort((a, b) => b.k - a.k)
        .slice(0, n)
        .map(x => x.c);
}

async function batDauLamThu(viecId, chiCauSai = false) {
    const ct = onThi.chiTiet.get(viecId) || await taiChiTietOnThi(viecId, { veLai: false });
    if (!ct?.cauHoi.length) {
        toast('Bài này chưa có câu hỏi ôn', 'warn');
        return;
    }
    const cu = onThi.lam.get(viecId);
    const ds = chiCauSai && cu?.ketQua
        ? cu.ketQua.filter(k => !k.dung).map(k => ct.cauHoi.find(c => c.id === k.id)).filter(Boolean)
        : cauUuTien(ct.cauHoi);
    onThi.lam.set(viecId, { ds, i: 0, chon: null, ketQua: [], xong: false });
    renderOnThi();
    $(`#thi-${viecId} .qz-run`)?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function docFormCau(form) {
    const luaChon = $$('input[name="luaChon"]', form).map(i => i.value.trim());
    const dung = Number(form.querySelector('input[type="radio"]:checked')?.value ?? -1);
    // bỏ ô lựa chọn để trống ở cuối (giữ đúng vị trí đáp án)
    const giu = luaChon.map((x, i) => ({ x, i })).filter(o => o.x);
    return {
        cauHoi: field(form, 'cauHoi').value.trim(),
        luaChon: giu.map(o => o.x),
        dapAn: giu.findIndex(o => o.i === dung),
        giaiThich: field(form, 'giaiThich').value.trim()
    };
}

function moBaiThi(viecId, { lam = false } = {}) {
    showView('onthi');
    requestAnimationFrame(() => {
        const el = document.getElementById(`thi-${viecId}`);
        if (el) cuonToi(el);
        if (lam) batDauLamThu(viecId);
    });
}

function bindOnThiEvents() {
    const list = $('#onThiList');
    if (!list) return;
    $('#onThiOvList')?.addEventListener('click', (e) => {
        const b = e.target.closest('button[data-on-thi-mo]');
        if (b) moBaiThi(b.dataset.onThiMo);
    });
    $('#onThiThemBtn')?.addEventListener('click', () => {
        onThi.themMo = !onThi.themMo;
        renderOnThiThem();
        if (onThi.themMo) $('#onThiThemChon')?.focus();
    });
    $('#onThiThemBox')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const id = $('#onThiThemChon').value;
        if (!id) return toast('Chọn một công việc trước', 'warn');
        onThi.themMo = false;
        await suaBaiThi(id, { laBaiThi: true }, 'Đã thêm vào Ôn thi');
        await taiOnThi();
        moBaiThi(id);
    });
    list.addEventListener('focusout', () => {
        if (!onThi.choVe) return;
        setTimeout(() => { if (!list.contains(document.activeElement)) renderOnThi(); }, 0);
    });
    list.addEventListener('change', (e) => {
        const t = e.target;
        if (t.matches('[data-on-thi-truong]')) {
            suaBaiThi(t.dataset.viec, { [t.dataset.onThiTruong]: t.value }, 'Đã lưu');
        } else if (t.matches('[data-on-thi-gio]')) {
            if (t.value) suaBaiThi(t.dataset.onThiGio, { gioOn: t.value }, 'Đã đổi giờ ôn');
        } else if (t.matches('[data-on-thi-nhac]')) {
            if (t.value) suaBaiThi(t.dataset.onThiNhac, { nhacLuc: t.value }, 'Đã đổi giờ nhắc ôn nhanh');
        } else if (t.matches('[data-on-thi-han]')) {
            if (t.value) suaBaiThi(t.dataset.onThiHan, { hetHan: t.value }, 'Đã đổi ngày tự xoá');
        }
    });
    let choTim = null;
    list.addEventListener('input', (e) => {
        const o = e.target.closest('input[data-on-thi-tim]');
        if (!o) return;
        clearTimeout(choTim);
        const viecId = o.dataset.onThiTim;
        const q = o.value.trim();
        choTim = setTimeout(async () => {
            if (q.length < 2) {
                onThi.timFile.delete(viecId);
                return;
            }
            try {
                const r = await api('GET', `/api/files?${new URLSearchParams({ q, limit: '6' })}`);
                const kd = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').toLowerCase();
                const tl = state.docs.filter(d => kd(d.ten).includes(kd(q))).slice(0, 3).map(d => ({ loai: 'TL', ma: d.id, ten: d.ten }));
                const f = (r.file || []).filter(x => x.soKyTu >= 50).map(x => ({ loai: 'F', ma: x.ma, ten: x.ten }));
                onThi.timFile.set(viecId, [...tl, ...f].slice(0, 8));
            } catch (err) {
                toast(err.message, 'danger');
                return;
            }
            // vẽ lại riêng phần kết quả (giữ chữ đang gõ trong ô tìm)
            const the = document.getElementById(`thi-${viecId}`);
            const b = (state.onThi?.baiThi || []).find(x => x.viecId === viecId);
            if (!the || !b) return;
            const cu = the.querySelector('.exam-find');
            the.querySelectorAll('.exam-find ~ .exam-suggest, .exam-find ~ p').forEach(x => x.remove());
            const ketQua = onThi.timFile.get(viecId);
            cu.after(ketQua.length
                ? h('div', { class: 'exam-suggest' }, ketQua.map(g => h('button', { type: 'button', class: 'suggest', dataset: { onThiGan: `${g.loai}:${g.ma}`, viec: viecId } }, ico('plus'), g.ten)))
                : h('p', { class: 'muted small' }, 'Không thấy file / tài liệu có chữ khớp'));
        }, 300);
    });
    list.addEventListener('submit', async (e) => {
        const form = e.target.closest('form.q-edit');
        if (!form) return;
        e.preventDefault();
        const body = docFormCau(form);
        const viecId = form.dataset.viec || form.dataset.onThiCauMoi;
        const btn = form.querySelector('button[type="submit"]');
        const xong = nutBan(btn, 'Đang lưu…');
        try {
            if (form.dataset.onThiCau) await api('PUT', `/api/on-thi/cau-hoi/${form.dataset.onThiCau}`, body);
            else {
                await api('POST', `/api/on-thi/${viecId}/cau-hoi`, body);
                onThi.cauMoi.delete(viecId);
            }
            toast('Đã lưu câu hỏi', 'ok', 2000);
            await taiChiTietOnThi(viecId);
        } catch (err) {
            xong();
            toast(err.message, 'danger', 6000);
        }
    });
    list.addEventListener('click', async (e) => {
        const nut = e.target.closest('button');
        if (!nut || !list.contains(nut)) return;
        const d = nut.dataset;
        if (d.onThiKhong) {
            const b = state.onThi.baiThi.find(x => x.viecId === d.onThiKhong);
            if (!confirm(`Bỏ "${b?.tieuDe || 'bài này'}" khỏi Ôn thi? (công việc vẫn giữ nguyên)`)) return;
            await suaBaiThi(d.onThiKhong, { laBaiThi: false }, 'Đã bỏ khỏi Ôn thi');
            await taiOnThi();
        } else if (d.onThiBoTl !== undefined) {
            const b = state.onThi.baiThi.find(x => x.viecId === d.viec);
            const con = b.taiLieu.filter((_, i) => String(i) !== d.onThiBoTl).map(t => ({ loai: t.loai, ma: t.ma }));
            await suaBaiThi(d.viec, { taiLieu: con }, 'Đã bỏ tài liệu');
            taiChiTietOnThi(d.viec);
        } else if (d.onThiGan) {
            const b = state.onThi.baiThi.find(x => x.viecId === d.viec);
            const [loai, ...ma] = d.onThiGan.split(':');
            const moi = [...b.taiLieu.map(t => ({ loai: t.loai, ma: t.ma })), { loai, ma: loai === 'F' ? Number(ma.join(':')) : ma.join(':') }];
            onThi.timFile.delete(d.viec);
            await suaBaiThi(d.viec, { taiLieu: moi }, 'Đã gắn tài liệu ôn');
            taiChiTietOnThi(d.viec);
        } else if (d.onThiKeHoach) {
            const the = document.getElementById(`thi-${d.onThiKeHoach}`);
            const gio = the?.querySelector('[data-on-thi-gio]')?.value || '20:00';
            const soBuoi = Number(the?.querySelector('[data-on-thi-buoi]')?.value || 5);
            const xong = nutBan(nut, 'Đang lập lịch…');
            try {
                const kq = await api('POST', `/api/on-thi/${d.onThiKeHoach}/ke-hoach`, { gio, soBuoi });
                toast(`Đã lên ${kq.viecOn.length} buổi ôn lúc ${gio}${kq.dungAI ? ' — AI chia theo đề cương' : ' — chia đều theo phạm vi'}`, 'ok', 5000);
                await taiOnThi();
            } catch (err) {
                xong();
                toast(err.message, 'danger', 6000);
            }
        } else if (d.onThiSoan) {
            const b = state.onThi.baiThi.find(x => x.viecId === d.onThiSoan);
            if (b?.soCau && !confirm('Soạn lại bằng AI? Câu AI soạn mà bạn chưa sửa sẽ được thay; câu bạn đã sửa / tự thêm được giữ.')) return;
            const xong = nutBan(nut, 'AI đang soạn…');
            try {
                const kq = await api('POST', `/api/on-thi/${d.onThiSoan}/cau-hoi/soan`, { soCau: 10 });
                toast(`AI đã soạn ${kq.them} câu — kiểm lại và sửa nếu sai`, 'ok', 5000);
                onThi.sua.add(d.onThiSoan);
                await taiChiTietOnThi(d.onThiSoan);
            } catch (err) {
                xong();
                toast(err.message, 'danger', 8000);
            }
        } else if (d.onThiSua) {
            if (onThi.sua.has(d.onThiSua)) onThi.sua.delete(d.onThiSua);
            else onThi.sua.add(d.onThiSua);
            if (!onThi.chiTiet.has(d.onThiSua)) taiChiTietOnThi(d.onThiSua);
            if (onThi.sua.has(d.onThiSua) && !(state.onThi.baiThi.find(x => x.viecId === d.onThiSua)?.soCau)) onThi.cauMoi.add(d.onThiSua);
            renderOnThi();
        } else if (d.onThiThemCau) {
            onThi.cauMoi.add(d.onThiThemCau);
            renderOnThi();
            document.querySelector(`#thi-${d.onThiThemCau} form[data-on-thi-cau-moi] textarea`)?.focus();
        } else if (d.onThiHuyCau) {
            onThi.cauMoi.delete(d.onThiHuyCau);
            renderOnThi();
        } else if (d.onThiXoaCau) {
            if (!confirm('Xoá câu hỏi này?')) return;
            try {
                await api('DELETE', `/api/on-thi/cau-hoi/${d.onThiXoaCau}`);
                await taiChiTietOnThi(d.viec);
            } catch (err) {
                toast(err.message, 'danger');
            }
        } else if (d.onThiLam) {
            batDauLamThu(d.onThiLam);
        } else if (d.onThiLamSai) {
            batDauLamThu(d.onThiLamSai, true);
        } else if (d.onThiDong) {
            onThi.lam.delete(d.onThiDong);
            renderOnThi();
        } else if (d.onThiChon !== undefined) {
            const lam = onThi.lam.get(d.viec);
            if (!lam || lam.chon !== null) return;
            lam.chon = Number(d.onThiChon);
            const c = lam.ds[lam.i];
            lam.ketQua.push({ id: c.id, dung: lam.chon === c.dapAn });
            renderOnThi();
        } else if (d.onThiTiep) {
            const lam = onThi.lam.get(d.onThiTiep);
            if (!lam) return;
            if (lam.i + 1 < lam.ds.length) {
                lam.i++;
                lam.chon = null;
            } else {
                lam.xong = true;
                api('POST', `/api/on-thi/${d.onThiTiep}/ket-qua`, { ketQua: lam.ketQua })
                    .then(() => taiChiTietOnThi(d.onThiTiep, { veLai: false }))
                    .catch(err => toast(err.message, 'danger'));
            }
            renderOnThi();
        } else if (d.onThiTatNhac) {
            suaBaiThi(d.onThiTatNhac, { nhacLuc: null }, 'Đã tắt lời nhắc ôn nhanh');
        } else if (d.onThiBatNhac) {
            const b = state.onThi.baiThi.find(x => x.viecId === d.onThiBatNhac);
            const thi = parseDue(b.due);
            const [hh, mm] = String(b.gioOn || '20:00').split(':').map(Number);
            let luc = new Date(thi.getFullYear(), thi.getMonth(), thi.getDate() - 1, hh, mm).getTime();
            if (luc <= Date.now()) luc = Date.now() + 3600000;
            suaBaiThi(b.viecId, { nhacLuc: luc }, `Sẽ nhắc lúc ${gioNgay(luc)}`);
        } else if (d.onThiGiu) {
            suaBaiThi(d.onThiGiu, { hetHan: null }, 'Sẽ giữ câu hỏi ôn, không tự xoá');
        } else if (d.onThiHanLai) {
            const b = state.onThi.baiThi.find(x => x.viecId === d.onThiHanLai);
            const cuoi = parseDue(b.dueEnd || b.due);
            let han = new Date(cuoi.getFullYear(), cuoi.getMonth(), cuoi.getDate() + 1);
            if (han.getTime() <= Date.now()) han = new Date(Date.now() + 86400000);
            suaBaiThi(b.viecId, { hetHan: dateKey(han) }, `Sẽ tự xoá sau ${ngayDayDu(han.getTime())}`);
        }
    });
}

/* ================= Kho file ================= */
const files = { tab: 'main', list: [], tong: 0, page: 1, limit: 30, thongKe: null, loaded: false, timer: null, open: new Set(), daLam: new Map() };
const FILE_SOURCE = { zalo: ['Tải từ Zalo', 'inbox'], anh_zalo: ['Ảnh trong tin', 'image'], tha_tay: ['Thả vào hộp file', 'upload'], tai_lieu: ['Tài liệu', 'book'], quet: ['Có sẵn', 'folder'] };
const FILE_STATE = { cho: ['Đang chờ đọc', 'tone-warn'], cho_ai: ['Chờ lượt AI', 'tone-warn'], khong_chu: ['Không có chữ', ''], bo_qua: ['Không đọc', ''], rac: ['Rác / Meme', 'tone-warn'], loi: ['Đọc lỗi', 'tone-danger'] };
// Ô loại file: màu theo loại (PDF đỏ, Word xanh, Excel lục, PowerPoint cam, ảnh tím) — luôn kèm hình, không chỉ màu
function fileType(duoi) {
    const d = String(duoi || '').toLowerCase();
    const [cls, icon, ten] = /^(png|jpe?g|webp|bmp|gif|heic)$/.test(d) ? ['t-img', 'image', 'Ảnh']
        : d === 'pdf' ? ['t-pdf', 'file', 'PDF']
        : /^(docx?|odt|rtf|txt|md)$/.test(d) ? ['t-doc', 'file', 'Văn bản']
        : /^(xlsx?|csv|ods)$/.test(d) ? ['t-sheet', 'sheet', 'Bảng tính']
        : /^(pptx?|odp)$/.test(d) ? ['t-slide', 'slide', 'Trình chiếu']
        : /^(mp4|mov|avi|mkv|webm|3gp)$/.test(d) ? ['', 'video', 'Video']
        : ['', 'file', 'File'];
    return h('span', { class: `ftype ${cls}`.trim(), title: d ? `${ten} (.${d})` : ten }, ico(icon));
}

function fileItem(f) {
    const [stLabel, stTone] = FILE_STATE[f.trangThai] || [];
    const [srcLabel, srcIcon] = FILE_SOURCE[f.nguon] || [f.nguon, null];
    const rac = f.trangThai === 'rac';
    const laAnh = ANH_DUOI_RE.test(f.duoi || '');
    let thumb = null;
    if (laAnh) {
        const imgEl = h('img', { src: `/api/files/${f.ma}/anh`, alt: f.ten, loading: 'lazy' });
        const thumbBtn = h('button', {
            type: 'button',
            class: `file-thumb${f.thuHoiLuc ? ' is-recalled' : ''}`,
            title: f.thuHoiLuc ? `${f.ten} (tin gốc đã thu hồi — bấm để xem)` : `Xem ảnh ${f.ten}`
        },
            imgEl,
            f.thuHoiLuc ? h('span', { class: 'msg-img-tag' }, '↩️ Đã thu hồi') : null);
        imgEl.addEventListener('error', () => {
            thumbBtn.classList.add('is-broken');
            imgEl.replaceWith(h('span', { class: 'msg-img-broken' }, ico('image'), 'Không đọc được ảnh'));
        }, { once: true });
        thumbBtn.addEventListener('click', () => {
            const dsAnh = (files.list || []).filter(x => ANH_DUOI_RE.test(x.duoi || ''));
            const list = dsAnh.some(x => x.ma === f.ma) ? dsAnh : [f];
            const idx = Math.max(0, list.findIndex(x => x.ma === f.ma));
            openImageModal(list.map(x => ({
                ma: x.ma, url: `/api/files/${x.ma}/anh`, ten: x.ten, kichThuoc: x.kichThuoc,
                tomTat: x.tomTat || '', sender: x.nguoiGui || '', chat: x.doanChat || '',
                luc: x.nhanLuc || null, recalledAt: x.thuHoiLuc || null
            })), idx);
        });
        thumb = h('div', { class: 'file-thumb-wrap' }, thumbBtn);
    }
    const details = h('details', { dataset: { fileText: f.ma } }, h('summary', {}, `Xem chữ trích (${Number(f.soKyTu || 0).toLocaleString('vi-VN')} ký tự)`), h('pre', { class: 'doc-preview tall' }, 'Đang tải…'));
    details.open = files.open.has(f.ma);
    const uu = Number(f.uuTien) || 0;
    const thuCong = Number(f.uuTienThuCong) || 0;
    return h('li', { class: `doc-item file-item${uu > 0 ? ' is-priority' : ''}${rac ? ' is-junk' : ''}` },
        h('div', { class: 'doc-head' },
            h('strong', { class: 'file-title', title: f.duong }, fileType(f.duoi), h('span', {}, f.ten)),
            h('div', { class: 'task-actions' },
                !rac ? iconBtn('star', thuCong >= 2 ? 'Bỏ ghim ưu tiên file này' : 'Ghim ưu tiên đọc file này trước', { fileAct: 'priority', id: f.ma, next: thuCong >= 2 ? '0' : '2' }, { cls: thuCong >= 2 ? 'is-priority' : '' }) : null,
                !rac ? iconBtn('clock', thuCong < 0 ? 'Bỏ đánh dấu đọc sau' : 'Chuyển xuống đọc sau', { fileAct: 'priority', id: f.ma, next: thuCong < 0 ? '0' : '-1' }, { cls: thuCong < 0 ? 'is-deferred' : '' }) : null,
                !rac ? iconBtn('sparkles', 'Hỏi trợ lý về file này', { fileAct: 'ask', id: f.ma, ten: f.ten }) : null,
                !rac && f.soKyTu ? iconBtn('filePlus', 'Thêm làm tài liệu cho AI', { fileAct: 'doc', id: f.ma }) : null,
                iconBtn('folder', 'Mở thư mục chứa file', { fileAct: 'reveal', id: f.ma }, { title: 'Mở thư mục chứa file (Explorer)' }),
                iconBtn(rac ? 'undo' : 'trash', rac ? 'Khôi phục file khỏi nhóm rác' : 'Chuyển vào Mục rác (ảnh/file không quan trọng)', { fileAct: 'toggle-junk', id: f.ma, isJunk: rac ? '1' : '0' }),
                rac ? iconBtn('trash', 'Xoá vĩnh viễn khỏi máy', { fileAct: 'delete-perm', id: f.ma }, { danger: true }) : null,
                !rac ? iconBtn('refresh', 'Đọc lại file (trích chữ + tóm tắt lại)', { fileAct: 'reread', id: f.ma }) : null)),
        h('div', { class: 'task-meta' },
            badge(srcLabel, '', srcIcon),
            badge(f.duong.startsWith('files/') ? (ganFiles(f.duong).split('/').slice(0, -1).join('/') || 'files') : 'tai_lieu', '', 'folder'),
            f.doanChat ? badge(f.doanChat, 'tone-primary', 'chat') : null,
            f.nguoiGui && f.nguoiGui !== f.doanChat ? badge(f.nguoiGui, '', 'user') : null,
            f.thuHoiLuc ? h('span', { class: 'badge tone-warn', title: `Người gửi thu hồi tin gốc lúc ${formatTime(f.thuHoiLuc)} — ảnh vẫn được giữ nguyên` }, ico('undo'), 'Tin gốc đã thu hồi') : null,
            uu > 0 ? h('span', { class: 'badge tone-priority', title: f.lyDoUuTien || 'File ưu tiên đọc trước' }, ico('star'), thuCong >= 2 ? 'Ưu tiên (ghim)' : 'Ưu tiên') : null,
            uu < 0 ? h('span', { class: 'badge', title: f.lyDoUuTien || 'Đã chuyển xuống đọc sau' }, ico('clock'), 'Đọc sau') : null,
            h('span', { class: 'muted small' }, `${formatTime(f.nhanLuc)} · ${formatSize(f.kichThuoc || 0)}`),
            f.loai ? badge(f.loai, 'tone-ai') : null,
            f.chuDe ? badge(f.chuDe, 'tone-ai') : null,
            stLabel ? badge(stLabel, stTone, rac ? 'trash' : null) : null),
        thumb,
        f.tenGoiY && f.tenGoiY !== f.ten.replace(/\.[^.]+$/, '') ? h('p', { class: 'muted small' }, `Tên gợi ý: ${f.tenGoiY}`) : null,
        f.tomTat ? h('p', { class: 'ct-summary' }, f.tomTat) : (f.lyDo && f.trangThai !== 'xong' ? h('p', { class: 'muted small' }, f.lyDo) : null),
        f.nhan?.length ? h('div', { class: 'task-meta' }, f.nhan.map(x => h('span', { class: 'badge' }, `#${x}`))) : null,
        f.soKyTu ? details : null);
}

function renderFilePending() {
    const ds = [...state.choDuyet.filter(a => a.loai === 'sap_xep_file'), ...files.daLam.values()];
    $('#filePending').hidden = ds.length === 0;
    $('#filePending').replaceChildren(...ds.map(actionCard));
}

function renderFilePriorityRules(force = false) {
    const ut = state.config?.khoFile?.uuTien || {};
    const chats = (ut.doanChat || []).length;
    const senders = (ut.nguoiGui || []).length;
    const kws = (ut.tuKhoa || []).length;
    const summary = $('#filePrioritySummary');
    if (summary) {
        const parts = [];
        if (chats) parts.push(`${chats} đoạn chat`);
        if (senders) parts.push(`${senders} người gửi`);
        if (kws) parts.push(`${kws} từ khóa`);
        if (ut.uuTienVip !== false) parts.push('VIP');
        summary.textContent = parts.length ? parts.join(' · ') : 'Chưa đặt quy tắc';
    }
    const box = $('#filePriorityBox');
    if (!box) return;
    if (force) box.dataset.dirty = '';
    else if (box.dataset.dirty === '1' || box.contains(document.activeElement)) return;
    const cEl = $('#filePriorityChats');
    const sEl = $('#filePrioritySenders');
    const kEl = $('#filePriorityKeywords');
    const vEl = $('#filePriorityVip');
    if (cEl) cEl.value = (ut.doanChat || []).join('\n');
    if (sEl) sEl.value = (ut.nguoiGui || []).join('\n');
    if (kEl) kEl.value = (ut.tuKhoa || []).join('\n');
    if (vEl) vEl.checked = ut.uuTienVip !== false;
}

function renderFiles() {
    renderFilePending();
    renderFilePriorityRules(false);
    const t = files.thongKe || state.khoFile;
    const isTrash = files.tab === 'trash';
    const tabMain = $('#fileTabMain');
    const tabTrash = $('#fileTabTrash');
    if (tabMain && tabTrash) {
        tabMain.classList.toggle('is-active', !isTrash);
        tabMain.setAttribute('aria-selected', !isTrash ? 'true' : 'false');
        tabTrash.classList.toggle('is-active', isTrash);
        tabTrash.setAttribute('aria-selected', isTrash ? 'true' : 'false');
    }
    const mainCount = Math.max(0, (t?.tong || 0) - (t?.rac || 0));
    const mainBadge = $('#fileMainCount');
    if (mainBadge) { mainBadge.textContent = mainCount; mainBadge.hidden = !mainCount; }
    const trashBadge = $('#fileTrashCount');
    if (trashBadge) { trashBadge.textContent = t?.rac || 0; trashBadge.hidden = !(t?.rac > 0); }
    const collectBtn = $('#collectNoTextBtn');
    if (collectBtn) {
        collectBtn.hidden = !(t?.khongChu > 0);
        collectBtn.textContent = `Gom ${t?.khongChu || 0} ảnh/file không chữ vào rác`;
    }
    const pBox = $('#filePriorityBox');
    if (pBox) pBox.hidden = isTrash;
    const trashBar = $('#fileTrashBar');
    if (trashBar) {
        trashBar.hidden = !isTrash;
        if (isTrash) {
            $('#fileTrashInfo').textContent = `${t?.rac || 0} mục không quan trọng (${formatSize(t?.racBytes || 0)}) — đã ẩn khỏi Kho file chính và không cho AI đọc.`;
            const hasJunk = (t?.rac || 0) > 0;
            $('#trashRestoreAllBtn').disabled = !hasJunk;
            $('#trashEmptyBtn').disabled = !hasJunk;
        }
    }
    $('#fileStats').textContent = t
        ? `${t.tong} file · ${t.xong} đã đọc${t.cho ? ` · ${t.cho} đang chờ${t.uuTienCho ? ` (${t.uuTienCho} ưu tiên)` : ''}` : ''}${t.rac ? ` · ${t.rac} rác` : ''}${t.loi ? ` · ${t.loi} lỗi` : ''} · còn ${t.luotAIConLai} lượt AI trong giờ này${t.batKhoFile === false ? ' · kho file đang tắt (Cài đặt)' : ''}`
        : '';
    const count = $('#fileCount');
    count.textContent = t?.tong || 0;
    count.hidden = !t?.tong;
    if (!files.loaded) return;
    const offset = Math.max(0, (files.page - 1) * files.limit);
    const fromIdx = files.list.length ? offset + 1 : 0;
    const toIdx = offset + files.list.length;
    $('#fileInfo').textContent = files.tong > files.list.length
        ? `${files.tong} file (hiện ${fromIdx}–${toIdx})`
        : `${files.tong} file`;
    const pag = $('#filePagination');
    if (pag) {
        const totalPages = Math.max(1, Math.ceil((files.tong || 0) / files.limit));
        pag.hidden = totalPages <= 1;
        $('#filePageInfo').textContent = `Trang ${files.page} / ${totalPages}`;
        $('#filePrevBtn').disabled = files.page <= 1;
        $('#fileNextBtn').disabled = files.page >= totalPages;
    }
    $('#fileList').replaceChildren(...(files.list.length
        ? files.list.map(fileItem)
        : [emptyItem(isTrash
            ? 'Mục rác đang trống. Bạn có thể bấm biểu tượng thùng rác ở từng file hoặc gom các ảnh không chữ vào đây để Kho file chính gọn hơn.'
            : 'Chưa có file nào khớp. File tải từ Zalo (khi đoạn chat đang mở), ảnh trong tin và file bạn thả vào data/hop_file sẽ hiện ở đây.')]));
    for (const d of $$('#fileList details[open]')) loadFileText(d);
}

async function loadFiles(resetPage = false) {
    if (resetPage) files.page = 1;
    const form = $('#fileSearch');
    const limit = Math.max(10, Math.min(Number(field(form, 'limit')?.value) || 30, 200));
    files.limit = limit;
    const p = new URLSearchParams();
    for (const k of ['q', 'chat', 'nguon', 'tt', 'loai', 'sort']) {
        const v = field(form, k)?.value?.trim();
        if (v && !(k === 'sort' && v === 'moi')) p.set(k, v);
    }
    if (files.tab === 'trash') p.set('tt', 'rac');
    if (field(form, 'uutien')?.checked) p.set('uutien', '1');
    if (field(form, 'thuhoi')?.checked) p.set('thuhoi', '1');
    p.set('limit', String(limit));
    let offset = Math.max(0, (files.page - 1) * limit);
    p.set('offset', String(offset));
    try {
        let r = await api('GET', `/api/files?${p}`);
        if ((r.tong || 0) > 0 && offset >= r.tong && files.page > 1) {
            files.page = Math.max(1, Math.ceil(r.tong / limit));
            offset = (files.page - 1) * limit;
            p.set('offset', String(offset));
            r = await api('GET', `/api/files?${p}`);
        }
        Object.assign(files, { list: r.file || [], tong: r.tong || 0, thongKe: r.thongKe || null, loaded: true });
    } catch (err) {
        toast(err.message, 'danger');
    }
    renderFiles();
}

async function loadFileText(details) {
    const pre = details.querySelector('pre');
    if (!pre || pre.dataset.loaded) return;
    try {
        const { file } = await api('GET', `/api/files/${details.dataset.fileText}`);
        pre.textContent = `${file.xemTruoc}${file.soKyTu > file.xemTruoc.length ? '\n…' : ''}`;
        pre.dataset.loaded = '1';
    } catch (err) {
        pre.textContent = err.message;
    }
}

function bindFileEvents() {
    const form = $('#fileSearch');
    form.addEventListener('submit', (e) => {
        e.preventDefault();
        clearTimeout(files.timer);
        loadFiles(true);
    });
    form.addEventListener('input', () => {
        clearTimeout(files.timer);
        files.timer = setTimeout(() => loadFiles(true), 350);
    });
    form.addEventListener('change', (e) => {
        if (e.target.matches('select, input[type="checkbox"]')) {
            if (e.target.name === 'tt') {
                files.tab = e.target.value === 'rac' ? 'trash' : 'main';
            }
            clearTimeout(files.timer);
            loadFiles(true);
        }
    });
    for (const tabBtn of $$('.file-tabs button[data-file-tab]')) {
        tabBtn.addEventListener('click', () => {
            const tab = tabBtn.dataset.fileTab === 'trash' ? 'trash' : 'main';
            files.tab = tab;
            const ttEl = field(form, 'tt');
            if (ttEl) {
                if (tab === 'trash') ttEl.value = 'rac';
                else if (ttEl.value === 'rac') ttEl.value = '';
            }
            clearTimeout(files.timer);
            loadFiles(true);
        });
    }
    $('#collectNoTextBtn')?.addEventListener('click', async (e) => {
        if (!confirm('Chuyển các ảnh/file không có chữ (không thuộc mục ưu tiên hay tin thu hồi) vào Mục rác?\nBạn vẫn xem lại hoặc khôi phục được bất cứ lúc nào.')) return;
        const xong = nutBan(e.currentTarget, 'Đang gom…');
        try {
            const r = await api('POST', '/api/files/trash/collect', { kieu: 'khong_chu' });
            toast(`Đã chuyển ${r.daChuyen || 0} ảnh/file không chữ vào Mục rác`, 'ok', 4000);
            await loadFiles(true);
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    $('#trashRestoreAllBtn')?.addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang khôi phục…');
        try {
            const r = await api('POST', '/api/files/trash/restore-all');
            toast(`Đã khôi phục ${r.daKhoiPhuc || 0} mục về Kho file chính`, 'ok', 4000);
            await loadFiles(true);
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    $('#trashEmptyBtn')?.addEventListener('click', async (e) => {
        const count = files.thongKe?.rac || 0;
        if (!confirm(`Xoá vĩnh viễn toàn bộ ${count} file trong Mục rác khỏi ổ đĩa và Kho file?\nHành động này không thể hoàn tác.`)) return;
        const xong = nutBan(e.currentTarget, 'Đang xoá…');
        try {
            const r = await api('POST', '/api/files/trash/empty');
            toast(`Đã dọn sạch ${r.daXoa || 0} file (${formatSize(r.giaiPhongBytes || 0)})`, 'ok', 5000);
            await loadFiles(true);
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    $('#filePrevBtn')?.addEventListener('click', () => {
        if (files.page <= 1) return;
        clearTimeout(files.timer);
        files.page--;
        loadFiles(false);
    });
    $('#fileNextBtn')?.addEventListener('click', () => {
        if (files.page * files.limit >= files.tong) return;
        clearTimeout(files.timer);
        files.page++;
        loadFiles(false);
    });
    $('#filesSort').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
            const { hanhDong } = await api('POST', '/api/files/propose-sort', {});
            capNhatHanhDong(hanhDong);
            toast(`${hanhDong.moTa} — xem danh sách, bỏ tích file không muốn chuyển rồi bấm Duyệt`, 'info', 6000);
        } catch (err) {
            toast(err.message, 'warn', 7000);
        } finally {
            btn.disabled = false;
        }
    });
    $('#filePriorityBox')?.addEventListener('input', () => {
        const box = $('#filePriorityBox');
        if (box) box.dataset.dirty = '1';
    });
    $('#filePriorityVip')?.addEventListener('change', () => {
        const box = $('#filePriorityBox');
        if (box) box.dataset.dirty = '1';
    });
    $('#saveFilePriorityBtn')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const tach = (id) => ($(id)?.value || '').split('\n').map(s => s.trim()).filter(Boolean);
        const uuTien = {
            doanChat: tach('#filePriorityChats'),
            nguoiGui: tach('#filePrioritySenders'),
            tuKhoa: tach('#filePriorityKeywords'),
            uuTienVip: !!$('#filePriorityVip')?.checked
        };
        const xong = nutBan(btn, 'Đang lưu…');
        try {
            const { config } = await api('PUT', '/api/config', {
                khoFile: { ...(state.config?.khoFile || {}), uuTien }
            });
            state.config = config;
            renderFilePriorityRules(true);
            if (!state.settingsDirty) fillSettings(config);
            toast('Đã lưu danh sách ưu tiên file — hàng chờ sẽ đọc file ưu tiên trước', 'ok', 4000);
            await loadFiles(false);
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            xong();
        }
    });
    $('#filesRescan').addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang quét…');
        try {
            const r = await api('POST', '/api/files/rescan');
            toast(`Quét xong: thêm ${r.them}, đổi ${r.doi}, bỏ ${r.bo} · đã đọc ${r.daDoc} file`, 'ok', 5000);
            await loadFiles();
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    $('#filesRereadContext')?.addEventListener('click', async (e) => {
        if (!confirm('Cho bot đọc lại các ảnh & file cũ bằng Vision trực tiếp kết hợp ngữ cảnh tin nhắn xung quanh để lọc meme/rác sang Mục rác?\n(Vẫn giữ kết quả tìm kiếm cũ trong lúc chờ và xử lý dần theo giới hạn lượt AI mỗi giờ.)')) return;
        const xong = nutBan(e.currentTarget, 'Đang xếp hàng…');
        try {
            const r = await api('POST', '/api/files/reread-all', { phamVi: 'chua_vision' });
            toast(r.daXepHang > 0
                ? `Đã xếp ${r.daXepHang} file vào hàng chờ đọc lại kèm ngữ cảnh & lọc Mục rác`
                : 'Tất cả file hợp lệ đã được đọc bằng Vision + ngữ cảnh rồi', 'ok', 5000);
            await loadFiles(false);
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            xong();
        }
    });
    $('#fileList').addEventListener('toggle', (e) => {
        const d = e.target;
        if (!d?.dataset?.fileText) return;
        const ma = Number(d.dataset.fileText);
        if (d.open) {
            files.open.add(ma);
            loadFileText(d);
        } else {
            files.open.delete(ma);
        }
    }, true);
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-file-act]');
        if (!btn) return;
        const id = btn.dataset.id;
        const f = files.list.find(x => String(x.ma) === id) || { ma: id, ten: btn.dataset.ten || `file ${id}` };
        const act = btn.dataset.fileAct;
        if (act === 'ask') {
            closeSource();
            showView('agent');
            setAgentTab('chat');
            const box = field($('#agentForm'), 'q');
            box.value = `File [F:${f.ma}] "${f.ten}" nói gì? Có việc, hạn chót hay điều gì tôi cần lưu ý không?`;
            box.focus();
            return;
        }
        btn.disabled = true;
        try {
            if (act === 'reveal') {
                await api('POST', `/api/files/${id}/reveal`);
                toast('Đã mở thư mục chứa file trong Explorer', 'ok', 2500);
            } else if (act === 'priority') {
                const muc = Number(btn.dataset.next ?? 2);
                await api('POST', `/api/files/${id}/priority`, { muc });
                const msg = muc >= 2
                    ? `Đã ghim ưu tiên "${f.ten}"`
                    : muc < 0
                        ? `Đã chuyển "${f.ten}" xuống đọc sau`
                        : `Đã bỏ đặt ưu tiên thủ công cho "${f.ten}"`;
                toast(msg, 'ok', 3000);
                await loadFiles(false);
            } else if (act === 'toggle-junk') {
                const dangRac = btn.dataset.isJunk === '1';
                await api('POST', '/api/files/mark-junk', { ma: Number(id), laRac: !dangRac });
                toast(dangRac ? `Đã khôi phục "${f.ten}" về Kho file chính` : `Đã chuyển "${f.ten}" vào Mục rác`, 'ok', 3500);
                await loadFiles(false);
            } else if (act === 'delete-perm') {
                if (!confirm(`Xoá vĩnh viễn "${f.ten}" khỏi ổ đĩa và Kho file? (Không thể hoàn tác)`)) return;
                await api('DELETE', `/api/files/${id}`);
                toast(`Đã xoá vĩnh viễn "${f.ten}"`, 'ok', 3500);
                await loadFiles(false);
            } else if (act === 'reread') {
                await api('POST', `/api/files/${id}/reread`);
                toast(`Đang đọc lại "${f.ten}"…`, 'info', 3000);
                files.open.delete(Number(id));
                loadFiles();
            } else if (act === 'doc') {
                const { doc } = await api('POST', `/api/files/${id}/to-doc`);
                toast(`Đã thêm tài liệu "${doc.ten}" — xem / sửa ở trang Tài liệu`, 'ok', 5000);
            }
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            btn.disabled = false;
        }
    });
}

/* ================= Khu cách ly (src/cachly.js) ================= */
// File tải từ Zalo mà mở ra chạy được mã: giữ dưới tên vô hại, quét Defender + soi dấu hiệu, chỉ ra Kho file khi bấm Xác nhận
const quarantine = { ds: null };
const QUARANTINE_STATE = {
    cho_quet: ['Chờ quét', '', 'refresh'], dang_quet: ['Đang quét…', '', 'refresh'],
    sach: ['Không thấy mã độc', 'tone-ok', 'check'], nghi_ngo: ['Có dấu hiệu nguy hiểm', 'tone-warn', 'alert'],
    doc_hai: ['Có mã độc', 'tone-danger', 'ban'], loi: ['Chưa quét được', 'tone-danger', 'alert'],
    da_tha: ['Đã đưa ra Kho file', 'tone-ok', 'check'], da_xoa: ['Đã xoá', '', 'trash']
};
const SIGN_LEVEL = { cao: ['Nguy hiểm', 'tone-danger'], vua: ['Cần lưu ý', 'tone-warn'], thap: ['Ghi chú', ''] };

function defenderLine(m) {
    const q = m.quet;
    if (!q) return m.trangThai === 'dang_quet' ? 'Đang quét bằng Microsoft Defender…' : 'Đang chờ quét…';
    // Defender chỉ nhận ra mẫu mã độc ĐÃ BIẾT: bom giải nén, mã độc mới / tự viết thường không có trong mẫu → đừng viết như "an toàn"
    if (q.ketQua === 'sach' && m.trangThai === 'nghi_ngo') return `Microsoft Defender không có mẫu nào khớp (quét lúc ${formatTime(q.luc)}) — KHÔNG có nghĩa là an toàn: bom giải nén, mã độc mới hoặc tự viết thường chưa có trong mẫu. Bot tự soi ra các dấu hiệu bên dưới.`;
    if (q.ketQua === 'sach') return `Microsoft Defender: không thấy mã độc (quét lúc ${formatTime(q.luc)})`;
    if (q.ketQua === 'co_ma_doc') return `Microsoft Defender phát hiện mã độc${q.moiDeDoa ? `: ${q.moiDeDoa}` : ''}${q.chiTiet ? ` — ${q.chiTiet}` : ''}`;
    if (q.ketQua === 'mat') return q.chiTiet || 'Microsoft Defender đã tự cách ly / xoá file này';
    return `Chưa quét được: ${q.chiTiet || 'lỗi không rõ'}`;
}

function quarantineItem(m) {
    const bom = m.trangThai === 'nghi_ngo' && (m.dauHieu || []).some(d => d.ma === 'bom');
    const [label, tone, icon] = bom ? ['Bom giải nén — đừng giải nén', 'tone-danger', 'alert'] : (QUARANTINE_STATE[m.trangThai] || [m.trangThai, '', null]);
    const dangQuet = m.trangThai === 'dang_quet' || m.trangThai === 'cho_quet';
    const choXacNhan = m.trangThai === 'sach' || m.trangThai === 'nghi_ngo';
    const xau = m.quet?.ketQua === 'co_ma_doc' || m.quet?.ketQua === 'mat';
    return h('li', { class: `doc-item quarantine-item q-${m.trangThai}` },
        h('div', { class: 'doc-head' },
            h('strong', { class: 'file-title' }, fileType(m.duoi), h('span', {}, m.ten)),
            h('div', { class: 'quarantine-actions' },
                h('button', { type: 'button', class: 'btn btn-sm btn-ghost', dataset: { qAct: 'quet', id: m.id }, disabled: dangQuet || m.trangThai === 'doc_hai', title: 'Quét lại bằng Microsoft Defender (mẫu virus mới nhất) và soi lại dấu hiệu' }, ico('refresh'), 'Quét lại'),
                h('button', { type: 'button', class: 'btn btn-sm tone-primary', dataset: { qAct: 'xac-nhan', id: m.id }, disabled: !choXacNhan, title: choXacNhan ? 'Quét lại lần cuối rồi đưa file ra Kho file (tên thật)' : 'Chỉ xác nhận được khi đã quét xong và Defender không thấy mã độc' }, ico('check'), 'Xác nhận'),
                h('button', { type: 'button', class: 'btn btn-sm btn-danger-ghost', dataset: { qAct: 'xoa', id: m.id }, disabled: m.trangThai === 'dang_quet', title: 'Xoá hẳn file khỏi khu cách ly' }, ico('trash'), 'Xoá'))),
        h('div', { class: 'task-meta' },
            badge(label, tone, icon),
            m.doanChat ? badge(m.doanChat, 'tone-primary', 'chat') : null,
            m.nguoiGui && m.nguoiGui !== m.doanChat ? badge(m.nguoiGui, '', 'user') : null,
            h('span', { class: 'muted small' }, `${formatTime(m.luc)} · ${formatSize(m.kichThuoc || 0)}`)),
        h('p', { class: 'muted small q-why' }, m.lyDoCachLy),
        h('p', { class: `small q-defender${xau ? ' is-bad' : (m.trangThai === 'nghi_ngo' ? ' is-warn' : '')}` }, ico('shield'), defenderLine(m)),
        m.dauHieu?.length ? h('ul', { class: 'q-signs' }, m.dauHieu.map(d => {
            const [ten, t] = SIGN_LEVEL[d.muc] || [d.muc, ''];
            return h('li', { class: 'q-sign' }, h('span', { class: `badge ${t}` }, ten), h('span', {}, d.lyDo));
        })) : null,
        m.ghiChu ? h('p', { class: 'muted small' }, m.ghiChu) : null);
}

function quarantineDoneItem(m) {
    const [label, tone, icon] = QUARANTINE_STATE[m.trangThai] || [m.trangThai, '', null];
    return h('li', { class: 'q-done' }, badge(label, tone, icon), h('span', {}, m.ten),
        h('span', { class: 'muted small' }, formatTime(m.thaRa?.luc || m.xoaLuc || m.luc)));
}

function renderQuarantine() {
    const card = $('#quarantineCard');
    if (!card) return;
    const ds = quarantine.ds;
    const dangGiu = ds?.dangGiu || [];
    const daXong = ds?.daXong || [];
    card.hidden = !ds || (!dangGiu.length && !daXong.length);
    const cnt = $('#quarantineCount');
    cnt.textContent = dangGiu.length ? `${dangGiu.length} file` : '';
    cnt.hidden = !dangGiu.length;
    cnt.className = `badge ${dangGiu.some(m => m.trangThai === 'doc_hai') ? 'tone-danger' : 'tone-warn'}`;
    const list = [...dangGiu.map(quarantineItem)];
    if (ds && ds.coDefender === false) list.unshift(h('li', { class: 'banner', dataset: { tone: 'danger' } }, 'Không tìm thấy Microsoft Defender trên máy — bot chưa quét được file nào, nên chưa xác nhận được.'));
    $('#quarantineList').replaceChildren(...(list.length ? list : [emptyItem('Không có file nào đang bị giữ.')]));
    $('#quarantineDone').hidden = !daXong.length;
    $('#quarantineDoneList').replaceChildren(...daXong.map(quarantineDoneItem));
}

async function loadQuarantine() {
    try {
        quarantine.ds = await api('GET', '/api/cach-ly');
    } catch (err) {
        toast(err.message, 'danger');
    }
    renderQuarantine();
}

function bindQuarantineEvents() {
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-q-act]');
        if (!btn) return;
        const { qAct: act, id } = btn.dataset;
        const m = (quarantine.ds?.dangGiu || []).find(x => x.id === id);
        if (!m) return;
        let body = {};
        if (act === 'xoa' && !confirm(`Xoá hẳn "${m.ten}" khỏi khu cách ly? Không hoàn tác được — bot cũng sẽ không tự tải lại file này.`)) return;
        if (act === 'xac-nhan') {
            if (m.trangThai === 'nghi_ngo') {
                const cao = (m.dauHieu || []).filter(d => d.muc === 'cao').map(d => `• ${d.lyDo}`).join('\n');
                if (!confirm(`"${m.ten}" có dấu hiệu nguy hiểm:\n${cao}\n\nVẫn đưa ra Kho file? Bot vẫn không mở file — chỉ đưa ra để bạn tự xử lý.`)) return;
                if (!confirm(`Chắc chắn chứ? File sẽ ra Kho file với tên thật "${m.ten}" — mở nó có thể làm máy nhiễm mã độc.`)) return;
                body = { chapNhanNghiNgo: true };
            } else if (!confirm(`Đưa "${m.ten}" ra Kho file?\nBot quét lại lần cuối rồi mới đưa ra. Lưu ý: ${m.lyDoCachLy}`)) {
                return;
            }
        }
        const xong = nutBan(btn, act === 'quet' ? 'Đang quét…' : act === 'xac-nhan' ? 'Đang quét lại…' : 'Đang xoá…');
        try {
            if (act === 'quet') {
                const { muc } = await api('POST', `/api/cach-ly/${id}/quet`, {});
                const tone = muc.trangThai === 'sach' ? 'ok' : (muc.trangThai === 'doc_hai' || muc.trangThai === 'loi' ? 'danger' : 'warn');
                toast(`"${muc.ten}": ${muc.nhanTrangThai}`, tone, 6000);
            } else if (act === 'xac-nhan') {
                await api('POST', `/api/cach-ly/${id}/xac-nhan`, body);
                toast(`Đã đưa "${m.ten}" ra Kho file`, 'ok', 5000);
                if (files.loaded) loadFiles();
            } else {
                await api('POST', `/api/cach-ly/${id}/xoa`, {});
                toast(`Đã xoá "${m.ten}" khỏi khu cách ly`, 'ok', 4000);
            }
        } catch (err) {
            toast(err.message, 'danger', 7000);
        } finally {
            xong();
            loadQuarantine();
        }
    });
}

/* ================= Cần bạn phản hồi + theo dõi chủ đề + bản tin ================= */
function renderAttention() {
    const ds = state.canPhanHoi || [];
    $('#attentionCard').hidden = ds.length === 0;
    $('#attentionList').replaceChildren(...ds.map(x => h('li', { class: 'feed-item' },
        h('div', { class: 'feed-meta' },
            h('span', { class: 'feed-time' }, formatTime(x.luc)),
            h('strong', {}, x.nguoiGui || x.doanChat),
            x.laNhom || (x.nguoiGui && x.nguoiGui !== x.doanChat) ? h('span', { class: 'muted' }, `· ${x.doanChat}`) : null,
            badge(x.lyDo, x.lyDo === 'nhắc tên bạn' ? 'tone-primary' : 'tone-warn')),
        h('p', { class: 'feed-text' }, x.noiDung),
        h('div', { class: 'feed-actions' },
            h('button', { type: 'button', class: 'link-btn', dataset: { source: `T:${x.ma}` } }, 'Xem ngữ cảnh'),
            h('button', { type: 'button', class: 'link-btn', dataset: { askMa: x.ma, askChat: x.doanChat, askLuc: formatTime(x.luc) } }, 'Hỏi trợ lý'),
            h('button', { type: 'button', class: 'link-btn', dataset: { dismissMa: x.ma } }, 'Đã xử lý')))));
}

function renderWatchList() {
    const ds = state.config?.theoDoi || [];
    $('#watchList').replaceChildren(...(ds.length
        ? ds.map(r => {
            const box = h('input', { type: 'checkbox', 'aria-label': `Bật / tắt theo dõi ${r.tuKhoa}`, dataset: { watchToggle: r.id } });
            box.checked = r.bat !== false;
            return h('li', { class: `task-item${r.bat === false ? ' is-done' : ''}` },
                h('label', { class: 'switch' }, box),
                h('div', { class: 'task-body' },
                    h('div', { class: 'task-title' }, ico('bell'), `“${r.tuKhoa}”`),
                    h('div', { class: 'task-meta' }, badge(r.doanChat || 'Mọi đoạn chat', r.doanChat ? 'tone-primary' : '', r.doanChat ? 'chat' : null))),
                h('div', { class: 'task-actions' }, iconBtn('x', `Xoá theo dõi ${r.tuKhoa}`, { watchRemove: r.id }, { danger: true, title: 'Xoá quy tắc' })));
        })
        : [emptyItem('Chưa theo dõi chủ đề nào')]));
}

async function luuTheoDoi(ds, thongBao) {
    try {
        const { config } = await api('PUT', '/api/config', { theoDoi: ds });
        state.config = config;
        renderWatchList();
        if (thongBao) toast(thongBao, 'ok', 3000);
    } catch (err) {
        toast(err.message, 'danger');
        renderWatchList();
    }
}

function bindProactiveEvents() {
    $('#attentionList').addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-dismiss-ma]');
        if (!btn) return;
        btn.disabled = true;
        try {
            const { items } = await api('POST', '/api/attention/dismiss', { ma: Number(btn.dataset.dismissMa) });
            state.canPhanHoi = items;
            renderAttention();
        } catch (err) {
            btn.disabled = false;
            toast(err.message, 'danger');
        }
    });
    $('#agentDigest').addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang soạn…');
        try {
            const { phienId } = await api('POST', '/api/digest', {});
            await loadSessions();
            openSession(phienId);
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            xong();
        }
    });
    $('#watchForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const tuKhoa = field(form, 'tuKhoa').value.trim();
        const doanChat = field(form, 'doanChat').value.trim();
        if (!tuKhoa) return;
        form.reset();
        luuTheoDoi([...(state.config?.theoDoi || []), { tuKhoa, doanChat, bat: true }], `Đã thêm theo dõi “${tuKhoa}”`);
    });
    $('#watchList').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-watch-remove]');
        if (!btn) return;
        luuTheoDoi((state.config?.theoDoi || []).filter(r => r.id !== btn.dataset.watchRemove), 'Đã xoá quy tắc theo dõi');
    });
    $('#watchList').addEventListener('change', (e) => {
        const box = e.target.closest('input[data-watch-toggle]');
        if (!box) return;
        luuTheoDoi((state.config?.theoDoi || []).map(r => (r.id === box.dataset.watchToggle ? { ...r, bat: box.checked } : r)));
    });
}

/* ================= Cài đặt ================= */
function fillSettings(config) {
    const form = $('#settingsForm');
    const set = (name, value) => { field(form, name).value = value ?? ''; };
    const check = (name, value) => { field(form, name).checked = !!value; };
    const schedule = config.timeSettings?.alertSchedule || {};
    const night = config.timeSettings?.nightMode || {};
    const [from, to] = String(schedule.activeHours || '00:00-23:59').split('-');

    check('aiEnabled', config.ai?.enabled);
    set('aiModel', config.ai?.model);
    set('aiScope', config.ai?.scope || 'all');
    set('aiMax', config.ai?.maxCallsPerMinute);
    set('aiContext', config.ai?.contextMessages ?? 6);
    set('aiBatchWindowMs', config.ai?.batchWindowMs ?? 3000);
    set('aiBudgetDailyUsd', config.ai?.budget?.dailyUsd ?? 0.5);
    set('aiBudgetMonthlyUsd', config.ai?.budget?.monthlyUsd ?? 5);
    check('aiSkipTrivial', config.ai?.skipTrivial !== false);
    check('aiUuTienRe', config.ai?.uuTienRe !== false);
    check('aiKhongLuu', config.ai?.khongLuuDuLieu !== false);
    const la = config.localAi || {};
    check('localAiEnabled', !!la.enabled);
    check('localAiManualPause', !!la.tamDungThuCong);
    set('localAiModel', la.model || 'bonsai-2.5-27b');
    set('localAiPort', la.port ?? 18085);
    set('localAiCtxSize', la.ctxSize ?? 32768);
    set('localAiThreads', la.threads ?? 6);
    set('localAiReasoningEffort', la.reasoningEffort || 'medium');
    set('localAiPriority', la.priority || 'below_normal');
    set('localAiOpenrouterWhenPaused', la.openrouterKhiDung || 'khan_cap');
    set('localAiBinPath', la.binPath || '');
    set('localAiModelPath', la.modelPath || '');
    set('localAiMmprojPath', la.mmprojPath || '');
    check('localAiChanGame', la.chanKhiChoiGame !== false);
    check('localAiChanMatSac', la.chanKhiMatSac !== false);
    check('localAiChanTietKiemPin', la.chanKhiTietKiemPin !== false);
    check('localAiChanAppNang', la.chanKhiAppNang !== false);
    check('localAiChanHopVideo', la.chanKhiHopVideo !== false);
    check('localAiNguDem', la.nguDemKhongChay !== false);
    check('localAiChanKhoaManHinh', la.chanKhiKhoaManHinh !== false);
    check('localAiMtp', la.mtp !== false);
    check('localAiTroLyFallback', la.troLyOpenRouterFallback !== false);
    set('localAiIdleUnload', la.idleUnloadPhut ?? 12);
    set('localAiDrainDelayMs', la.delayGiuaLuotBuMs ?? 1500);
    set('localAiMaxTemp', la.nhietDoGpuToiDa ?? 83);
    set('localAiRecTemp', la.nhietDoHoiPhuc ?? 73);
    set('localAiMinVramMB', la.vramTrongToiThieuMB ?? 11000);
    set('localAiMinBatteryPct', la.pinToiThieuPct ?? 20);
    set('localAiAfterGameSec', la.hoiSauGameGiay ?? 90);
    set('localAiAfterChargeSec', la.hoiSauCamSacGiay ?? 15);
    set('localAiGameProcesses', (la.gameProcesses || []).join('\n'));
    set('localAiHeavyApps', (la.heavyApps || []).join('\n'));
    const gh = config.anDaXem?.docBuGioiHan || {};
    set('docBuSoNgay', gh.soNgay ?? 0);
    set('docBuSoChat', gh.soChat ?? 0);
    set('docBuSoTin', gh.soTinMoiChat ?? 0);
    set('docBuAnh', gh.anhMoiChat ?? 0);
    set('docBuFile', gh.fileMoiChat ?? 0);
    check('taskDetails', config.taskDetails?.enabled !== false);
    check('mergeDuplicates', config.taskDetails?.mergeDuplicates !== false);
    if (field(form, 'defaultSubtaskMode')) set('defaultSubtaskMode', config.taskDetails?.defaultSubtaskMode || 'auto');
    check('chatMemory', config.chatMemory?.enabled !== false);
    check('troLyEnabled', config.troLy?.enabled !== false);
    set('troLyModel', config.troLy?.model);
    set('troLyMaxBuoc', config.troLy?.maxBuoc ?? 8);
    set('troLyMaxChiPhi', config.troLy?.maxChiPhiMoiCau ?? 0.03);
    check('troLyWebEnabled', config.troLy?.web?.enabled !== false);
    set('troLyWebEngine', config.troLy?.web?.engine || 'parallel');
    set('troLyWebMaxPerDay', config.troLy?.web?.toiDaMoiNgay ?? 30);
    check('autoEnabled', config.autoSchedule?.enabled !== false);
    set('autoMinConfidence', config.autoSchedule?.minConfidence ?? 0.6);
    set('autoMaxImagesPerHour', config.autoSchedule?.maxImagesPerHour ?? 60);
    set('autoMaxFileMB', config.autoSchedule?.maxFileMB ?? 20);
    set('autoMaxMediaMB', config.autoSchedule?.maxMediaMB ?? 5);
    set('tietKiemTaiLaiKhiMB', config.tietKiem?.taiLaiKhiMB ?? 500);
    check('tietKiemTatGpu', config.tietKiem?.tatGpu !== false);
    check('tietKiemTaiLaiTrang', config.tietKiem?.taiLaiTrang !== false);
    set('autoOcrLang', config.autoSchedule?.ocrLang || 'vi');
    if (field($('#settingsForm'), 'autoJokeFilter')) set('autoJokeFilter', config.autoSchedule?.jokeFilter || 'balanced');
    check('autoVisionFallback', config.autoSchedule?.visionFallback !== false);
    check('tuDongXoaSuKienKetThuc', config.tuDongXoaSuKienKetThuc?.enabled !== false);
    set('xoaSuKienDemQuaPhut', config.tuDongXoaSuKienKetThuc?.demQuaPhut ?? 0);
    set('xoaSuKienThoiLuongMacDinh', config.tuDongXoaSuKienKetThuc?.thoiLuongMacDinhPhut ?? 60);
    set('khoFileMaxPerHour', config.khoFile?.maxPerHour ?? 30);
    set('khoFileMaxMB', config.khoFile?.maxMB ?? 20);
    const kfUt = config.khoFile?.uuTien || {};
    set('khoFilePriorityChats', (kfUt.doanChat || []).join('\n'));
    set('khoFilePrioritySenders', (kfUt.nguoiGui || []).join('\n'));
    set('khoFilePriorityKeywords', (kfUt.tuKhoa || []).join('\n'));
    check('khoFilePriorityVip', kfUt.uuTienVip !== false);
    renderFilePriorityRules(false);
    set('khoGiuNgay', config.kho?.giuNgay ?? 365);
    check('banTinEnabled', config.banTin?.enabled !== false);
    set('banTinSang', config.banTin?.sang || '07:00');
    set('banTinToi', config.banTin?.toi || '21:30');
    check('canPhanHoiEnabled', config.canPhanHoi?.enabled !== false);
    set('canPhanHoiGio', config.canPhanHoi?.gioCho ?? 3);
    set('tenCuaToi', (config.canPhanHoi?.tenCuaToi || []).join('\n'));
    check('anDaXem', config.anDaXem?.enabled !== false);
    check('anSoanTin', config.anDaXem?.anSoanTin !== false);
    check('tuMoChat', !!config.anDaXem?.tuMoChat);
    check('docBu', config.anDaXem?.docBu !== false);
    check('docDuTinBiCat', config.anDaXem?.docDuTinBiCat !== false);
    check('thoiGianChoDong', config.anDaXem?.thoiGianChoDong !== false);
    check('giuTinThuHoiTrenWeb', config.anDaXem?.giuTinThuHoiTrenWeb !== false);
    check('chongThuHoiCamDoc', config.anDaXem?.chongThuHoiCamDoc !== false);
    check('canhBaoLuaDao', config.canhBaoLuaDao?.enabled !== false);
    set('tuMoMax', config.anDaXem?.maxMoiGio ?? 20);
    set('khongTuMo', (config.anDaXem?.khongTuMo || []).join('\n'));
    renderAnDaXem();
    renderDocBu();
    renderBlockList();
    renderWatchList();
    set('urgentKeywords', (config.urgentKeywords || []).join('\n'));
    set('vipSenders', (config.vipSenders || []).join('\n'));
    set('cooldownMinutes', config.cooldownMinutes);
    check('enableSoundAlert', config.enableSoundAlert !== false);
    check('autoTaskFromAlerts', config.autoTaskFromAlerts);
    check('ignoreOwnMessages', config.ignoreOwnMessages);
    check('scheduleEnabled', schedule.enabled);
    set('alertFrom', from);
    set('alertTo', to);
    check('nightEnabled', night.enabled);
    set('nightStart', night.startHour);
    set('nightEnd', night.endHour);

    state.settingsDirty = false;
    $('#saveState').textContent = '';
}

function collectSettings() {
    const form = $('#settingsForm');
    const lines = (name) => field(form, name).value.split('\n').map(s => s.trim()).filter(Boolean);
    const num = (name) => Number(field(form, name).value);
    const checked = (name) => field(form, name).checked;
    const from = field(form, 'alertFrom').value || '00:00';
    const to = field(form, 'alertTo').value || '23:59';

    return {
        urgentKeywords: lines('urgentKeywords'),
        vipSenders: lines('vipSenders'),
        cooldownMinutes: num('cooldownMinutes'),
        enableSoundAlert: checked('enableSoundAlert'),
        autoTaskFromAlerts: checked('autoTaskFromAlerts'),
        ignoreOwnMessages: checked('ignoreOwnMessages'),
        timeSettings: {
            nightMode: { enabled: checked('nightEnabled'), startHour: num('nightStart'), endHour: num('nightEnd') },
            alertSchedule: { enabled: checked('scheduleEnabled'), activeHours: `${from.slice(0, 5)}-${to.slice(0, 5)}` }
        },
        ai: {
            enabled: checked('aiEnabled'),
            model: field(form, 'aiModel').value.trim(),
            scope: field(form, 'aiScope').value,
            maxCallsPerMinute: num('aiMax'),
            contextMessages: num('aiContext'),
            batchWindowMs: num('aiBatchWindowMs'),
            skipTrivial: checked('aiSkipTrivial'),
            budget: { dailyUsd: num('aiBudgetDailyUsd'), monthlyUsd: num('aiBudgetMonthlyUsd') },
            uuTienRe: checked('aiUuTienRe'),
            khongLuuDuLieu: checked('aiKhongLuu')
        },
        localAi: {
            enabled: checked('localAiEnabled'),
            tamDungThuCong: checked('localAiManualPause'),
            model: field(form, 'localAiModel').value.trim() || 'bonsai-2.5-27b',
            port: num('localAiPort'),
            ctxSize: num('localAiCtxSize'),
            threads: num('localAiThreads'),
            reasoningEffort: field(form, 'localAiReasoningEffort').value,
            priority: field(form, 'localAiPriority').value,
            openrouterKhiDung: field(form, 'localAiOpenrouterWhenPaused').value,
            binPath: field(form, 'localAiBinPath').value.trim(),
            modelPath: field(form, 'localAiModelPath').value.trim(),
            mmprojPath: field(form, 'localAiMmprojPath').value.trim(),
            chanKhiChoiGame: checked('localAiChanGame'),
            chanKhiMatSac: checked('localAiChanMatSac'),
            chanKhiTietKiemPin: checked('localAiChanTietKiemPin'),
            chanKhiAppNang: checked('localAiChanAppNang'),
            chanKhiHopVideo: checked('localAiChanHopVideo'),
            nguDemKhongChay: checked('localAiNguDem'),
            chanKhiKhoaManHinh: checked('localAiChanKhoaManHinh'),
            mtp: checked('localAiMtp'),
            troLyOpenRouterFallback: checked('localAiTroLyFallback'),
            idleUnloadPhut: num('localAiIdleUnload'),
            delayGiuaLuotBuMs: num('localAiDrainDelayMs'),
            nhietDoGpuToiDa: num('localAiMaxTemp'),
            nhietDoHoiPhuc: num('localAiRecTemp'),
            vramTrongToiThieuMB: num('localAiMinVramMB'),
            pinToiThieuPct: num('localAiMinBatteryPct'),
            hoiSauGameGiay: num('localAiAfterGameSec'),
            hoiSauCamSacGiay: num('localAiAfterChargeSec'),
            gameProcesses: lines('localAiGameProcesses'),
            heavyApps: lines('localAiHeavyApps')
        },
        taskDetails: {
            enabled: checked('taskDetails'),
            mergeDuplicates: checked('mergeDuplicates'),
            defaultSubtaskMode: field(form, 'defaultSubtaskMode')?.value === 'manual' ? 'manual' : 'auto'
        },
        chatMemory: { enabled: checked('chatMemory') },
        troLy: {
            enabled: checked('troLyEnabled'),
            model: field(form, 'troLyModel').value.trim(),
            maxBuoc: num('troLyMaxBuoc'),
            maxChiPhiMoiCau: num('troLyMaxChiPhi'),
            web: {
                enabled: checked('troLyWebEnabled'),
                engine: field(form, 'troLyWebEngine').value,
                toiDaMoiNgay: num('troLyWebMaxPerDay')
            }
        },
        autoSchedule: {
            enabled: checked('autoEnabled'),
            minConfidence: num('autoMinConfidence'),
            maxImagesPerHour: num('autoMaxImagesPerHour'),
            maxFileMB: num('autoMaxFileMB'),
            maxMediaMB: num('autoMaxMediaMB'),
            ocrLang: field(form, 'autoOcrLang').value,
            jokeFilter: field(form, 'autoJokeFilter')?.value || 'balanced',
            visionFallback: checked('autoVisionFallback')
        },
        tietKiem: {
            tatGpu: checked('tietKiemTatGpu'),
            taiLaiTrang: checked('tietKiemTaiLaiTrang'),
            taiLaiKhiMB: num('tietKiemTaiLaiKhiMB')
        },
        tuDongXoaSuKienKetThuc: {
            enabled: checked('tuDongXoaSuKienKetThuc'),
            demQuaPhut: num('xoaSuKienDemQuaPhut'),
            thoiLuongMacDinhPhut: num('xoaSuKienThoiLuongMacDinh') || 60,
            xoaKhiTinNhanBaoKetThuc: true,
            xoaKhiQuaGio: true
        },
        khoFile: {
            maxPerHour: num('khoFileMaxPerHour'),
            maxMB: num('khoFileMaxMB'),
            uuTien: {
                doanChat: lines('khoFilePriorityChats'),
                nguoiGui: lines('khoFilePrioritySenders'),
                tuKhoa: lines('khoFilePriorityKeywords'),
                uuTienVip: checked('khoFilePriorityVip')
            }
        },
        kho: { giuNgay: num('khoGiuNgay') },
        banTin: { enabled: checked('banTinEnabled'), sang: (field(form, 'banTinSang').value || '07:00').slice(0, 5), toi: (field(form, 'banTinToi').value || '21:30').slice(0, 5) },
        canPhanHoi: { enabled: checked('canPhanHoiEnabled'), gioCho: num('canPhanHoiGio'), tenCuaToi: lines('tenCuaToi') },
        anDaXem: {
            enabled: checked('anDaXem'), anSoanTin: checked('anSoanTin'), tuMoChat: checked('tuMoChat'), docBu: checked('docBu'), docDuTinBiCat: checked('docDuTinBiCat'),
            thoiGianChoDong: checked('thoiGianChoDong'), giuTinThuHoiTrenWeb: checked('giuTinThuHoiTrenWeb'), chongThuHoiCamDoc: checked('chongThuHoiCamDoc'),
            maxMoiGio: num('tuMoMax'), khongTuMo: lines('khongTuMo'),
            docBuGioiHan: { soNgay: num('docBuSoNgay'), soChat: num('docBuSoChat'), soTinMoiChat: num('docBuSoTin'), anhMoiChat: num('docBuAnh'), fileMoiChat: num('docBuFile') }
        },
        canhBaoLuaDao: { enabled: checked('canhBaoLuaDao') }
    };
}

// Đọc bù khoảng vắng (src/docbu.js): đang chạy / lần gần nhất / khoảng còn chưa đọc bù
// Giờ máy ↔ ô datetime-local ("YYYY-MM-DDTHH:MM", giờ địa phương)
const sangOGio = (t) => { const d = new Date(t); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const tuOGio = (v) => (v ? new Date(v).getTime() : NaN);

function datKhoangDocBu(tu, den) {
    $('#docBuTu').value = sangOGio(tu);
    $('#docBuDen').value = sangOGio(den);
}

function renderDocBu() {
    const el = $('#docBuState');
    const btn = $('#docBuNow');
    if (!el || !btn) return;
    const s = state.docBu;
    const kq = s?.ketQuaCuoi;
    const chua = s?.khoangChuaDocBu;
    btn.disabled = !!s?.dangChay;
    btn.textContent = s?.dangChay ? 'Đang đọc bù…' : 'Đọc bù khoảng này';
    $('#docBuVang').hidden = !chua;
    // Chưa chọn gì thì gợi ý sẵn: khoảng vắng chưa đọc bù, không có thì 24 giờ qua
    if (!$('#docBuTu').value && !$('#docBuDen').value) {
        if (chua) datKhoangDocBu(chua.tu, chua.den);
        else datKhoangDocBu(Date.now() - 24 * 3600000, Date.now());
    }
    el.textContent = s?.dangChay ? 'Đang đọc bù…'
        : [
            kq ? `Lần gần nhất (${formatTime(kq.luc)}): ${kq.soTin} tin từ ${kq.soChat} đoạn chat${kq.soAnh ? `, ${kq.soAnh} ảnh` : ''}${kq.soFile ? `, ${kq.soFile} file` : ''}${kq.dungVi ? ` — dừng sớm: ${kq.dungVi}` : ''}.` : '',
            chua ? `Còn khoảng bot vắng ${formatTime(chua.tu)} → ${formatTime(chua.den)} chưa đọc bù.` : 'Không còn khoảng bot vắng nào chưa đọc bù.'
        ].filter(Boolean).join(' ');
}

// Thẻ Ẩn "Đã xem": trạng thái chặn (src/andaxem.js) + bot có đang được tự mở chat không
function renderAnDaXem() {
    const s = state.anDaXem;
    const cfg = state.config?.anDaXem || {};
    const badge = $('#seenBadge');
    const el = $('#seenState');
    if (!badge || !el) return;
    const bat = cfg.enabled !== false;
    badge.hidden = !s || !bat;
    if (s && bat) {
        badge.textContent = s.tong ? `Đã chặn ${s.tong} lần` : 'Chưa chặn lần nào';
        badge.className = `badge ${s.tong ? 'tone-ok' : ''}`;
    }
    let text;
    let tone = '';
    if (!bat) {
        text = 'Đang tắt — mở đoạn chat trong cửa sổ bot sẽ báo "Đã xem" như bình thường.';
    } else if (!s || !s.daGan) {
        text = s?.loi ? `Chưa gắn được bộ chặn: ${s.loi}` : 'Bộ chặn gắn lúc bot mở Zalo.';
        tone = s?.loi ? 'tone-danger' : '';
    } else {
        const lanCuoi = s.lanCuoi ? ` Lần chặn gần nhất: ${new Date(s.lanCuoi).toLocaleString('vi-VN')}.` : '';
        if (!cfg.tuMoChat) text = `Đang chặn "Đã xem" trong cửa sổ bot. Bot chưa tự mở chat (công tắc thứ hai đang tắt).${lanCuoi}`;
        else if (s.tuMo?.ok) { text = `Đang chặn "Đã xem"; bot tự mở đoạn chat có ảnh / file mới.${lanCuoi}`; tone = 'tone-ok'; }
        else { text = `Bot chưa tự mở chat: ${s.tuMo?.lyDo || 'không rõ'}.${lanCuoi}`; tone = 'tone-warn'; }
    }
    el.textContent = text;
    el.className = `small ${tone}`;
}

function renderNotifyState() {
    const el = $('#notifyState');
    const btn = $('#notifyBtn');
    if (!('Notification' in window)) {
        el.textContent = 'Trình duyệt không hỗ trợ thông báo';
        btn.disabled = true;
        return;
    }
    el.textContent = {
        granted: 'Đã bật — sẽ hiện thông báo khi tab này đang ẩn',
        denied: 'Đã bị chặn — bật lại trong cài đặt trang của trình duyệt',
        default: 'Chưa bật'
    }[Notification.permission] || '';
    btn.disabled = Notification.permission !== 'default';
}

/* ================= Điều hướng ================= */
// Cuộn tới một thẻ, chừa chỗ cho thanh dính ở đầu trang (thanh bên trên màn hẹp, mục lục Cài đặt); viền sáng thoáng qua
function cuonToi(el) {
    if (!el) return;
    let che = 0;
    for (const s of [$('.sidebar'), $('#settingsIndex')]) {
        if (!s || !s.offsetParent) continue;
        const cs = getComputedStyle(s);
        // chỉ tính thanh dính nằm ngang (rộng gần hết màn); cột bên trái trên màn rộng không che nội dung
        if (cs.position !== 'sticky' || s.offsetWidth < window.innerWidth * 0.6) continue;
        che = Math.max(che, (parseFloat(cs.top) || 0) + s.offsetHeight);
    }
    const giam = matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - che - 16), behavior: giam ? 'auto' : 'smooth' });
    el.classList.remove('is-flash');
    void el.offsetWidth;
    el.classList.add('is-flash');
    setTimeout(() => el.classList.remove('is-flash'), 1400);
}

function showView(name) {
    if (!document.getElementById(`view-${name}`)) name = 'overview';
    $$('.view').forEach(v => v.classList.toggle('is-active', v.id === `view-${name}`));
    $$('.nav-item').forEach(b => {
        const active = b.dataset.view === name;
        b.classList.toggle('is-active', active);
        if (active) b.setAttribute('aria-current', 'page');
        else b.removeAttribute('aria-current');
    });
    if (location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
    onViewShown(name);
}

/* ================= Sự kiện ================= */
function bindEvents() {
    $$('.nav-item[data-view]').forEach(btn => btn.addEventListener('click', () => showView(btn.dataset.view)));   // "Khám phá web" là link mở tab mới
    window.addEventListener('hashchange', () => showView(location.hash.slice(1)));
    document.addEventListener('pointerdown', ensureAudio, { once: true });

    // Ô số liệu trên Tổng quan + nút "Tất cả công việc": bấm → tới đúng danh sách
    document.addEventListener('click', (e) => {
        const go = e.target.closest('[data-goto]');
        if (!go) return;
        const dich = go.dataset.goto;
        if (dich === 'messages' || dich === 'alerts') {
            showView('overview');
            cuonToi($(dich === 'messages' ? '#messagesCard' : '#alertsCard'));
            return;
        }
        if (dich === 'onthi') {
            showView('onthi');
            return;
        }
        if (dich === 'open' || dich === 'overdue') {
            state.taskFilter = dich;
            state.taskSearch = '';
            $('#taskSearch').value = '';
            renderTasks();
            showView('tasks');
        }
    });
    // "Sắp tới": bấm một dòng → mở ngày đó trên Lịch
    $('#agendaList')?.addEventListener('click', (e) => {
        const row = e.target.closest('.agenda-row[data-agenda-date]');
        if (!row) return;
        const ngay = row.dataset.agendaDate;
        const [y, m] = ngay.split('-').map(Number);
        state.selectedDate = ngay;
        state.calMonth = new Date(y, m - 1, 1);
        renderCalendar();
        showView('calendar');
    });
    // Mục lục Cài đặt: bấm → cuộn tới mục; cuộn trang → mục đang đọc tự sáng
    // (không dùng #neo vì địa chỉ #… đang dùng để chuyển trang)
    const chiMuc = $('#settingsIndex');
    if (chiMuc) {
        const nutMuc = new Map([...chiMuc.querySelectorAll('button[data-scroll]')].map(b => [b.dataset.scroll, b]));
        let khoaSpyDen = 0;
        let dangSang = null;
        const sangMuc = (id) => {
            if (id === dangSang) return;
            dangSang = id;
            nutMuc.forEach((b, k) => b.classList.toggle('is-active', k === id));
            const b = nutMuc.get(id);
            // thanh mục lục nằm ngang (màn hẹp): kéo nút đang sáng vào tầm nhìn, không cuộn cả trang
            if (b && chiMuc.scrollWidth > chiMuc.clientWidth) chiMuc.scrollTo({ left: Math.max(0, b.offsetLeft - 24), behavior: 'smooth' });
        };
        chiMuc.addEventListener('click', (e) => {
            const b = e.target.closest('button[data-scroll]');
            if (!b) return;
            khoaSpyDen = Date.now() + 600;
            sangMuc(b.dataset.scroll);
            cuonToi(document.getElementById(b.dataset.scroll));
        });
        // Mục đang đọc = mục cuối cùng đã lên quá vạch 30% màn hình; ở đầu trang → mục đầu, chạm đáy → mục cuối còn thấy
        const ids = [...nutMuc.keys()];
        const doMuc = () => {
            if (!chiMuc.offsetParent) return;   // đang ở trang khác
            const cuoi = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
            let chon = ids[0];
            for (const id of ids) {
                const top = document.getElementById(id)?.getBoundingClientRect().top;
                if (top === undefined) continue;
                if (cuoi ? top < window.innerHeight - 40 : top <= window.innerHeight * 0.3) chon = id;
            }
            sangMuc(chon);
        };
        let choKhung = false;
        window.addEventListener('scroll', () => {
            // vừa bấm mục lục: chờ trang cuộn xong (hết sự kiện cuộn 150 ms) rồi mới dò lại
            if (Date.now() < khoaSpyDen) { khoaSpyDen = Math.max(khoaSpyDen, Date.now() + 150); return; }
            if (choKhung) return;
            choKhung = true;
            requestAnimationFrame(() => { choKhung = false; doMuc(); });
        }, { passive: true });
    }

    // Thử bộ lọc
    $('#testForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const xong = nutBan(form.querySelector('button[type="submit"]'), 'Đang phân tích…');
        try {
            const { decision } = await api('POST', '/api/test-message', {
                sender: field(form, 'sender').value,
                content: field(form, 'content').value,
                isGroup: field(form, 'isGroup').checked
            });
            renderTestResult(decision);
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });

    // Lịch
    $('#btnSyncHolidays')?.addEventListener('click', async () => {
        const btn = $('#btnSyncHolidays');
        btn.disabled = true;
        try {
            const res = await api('/api/holidays/sync', { method: 'POST', body: { nam: state.calMonth.getFullYear(), ghiDe: true } });
            toast(`Đã đồng bộ ${res.ketQua.tongSo} ngày lễ năm ${res.ketQua.nam} (${res.ketQua.themMoi} mới, ${res.ketQua.capNhat} cập nhật)`, 'ok', 6000);
            await fetchState();
        } catch (e) {
            toast(`Lỗi đồng bộ ngày lễ: ${e.message}`, 'error');
        } finally {
            btn.disabled = false;
        }
    });
    $('#calPrev').addEventListener('click', () => shiftMonth(-1));
    $('#calNext').addEventListener('click', () => shiftMonth(1));
    $('#calToday').addEventListener('click', () => {
        const now = new Date();
        state.calMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        state.selectedDate = dateKey(now);
        renderCalendar();
    });
    $('#calGrid').addEventListener('click', (e) => {
        const cell = e.target.closest('.cal-cell');
        if (!cell) return;
        state.selectedDate = cell.dataset.date;
        const [y, m] = cell.dataset.date.split('-').map(Number);
        if (y !== state.calMonth.getFullYear() || m - 1 !== state.calMonth.getMonth()) {
            state.calMonth = new Date(y, m - 1, 1);
        }
        renderCalendar();
    });
    $('#dayForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const time = field(form, 'time').value;
        try {
            const { task } = await api('POST', '/api/tasks', {
                title: field(form, 'title').value,
                priority: field(form, 'priority').value,
                due: time ? `${state.selectedDate}T${time.slice(0, 5)}` : state.selectedDate
            });
            upsertTask(task);
            form.reset();
            toast('Đã thêm việc', 'ok', 2000);
        } catch (err) {
            toast(err.message, 'danger');
        }
    });

    // Công việc
    $('#newTaskBtn').addEventListener('click', () => openTaskForm(null));
    $('#taskCancel').addEventListener('click', closeTaskForm);
    field($('#taskForm'), 'parentId')?.addEventListener('change', (e) => {
        const modeRow = $('#subtaskModeRow');
        if (modeRow) modeRow.hidden = !!e.target.value;
    });
    $('#taskForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const date = field(form, 'date').value;
        const time = field(form, 'time').value;
        const endDate = field(form, 'endDate')?.value || '';
        const endTime = field(form, 'endTime')?.value || '';
        if (time && !date) {
            toast('Hãy chọn ngày cho hạn chót', 'warn');
            return;
        }
        if (endTime && !endDate) {
            toast('Hãy chọn ngày kết thúc', 'warn');
            return;
        }
        if (endDate && !date) {
            toast('Hãy chọn ngày bắt đầu trước ngày kết thúc', 'warn');
            return;
        }
        const due = date ? (time ? `${date}T${time.slice(0, 5)}` : date) : null;
        const dueEnd = endDate ? (endTime ? `${endDate}T${endTime.slice(0, 5)}` : endDate) : null;
        const parentSel = field(form, 'parentId');
        const modeSel = field(form, 'subtaskMode');
        const body = {
            title: field(form, 'title').value,
            note: field(form, 'note').value,
            due,
            dueEnd,
            priority: field(form, 'priority').value,
            status: field(form, 'status').value
        };
        if (parentSel && !parentSel.disabled) body.parentId = parentSel.value || null;
        if (modeSel && (!parentSel || !parentSel.value)) body.subtaskMode = modeSel.value || null;
        const editing = state.editingId;
        try {
            const res = editing
                ? await api('PATCH', `/api/tasks/${editing}`, body)
                : await api('POST', '/api/tasks', body);
            syncTasksFromResponse(res);
            closeTaskForm();
            toast(editing ? 'Đã lưu thay đổi' : 'Đã thêm việc', 'ok', 2000);
        } catch (err) {
            toast(err.message, 'danger');
        }
    });
    $('#taskFilter').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-filter]');
        if (!btn) return;
        state.taskFilter = btn.dataset.filter;
        renderTasks();
    });
    $('#taskGroupSwitch')?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-group-mode]');
        if (!btn) return;
        state.taskGroupMode = btn.dataset.groupMode === 'flat' ? 'flat' : 'grouped';
        prefs.set('taskGroupMode', state.taskGroupMode);
        renderTasks();
    });
    $('#taskSearch').addEventListener('input', (e) => {
        state.taskSearch = e.target.value;
        renderTasks();
    });
    $('#mergeModeBtn')?.addEventListener('click', () => {
        state.mergeMode = !state.mergeMode;
        if (!state.mergeMode) state.mergeIds.clear();
        renderTaskViews();
    });
    $('#mergeCancelBtn')?.addEventListener('click', () => {
        state.mergeMode = false;
        state.mergeIds.clear();
        renderTaskViews();
    });
    $('#mergeRunBtn')?.addEventListener('click', async () => {
        const ids = [...state.mergeIds];
        if (ids.length < 2) return;
        const cancelBtn = $('#mergeCancelBtn');
        if (cancelBtn) cancelBtn.disabled = true;
        const xong = nutBan($('#mergeRunBtn'), 'AI đang gộp…');
        try {
            const { task, deletedIds } = await api('POST', '/api/tasks/merge', { ids });
            const delSet = new Set(Array.isArray(deletedIds) && deletedIds.length ? deletedIds : ids);
            state.tasks = state.tasks.filter(t => !delSet.has(t.id));
            state.mergeMode = false;
            state.mergeIds.clear();
            if (task) state.openDetails.add(task.id);
            upsertTask(task);
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            xong();
            renderMergeBar();
            if (cancelBtn) cancelBtn.disabled = false;
        }
    });

    // Nút sửa / xoá / việc con / đánh dấu xong (dùng chung cho danh sách công việc và lịch)
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const task = state.tasks.find(t => t.id === btn.dataset.id);
        if (!task) return;
        const action = btn.dataset.action;
        if (action === 'edit') openTaskForm(task);
        if (action === 'subtasks') {
            const hasKids = state.tasks.some(t => t.parentId === task.id);
            const currentlyOpen = (hasKids && !state.closedSubtasks.has(task.id)) || state.openSubtasks.has(task.id);
            if (currentlyOpen) {
                state.openSubtasks.delete(task.id);
                if (hasKids) state.closedSubtasks.add(task.id);
            } else {
                state.closedSubtasks.delete(task.id);
                state.openSubtasks.add(task.id);
            }
            renderTasks();
            if (!currentlyOpen) {
                $(`[data-subtask-add="${task.id}"] input[name="title"]`)?.focus();
            }
            return;
        }
        if (action === 'toggle-subtask-mode') {
            const nextMode = effectiveSubtaskMode(task) === 'auto' ? 'manual' : 'auto';
            try {
                const res = await api('PATCH', `/api/tasks/${task.id}`, { subtaskMode: nextMode });
                syncTasksFromResponse(res);
                toast(nextMode === 'auto'
                    ? 'Đã bật: Tự xong việc lớn khi hoàn thành hết việc con'
                    : 'Đã bật: Thủ công (trạng thái việc lớn tách riêng khỏi việc con)', 'ok', 2500);
            } catch (err) {
                toast(err.message, 'danger');
            }
            return;
        }
        if (action === 'ai-subtasks') {
            const xong = nutBan(btn, 'Đang chia…');
            try {
                const res = await api('POST', `/api/tasks/${task.id}/subtasks/suggest`);
                state.closedSubtasks.delete(task.id);
                state.openSubtasks.add(task.id);
                syncTasksFromResponse(res);
                const n = res.subtasks?.length || 0;
                toast(n ? `AI đã tạo ${n} việc con cho "${task.title}"` : 'AI không thấy bước con mới nào cần tách thêm', n ? 'ok' : 'info', 4000);
            } catch (err) {
                toast(err.message, 'danger', 6000);
            } finally {
                xong();
            }
            return;
        }
        if (action === 'detach') {
            try {
                const res = await api('PATCH', `/api/tasks/${task.id}`, { parentId: null });
                syncTasksFromResponse(res);
                toast(`Đã tách "${task.title}" thành việc độc lập`, 'ok', 2500);
            } catch (err) {
                toast(err.message, 'danger');
            }
            return;
        }
        if (action === 'details') {
            const xong = nutBan(btn);
            toast(`AI đang đọc lại hội thoại + tài liệu cho "${task.title}"…`, 'info', 3000);
            try {
                const { task: updated, deletedIds } = await api('POST', `/api/tasks/${task.id}/details`);
                if (Array.isArray(deletedIds) && deletedIds.length) {
                    const delSet = new Set(deletedIds);
                    state.tasks = state.tasks.filter(t => !delSet.has(t.id));
                }
                if (updated) {
                    state.openDetails.add(updated.id);
                    upsertTask(updated);
                    if (!deletedIds?.length) toast(`Đã soạn chi tiết: ${updated.title}`, 'ok', 3000);
                }
            } catch (err) {
                toast(err.message, 'danger', 6000);
            } finally {
                xong();
            }
        }
        if (action === 'delete') {
            const kids = subtasksOf(task.id);
            const confirmMsg = kids.length
                ? `Xoá công việc "${task.title}"? (${kids.length} việc con sẽ được giữ lại thành việc độc lập)`
                : `Xoá công việc "${task.title}"?`;
            if (!confirm(confirmMsg)) return;
            try {
                const res = await api('DELETE', `/api/tasks/${task.id}`);
                state.tasks.forEach(t => { if (t.parentId === task.id) t.parentId = null; });
                syncTasksFromResponse(res);
                toast('Đã xoá', 'ok', 2000);
            } catch (err) {
                toast(err.message, 'danger');
            }
        }
    });
    document.addEventListener('submit', async (e) => {
        const subForm = e.target.closest('form[data-subtask-add]');
        if (!subForm) return;
        e.preventDefault();
        const parentId = subForm.dataset.subtaskAdd;
        const title = field(subForm, 'title')?.value.trim() || '';
        const due = field(subForm, 'date')?.value || null;
        if (!title) return;
        const btn = subForm.querySelector('button[type="submit"]');
        if (btn) btn.disabled = true;
        try {
            const res = await api('POST', `/api/tasks/${parentId}/subtasks`, { title, due });
            state.closedSubtasks.delete(parentId);
            state.openSubtasks.add(parentId);
            syncTasksFromResponse(res);
            $(`[data-subtask-add="${parentId}"] input[name="title"]`)?.focus();
            toast('Đã thêm việc con', 'ok', 1800);
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            if (btn) btn.disabled = false;
        }
    });
    document.addEventListener('change', async (e) => {
        const attachSel = e.target.closest('select[data-attach-parent]');
        if (attachSel) {
            const parentId = attachSel.dataset.attachParent;
            const childId = attachSel.value;
            if (!childId) return;
            try {
                const res = await api('PATCH', `/api/tasks/${childId}`, { parentId });
                state.closedSubtasks.delete(parentId);
                state.openSubtasks.add(parentId);
                syncTasksFromResponse(res);
                toast('Đã gắn thành việc con', 'ok', 2000);
            } catch (err) {
                attachSel.value = '';
                toast(err.message, 'danger');
            }
            return;
        }
        const pick = e.target.closest('input[data-merge-pick]');
        if (pick) {
            if (pick.checked) state.mergeIds.add(pick.dataset.mergePick);
            else state.mergeIds.delete(pick.dataset.mergePick);
            renderMergeBar();
            renderTasks();
            return;
        }
        const box = e.target.closest('input[data-action="toggle"]');
        if (!box) return;
        try {
            const res = await api('PATCH', `/api/tasks/${box.dataset.id}`, { status: box.checked ? 'done' : 'todo' });
            syncTasksFromResponse(res);
        } catch (err) {
            box.checked = !box.checked;
            toast(err.message, 'danger');
        }
    });

    // "Chi tiết & nguồn" đang mở thì giữ mở khi danh sách vẽ lại (sự kiện toggle không nổi bọt → bắt ở pha capture)
    document.addEventListener('toggle', (e) => {
        const id = e.target?.dataset?.taskId;
        if (!id) return;
        if (e.target.open) state.openDetails.add(id);
        else state.openDetails.delete(id);
    }, true);

    // Tài liệu cho AI
    $('#docCancel').addEventListener('click', resetDocForm);
    // Lưu: mỗi file chờ thành một tài liệu (lần lượt, file lỗi giữ lại để thử lại); chữ trong ô Nội dung thành một tài liệu riêng
    $('#docForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const btn = $('#docSubmit');
        const ten = field(form, 'ten').value.trim();
        const noiDung = field(form, 'noiDung').value;
        const dungCho = { congViec: field(form, 'congViec').checked, khanCap: field(form, 'khanCap').checked };
        const files = state.editingDocId ? [] : [...state.pendingDocFiles];
        if (!files.length && !noiDung.trim()) {
            toast('Dán nội dung, dán / thả file, hoặc chọn file trước đã', 'warn');
            return;
        }
        if (!files.length && !ten) {
            toast('Đặt tên cho tài liệu (VD: Thời khoá biểu)', 'warn');
            return;
        }
        btn.disabled = true;
        try {
            if (state.editingDocId) {
                btn.textContent = 'Đang lưu…';
                const { doc } = await api('PATCH', `/api/docs/${state.editingDocId}`, { ten, noiDung, dungCho });
                toast(`Đã lưu "${doc.ten}"`, 'ok', 3000);
                resetDocForm();
                return;
            }
            const saved = [];
            // Chỉ một file và ô Nội dung trống → tên trong ô "Tên tài liệu" dùng cho file đó
            const nameForFile = files.length === 1 && !noiDung.trim() ? ten : '';
            for (const [i, p] of files.entries()) {
                btn.textContent = `Đang đọc file ${i + 1}/${files.length}…`;
                try {
                    const { doc } = await api('POST', '/api/docs/upload', { ten: nameForFile || p.ten, tenFile: p.file.name, b64: await readFileBase64(p.file), dungCho });
                    state.pendingDocFiles = state.pendingDocFiles.filter(x => x !== p);
                    renderDocFiles();
                    saved.push(`"${doc.ten}" (${doc.noiDung.length.toLocaleString('vi-VN')} ký tự)`);
                } catch (err) {
                    toast(`"${p.file.name}": ${err.message}`, 'danger', 8000);
                }
            }
            let textLeft = false;
            if (noiDung.trim()) {
                if (!ten) {
                    textLeft = true;
                    toast('Chữ trong ô Nội dung chưa có tên — đặt tên rồi bấm Lưu lần nữa', 'warn', 6000);
                } else {
                    btn.textContent = 'Đang lưu…';
                    const { doc } = await api('POST', '/api/docs', { ten, noiDung, dungCho });
                    saved.push(`"${doc.ten}"`);
                }
            }
            if (saved.length) {
                toast(`Đã thêm ${saved.length} tài liệu: ${saved.join(', ')}${files.length ? '. Bấm nút sửa (hình bút) để kiểm lại chữ trích từ file.' : ''}`, 'ok', 6000);
            }
            if (!state.pendingDocFiles.length && !textLeft) resetDocForm();
        } catch (err) {
            toast(err.message, 'danger', 8000);
        } finally {
            btn.disabled = false;
            btn.textContent = 'Lưu tài liệu';
        }
    });

    // Thêm file: nút chọn, Ctrl+V (ảnh chụp màn hình / file copy trong Explorer), kéo thả vào trang Tài liệu
    const docForm = $('#docForm');
    const docDrop = $('#docDrop');
    const onDocsPage = () => $('#view-docs').classList.contains('is-active') && !state.editingDocId;
    $('#docPick').addEventListener('click', () => field(docForm, 'file').click());
    field(docForm, 'file').addEventListener('change', (e) => {
        addDocFiles([...e.target.files]);
        e.target.value = '';   // chọn lại đúng file đó vẫn nhận
    });
    $('#docFiles').addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-file-id]');
        if (!btn) return;
        state.pendingDocFiles = state.pendingDocFiles.filter(p => p.id !== btn.dataset.fileId);
        renderDocFiles();
    });
    document.addEventListener('paste', (e) => {
        if (!onDocsPage() || !e.clipboardData) return;
        const cd = e.clipboardData;
        const text = cd.getData('text/plain');
        const inField = e.target instanceof Element && e.target.matches('input:not([type="checkbox"]):not([type="file"]), textarea');
        // Có chữ (gõ / copy từ Word, Excel — Excel còn kèm ảnh của vùng chọn): ưu tiên chữ, AI đọc chữ chính xác hơn ảnh
        if (text.trim()) {
            if (inField) return;   // dán vào ô đang gõ: để trình duyệt tự làm
            e.preventDefault();
            const box = field(docForm, 'noiDung');
            box.value = box.value.trim() ? `${box.value.replace(/\s+$/, '')}\n${text}` : text;
            box.focus();
            toast('Đã dán chữ vào ô Nội dung', 'ok', 2000);
            return;
        }
        const files = [...cd.files];
        for (const item of cd.items || []) {
            const f = item.kind === 'file' ? item.getAsFile() : null;
            if (f && !files.some(x => x.name === f.name && x.size === f.size)) files.push(f);
        }
        if (!files.length) return;
        e.preventDefault();
        addDocFiles(files, { pasted: true });
    });
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    $('#view-docs').addEventListener('dragover', (e) => {
        if (!hasFiles(e) || !onDocsPage()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        docDrop.classList.add('is-over');
    });
    $('#view-docs').addEventListener('dragleave', (e) => {
        if (!e.relatedTarget || !$('#view-docs').contains(e.relatedTarget)) docDrop.classList.remove('is-over');
    });
    $('#view-docs').addEventListener('drop', (e) => {
        docDrop.classList.remove('is-over');
        if (!hasFiles(e) || !onDocsPage()) return;
        e.preventDefault();
        addDocFiles([...e.dataTransfer.files]);
    });
    // Thả file trượt ra ngoài vùng nhận: không để trình duyệt mở file thay cho trang quản lý
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => { if (hasFiles(e)) e.preventDefault(); });
    $('#docList').addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-doc-action]');
        if (!btn) return;
        const doc = state.docs.find(d => d.id === btn.dataset.id);
        if (!doc) return;
        if (btn.dataset.docAction === 'edit') editDoc(doc.id);
        if (btn.dataset.docAction === 'delete') {
            if (!confirm(`Xoá tài liệu "${doc.ten}"?`)) return;
            try {
                await api('DELETE', `/api/docs/${doc.id}`);
                if (state.editingDocId === doc.id) resetDocForm();
                toast('Đã xoá tài liệu', 'ok', 2000);
            } catch (err) {
                toast(err.message, 'danger');
            }
        }
    });
    $('#docList').addEventListener('change', async (e) => {
        const box = e.target.closest('input[data-doc-action="toggle"]');
        if (!box) return;
        try {
            await api('PATCH', `/api/docs/${box.dataset.id}`, { bat: box.checked });
        } catch (err) {
            box.checked = !box.checked;
            toast(err.message, 'danger');
        }
    });

    // Ghi nhớ đoạn chat: cập nhật ngay / tạo mới / xoá (kết quả về qua sự kiện "memory")
    $('#view-memory').addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-mem-action]');
        if (!btn) return;
        const chat = btn.dataset.chat;
        if (btn.dataset.memAction === 'delete') {
            if (!confirm(`Xoá ghi nhớ của "${chat}"? Lần sau AI sẽ tóm tắt lại từ đầu.`)) return;
            try {
                await api('DELETE', '/api/memory', { chat });
                toast('Đã xoá ghi nhớ', 'ok', 2000);
            } catch (err) {
                toast(err.message, 'danger');
            }
            return;
        }
        const xong = nutBan(btn);
        try {
            await api('POST', '/api/memory/refresh', { chat });
            toast(`Đã cập nhật ghi nhớ "${chat}"`, 'ok', 3000);
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            xong();
        }
    });

    // OpenRouter key
    $('#keyForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const input = $('#keyInput');
        const key = input.value.trim();
        if (!key) {
            toast('Dán API key vào ô trước đã', 'warn');
            return;
        }
        try {
            const { ai } = await api('PUT', '/api/openrouter/key', { key });
            input.value = '';
            state.ai = ai;
            renderStatus();
            toast('Đã lưu API key', 'ok');
        } catch (err) {
            toast(err.message, 'danger');
        }
    });
    $('#keyTest').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const out = $('#keyResult');
        btn.disabled = true;
        out.hidden = false;
        out.dataset.tone = 'warn';
        out.textContent = 'Đang gọi thử OpenRouter…';
        try {
            const result = await api('POST', '/api/openrouter/test', { model: field($('#settingsForm'), 'aiModel').value.trim() });
            out.dataset.tone = result.ok ? 'ok' : 'danger';
            out.textContent = result.ok
                ? `Kết nối thành công · model ${result.model} · ${result.latencyMs} ms`
                : `Lỗi: ${result.error}`;
        } catch (err) {
            out.dataset.tone = 'danger';
            out.textContent = `Lỗi: ${err.message}`;
        } finally {
            btn.disabled = false;
        }
    });
    $('#keyDelete').addEventListener('click', async () => {
        if (!state.ai?.hasKey) {
            toast('Chưa có key để xoá', 'warn');
            return;
        }
        if (!confirm('Xoá API key OpenRouter khỏi máy này?')) return;
        try {
            const { ai } = await api('DELETE', '/api/openrouter/key');
            state.ai = ai;
            renderStatus();
            $('#keyResult').hidden = true;
            toast('Đã xoá API key', 'ok');
        } catch (err) {
            toast(err.message, 'danger');
        }
    });

    // Cài đặt
    const settingsForm = $('#settingsForm');
    settingsForm.addEventListener('input', () => {
        state.settingsDirty = true;
        $('#saveState').textContent = 'Có thay đổi chưa lưu';
    });
    settingsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = settingsForm.querySelector('button[type="submit"]');
        btn.disabled = true;
        try {
            const { config, localAi } = await api('PUT', '/api/config', collectSettings());
            state.config = config;
            if (localAi) state.localAi = localAi;
            fillSettings(config);
            renderFilePriorityRules(true);
            renderLocalAi();
            renderStatus();
            toast('Đã lưu cài đặt — bot áp dụng ngay', 'ok');
        } catch (err) {
            $('#saveState').textContent = err.message;
            toast(err.message, 'danger', 6000);
        } finally {
            btn.disabled = false;
        }
    });

    // Thông báo trình duyệt
    $('#notifyBtn').addEventListener('click', async () => {
        try { await Notification.requestPermission(); } catch { /* bỏ qua */ }
        renderNotifyState();
    });
    $('#uiSound').checked = prefs.get('uiSound', true);
    $('#uiSound').addEventListener('change', (e) => {
        prefs.set('uiSound', e.target.checked);
        if (e.target.checked) playAlarm();
    });

    // Giao diện sáng / tối / tự động
    $('#themeSwitch')?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-theme-choice]');
        if (!btn) return;
        const choice = btn.dataset.themeChoice;
        prefs.set('theme', choice);
        applyTheme(choice);
    });

    // Lọc nhanh "Tin nhắn mới" & làm mới thống kê AI trên Tổng quan
    $('#ovMsgQuery')?.addEventListener('input', (e) => {
        state.ovMsgQuery = e.target.value;
        renderOverview();
    });
    $('#ovMsgMode')?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-ov-mode]');
        if (!btn) return;
        state.ovMsgMode = btn.dataset.ovMode;
        $$('#ovMsgMode button[data-ov-mode]').forEach(b => b.classList.toggle('is-active', b === btn));
        renderOverview();
    });
    $('#aiUsageRefresh')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
            state.aiUsage = await api('GET', '/api/ai/usage?days=14');
            renderAiUsage();
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            btn.disabled = false;
        }
    });
    $('#btnCheckNet')?.addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang kiểm tra…');
        try {
            const r = await api('POST', '/api/network/check');
            state.mang = r.mang || null;
            renderStatus();
            if (state.mang?.trangThai === 'online') {
                const hs = state.mang.nhipCho?.heSo != null && state.mang.nhipCho.muc !== 'chua_ro'
                    ? ` · hệ số chờ ${state.mang.nhipCho.heSo}x` : '';
                toast(`Kết nối Internet bình thường (${state.mang.doTreMs ?? 0} ms${hs})`, 'ok', 3500);
            } else {
                toast(state.mang?.lyDo || 'Vẫn chưa có kết nối Internet', 'warn', 4500);
            }
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    window.addEventListener('offline', () => api('POST', '/api/network/check').then((r) => { state.mang = r.mang; renderStatus(); }).catch(() => {}));
    window.addEventListener('online', () => api('POST', '/api/network/check').then((r) => { state.mang = r.mang; renderStatus(); }).catch(() => {}));

    $('#quizOverviewRefresh')?.addEventListener('click', (e) => refreshQuiz(e.currentTarget));
    $('#quizProfileRefresh')?.addEventListener('click', (e) => refreshQuiz(e.currentTarget));
    $('#quizProfileFilter')?.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-quiz-filter]');
        if (!btn) return;
        state.quizFilter = btn.dataset.quizFilter;
        renderQuiz();
    });
    $('#quizOpenProfileBtn')?.addEventListener('click', () => {
        showView('agent');
        setAgentTab('profile');
        loadQuiz();
    });
    document.addEventListener('click', (e) => {
        const lnSua = e.target.closest('button[data-loi-nhac-sua]');
        if (lnSua) {
            loiNhacDangSua.add(lnSua.dataset.loiNhacSua);
            renderQuiz();
            return;
        }
        const lnHuy = e.target.closest('button[data-loi-nhac-huy]');
        if (lnHuy) {
            loiNhacDangSua.delete(lnHuy.dataset.loiNhacHuy);
            renderQuiz();
            return;
        }
        const chip = e.target.closest('button[data-quiz-chon]');
        if (chip) {
            submitQuizAnswer(chip.dataset.quizId, { chon: chip.dataset.quizChon });
            return;
        }
        const stBtn = e.target.closest('button[data-quiz-state]');
        if (stBtn) {
            submitQuizAnswer(stBtn.dataset.quizId, { trangThai: stBtn.dataset.quizState });
        }
    });
    document.addEventListener('change', (e) => {
        const mm = e.target.closest('.loi-nhac-form input[name="maiMai"]');
        if (!mm) return;
        const het = mm.form.elements.hetHan;
        het.disabled = mm.checked;
        if (!mm.checked && !het.value) het.value = dateKey(new Date(Date.now() + 30 * 86400000));
    });
    document.addEventListener('submit', async (e) => {
        const ln = e.target.closest('form[data-loi-nhac-form]');
        if (!ln) return;
        e.preventDefault();
        const xong = nutBan(ln.querySelector('button[type="submit"]'), 'Đang lưu…');
        try {
            await api('PUT', `/api/ho-so/${ln.dataset.loiNhacForm}`, {
                noiDung: ln.elements.noiDung.value,
                hetHan: ln.elements.maiMai.checked ? null : (ln.elements.hetHan.value || null)
            });
            loiNhacDangSua.delete(ln.dataset.quiz);
            toast('Đã lưu lời nhắc', 'ok', 2000);
            await loadQuiz();
            if (!$('#agentProfilePane').hidden) loadHoSo();
        } catch (err) {
            xong();
            toast(err.message, 'danger', 6000);
        }
    });
    document.addEventListener('submit', (e) => {
        const form = e.target.closest('form[data-quiz-form]');
        if (!form) return;
        e.preventDefault();
        const val = field(form, 'val')?.value.trim() || '';
        if (!val) {
            toast('Hãy nhập câu trả lời trước khi lưu', 'warn');
            return;
        }
        submitQuizAnswer(form.dataset.quizForm, { tuNhap: val });
    });

    $('#localAiPauseBtn')?.addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang đổi…');
        try {
            const paused = !state.localAi?.manualPaused;
            const res = await api('POST', '/api/local-ai/pause', { paused });
            if (res.config) {
                state.config = res.config;
                if (!state.settingsDirty) fillSettings(res.config);
            }
            state.localAi = res.localAi;
            renderLocalAi();
            renderStatus();
            toast(paused ? 'Đã tạm dừng Bonsai (ưu tiên công việc khác)' : 'Đã cho phép Bonsai chạy lại', 'ok');
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    $('#localAiUnloadBtn')?.addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang trả…');
        try {
            const res = await api('POST', '/api/local-ai/unload', {});
            state.localAi = res.localAi;
            renderLocalAi();
            renderStatus();
            toast(res.unloaded ? 'Đã tắt llama-server và giải phóng VRAM' : 'llama-server hiện đang không chạy', 'ok');
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    $('#localAiDrainBtn')?.addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang chạy bù…');
        try {
            const res = await api('POST', '/api/local-ai/drain', {});
            state.localAi = res.localAi;
            renderLocalAi();
            renderStatus();
            toast(`Đã xử lý bù ${res.result?.ran || 0} tin thường`, 'ok');
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            xong();
        }
    });
    $('#localAiTestBtn')?.addEventListener('click', async (e) => {
        const xong = nutBan(e.currentTarget, 'Đang kiểm tra…');
        const box = $('#localAiTestResult');
        try {
            const res = await api('POST', '/api/local-ai/test', {});
            if (box) {
                box.hidden = false;
                box.dataset.tone = res.ok ? 'ok' : 'danger';
                box.textContent = res.ok
                    ? `OK (${res.latencyMs} ms) — ${res.model}: "${res.reply}"`
                    : `Không chạy được: ${res.error}`;
            }
        } catch (err) {
            if (box) {
                box.hidden = false;
                box.dataset.tone = 'danger';
                box.textContent = err.message;
            }
        } finally {
            xong();
        }
    });

    bindAgentEvents();
    bindSettingsExtras();
    bindFileEvents();
    bindQuarantineEvents();
    bindProactiveEvents();
    bindOnThiEvents();
}

/* ================= Dữ liệu thời gian thực ================= */
function renderDataPaths() {
    const p = state.paths;
    if (!p) return;
    const note = $('#settingsPathNote');
    if (note && p.config) {
        note.replaceChildren(
            'Lưu vào ',
            h('code', {}, p.config),
            ' và áp dụng ngay, không cần chạy lại bot.'
        );
    }
    const box = $('#backupDataPaths');
    if (box && p.home) {
        box.hidden = false;
        box.replaceChildren(
            'Thư mục dữ liệu (ZALOBOT_HOME): ',
            h('code', {}, p.home),
            ' (data: ',
            h('code', {}, p.data || ''),
            ', log: ',
            h('code', {}, p.logs || ''),
            ')'
        );
    }
}

async function loadState() {
    const data = await api('GET', '/api/state');
    Object.assign(state, {
        config: data.config,
        paths: data.paths || null,
        ai: data.ai,
        localAi: data.localAi || null,
        aiUsage: data.aiUsage || null,
        duLieuMang: data.duLieuMang || null,
        mang: data.mang || data.bot?.mang || null,
        bot: data.bot,
        tasks: data.tasks || [],
        messages: data.messages || [],
        alerts: data.alerts || [],
        docs: data.docs || [],
        memory: data.memory || { daCo: [], chuaCo: [] },
        kho: data.kho || null,
        khoFile: data.khoFile || null,
        cachLy: data.cachLy || null,
        daBoQua: data.daBoQua || 0,
        choDuyet: data.choDuyet || [],
        canPhanHoi: data.canPhanHoi || [],
        anDaXem: data.anDaXem || null,
        docBu: data.docBu || null,
        quiz: data.quiz || { cauHoi: [], choTraLoi: 0, daTraLoi: 0 },
        onThi: data.onThi || { baiThi: [], sapToi: 0 }
    });
    try { sessionStorage.removeItem('zb-reloaded'); } catch { /* bỏ qua */ }
    if (!state.settingsDirty) fillSettings(state.config);
    renderDataPaths();
    renderAll();
}

function connectEvents() {
    const source = new EventSource('/api/events');
    let opened = false;
    source.addEventListener('open', () => {
        setConnection(true);
        // Kết nối lại sau khi bot khởi động lại → tải lại toàn bộ dữ liệu
        if (opened) loadState().catch(err => toast(err.message, 'danger'));
        opened = true;
    });
    source.addEventListener('error', () => setConnection(false));

    const on = (name, handler) => source.addEventListener(name, (e) => {
        try { handler(JSON.parse(e.data)); } catch (err) { console.error(err); }
    });
    on('chat', (msg) => {
        state.messages.push(msg);
        if (state.messages.length > 300) state.messages.shift();
        renderOverview();
    });
    on('chat-update', (msg) => {
        const index = state.messages.findIndex(m => m.id === msg.id);
        if (index > -1) state.messages[index] = msg;
        renderOverview();
    });
    on('thu-hoi', (payload) => {
        const ds = Array.isArray(payload?.tin) ? payload.tin : [];
        if (!ds.length) return;
        let changed = false;
        for (const t of ds) {
            const m = state.messages.find(x => t.ma && x.maKho === t.ma);
            if (m && !m.thuHoi) {
                m.thuHoi = t.thuHoiLuc || Date.now();
                changed = true;
            }
        }
        if (changed) renderOverview();
        if ($('#view-files').classList.contains('is-active')) loadFiles();
    });
    on('thu-hoi-camdoc', () => {
        const thuhoiCk = field($('#msgSearchForm'), 'thuhoi')?.checked;
        if (thuhoiCk) loadCamDocRecalls(true);
    });
    on('alert', (alert) => {
        state.alerts.push(alert);
        renderOverview();
        notifyAlert(alert);
    });
    on('notice', notifyNotice);
    on('tasks', (tasks) => {
        state.tasks = tasks;
        renderTaskViews();
    });
    on('docs', (docs) => {
        state.docs = docs;
        renderDocs();
    });
    on('memory', (memory) => {
        state.memory = memory;
        renderMemory();
    });
    on('tro-ly', (e) => {
        const a = agent.asking;
        if (e.loai === 'bat-dau' && a && !a.phien && e.hoi === a.hoi) {
            a.phien = e.phien;                          // cuộc mới vừa được tạo cho câu hỏi của tab này
            if (!agent.sessionId) agent.sessionId = e.phien;
            return;
        }
        if (a && a.phien === e.phien) {
            if (e.loai === 'buoc') {
                a.dangChay = null;
                a.buoc.push(e.buoc);
                renderAgentLog({ scroll: true });
            } else if (e.loai === 'nghi') {
                if (!a.nghiTuLuc) a.nghiTuLuc = Date.now();
                a.trangThai = 'suy_nghi';
                a.dangChay = null;
                a.nghi += e.nghi;
                veChuSau();
            } else if (e.loai === 'chu') {
                if (a.nghiTuLuc) {
                    a.nghiMs += Date.now() - a.nghiTuLuc;
                    a.nghiTuLuc = 0;
                }
                a.trangThai = 'tra_loi';
                a.dangChay = null;
                a.chu += e.chu;
                veChuSau();
            } else if (e.loai === 'xoa-chu') {
                a.chu = '';
                veChuSau();
            }
            return;   // câu của tab này: kết quả về qua POST /api/agent/ask
        }
        // Câu hỏi từ tab khác / bản tin tự động: làm mới danh sách, đang xem cuộc đó thì tải lại
        if (e.loai === 'xong') {
            if (agent.loaded) loadSessions();
            if (e.phien === agent.sessionId) openSession(e.phien);
        }
    });
    on('tro-ly-trang-thai', (e) => {
        const a = agent.asking;
        if (!a || a.phien !== e.phien) return;
        if (e.trangThai === 'suy_nghi') {
            if (!a.nghiTuLuc) a.nghiTuLuc = Date.now();
            if (a.nghi && a.trangThai !== 'suy_nghi' && !a.nghi.endsWith('\n\n')) a.nghi += '\n\n';
            a.trangThai = 'suy_nghi';
            a.dangChay = null;
            if ('local' in e) a.localAi = !!e.local;
            veChuSau();
        } else if (e.trangThai === 'chay_lenh') {
            if (a.nghiTuLuc) {
                a.nghiMs += Date.now() - a.nghiTuLuc;
                a.nghiTuLuc = 0;
            }
            a.trangThai = 'chay_lenh';
            a.dangChay = { lenh: e.lenh, moTa: e.moTa };
            renderAgentLog({ scroll: true });
        } else if (e.trangThai === 'tra_loi') {
            if (a.nghiTuLuc) {
                a.nghiMs += Date.now() - a.nghiTuLuc;
                a.nghiTuLuc = 0;
            }
            a.trangThai = 'tra_loi';
            a.dangChay = null;
        }
    });
    on('tro-ly-hanh-dong', capNhatHanhDong);
    on('ho-so', () => { if (!$('#agentProfilePane').hidden) loadHoSo(); });
    on('quiz', (q) => {
        if (q) state.quiz = q;
        renderQuiz();
    });
    on('on-thi', (o) => {
        if (o) state.onThi = o;
        renderOnThi();
    });
    on('can-phan-hoi', (ds) => {
        state.canPhanHoi = ds || [];
        renderAttention();
    });
    on('kho-file', (k) => {
        state.khoFile = k;
        files.thongKe = k;
        if ($('#view-files').classList.contains('is-active')) loadFiles();
        else renderFiles();
    });
    on('cach-ly', (t) => {
        state.cachLy = t;
        if ($('#view-files').classList.contains('is-active')) loadQuarantine();
    });
    on('status', (bot) => {
        state.bot = bot;
        if (bot?.mang) state.mang = bot.mang;
        renderStatus();
    });
    on('mang', (mang) => {
        state.mang = mang;
        renderStatus();
    });
    on('ai', (ai) => {
        state.ai = ai;
        renderStatus();
    });
    on('local-ai', (la) => {
        state.localAi = la;
        renderLocalAi();
        renderStatus();
    });
    on('du-lieu-mang', (d) => {
        state.duLieuMang = d;
        renderDuLieuMang();
    });
    on('ai-usage', (usage) => {
        state.aiUsage = usage;
        renderAiUsage();
    });
    on('config', (config) => {
        state.config = config;
        if (!state.settingsDirty) fillSettings(config);
        renderAnDaXem();
    });
    on('an-da-xem', (s) => {
        state.anDaXem = s;
        renderAnDaXem();
    });
    on('doc-bu', (s) => {
        state.docBu = s;
        renderDocBu();
    });
}

function renderAll() {
    renderStatus();
    renderLocalAi();
    renderOverview();
    renderAiUsage();
    renderDuLieuMang();
    renderTaskViews();
    renderDocs();
    renderMemory();
    renderAgent();
    renderBlockList();
    renderFiles();
    renderAttention();
    renderQuiz();
    renderOnThi();
}

document.addEventListener('DOMContentLoaded', async () => {
    applyTheme(prefs.get('theme', 'auto'));
    bindEvents();
    bindImageModalEvents();
    showView(location.hash.slice(1) || 'overview');
    renderNotifyState();
    renderCalendar();
    try {
        await loadState();
    } catch (err) {
        toast(err.message, 'danger', 8000);
    }
    connectEvents();
    // Cập nhật "quá hạn", "hôm nay"... mỗi phút
    setInterval(renderAll, 60000);
});
