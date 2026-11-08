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
const isOverdue = (task) => task.status !== 'done' && !!task.due && parseDue(task.due) < new Date();

function formatDue(due) {
    if (!due) return 'Không hạn';
    const [datePart, timePart] = due.split('T');
    const [y, m, d] = datePart.split('-');
    const today = new Date();
    const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
    let label = `${d}/${m}${Number(y) !== today.getFullYear() ? `/${y}` : ''}`;
    if (datePart === dateKey(today)) label = 'Hôm nay';
    else if (datePart === dateKey(tomorrow)) label = 'Ngày mai';
    return timePart ? `${label} ${timePart}` : label;
}

function formatTime(ts) {
    const d = new Date(ts);
    const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return dateKey(d) === dateKey(new Date()) ? time : `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${time}`;
}

// localStorage chỉ dùng cho tuỳ chọn nhỏ của trình duyệt này (bật/tắt âm thanh trên trang)
const prefs = {
    get(key, fallback) {
        try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); }
        catch { return fallback; }
    },
    set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* bỏ qua */ }
    }
};

/* ================= Trạng thái ================= */
const startDay = new Date();
const state = {
    config: null,
    ai: null,
    bot: null,
    tasks: [],
    messages: [],
    alerts: [],
    docs: [],
    memory: { daCo: [], chuaCo: [] },
    calMonth: new Date(startDay.getFullYear(), startDay.getMonth(), 1),
    selectedDate: dateKey(startDay),
    taskFilter: 'open',
    taskSearch: '',
    editingId: null,
    editingDocId: null,
    pendingDocFiles: [],     // file dán / thả / chọn, chờ bấm "Lưu tài liệu": { id, file, ten, thumb }
    openDetails: new Set(),   // công việc đang mở "Chi tiết & nguồn" — giữ mở khi danh sách vẽ lại
    settingsDirty: false,
    kho: null,                // thống kê kho tin (src/kho.js)
    khoFile: null,            // thống kê kho file (src/khofile.js)
    daBoQua: 0,               // số tin của đoạn chat cấm đọc đã bỏ qua
    anDaXem: null,            // trạng thái chặn "đã xem" (src/andaxem.js)
    docBu: null,              // đọc bù khoảng vắng (src/docbu.js)
    choDuyet: [],             // đề xuất của trợ lý chờ duyệt
    canPhanHoi: []            // tin cần Chủ nhân phản hồi (src/bantin.js)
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
function toast(message, tone = 'info', ms = 4000) {
    const el = h('div', { class: `toast toast-${tone}`, role: 'status' }, message);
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
    toast(`🚨 ${alert.sender}: ${alert.content}`, 'danger', 10000);
    if (prefs.get('uiSound', true)) playAlarm();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
        try {
            new Notification(`🚨 Tin khẩn từ ${alert.sender}`, { body: alert.content.slice(0, 180), tag: alert.id });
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
        reminder: 'warn', cancelled: 'warn', 'need-file': 'info', merged: 'info', gap: 'warn', watch: 'warn', digest: 'ok', 'file-doc': 'ok',
        'an-da-xem': 'warn', 'thu-hoi': 'warn', 'lua-dao': 'danger', 'giai-tan': 'warn', 'doc-bu': 'ok'
    }[notice.kind] || 'ok';
    toast(text, tone, isReminder || ['gap', 'watch', 'an-da-xem', 'thu-hoi', 'lua-dao', 'giai-tan'].includes(notice.kind) ? 20000 : 10000);
    if ((isReminder || notice.kind === 'watch') && prefs.get('uiSound', true)) playChime();
    if (notice.kind === 'digest' && agent.loaded) loadSessions();
    if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
        try {
            new Notification(notice.title, { body: String(notice.body || '').slice(0, 180), tag: `${notice.kind}-${notice.taskId || notice.at}` });
        } catch { /* bỏ qua */ }
    }
}

/* ================= Hiển thị: trạng thái ================= */
function renderStatus() {
    const [label, tone] = BOT_STATES[state.bot?.state] || ['Không rõ', 'muted'];
    $('#botDot').dataset.tone = tone;
    $('#botText').textContent = label;
    $('#botText').title = state.bot?.detail || '';

    const ai = state.ai;
    let aiLabel = 'AI: tắt';
    let aiTone = 'muted';
    if (ai?.enabled && !ai.hasKey) { aiLabel = 'AI: chưa có API key'; aiTone = 'warn'; }
    else if (ai?.enabled && ai.lastError) { aiLabel = 'AI: có lỗi gần đây'; aiTone = 'danger'; }
    else if (ai?.enabled) { aiLabel = `AI: ${ai.model}`; aiTone = 'ok'; }
    $('#aiDot').dataset.tone = aiTone;
    $('#aiText').textContent = aiLabel;
    $('#aiText').title = ai?.lastError || '';

    const pill = $('#keyPill');
    pill.textContent = ai?.hasKey ? `Đã lưu: ${ai.maskedKey}${ai.keyFromEnv ? ' (từ .env)' : ''}` : 'Chưa có key';
    pill.dataset.tone = ai?.hasKey ? 'ok' : 'warn';

    renderBanner();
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
}

function setConnection(ok) {
    $('#connDot').dataset.tone = ok ? 'ok' : 'danger';
    $('#connText').textContent = ok ? 'Máy chủ: đã kết nối' : 'Máy chủ: mất kết nối, đang thử lại…';
}

/* ================= Hiển thị: tổng quan ================= */
const emptyItem = (text) => h('li', { class: 'empty' }, text);

function badge(text, cls = '') {
    return h('span', { class: `badge ${cls}` }, text);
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

function messageItem(msg) {
    return h('li', { class: `feed-item${msg.urgent ? ' is-urgent' : ''}`, title: msg.reason || '' },
        h('div', { class: 'feed-meta' },
            h('span', { class: 'feed-time' }, formatTime(msg.at)),
            h('strong', {}, msg.sender),
            msg.isGroup && msg.groupName && msg.groupName !== msg.sender && h('span', { class: 'muted' }, `· ${msg.groupName}`),
            msg.isTest && badge('Thử'),
            msg.urgent && badge(msg.alerted ? 'Đã báo động' : 'Khẩn', 'tone-danger'),
            msg.source === 'ai' && badge('AI', 'tone-ai'),
            msg.thuHoi && h('span', { class: 'badge tone-warn', title: `Người gửi thu hồi lúc ${formatTime(msg.thuHoi)} — đây là bản bot lưu lúc tin tới` }, '↩️ Đã thu hồi'),
            msg.luaDao && h('span', { class: 'badge tone-danger', title: msg.luaDao }, '⚠️ Nghi lừa đảo')),
        h('p', { class: `feed-text${msg.thuHoi ? ' is-recalled' : ''}` }, msg.content),
        msg.luaDao && h('p', { class: 'feed-reason' }, `⚠️ ${msg.luaDao}`),
        msg.urgent && msg.reason && h('p', { class: 'feed-reason' }, msg.reason));
}

function renderStats() {
    const today = dateKey(new Date());
    const isToday = (ts) => dateKey(new Date(ts)) === today;
    const open = state.tasks.filter(t => t.status !== 'done');
    $('#statMessages').textContent = state.messages.filter(m => isToday(m.at)).length;
    $('#statAlerts').textContent = state.alerts.filter(a => isToday(a.at)).length;
    $('#statOpen').textContent = open.length;
    $('#statOverdue').textContent = open.filter(isOverdue).length;
}

function renderOverview() {
    const now = new Date();
    $('#todayText').textContent = `${WEEKDAYS[now.getDay()]}, ${pad(now.getDate())}/${pad(now.getMonth() + 1)}/${now.getFullYear()}`;
    renderStats();

    const alerts = state.alerts.slice(-30).reverse();
    $('#alertList').replaceChildren(...(alerts.length ? alerts.map(alertItem) : [emptyItem('Chưa có cảnh báo nào')]));

    const messages = state.messages.slice(-60).reverse();
    $('#messageList').replaceChildren(...(messages.length
        ? messages.map(messageItem)
        : [emptyItem('Chưa có tin nhắn mới. Tin sẽ hiện ở đây ngay khi Zalo nhận được.')]));
}

function renderTestResult(decision) {
    const box = $('#testResult');
    let title;
    let tone;
    if (decision.alerted) { title = '🚨 Khẩn cấp — đã báo động'; tone = 'danger'; }
    else if (decision.urgent && decision.coolingDown) { title = '⏳ Khẩn cấp, nhưng đang trong thời gian giãn cách'; tone = 'warn'; }
    else if (decision.urgent && decision.outsideSchedule) { title = '🌙 Khẩn cấp, nhưng ngoài khung giờ cảnh báo'; tone = 'warn'; }
    else { title = '✅ Tin bình thường — không báo động'; tone = 'ok'; }

    box.dataset.tone = tone;
    // replaceChildren() biến null thành chữ "null" → lọc bỏ phần tử không có
    box.replaceChildren(...[
        h('strong', {}, title),
        decision.reason && h('p', {}, decision.reason),
        decision.luaDao && h('p', { class: 'tone-danger lua-dao-note' }, `⚠️ Nghi lừa đảo: ${decision.luaDao}`),
        h('p', { class: 'muted small' }, decision.source === 'ai' ? 'Quyết định bởi AI (OpenRouter)' : 'Quyết định bởi bộ lọc từ khóa / VIP'),
        decision.task && h('p', { class: 'small' }, `📌 Đã tạo công việc: ${decision.task.title} · ${formatDue(decision.task.due)}`)
    ].filter(Boolean));
    box.hidden = false;
}

/* ================= Hiển thị: công việc ================= */
// Nguồn của công việc do bot ghi lúc tạo (không do AI viết): đoạn chat, người gửi, giờ gửi, tin gốc
function sourceInfo(task) {
    const s = task.source || {};
    if (!s.type || s.type === 'manual') return null;
    const chat = s.chat || s.group || s.sender || '';
    const person = s.nguoiGui || (s.type === 'lich' ? s.sender : '');
    const kind = {
        zalo: '🤖 AI đọc tin',
        alert: '🚨 Cảnh báo khẩn',
        tro_ly: '✨ Trợ lý đề xuất, bạn đã duyệt',
        lich: s.kind === 'anh' ? '🖼️ Ảnh' : s.file ? `📎 File "${s.file}"` : '🗓️ Hội thoại'
    }[s.type] || '';
    const at = Number(s.luc) || Date.parse(task.createdAt);
    return {
        text: [kind, chat && `💬 ${chat}`, person && person !== chat && `👤 ${person}`, at && `🕒 ${formatTime(at)}`].filter(Boolean).join(' · '),
        quote: s.content || ''
    };
}

// Việc được nối "liên quan" (soanviec.js) còn tồn tại
const linkedTasks = (task) => (task.lienQuan || []).map(id => state.tasks.find(t => t.id === id)).filter(Boolean);

function detailsBlock(task) {
    const ct = task.chiTiet;
    const src = sourceInfo(task);
    const linked = linkedTasks(task);
    if (!ct && !src && !linked.length) return null;
    const row = (label, value) => (value ? [h('dt', {}, label), h('dd', {}, value)] : []);
    const bullets = (items, cls) => (items?.length ? h('ul', { class: cls }, items.map(x => h('li', {}, x))) : null);
    const sourceRows = [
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

function taskItem(task, compact = false) {
    const overdue = isOverdue(task);
    const check = h('input', { type: 'checkbox', class: 'task-check', 'aria-label': 'Đánh dấu đã xong', dataset: { action: 'toggle', id: task.id } });
    check.checked = task.status === 'done';
    const source = task.source || {};

    return h('li', { class: `task-item prio-${task.priority}${task.status === 'done' ? ' is-done' : ''}` },
        check,
        h('div', { class: 'task-body' },
            h('div', { class: 'task-title' }, task.title),
            h('div', { class: 'task-meta' },
                badge(overdue ? `Quá hạn · ${formatDue(task.due)}` : formatDue(task.due), overdue ? 'tone-danger' : ''),
                !compact && badge(PRIORITY_LABEL[task.priority] || task.priority, `prio-${task.priority}`),
                task.status === 'doing' && badge('Đang làm', 'tone-primary'),
                source.type === 'zalo' && h('span', { class: 'badge tone-ai', title: source.content || '' }, `🤖 Zalo · ${source.sender || ''}`),
                source.type === 'alert' && h('span', { class: 'badge tone-danger', title: source.content || '' }, `🚨 ${source.sender || ''}`),
                source.type === 'lich' && h('span', { class: 'badge tone-ai', title: source.content || '' },
                    `${source.kind === 'anh' ? '🖼️ Ảnh' : source.file ? `📎 ${source.file}` : '🗓️ Zalo'}${source.sender ? ` · ${source.sender}` : ''}`),
                source.type === 'tro_ly' && h('span', { class: 'badge tone-ai', title: source.content || '' }, `✨ Trợ lý${source.chat ? ` · ${source.chat}` : ''}`),
                source.isTest && badge('Thử'),
                !compact && linkedTasks(task).length ? badge(`🔗 ${linkedTasks(task).length} việc liên quan`) : null),
            !compact && task.note && h('p', { class: 'task-note' }, task.note),
            !compact && detailsBlock(task)),
        h('div', { class: 'task-actions' },
            !compact && h('button', {
                type: 'button', class: 'icon-btn',
                title: task.chiTiet ? 'Soạn lại chi tiết bằng AI (đọc lại hội thoại + tài liệu)' : 'Soạn chi tiết bằng AI (việc cần làm, thông tin từ tài liệu)',
                'aria-label': 'Soạn chi tiết bằng AI', dataset: { action: 'details', id: task.id }
            }, '✨'),
            h('button', { type: 'button', class: 'icon-btn', title: 'Sửa', 'aria-label': 'Sửa', dataset: { action: 'edit', id: task.id } }, '✎'),
            h('button', { type: 'button', class: 'icon-btn danger', title: 'Xoá', 'aria-label': 'Xoá', dataset: { action: 'delete', id: task.id } }, '✕')));
}

function sortTasks(list) {
    const dueValue = (t) => (t.due ? parseDue(t.due).getTime() : Number.POSITIVE_INFINITY);
    return list.sort((a, b) =>
        (a.status === 'done') - (b.status === 'done')
        || (dueValue(a) === dueValue(b) ? 0 : dueValue(a) < dueValue(b) ? -1 : 1)
        || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
        || String(b.createdAt).localeCompare(String(a.createdAt)));
}

function renderTasks() {
    const today = dateKey(new Date());
    const query = state.taskSearch.trim().toLowerCase();
    let list = state.tasks.filter(t => {
        switch (state.taskFilter) {
            case 'open': return t.status !== 'done';
            case 'today': return dueDay(t.due) === today;
            case 'overdue': return isOverdue(t);
            case 'done': return t.status === 'done';
            default: return true;
        }
    });
    if (query) {
        list = list.filter(t => `${t.title} ${t.note} ${t.source?.sender || ''} ${t.source?.chat || ''} ${t.chiTiet?.tomTat || ''} ${(t.chiTiet?.canLam || []).join(' ')}`
            .toLowerCase().includes(query));
    }
    const emptyText = query ? 'Không tìm thấy việc nào' : {
        open: 'Không còn việc nào chưa xong 🎉',
        today: 'Hôm nay không có việc nào',
        overdue: 'Không có việc quá hạn',
        done: 'Chưa có việc nào xong',
        all: 'Chưa có công việc. Bấm "+ Thêm việc" để tạo.'
    }[state.taskFilter];

    $('#taskList').replaceChildren(...(list.length ? sortTasks(list).map(t => taskItem(t)) : [emptyItem(emptyText)]));
    $$('#taskFilter button').forEach(b => b.classList.toggle('is-active', b.dataset.filter === state.taskFilter));
}

function renderTaskBadge() {
    const count = state.tasks.filter(t => t.status !== 'done').length;
    const el = $('#taskCount');
    el.textContent = count;
    el.hidden = count === 0;
}

function openTaskForm(task = null, presetDate = null) {
    const form = $('#taskForm');
    state.editingId = task?.id || null;
    $('#taskFormTitle').textContent = task ? 'Sửa công việc' : 'Thêm công việc';
    const [datePart, timePart] = (task?.due || '').split('T');
    field(form, 'title').value = task?.title || '';
    field(form, 'note').value = task?.note || '';
    field(form, 'date').value = datePart || presetDate || '';
    field(form, 'time').value = timePart || '';
    field(form, 'priority').value = task?.priority || 'medium';
    field(form, 'status').value = task?.status || 'todo';
    form.hidden = false;
    showView('tasks');
    field(form, 'title').focus();
}

function closeTaskForm() {
    $('#taskForm').hidden = true;
    $('#taskForm').reset();
    state.editingId = null;
}

function upsertTask(task) {
    if (!task) return;
    const index = state.tasks.findIndex(t => t.id === task.id);
    if (index === -1) state.tasks.push(task);
    else state.tasks[index] = task;
    renderTaskViews();
}

function removeTask(id) {
    state.tasks = state.tasks.filter(t => t.id !== id);
    renderTaskViews();
}

function renderTaskViews() {
    renderTaskBadge();
    renderStats();
    renderCalendar();
    renderTasks();
    renderMemory();
}

/* ================= Hiển thị: lịch ================= */
function tasksByDay() {
    const map = new Map();
    for (const task of state.tasks) {
        const day = dueDay(task.due);
        if (!day) continue;
        if (!map.has(day)) map.set(day, []);
        map.get(day).push(task);
    }
    for (const list of map.values()) sortTasks(list);
    return map;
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
                    class: `chip prio-${t.priority}${t.status === 'done' ? ' is-done' : ''}`,
                    title: t.title
                }, `${t.due.includes('T') ? `${t.due.slice(11)} ` : ''}${t.title}`)),
                dayTasks.length > 3 && h('span', { class: 'chip more' }, `+${dayTasks.length - 3} việc`)),
            dayTasks.length > 0 && h('span', { class: 'cal-dots' }, dayTasks.slice(0, 4).map(t => h('i', { class: `prio-${t.priority}` })))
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
    $('#dayTasks').replaceChildren(...(list.length ? list.map(t => taskItem(t, true)) : [emptyItem('Không có việc nào trong ngày này')]));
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
                h('button', { type: 'button', class: 'icon-btn', title: 'Xem / sửa nội dung', 'aria-label': 'Sửa', dataset: { docAction: 'edit', id: doc.id } }, '✎'),
                h('button', { type: 'button', class: 'icon-btn danger', title: 'Xoá', 'aria-label': 'Xoá', dataset: { docAction: 'delete', id: doc.id } }, '✕'))),
        h('div', { class: 'task-meta' },
            doc.dungCho?.congViec ? badge('Soạn công việc', 'tone-primary') : null,
            doc.dungCho?.khanCap ? badge('Xét tin khẩn', 'tone-danger') : null,
            !doc.dungCho?.congViec && !doc.dungCho?.khanCap ? badge('Chưa chọn dùng cho việc gì') : null,
            badge(`${doc.soKyTu.toLocaleString('vi-VN')} ký tự`),
            doc.nguon?.file ? badge(`📎 ${doc.nguon.file}`) : null,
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
    const viecMo = state.tasks.filter(t => t.status !== 'done' && chatOfTask(t) === g.chat);
    return h('li', { class: 'doc-item' },
        h('div', { class: 'doc-head' },
            h('strong', {}, g.chat),
            h('div', { class: 'task-actions' },
                h('button', { type: 'button', class: 'icon-btn', title: 'Cập nhật ngay bằng các tin mới', 'aria-label': 'Cập nhật ghi nhớ', dataset: { memAction: 'refresh', chat: g.chat } }, '↻'),
                h('button', { type: 'button', class: 'icon-btn danger', title: 'Xoá ghi nhớ (lần sau AI tóm tắt lại từ đầu)', 'aria-label': 'Xoá ghi nhớ', dataset: { memAction: 'delete', chat: g.chat } }, '✕'))),
        h('div', { class: 'task-meta' },
            badge(`Cập nhật ${formatTime(Date.parse(g.capNhatLuc))}`),
            badge(`${g.soLan} lần · ${g.soTin} tin`),
            viecMo.length ? badge(`${viecMo.length} việc đang mở`, 'tone-primary') : null),
        g.tomTat ? h('p', { class: 'ct-summary' }, g.tomTat) : null,
        g.dangMo?.length ? h('div', {}, h('span', { class: 'ct-label' }, 'Đang mở'), h('ul', { class: 'ct-steps' }, g.dangMo.map(x => h('li', {}, x)))) : null,
        g.luuY ? h('p', { class: 'ct-warn small' }, `⚠ Lưu ý khi xét tin khẩn: ${g.luuY}`) : null,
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
const DOC_FILE_EXT = /\.(txt|csv|md|json|log|pdf|docx|xlsx|pptx|png|jpe?g|webp|bmp)$/i;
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
        p.thumb ? h('img', { src: p.thumb, alt: '' }) : h('span', { class: 'file-icon', 'aria-hidden': 'true' }, '📄'),
        h('span', { class: 'file-name', title: p.file.name }, p.ten || p.file.name),
        h('span', { class: 'muted small' }, formatSize(p.file.size)),
        h('button', { type: 'button', class: 'icon-btn', title: 'Bỏ file này', 'aria-label': `Bỏ ${p.file.name}`, dataset: { fileId: p.id } }, '✕'))));
}

/* ================= Trợ lý ================= */
const agent = {
    tab: 'chat',
    sessions: [],
    sessionId: null,      // cuộc đang xem (null = cuộc mới, tạo khi gửi câu đầu)
    session: null,        // { id, tieuDe, luot: [...] }
    actions: new Map(),   // mã → hành động đề xuất của cuộc đang xem
    asking: null,         // câu đang chờ trả lời: { phien, hoi, buoc: [] }
    loaded: false,
    chatsAt: 0            // lúc tải danh sách đoạn chat (gợi ý ô nhập)
};

const SOURCE_ICON = { T: '💬', V: '📌', TL: '📄', F: '📎' };
const SOURCE_CODE = /^(T|V|TL|F):[\w-]{1,40}$/;
const ACTION_ICON = { tao_viec: '➕', sua_viec: '✏️', xong_viec: '✅', them_tai_lieu: '📥', sap_xep_file: '🗂️', theo_doi: '🔔' };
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
    for (const m of text.matchAll(/\*\*([^*\n]+)\*\*|\[(T|V|TL|F):([\w-]+)\]/g)) {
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

// Mỗi mã nguồn lệnh đã thật sự trả → nút số [1], [2]...; mã AI tự đặt (không có trong kết quả tra) → [?]
function citeFactory(luot) {
    const nums = new Map();
    const cite = (code) => {
        const info = luot.nguon?.[code];
        if (!info) return h('span', { class: 'cite-bad', title: `${code}: AI ghi mã này nhưng nó không có trong kết quả tra — có thể AI tự đặt` }, '[?]');
        if (!nums.has(code)) nums.set(code, nums.size + 1);
        return h('button', { type: 'button', class: 'cite', title: `${SOURCE_ICON[code.split(':')[0]] || ''} ${info.nhan}`, dataset: { source: code } }, String(nums.get(code)));
    };
    return { cite, nums };
}

function stepsView(buoc) {
    return h('details', { class: 'steps' },
        h('summary', {}, `🔎 Đã tra ${buoc.length} bước${buoc.some(b => !b.ok) ? ' · có bước lỗi' : ''}`),
        h('ol', {}, buoc.map(b => h('li', { class: b.ok ? null : 'is-bad' }, b.moTa || b.lenh, b.tomTat ? h('span', { class: 'step-note' }, b.tomTat) : null))));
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
            h('span', { class: 'action-title' }, `${ACTION_ICON[a.loai] || '•'} ${a.moTa}`),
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
        h('span', { class: 'turn-avatar', 'aria-hidden': 'true' }, icon),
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
            ? h('div', { class: 'turn-banner' }, String(luot.hoi || '').replace(/^📰\s*/, ''))
            : h('div', { class: 'turn-q' }, luot.hoi),
        h('article', { class: 'turn-a' },
            turnHead(banTin ? 'Bản tin' : 'Trợ lý', banTin ? '📰' : '✨', meta),
            luot.buoc?.length ? stepsView(luot.buoc) : null,
            answer,
            acts.length ? h('ul', { class: 'action-list' }, acts.map(actionCard)) : null,
            nums.size ? h('details', { class: 'sources' },
                h('summary', {}, `📚 Nguồn · ${nums.size}`),
                h('ol', { class: 'source-list' }, [...nums].map(([code, n]) => h('li', {},
                    h('button', { type: 'button', dataset: { source: code } },
                        h('span', { class: 'source-num' }, String(n)),
                        h('span', { class: 'source-label' }, `${SOURCE_ICON[code.split(':')[0]] || ''} ${luot.nguon[code].nhan}`)))))) : null));
}

function askingView(a) {
    return h('div', { class: 'turn' },
        h('div', { class: 'turn-q' }, a.hoi),
        h('article', { class: 'turn-a is-thinking' },
            turnHead('Trợ lý', '✨'),
            a.buoc.length ? h('ul', { class: 'live-steps' }, a.buoc.map(b => h('li', { class: b.ok ? null : 'is-bad' }, `${b.ok ? '✓' : '⚠'} ${b.moTa || b.lenh}`))) : null,
            h('span', { class: 'thinking' }, h('i'), h('i'), h('i'), a.buoc.length ? ' Đang tra tiếp…' : ' Đang đọc câu hỏi…')));
}

function renderAgentLog({ scroll = false } = {}) {
    const log = $('#agentLog');
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
    const luot = agent.session?.luot || [];
    const a = agent.asking && agent.asking.phien === agent.sessionId ? agent.asking : null;
    const items = luot.map(turnView);
    if (a) items.push(askingView(a));
    if (!items.length) {
        items.push(h('div', { class: 'agent-empty' },
            h('span', { class: 'agent-empty-icon', 'aria-hidden': 'true' }, '✨'),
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
                h('span', { class: 'session-icon', 'aria-hidden': 'true' }, s.laBanTin ? '📰' : '💬'),
                h('span', { class: 'session-text' },
                    h('strong', {}, String(s.tieuDe || '').replace(/^📰\s*/, '')),
                    h('span', {}, `${formatTime(s.capNhatLuc)} · ${s.soLuot} câu`))),
            h('button', { type: 'button', class: 'icon-btn danger', title: 'Xoá cuộc trò chuyện', 'aria-label': `Xoá cuộc trò chuyện ${s.tieuDe}`, dataset: { sessionDelete: s.id } }, '✕')))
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
    $$('#agentTabs button').forEach(b => b.classList.toggle('is-active', b.dataset.tab === tab));
    if (tab === 'search') loadChats();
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

function setAskBusy(busy) {
    const btn = $('#agentSend');
    btn.disabled = busy;
    btn.replaceChildren(...(busy ? ['Đang trả lời…'] : ['Gửi ', h('span', { 'aria-hidden': 'true' }, '➤')]));
}

async function askAgent(question) {
    const hoi = String(question || '').trim();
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
    agent.asking = { phien: agent.sessionId, hoi, buoc: [] };
    setAskBusy(true);
    renderAgent({ scroll: true });
    try {
        const kq = await api('POST', '/api/agent/ask', { cau_hoi: hoi, ...(agent.sessionId ? { phien: agent.sessionId } : {}) });
        const dangXemCuocMoi = !agent.sessionId || agent.sessionId === agent.asking?.phien;
        agent.asking = null;
        if (dangXemCuocMoi || agent.sessionId === kq.phienId) await openSession(kq.phienId);
        else toast('Trợ lý đã trả lời trong một cuộc khác — mở ở danh sách bên trái', 'info', 5000);
        loadSessions();
    } catch (err) {
        agent.asking = null;
        if (!box.value.trim()) box.value = hoi;   // trả câu hỏi lại ô nhập để hỏi lại
        renderAgent();
        toast(err.message, 'danger', 8000);
    } finally {
        setAskBusy(false);
    }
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
            t.biCat ? badge('Xem trước bị cắt') : null,
            t.fileTen ? badge(`📎 ${t.fileTen}`) : null,
            t.thuHoiLuc ? h('span', { class: 'badge tone-warn', title: `Người gửi thu hồi lúc ${formatTime(t.thuHoiLuc)} — đây là bản bot lưu lúc tin tới` }, '↩️ Đã thu hồi') : null,
            t.luaDao ? h('span', { class: 'badge tone-danger', title: t.luaDao }, '⚠️ Nghi lừa đảo') : null,
            t.nguon && t.nguon !== 'zalo' ? badge({ log: 'Nạp từ log', doc_bu: '📥 Đọc bù' }[t.nguon] || 'Nạp từ lịch sử') : null),
        h('p', { class: `feed-text${t.thuHoiLuc ? ' is-recalled' : ''}` }, t.noiDung),
        t.luaDao ? h('p', { class: 'feed-reason' }, `⚠️ ${t.luaDao}`) : null,
        h('div', { class: 'feed-actions' },
            h('button', { type: 'button', class: 'link-btn', dataset: { source: `T:${t.ma}` } }, 'Xem ngữ cảnh'),
            h('button', { type: 'button', class: 'link-btn', dataset: { askMa: t.ma, askChat: t.doanChat, askLuc: formatTime(t.luc) } }, 'Hỏi trợ lý về tin này')));
}

async function searchMessages(form) {
    const p = new URLSearchParams();
    for (const k of ['chat', 'nguoi', 'q', 'tu', 'den']) {
        const v = field(form, k).value.trim();
        if (v) p.set(k, v);
    }
    if (field(form, 'order').value === 'old') p.set('order', 'old');
    if (field(form, 'khan').checked) p.set('khan', '1');
    p.set('limit', '200');
    const info = $('#msgSearchInfo');
    const list = $('#msgSearchList');
    info.textContent = 'Đang tìm…';
    try {
        const r = await api('GET', `/api/messages?${p}`);
        if (r.doanChatKhop && !r.doanChatKhop.length) {
            info.textContent = `Không có đoạn chat nào tên giống "${p.get('chat')}"`;
            list.replaceChildren(emptyItem('Thử tên khác — gõ vài chữ đầu, không dấu cũng được'));
            return;
        }
        const chats = (r.doanChatKhop || []).map(c => c.ten);
        info.textContent = `${Number(r.tong).toLocaleString('vi-VN')} tin${r.tong > r.tin.length ? ` (hiện ${r.tin.length})` : ''}${chats.length ? ` · trong ${chats.join(', ')}` : ''}`;
        list.replaceChildren(...(r.tin.length ? r.tin.map(storedMessageItem) : [emptyItem('Không có tin nào khớp')]));
    } catch (err) {
        info.textContent = err.message;
        toast(err.message, 'danger');
    }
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
            body.replaceChildren(
                h('p', { class: 'muted small' }, `${q.goc.laNhom ? 'Nhóm' : 'Chat riêng'} · ${q.goc.doanChat}`),
                h('ul', { class: 'ctx-list' }, [...q.truoc, q.goc, ...q.sau].map(t => h('li', { class: `ctx-item${t.ma === q.goc.ma ? ' is-focus' : ''}` },
                    h('div', { class: 'feed-meta' },
                        h('span', { class: 'feed-time' }, formatTime(t.luc)),
                        h('strong', {}, t.nguoiGui || '?'),
                        t.khan ? badge('Khẩn', 'tone-danger') : null,
                        t.fileTen ? badge(`📎 ${t.fileTen}`) : null),
                    h('p', {}, t.noiDung)))),
                h('p', { class: 'muted small' }, 'Bot chỉ có tin nó thấy lúc đang chạy; tin đọc từ thanh bên Zalo có thể bị cắt "…".'));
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
            body.replaceChildren(
                h('ul', { class: 'doc-list' }, (() => { const it = fileItem(f); it.querySelector('details')?.remove(); return it; })()),
                f.xemTruoc ? h('pre', { class: 'doc-preview tall' }, `${f.xemTruoc}${f.soKyTu > f.xemTruoc.length ? '\n…' : ''}`) : h('p', { class: 'muted small' }, f.lyDo || 'File chưa có chữ'),
                h('div', {}, h('button', { type: 'button', class: 'btn', dataset: { gotoFile: f.ten } }, 'Mở trang Kho file')));
        } else if (r.loai === 'tai_lieu') {
            const d = r.doc;
            body.replaceChildren(
                h('strong', {}, d.ten),
                h('div', { class: 'task-meta' }, badge(`${Number(d.soKyTu).toLocaleString('vi-VN')} ký tự`), d.nguon?.file ? badge(`📎 ${d.nguon.file}`) : null, d.bat ? null : badge('Đang tắt')),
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
        askAgent(field(e.currentTarget, 'q').value);
    });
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
        searchMessages(e.currentTarget);
    });

    // Duyệt / Bỏ đề xuất (thẻ trong hội thoại và thẻ "Chờ bạn duyệt")
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-action-id]');
        if (!btn) return;
        const duyet = btn.dataset.duyet === '1';
        const card = btn.closest('.action-card');
        const buttons = card ? [...card.querySelectorAll('button')] : [btn];
        buttons.forEach(b => { b.disabled = true; });
        const tich = card ? [...card.querySelectorAll('input[data-chon]')] : [];
        const chon = tich.filter(x => x.checked).map(x => Number(x.dataset.chon));
        if (duyet && tich.length && !chon.length) {
            toast('Chưa tích file nào — tích ít nhất một file, hoặc bấm Bỏ', 'warn');
            return;
        }
        try {
            const { hanhDong } = await api('POST', `/api/agent/actions/${btn.dataset.actionId}`, { duyet, ...(tich.length ? { chon } : {}) });
            capNhatHanhDong(hanhDong);
            if (!duyet) toast('Đã bỏ đề xuất', 'info', 2500);
            else if (hanhDong.trangThai === 'da_lam') toast(`✅ ${hanhDong.ketQua}`, 'ok', 5000);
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
            h('div', { class: 'task-body' }, h('div', { class: 'task-title' }, `🚫 ${ten}`)),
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
        loadChats();
    }
    if (name === 'files') {
        loadFiles();
        loadChats();
    }
}

/* ================= Kho file ================= */
const files = { list: [], tong: 0, thongKe: null, loaded: false, timer: null, open: new Set(), daLam: new Map() };
const FILE_SOURCE = { zalo: '📥 Tải từ Zalo', anh_zalo: '🖼️ Ảnh trong tin', tha_tay: '📤 Thả vào hộp file', tai_lieu: '📄 Tài liệu', quet: '📁 Có sẵn' };
const FILE_STATE = { cho: ['Đang chờ đọc', 'tone-warn'], cho_ai: ['Chờ lượt AI', 'tone-warn'], khong_chu: ['Không có chữ', ''], bo_qua: ['Không đọc', ''], loi: ['Đọc lỗi', 'tone-danger'] };
const fileIcon = (f) => (/^(png|jpe?g|webp|bmp|gif)$/.test(f.duoi) ? '🖼️' : f.duoi === 'pdf' ? '📕' : /^docx?$/.test(f.duoi) ? '📘' : /^(xlsx?|csv)$/.test(f.duoi) ? '📗' : /^pptx?$/.test(f.duoi) ? '📙' : '📄');

function fileItem(f) {
    const [stLabel, stTone] = FILE_STATE[f.trangThai] || [];
    const details = h('details', { dataset: { fileText: f.ma } }, h('summary', {}, `Xem chữ trích (${Number(f.soKyTu || 0).toLocaleString('vi-VN')} ký tự)`), h('pre', { class: 'doc-preview tall' }, 'Đang tải…'));
    details.open = files.open.has(f.ma);
    return h('li', { class: 'doc-item file-item' },
        h('div', { class: 'doc-head' },
            h('strong', { class: 'file-title', title: f.duong }, `${fileIcon(f)} ${f.ten}`),
            h('div', { class: 'task-actions' },
                h('button', { type: 'button', class: 'icon-btn', title: 'Hỏi trợ lý về file này', 'aria-label': 'Hỏi trợ lý về file này', dataset: { fileAct: 'ask', id: f.ma, ten: f.ten } }, '✨'),
                f.soKyTu ? h('button', { type: 'button', class: 'icon-btn', title: 'Thêm làm tài liệu cho AI', 'aria-label': 'Thêm làm tài liệu cho AI', dataset: { fileAct: 'doc', id: f.ma } }, '➕') : null,
                h('button', { type: 'button', class: 'icon-btn', title: 'Mở thư mục chứa file (Explorer)', 'aria-label': 'Mở thư mục chứa file', dataset: { fileAct: 'reveal', id: f.ma } }, '📂'),
                h('button', { type: 'button', class: 'icon-btn', title: 'Đọc lại file (trích chữ + tóm tắt lại)', 'aria-label': 'Đọc lại file', dataset: { fileAct: 'reread', id: f.ma } }, '↻'))),
        h('div', { class: 'task-meta' },
            badge(FILE_SOURCE[f.nguon] || f.nguon),
            badge(`📁 ${f.duong.startsWith('files/') ? (ganFiles(f.duong).split('/').slice(0, -1).join('/') || 'files') : 'tai_lieu'}`),
            f.doanChat ? badge(`💬 ${f.doanChat}`, 'tone-primary') : null,
            f.nguoiGui && f.nguoiGui !== f.doanChat ? badge(`👤 ${f.nguoiGui}`) : null,
            h('span', { class: 'muted small' }, `${formatTime(f.nhanLuc)} · ${formatSize(f.kichThuoc || 0)}`),
            f.loai ? badge(f.loai, 'tone-ai') : null,
            f.chuDe ? badge(f.chuDe, 'tone-ai') : null,
            stLabel ? badge(stLabel, stTone) : null),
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

function renderFiles() {
    renderFilePending();
    const t = files.thongKe || state.khoFile;
    $('#fileStats').textContent = t
        ? `${t.tong} file · ${t.xong} đã đọc${t.cho ? ` · ${t.cho} đang chờ` : ''}${t.loi ? ` · ${t.loi} lỗi` : ''} · còn ${t.luotAIConLai} lượt AI trong giờ này${t.batKhoFile === false ? ' · kho file đang tắt (Cài đặt)' : ''}`
        : '';
    const count = $('#fileCount');
    count.textContent = t?.tong || 0;
    count.hidden = !t?.tong;
    if (!files.loaded) return;
    $('#fileInfo').textContent = files.tong > files.list.length ? `Hiện ${files.list.length} / ${files.tong} file` : `${files.tong} file`;
    $('#fileList').replaceChildren(...(files.list.length
        ? files.list.map(fileItem)
        : [emptyItem('Chưa có file nào khớp. File tải từ Zalo (khi đoạn chat đang mở), ảnh trong tin và file bạn thả vào data/hop_file sẽ hiện ở đây.')]));
    for (const d of $$('#fileList details[open]')) loadFileText(d);
}

async function loadFiles() {
    const form = $('#fileSearch');
    const p = new URLSearchParams();
    for (const k of ['q', 'chat', 'nguon', 'tt']) {
        const v = field(form, k).value.trim();
        if (v) p.set(k, v);
    }
    p.set('limit', '200');
    try {
        const r = await api('GET', `/api/files?${p}`);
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
        loadFiles();
    });
    form.addEventListener('input', () => {
        clearTimeout(files.timer);
        files.timer = setTimeout(loadFiles, 350);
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
    $('#filesRescan').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Đang quét…';
        try {
            const r = await api('POST', '/api/files/rescan');
            toast(`Quét xong: thêm ${r.them}, đổi ${r.doi}, bỏ ${r.bo} · đã đọc ${r.daDoc} file`, 'ok', 5000);
            await loadFiles();
        } catch (err) {
            toast(err.message, 'danger');
        } finally {
            btn.disabled = false;
            btn.textContent = 'Quét lại';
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
                    h('div', { class: 'task-title' }, `🔔 “${r.tuKhoa}”`),
                    h('div', { class: 'task-meta' }, badge(r.doanChat ? `💬 ${r.doanChat}` : 'Mọi đoạn chat'))),
                h('div', { class: 'task-actions' }, h('button', { type: 'button', class: 'icon-btn danger', title: 'Xoá quy tắc', 'aria-label': `Xoá theo dõi ${r.tuKhoa}`, dataset: { watchRemove: r.id } }, '✕')));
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
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = '📰 Đang soạn…';
        try {
            const { phienId } = await api('POST', '/api/digest', {});
            await loadSessions();
            openSession(phienId);
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            btn.disabled = false;
            btn.textContent = '📰 Bản tin ngay';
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
    check('aiUuTienRe', config.ai?.uuTienRe !== false);
    check('aiKhongLuu', config.ai?.khongLuuDuLieu !== false);
    const gh = config.anDaXem?.docBuGioiHan || {};
    set('docBuSoNgay', gh.soNgay ?? 0);
    set('docBuSoChat', gh.soChat ?? 0);
    set('docBuSoTin', gh.soTinMoiChat ?? 0);
    set('docBuAnh', gh.anhMoiChat ?? 0);
    set('docBuFile', gh.fileMoiChat ?? 0);
    check('taskDetails', config.taskDetails?.enabled !== false);
    check('mergeDuplicates', config.taskDetails?.mergeDuplicates !== false);
    check('chatMemory', config.chatMemory?.enabled !== false);
    check('troLyEnabled', config.troLy?.enabled !== false);
    set('troLyModel', config.troLy?.model);
    set('troLyMaxBuoc', config.troLy?.maxBuoc ?? 8);
    set('troLyMaxChiPhi', config.troLy?.maxChiPhiMoiCau ?? 0.02);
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
            uuTienRe: checked('aiUuTienRe'),
            khongLuuDuLieu: checked('aiKhongLuu')
        },
        taskDetails: { enabled: checked('taskDetails'), mergeDuplicates: checked('mergeDuplicates') },
        chatMemory: { enabled: checked('chatMemory') },
        troLy: {
            enabled: checked('troLyEnabled'),
            model: field(form, 'troLyModel').value.trim(),
            maxBuoc: num('troLyMaxBuoc'),
            maxChiPhiMoiCau: num('troLyMaxChiPhi')
        },
        kho: { giuNgay: num('khoGiuNgay') },
        banTin: { enabled: checked('banTinEnabled'), sang: (field(form, 'banTinSang').value || '07:00').slice(0, 5), toi: (field(form, 'banTinToi').value || '21:30').slice(0, 5) },
        canPhanHoi: { enabled: checked('canPhanHoiEnabled'), gioCho: num('canPhanHoiGio'), tenCuaToi: lines('tenCuaToi') },
        anDaXem: {
            enabled: checked('anDaXem'), anSoanTin: checked('anSoanTin'), tuMoChat: checked('tuMoChat'), docBu: checked('docBu'),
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
            kq ? `Lần gần nhất (${formatTime(kq.luc)}): ${kq.soTin} tin từ ${kq.soChat} đoạn chat${kq.dungVi ? ` — dừng sớm: ${kq.dungVi}` : ''}.` : '',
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
    $$('.nav-item').forEach(btn => btn.addEventListener('click', () => showView(btn.dataset.view)));
    window.addEventListener('hashchange', () => showView(location.hash.slice(1)));
    document.addEventListener('pointerdown', ensureAudio, { once: true });

    // Thử bộ lọc
    $('#testForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const btn = form.querySelector('button[type="submit"]');
        btn.disabled = true;
        btn.textContent = 'Đang phân tích…';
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
            btn.disabled = false;
            btn.textContent = 'Phân tích';
        }
    });

    // Lịch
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
    $('#taskForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const date = field(form, 'date').value;
        const time = field(form, 'time').value;
        if (time && !date) {
            toast('Hãy chọn ngày cho hạn chót', 'warn');
            return;
        }
        const body = {
            title: field(form, 'title').value,
            note: field(form, 'note').value,
            due: date ? (time ? `${date}T${time.slice(0, 5)}` : date) : null,
            priority: field(form, 'priority').value,
            status: field(form, 'status').value
        };
        const editing = state.editingId;
        try {
            const { task } = editing
                ? await api('PATCH', `/api/tasks/${editing}`, body)
                : await api('POST', '/api/tasks', body);
            upsertTask(task);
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
    $('#taskSearch').addEventListener('input', (e) => {
        state.taskSearch = e.target.value;
        renderTasks();
    });

    // Nút sửa / xoá / đánh dấu xong (dùng chung cho danh sách công việc và lịch)
    document.addEventListener('click', async (e) => {
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const task = state.tasks.find(t => t.id === btn.dataset.id);
        if (!task) return;
        if (btn.dataset.action === 'edit') openTaskForm(task);
        if (btn.dataset.action === 'details') {
            btn.disabled = true;
            btn.textContent = '…';
            toast(`AI đang đọc lại hội thoại + tài liệu cho "${task.title}"…`, 'info', 3000);
            try {
                const { task: updated } = await api('POST', `/api/tasks/${task.id}/details`);
                state.openDetails.add(updated.id);
                upsertTask(updated);
                toast(`Đã soạn chi tiết: ${updated.title}`, 'ok', 3000);
            } catch (err) {
                toast(err.message, 'danger', 6000);
                btn.disabled = false;
                btn.textContent = '✨';
            }
        }
        if (btn.dataset.action === 'delete') {
            if (!confirm(`Xoá công việc "${task.title}"?`)) return;
            try {
                await api('DELETE', `/api/tasks/${task.id}`);
                removeTask(task.id);
                toast('Đã xoá', 'ok', 2000);
            } catch (err) {
                toast(err.message, 'danger');
            }
        }
    });
    document.addEventListener('change', async (e) => {
        const box = e.target.closest('input[data-action="toggle"]');
        if (!box) return;
        try {
            const { task } = await api('PATCH', `/api/tasks/${box.dataset.id}`, { status: box.checked ? 'done' : 'todo' });
            upsertTask(task);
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
                toast(`Đã thêm ${saved.length} tài liệu: ${saved.join(', ')}${files.length ? '. Bấm ✎ để kiểm lại chữ trích từ file.' : ''}`, 'ok', 6000);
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
        const label = btn.textContent;
        btn.disabled = true;
        btn.textContent = '…';
        try {
            await api('POST', '/api/memory/refresh', { chat });
            toast(`Đã cập nhật ghi nhớ "${chat}"`, 'ok', 3000);
        } catch (err) {
            toast(err.message, 'danger', 6000);
        } finally {
            btn.disabled = false;
            btn.textContent = label;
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
                ? `✅ Kết nối thành công · model ${result.model} · ${result.latencyMs} ms`
                : `❌ ${result.error}`;
        } catch (err) {
            out.dataset.tone = 'danger';
            out.textContent = `❌ ${err.message}`;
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
            const { config } = await api('PUT', '/api/config', collectSettings());
            state.config = config;
            fillSettings(config);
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

    bindAgentEvents();
    bindSettingsExtras();
    bindFileEvents();
    bindProactiveEvents();
}

/* ================= Dữ liệu thời gian thực ================= */
async function loadState() {
    const data = await api('GET', '/api/state');
    Object.assign(state, {
        config: data.config,
        ai: data.ai,
        bot: data.bot,
        tasks: data.tasks || [],
        messages: data.messages || [],
        alerts: data.alerts || [],
        docs: data.docs || [],
        memory: data.memory || { daCo: [], chuaCo: [] },
        kho: data.kho || null,
        khoFile: data.khoFile || null,
        daBoQua: data.daBoQua || 0,
        choDuyet: data.choDuyet || [],
        canPhanHoi: data.canPhanHoi || [],
        anDaXem: data.anDaXem || null,
        docBu: data.docBu || null
    });
    try { sessionStorage.removeItem('zb-reloaded'); } catch { /* bỏ qua */ }
    if (!state.settingsDirty) fillSettings(state.config);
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
                a.buoc.push(e.buoc);
                renderAgentLog({ scroll: true });
            }
            return;   // câu của tab này: kết quả về qua POST /api/agent/ask
        }
        // Câu hỏi từ tab khác / bản tin tự động: làm mới danh sách, đang xem cuộc đó thì tải lại
        if (e.loai === 'xong') {
            if (agent.loaded) loadSessions();
            if (e.phien === agent.sessionId) openSession(e.phien);
        }
    });
    on('tro-ly-hanh-dong', capNhatHanhDong);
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
    on('status', (bot) => {
        state.bot = bot;
        renderStatus();
    });
    on('ai', (ai) => {
        state.ai = ai;
        renderStatus();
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
    renderOverview();
    renderTaskViews();
    renderDocs();
    renderMemory();
    renderAgent();
    renderBlockList();
    renderFiles();
    renderAttention();
}

document.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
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
