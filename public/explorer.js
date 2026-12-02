// Bonsai Web Explorer — giao diện xem trực tiếp sandbox khám phá trang (dùng chung cho app nhỏ và trang /explorer của bot).
// Mọi chữ từ trang web / Bonsai chỉ gán bằng textContent (không innerHTML) — trang lạ không chèn được mã vào đây.
const $ = (id) => document.getElementById(id);
const urlInput = $('urlInput');
const goalInput = $('goalInput');
const stepsSelect = $('stepsSelect');
const chkImg = $('chkImg');
const chkFallback = $('chkFallback');
const goBtn = $('goBtn');
const stopBtn = $('stopBtn');
const bonsaiStatus = $('bonsaiStatus');
const phasePill = $('phasePill');
const secBadge = $('secBadge');
const exitBanner = $('exitBanner');
const viewport = $('viewport');
const warnList = $('warnList');
const tagsList = $('tagsList');
const thinkBox = $('thinkBox');
const summaryBox = $('summaryBox');
const timeline = $('timeline');
const elapsedPill = $('elapsedPill');
const liveDot = $('liveDot');
const liveText = $('liveText');
const liveUrl = $('liveUrl');

const clickedTags = new Set();
const TEN_NGUON = { giao_dien: 'bạn', tro_ly: 'trợ lý', app: 'bạn' };
const TEN_THOAT = {
    captcha: 'gặp CAPTCHA / kiểm tra chống bot',
    login: 'gặp ô đăng nhập',
    download: 'trang cố tải tệp về máy',
    cross_origin: 'bấm dẫn sang trang web khác',
    rate_limit: 'trang giới hạn tần suất',
    ssrf: 'trang trỏ vào mạng nội bộ',
    het_han_muc: 'hết hạn mức dữ liệu của phiên',
    trang_loi: 'trang không mở được',
    dung: 'bạn bấm Dừng',
    bonsai: 'Bonsai không chạy được',
    error: 'lỗi'
};
const THOAT_AN_TOAN = new Set(['captcha', 'login', 'download', 'cross_origin', 'rate_limit', 'ssrf']);
const KHUNG_CU_MS = 4000;   // quá 4 giây chưa có khung mới → báo "đang chờ" thay vì để màn hình trông như bị đơ
// Bỏ mã màu terminal còn sót (ESC[..m hoặc "[0m" khi ký tự ESC đã rơi) — log thô của llama-server không lên màn hình
const sachChu = (s) => String(s ?? '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\[(?:\d{1,3};)*\d{1,3}m/g, '').replace(/\s+/g, ' ').trim();
const soVN = (n) => (Number(n) || 0).toLocaleString('vi-VN');
const thapPhan = (n, so = 1) => (Number(n) || 0).toLocaleString('vi-VN', { minimumFractionDigits: so, maximumFractionDigits: so });
const giay = (ms) => thapPhan((Number(ms) || 0) / 1000) + ' giây';
const mmss = (ms) => {
    const s = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
};
const gioPhutGiay = (ts) => new Date(ts).toLocaleTimeString('vi-VN', { hour12: false });
// Link dài → giữ đầu (tên miền) và đuôi (trang con), cắt giữa; link đầy đủ nằm ở chú thích khi rê chuột
const rutGonUrl = (u) => {
    const s = String(u || '').replace(/^https?:\/\//i, '');
    return s.length > 52 ? s.slice(0, 24) + '…' + s.slice(-26) : s;
};
function datTrang(url) {
    const el = $('mTrang');
    el.textContent = url ? rutGonUrl(url) : '—';
    el.title = url || '';
    liveUrl.textContent = url ? rutGonUrl(url) : '';
    liveUrl.title = url || '';
}

// Trạng thái phiên trên màn hình. Thời điểm lấy theo đồng hồ máy chủ (ts trong sự kiện); lech = ts máy chủ − giờ trình duyệt
const phien = {
    chay: false,
    batDauTs: 0,
    ketThucMs: null,     // tổng thời gian khi phiên đã kết thúc
    ketThucLuc: 0,       // giờ trình duyệt lúc nhận sự kiện kết thúc (chống trạng thái cũ ghi đè)
    phaTs: 0,
    khungTs: 0,
    coHinh: false,
    maxBuoc: 0,
    soKyTuNghi: 0,
    soKyTuJson: 0
};
let lech = 0;
const bayGio = () => Date.now() + lech;

function setRunning(running) {
    phien.chay = running;
    goBtn.disabled = running;
    stopBtn.disabled = !running;
}

function showBanner(type, text) {
    exitBanner.className = 'banner show ' + type;
    exitBanner.textContent = text;
}

function setSecBadge(mucDo) {
    if (!mucDo || mucDo === 'chua_thay') {
        secBadge.className = 'pill ok'; secBadge.textContent = '🟢 Chưa thấy dấu hiệu xấu';
    } else if (mucDo === 'luu_y') {
        secBadge.className = 'pill warn'; secBadge.textContent = '🟡 Cần lưu ý';
    } else if (mucDo === 'dang_ngo') {
        secBadge.className = 'pill warn'; secBadge.textContent = '🟠 Đáng ngờ';
    } else {
        secBadge.className = 'pill danger'; secBadge.textContent = '🔴 Nguy hiểm';
    }
}

function showFrame(anh) {
    if (!anh || !anh.b64 || !/^image\/(?:jpeg|png)$/.test(anh.mime || 'image/jpeg')) return false;
    let img = viewport.querySelector('img');
    if (!img) {
        img = document.createElement('img');
        img.alt = 'Ảnh chụp trang trong sandbox';
        viewport.replaceChildren(img);
    }
    img.src = 'data:' + (anh.mime || 'image/jpeg') + ';base64,' + anh.b64;
    phien.coHinh = true;
    return true;
}

function datPha(text, ts) {
    $('mPha').textContent = text;
    phien.phaTs = ts || bayGio();
    phien.soKyTuNghi = 0;
    phien.soKyTuJson = 0;
    $('mPhaPhu').textContent = '';
}

function datO(id, text) {
    $(id).textContent = text;
}

function datThanh(id, tiLe) {
    const el = $(id);
    const p = Math.max(0, Math.min(1, Number(tiLe) || 0));
    el.style.width = (p * 100).toFixed(1) + '%';
    el.className = p >= 0.9 ? 'danger' : p >= 0.7 ? 'warn' : '';
}

const O_PHIEN = ['mBuoc', 'mNguon', 'mTrang', 'mChu', 'mTag', 'mModel', 'mNghiGanNhat', 'mToken', 'mTocDo', 'mTong',
    'mReq', 'mData', 'mChanGhi', 'mNoiBo', 'mTaiTep', 'mPopup', 'mRobots', 'mChongBot'];
function xoaSoLieuPhien() {
    for (const id of O_PHIEN) datO(id, '—');
    datThanh('mReqBar', 0);
    datThanh('mDataBar', 0);
}

function tenBoDieuKhien(provider, model) {
    if (provider === 'Bonsai-Local') return '🌳 Bonsai cục bộ · ' + (model || '');
    return '☁️ OpenRouter · ' + (model || '') + (provider && !/^(OpenRouter|Fallback)$/.test(provider) ? ' (' + provider + ')' : '');
}

function capNhatMang(tk) {
    if (!tk || typeof tk !== 'object') return;
    const req = Number(tk.soRequest) || 0;
    const hmReq = Number(tk.hanMucRequest) || 0;
    datO('mReq', soVN(req) + (hmReq ? ' / ' + soVN(hmReq) : ''));
    datThanh('mReqBar', hmReq ? req / hmReq : 0);
    const kb = Number(tk.tongKB) || 0;
    const hmKb = Number(tk.hanMucKB) || 0;
    datO('mData', thapPhan(kb / 1024) + (hmKb ? ' / ' + soVN(Math.round(hmKb / 1024)) : '') + ' MB' + (tk.taiAnh ? ' · có ảnh' : ''));
    datThanh('mDataBar', hmKb ? kb / hmKb : 0);
    datO('mChanGhi', soVN(tk.soChanGhi));
    datO('mNoiBo', soVN(tk.soNoiBo));
    datO('mTaiTep', soVN(tk.taiXuong));
    datO('mPopup', soVN(tk.soPopup) + ' / ' + soVN(tk.soHopThoai));
    if (tk.soChuTrang != null) datO('mChu', soVN(tk.soChuTrang) + ' ký tự');
    if (tk.khungChongBot != null) {
        // Khung ẩn (chấm điểm nền, không có gì để giải) không làm dừng; khung nhìn thấy mới hiện sau cú bấm → tự thoát
        const hien = Number(tk.khungChongBotHien) || 0;
        const an = Math.max(0, (Number(tk.khungChongBot) || 0) - hien);
        datO('mChongBot', !hien && !an ? '0' : [hien ? hien + ' hiện' : '', an ? an + ' ẩn (không chặn)' : ''].filter(Boolean).join(' · '));
    }
}

function danhDauTag(ma) {
    if (!ma) return;
    clickedTags.add(ma);
    for (const el of tagsList.children) {
        if (el.textContent.startsWith('[' + ma + ']')) el.classList.add('done');
    }
}

function capNhatBonsai(buoc, tong) {
    if (buoc && typeof buoc === 'object') {
        datO('mModel', tenBoDieuKhien(buoc.provider, buoc.model));
        datO('mNghiGanNhat', giay(buoc.ms));
        datO('mToken', buoc.vao || buoc.ra ? soVN(buoc.vao) + ' → ' + soVN(buoc.ra) : 'không báo');
        datO('mTocDo', buoc.tocDo ? thapPhan(buoc.tocDo) + ' token/giây' : '—');
    }
    if (tong && typeof tong === 'object' && tong.soLanNghi) {
        datO('mTong', tong.soLanNghi + ' lần · ' + giay(tong.tongMs) + ' · ' + soVN((tong.vao || 0) + (tong.ra || 0)) + ' token'
            + (tong.tocDoTB ? ' · TB ' + thapPhan(tong.tocDoTB) + ' tok/s' : '')
            + (tong.chiPhi ? ' · $' + Number(tong.chiPhi).toFixed(4) : ''));
    }
}

function capNhatMay(la) {
    const g = la && la.gpu;
    if (g) {
        datO('mNhiet', g.nhietDoC != null ? g.nhietDoC + ' °C' : '—');
        if (g.vramTongMB) {
            const dung = Math.max(0, g.vramTongMB - (g.vramTrongMB || 0));
            datO('mVram', thapPhan(dung / 1024) + ' / ' + thapPhan(g.vramTongMB / 1024) + ' GB');
            datThanh('mVramBar', dung / g.vramTongMB);
        }
        datO('mNguonDien', g.camSac === false
            ? '🔋 Pin ' + (g.pinPct != null ? g.pinPct + '%' : '?')
            : '🔌 Cắm sạc' + (g.pinPct != null ? ' · pin ' + g.pinPct + '%' : ''));
    }
    if (la) {
        datO('mServer', !la.enabled ? 'Chưa bật' : la.serverReady ? '🟢 Đang chạy (cổng ' + la.port + ')' : '⚪ Đang tắt — tự bật khi cần');
    }
}

function renderTags(ungVien) {
    tagsList.replaceChildren();
    for (const u of ungVien || []) {
        const el = document.createElement('span');
        el.className = 'tag-chip' + (clickedTags.has(u.ma) ? ' done' : '');
        el.textContent = '[' + u.ma + '] ' + u.loai + ': ' + u.nhan;
        tagsList.appendChild(el);
    }
    datO('mTag', soVN((ungVien || []).length));
}

function renderWarnings(warnings) {
    if (!Array.isArray(warnings)) return;
    warnList.replaceChildren();
    for (const w of warnings) {
        const li = document.createElement('li');
        li.textContent = w;
        warnList.appendChild(li);
    }
}

function addStepCard(ev) {
    const card = document.createElement('div');
    card.className = 'step';
    const hd = document.createElement('div');
    hd.className = 'step-hd';
    const hdLeft = document.createElement('span');
    const tenHd = {
        mo_trang: '🛡️ Bước 0: Mở trang trong sandbox',
        bam: '🖱️ Bước ' + ev.buoc + ': Bấm [' + (ev.maTag || '?') + '] "' + (ev.nhanTag || '') + '"',
        cuon_xuong: '⬇️ Bước ' + ev.buoc + ': Cuộn xuống',
        cuon_len: '⬆️ Bước ' + ev.buoc + ': Cuộn lên',
        quay_lai: '↩️ Bước ' + ev.buoc + ': Quay lại',
        xong: '✅ Bước ' + ev.buoc + ': Hoàn tất thu thập',
        bo_qua: '⛔ Bước ' + ev.buoc + ': Bonsai chọn tag lạ — dừng'
    }[ev.hanhDong] || ('Bước ' + ev.buoc + ': ' + ev.hanhDong);
    hdLeft.textContent = tenHd;
    hd.appendChild(hdLeft);
    if (ev.ts) {
        const gio = document.createElement('span');
        gio.className = 'step-time num';
        gio.textContent = gioPhutGiay(ev.ts);
        hd.appendChild(gio);
    }
    card.appendChild(hd);

    if (ev.url) {
        const u = document.createElement('div');
        u.className = 'step-url';
        u.textContent = ev.url;
        card.appendChild(u);
    }
    if (ev.hanhDong !== 'mo_trang' && ev.bonsaiBuoc) {
        const b = ev.bonsaiBuoc;
        const m = document.createElement('div');
        m.className = 'step-meta num';
        m.textContent = '🧠 Nghĩ ' + giay(b.ms) + (b.vao || b.ra ? ' · ' + soVN(b.vao) + ' → ' + soVN(b.ra) + ' token' : '') + (b.tocDo ? ' · ' + thapPhan(b.tocDo) + ' token/giây' : '');
        card.appendChild(m);
    }
    if (ev.lyDo) {
        const r = document.createElement('div');
        r.textContent = 'Lý do Bonsai: ' + ev.lyDo;
        card.appendChild(r);
    }
    if (ev.thuThap) {
        const t = document.createElement('div');
        t.className = 'step-collect';
        t.textContent = 'Thu thập: ' + ev.thuThap;
        card.appendChild(t);
    }
    if (ev.chuMoi) {
        const chu = String(ev.chuMoi);
        const d = document.createElement('details');
        const s = document.createElement('summary');
        s.textContent = 'Chữ mới thấy trên trang (' + soVN(chu.length) + ' ký tự)';
        const p = document.createElement('div');
        p.className = 'step-text';
        p.textContent = chu.slice(0, 4000) + (chu.length > 4000 ? '…' : '');
        d.append(s, p);
        card.appendChild(d);
    }
    // Chỉ tự cuộn xuống khi đang ở cuối danh sách — không giật trang lúc bạn đang đọc bước cũ
    const oCuoi = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 40;
    timeline.appendChild(card);
    if (oCuoi) timeline.scrollTop = timeline.scrollHeight;
}

// Đồng hồ: thời gian phiên, thời gian của việc đang làm, độ "tươi" của khung hình — 2 lần mỗi giây
function capNhatDongHo() {
    const now = bayGio();
    if (phien.chay && phien.batDauTs) {
        elapsedPill.textContent = '⏱ ' + mmss(now - phien.batDauTs);
        elapsedPill.className = 'pill num warn';
        $('mPhaGiay').textContent = phien.phaTs ? mmss(now - phien.phaTs) : '';
    } else if (phien.ketThucMs != null) {
        elapsedPill.textContent = '⏱ ' + giay(phien.ketThucMs);
        elapsedPill.className = 'pill num';
        $('mPhaGiay').textContent = '';
    }
    if (phien.chay) {
        const tuoi = phien.khungTs ? now - phien.khungTs : Infinity;
        if (tuoi < KHUNG_CU_MS) {
            liveDot.className = 'live-dot on';
            liveText.textContent = 'TRỰC TIẾP · khung lúc ' + gioPhutGiay(phien.khungTs);
        } else {
            liveDot.className = 'live-dot wait';
            liveText.textContent = phien.khungTs
                ? 'Chờ khung hình mới (' + Math.floor(tuoi / 1000) + ' giây) — trang đang tải hoặc Bonsai đang nghĩ'
                : 'Đang mở trang trong sandbox…';
        }
    } else {
        liveDot.className = 'live-dot';
        liveText.textContent = phien.coHinh ? 'Ảnh cuối của phiên' : 'Chưa có hình';
    }
}
setInterval(capNhatDongHo, 500);

let henStatus = null;
function lenLichStatus(ms) {
    clearTimeout(henStatus);
    henStatus = setTimeout(refreshStatus, ms ?? (phien.chay ? 4000 : 20000));
}

async function refreshStatus() {
    if (location.protocol === 'file:') {
        bonsaiStatus.className = 'pill warn';
        bonsaiStatus.textContent = '⚠️ Đang mở bằng file:// (chưa qua máy chủ)';
        showBanner('warn', '⚠️ Hãy mở trang qua máy chủ: trang /explorer của bot, hoặc chạy "npm run explorer".');
        goBtn.disabled = true;
        return;
    }
    try {
        const r = await fetch('/api/explorer/status');
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        if (j.trongBot === false && $('veBot')) $('veBot').hidden = true;   // app chạy riêng: không có giao diện bot để quay về
        const la = j.localAi || {};
        const choTay = la.choLenhTay ?? la.allowed;
        if (la.enabled && choTay) {
            bonsaiStatus.className = 'pill ok';
            bonsaiStatus.textContent = '🌳 Bonsai sẵn sàng (' + la.model + (la.serverReady ? ' · đang chạy' : ' · tự khởi động khi bấm') + ')'
                + (!la.allowed && la.reason ? ' — việc nền đang nghỉ: ' + la.reason : '');
        } else if (la.enabled) {
            bonsaiStatus.className = 'pill warn';
            bonsaiStatus.textContent = '⏸️ Bonsai tạm dừng: ' + (la.lyDoChanTay || la.reason || 'chưa rõ') + (j.fallbackCoKey ? ' — có thể tích "Cho dùng OpenRouter"' : '');
        } else {
            bonsaiStatus.className = 'pill warn';
            bonsaiStatus.textContent = 'ℹ️ Bonsai cục bộ chưa bật (' + (la.reason || 'localAi.enabled = false') + ')' + (j.fallbackCoKey ? ' — có thể tích "Cho dùng OpenRouter"' : '');
        }
        capNhatMay(la);
        // Không tự tích "Cho dùng OpenRouter": đẩy nội dung trang lên dịch vụ ngoài phải do bạn chọn
        const vuaKetThuc = Date.now() - phien.ketThucLuc < 3000;   // trạng thái đọc trước lúc phiên kết thúc → bỏ qua
        if (!j.running && phien.chay) setRunning(false);
        else if (j.running && !phien.chay && !vuaKetThuc) setRunning(true);
        if (j.running && j.current) {
            if (!phien.batDauTs && j.current.batDauLuc) phien.batDauTs = j.current.batDauLuc;
            phasePill.className = 'pill warn';
            phasePill.textContent = 'Đang khám phá (' + (TEN_NGUON[j.current.nguon] || j.current.nguon) + ' mở)';
        }
        lenLichStatus();
    } catch (e) {
        bonsaiStatus.className = 'pill danger';
        bonsaiStatus.textContent = '❌ Chưa kết nối được máy chủ Explorer';
        showBanner('danger', 'Không gọi được máy chủ Explorer (' + e.message + '). Tải lại trang từ giao diện bot hoặc chạy "npm run explorer".');
        lenLichStatus(10000);
    }
}

function ketThucPhien(ev, thoiGianMs) {
    setRunning(false);
    phien.ketThucLuc = Date.now();
    phien.ketThucMs = Number.isFinite(thoiGianMs) ? thoiGianMs : (phien.batDauTs ? (ev.ts || bayGio()) - phien.batDauTs : null);
    capNhatDongHo();
}

const es = location.protocol === 'file:' ? null : new EventSource('/api/explorer/events');
if (es) es.onerror = () => {
    if (!phien.chay) return;
    phasePill.className = 'pill warn';
    phasePill.textContent = 'Mất luồng sự kiện — đang nối lại…';
};
if (es) es.onmessage = (e) => {
    let ev;
    try { ev = JSON.parse(e.data); } catch { return; }
    if (!ev.phatLai && Number.isFinite(ev.ts)) lech = ev.ts - Date.now();
    if (ev.loai === 'bat-dau') {
        clickedTags.clear();
        timeline.replaceChildren();
        warnList.replaceChildren();
        tagsList.replaceChildren();
        xoaSoLieuPhien();
        exitBanner.className = 'banner';
        thinkBox.textContent = 'Đang mở trang trong sandbox cô lập…';
        summaryBox.textContent = '(Đang thu thập…)';
        phien.batDauTs = ev.ts || bayGio();
        phien.ketThucMs = null;
        phien.khungTs = 0;
        phien.maxBuoc = Number(ev.maxBuoc) || 0;
        datO('mBuoc', '0 / ' + (phien.maxBuoc || '?'));
        datO('mNguon', TEN_NGUON[ev.nguon] || 'bạn');
        datO('mModel', (ev.dungLocal ? '🌳 Bonsai cục bộ · ' : '☁️ Dự phòng · ') + (ev.model || ''));
        datTrang(ev.url);
        datPha('🛡️ Mở trang trong sandbox, quét chống bot / prompt injection', ev.ts);
        phasePill.className = 'pill warn';
        phasePill.textContent = 'Đang khám phá bằng ' + (ev.dungLocal ? 'Bonsai' : 'model dự phòng') + ' — ' + (TEN_NGUON[ev.nguon] || 'bạn') + ' mở';
        if (ev.url) urlInput.value = ev.url;
        setRunning(true);
        capNhatDongHo();
        lenLichStatus(1500);
    } else if (ev.loai === 'khung') {
        if (!phien.chay) return;   // khung đến muộn sau khi phiên đã kết thúc
        if (showFrame(ev.anh)) phien.khungTs = ev.ts || bayGio();
        capNhatMang(ev.thongKe);
    } else if (ev.loai === 'pha') {
        const ten = {
            nghi: '🧠 Bonsai đang nghĩ bước ' + ev.buoc + (phien.maxBuoc ? '/' + phien.maxBuoc : ''),
            bam: '🖱️ Đang bấm "' + sachChu(ev.nhan).slice(0, 60) + '" rồi chờ trang',
            cuon_xuong: '⬇️ Đang cuộn xuống rồi đọc lại trang',
            cuon_len: '⬆️ Đang cuộn lên rồi đọc lại trang',
            quay_lai: '↩️ Đang quay lại trang trước'
        }[ev.pha] || ('Đang ' + ev.pha);
        datPha(ten, ev.ts);
        if (ev.pha === 'nghi') thinkBox.textContent = '⏳ Bonsai đang nghĩ bước ' + ev.buoc + '…';
    } else if (ev.loai === 'diem-bam') {
        phasePill.textContent = 'Đang bấm [' + (ev.target?.ma || '?') + '] ' + (ev.target?.nhan || '');
        danhDauTag(ev.target?.ma);
        if (showFrame(ev.anh)) phien.khungTs = ev.ts || bayGio();
    } else if (ev.loai === 'nghi') {
        if (!phien.soKyTuNghi) thinkBox.textContent = '';
        thinkBox.textContent += ev.nghi || '';
        thinkBox.scrollTop = thinkBox.scrollHeight;
        phien.soKyTuNghi += String(ev.nghi || '').length;
        $('mPhaPhu').textContent = 'suy luận ' + soVN(phien.soKyTuNghi) + ' ký tự' + (phien.soKyTuJson ? ' · quyết định ' + soVN(phien.soKyTuJson) + ' ký tự' : '');
    } else if (ev.loai === 'chu-json') {
        phien.soKyTuJson += String(ev.chu || '').length;
        $('mPhaPhu').textContent = (phien.soKyTuNghi ? 'suy luận ' + soVN(phien.soKyTuNghi) + ' ký tự · ' : '') + 'đang viết quyết định ' + soVN(phien.soKyTuJson) + ' ký tự';
    } else if (ev.loai === 'buoc') {
        if (ev.maTag) clickedTags.add(ev.maTag);
        if (showFrame(ev.anh) && !ev.phatLai) phien.khungTs = ev.ts || bayGio();
        setSecBadge(ev.mucDo);
        capNhatMang(ev.thongKe);
        renderWarnings(ev.canhBao);
        renderTags(ev.ungVien);
        capNhatBonsai(ev.bonsaiBuoc, ev.bonsaiTong);
        if (ev.robotsCam != null) datO('mRobots', soVN(ev.robotsCam));
        datO('mBuoc', ev.buoc + ' / ' + (phien.maxBuoc || '?'));
        if (ev.url) datTrang(ev.url);
        addStepCard(ev);
        if (ev.buoc > 0 && ev.reasoning) thinkBox.textContent = ev.reasoning;
        if (phien.chay) datPha(ev.hanhDong === 'xong' ? '✅ Bonsai chọn hoàn tất — đang tổng hợp' : '👀 Đã đọc trang sau bước ' + ev.buoc, ev.ts);
    } else if (ev.loai === 'tu-thoat') {
        showFrame(ev.anh);
        if (ev.urlCuoi) datTrang(ev.urlCuoi);
        setSecBadge(ev.mucDo || 'nguy_hiem');
        renderWarnings(ev.canhBao);
        capNhatBonsai(null, ev.thongKeBonsai);
        const kieu = ev.kieu || 'error';
        const lyDo = sachChu(ev.lyDo);
        if (THOAT_AN_TOAN.has(kieu)) {
            showBanner(kieu === 'captcha' || kieu === 'login' ? 'warn' : 'danger', '🚪 Tự thoát an toàn (' + TEN_THOAT[kieu] + '): ' + lyDo);
            phasePill.textContent = 'Đã tự thoát (' + TEN_THOAT[kieu] + ')';
        } else if (kieu === 'dung') {
            showBanner('warn', '⏹ Đã dừng theo yêu cầu.');
            phasePill.textContent = 'Đã dừng';
        } else if (kieu === 'het_han_muc') {
            showBanner('warn', '📦 ' + lyDo);
            phasePill.textContent = 'Dừng: ' + TEN_THOAT[kieu];
        } else {
            const goiY = kieu === 'bonsai' && !chkFallback.checked ? ' Có thể tích "Cho dùng OpenRouter" để chạy tạm.' : '';
            showBanner('danger', '⚠️ ' + (lyDo || 'Có lỗi, chưa khám phá được.') + goiY);
            phasePill.textContent = kieu === 'bonsai' ? 'Bonsai lỗi' : kieu === 'trang_loi' ? 'Trang không mở được' : 'Lỗi';
        }
        datPha(kieu === 'dung' ? '⏹ Đã dừng' : '🚪 Đã thoát: ' + (TEN_THOAT[kieu] || kieu), ev.ts);
        summaryBox.textContent = lyDo;
        phasePill.className = 'pill danger';
        ketThucPhien(ev, ev.thoiGianMs);
    } else if (ev.loai === 'xong') {
        if (ev.anhCuoi) showFrame(ev.anhCuoi);
        setSecBadge(ev.mucDo);
        capNhatBonsai(null, ev.thongKeBonsai);
        showBanner('ok', '✅ Hoàn tất an toàn sau ' + (ev.cacBuoc?.length || 0) + ' bước Bonsai điều khiển (' + giay(ev.thoiGianMs) + ').');
        summaryBox.textContent = ev.tomTat || '(Không có tóm tắt)';
        datPha('✅ Hoàn tất', ev.ts);
        phasePill.className = 'pill ok';
        phasePill.textContent = 'Hoàn tất';
        ketThucPhien(ev, ev.thoiGianMs);
    } else if (ev.loai === 'loi') {
        showBanner('danger', '⚠️ Lỗi phiên: ' + (sachChu(ev.message) || 'không rõ'));
        datPha('⚠️ Lỗi phiên', ev.ts);
        phasePill.className = 'pill danger';
        phasePill.textContent = 'Lỗi';
        ketThucPhien(ev);
    }
};

async function goiApi(path, body) {
    const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {})
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(j.error || ('HTTP ' + res.status));
    return j;
}

goBtn.addEventListener('click', async () => {
    const url = urlInput.value.trim();
    if (!url) return urlInput.focus();
    goBtn.disabled = true;
    exitBanner.className = 'banner';
    try {
        await goiApi('/api/explorer/start', {
            url,
            mucTieu: goalInput.value.trim() || undefined,
            maxBuoc: Number(stepsSelect.value) || 5,
            taiAnh: chkImg.checked,
            dungOpenRouterFallback: chkFallback.checked
        });
    } catch (e) {
        showBanner('danger', e.message);
        goBtn.disabled = false;
    }
});

stopBtn.addEventListener('click', async () => {
    stopBtn.disabled = true;
    await goiApi('/api/explorer/stop').catch(() => {});
});

refreshStatus();
