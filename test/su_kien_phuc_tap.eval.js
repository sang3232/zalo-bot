// Bài kiểm thử chẩn đoán nâng cao (chuyên sâu lịch & sự kiện phức tạp):
//   1. Sự kiện trùng (nhắc lại chéo nhóm, lệch định dạng giờ/ngày, 2 việc khác nhau cùng giờ, chồng lấn khoảng giờ)
//   2. Sự kiện dài ngày (dải ngày N ngày, truy vấn ngày giữa sự kiện, bản tin sáng, nhắc nhiều ngày, việc chen giữa)
//   3. Sự kiện nhiều khâu bị nhắc đi nhắc lại nhiều lần (6 khâu rải 3 nhóm, ngập tin lặp, cập nhật/hoàn thành từng khâu)
// Chạy thẳng trên thuật toán thật của zalobot để soi rõ điểm mạnh & thiếu sót còn tồn tại.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-eval-sk-'));
const DATA = path.join(tmp, 'data');
process.env.ZALOBOT_DATA_DIR = DATA;
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
process.env.YUYUKO_HOP_THU_DIR = path.join(tmp, 'yuyuko');
fs.mkdirSync(DATA, { recursive: true });
fs.mkdirSync(process.env.YUYUKO_HOP_THU_DIR, { recursive: true });
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;
delete process.env.GLM_MODEL;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    urgentKeywords: ['khẩn cấp', 'gấp', 'emergency', 'cứu', 'sập', 'cháy', 'lỗi', 'urgent'],
    vipSenders: ['Cô Hạnh (GVCN)'],
    cooldownMinutes: 0,
    enableSoundAlert: false,
    autoTaskFromAlerts: true,
    ignoreOwnMessages: true,
    ai: { ...realConfig.ai, enabled: false },
    autoSchedule: { ...realConfig.autoSchedule, enabled: true, model: 'z-ai/glm-5.3-flash', minConfidence: 0.6 },
    reminders: { enabled: false },
    taskDetails: { ...realConfig.taskDetails, enabled: false },
    chatMemory: { enabled: false },
    khoFile: { enabled: false },
    banTin: { enabled: true, sang: '07:00', toi: '21:30' },
    camDoc: ['Nhóm Riêng Tư']
}, null, 2));

// Spy server cho Bản tin (để bắt nguyên văn phần == VIỆC QUÁ HẠN vs == VIỆC HÔM NAY do bantin.js sinh ra)
let banTinPrompt = '';
const mockBT = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    banTinPrompt = String(body.messages?.at(-1)?.content || '');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        model: body.model, provider: 'Giả', usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0 },
        choices: [{ message: { content: JSON.stringify({ ban_tin: 'Tóm tắt sáng.', cau_ngan: 'Sáng nay ổn.' }) } }]
    }));
});
await new Promise(r => mockBT.listen(0, '127.0.0.1', r));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mockBT.address().port}`;

const { taoBoTest } = await import('./helper.js');
void taoBoTest;
const { setSecret } = await import('../src/store.js');
const { bus } = await import('../src/bus.js');
const kho = await import('../src/kho.js');
const { createTask, listTasks } = await import('../src/tasks.js');
const { timMocThoiGian, nenGuiGLM } = await import('../src/dates.js');
const { chuanHoa, giongViec } = await import('../src/lich.js');
const { _noiBo: autoNoiBo, cauHinhLich } = await import('../src/autoplan.js');
const { viecCoTheLienQuan } = await import('../src/soanviec.js');
const { tinhMocNhac } = await import('../src/reminders.js');
const { handleMessage } = await import('../src/pipeline.js');
const { chayLenh } = await import('../src/troly/congcu.js');
const { flushPending } = await import('../src/store.js');
const bantin = await import('../src/bantin.js');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const NOW = Date.now();
const STRICT = process.argv.includes('--strict');

const pad = n => String(n).padStart(2, '0');
const dateOffset = (days, hh = 9, mm = 0) => {
    const d = new Date(NOW + days * DAY);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm, 0, 0);
};
const dayStr = (days) => {
    const d = dateOffset(days);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const vnDay = (days) => {
    const d = dateOffset(days);
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
};

const results = [];
function evalCase(group, name, ok, detail = '') {
    results.push({ group, name, ok: !!ok, detail });
    console.log(`  ${ok ? '✅' : '❌'} ${name}${!ok && detail ? `\n      ↳ [Lộ thiếu sót] ${detail}` : ''}`);
}

const seedMsg = (chat, nguoi, content, offsetMs, { isGroup = true, isSelf = false, kind = 'chat' } = {}) =>
    kho.luuTin({
        sender: isSelf ? `Tôi (ở ${chat})` : chat,
        groupName: chat,
        isGroup,
        nguoiGui: isSelf ? 'Tôi' : nguoi,
        isSelf,
        content,
        kind,
        guiLuc: NOW - offsetMs
    }, { nhanLuc: NOW - offsetMs + 300 });

const ev = (o) => ({
    gio: '', gio_ket_thuc: '', dia_diem: '', ghi_chu: '', trich_dan: '', do_chac: 0.9, danh_cho_chu_nhan: true, ...o
});
const nguonChat = (chat, nguoi = 'Cô Hạnh') => ({
    nguoi_gui: nguoi, nhom: chat, doan_chat: chat, file: '', loai: 'hoi_thoai'
});

const notices = [];
bus.on('notice', n => notices.push(n));

try {
    console.log('╔══════════════════════════════════════════════════════════════════════════════╗');
    console.log('║  ZALOBOT EVAL #2 — SỰ KIỆN TRÙNG · SỰ KIỆN DÀI NGÀY · SỰ KIỆN NHIỀU KHÂU LẶP ║');
    console.log('╚══════════════════════════════════════════════════════════════════════════════╝');

    // ===========================================================================
    // NHÓM T: SỰ KIỆN TRÙNG (TRÙNG NHẮC LẠI vs ĐỤNG LỊCH vs 2 VIỆC CÙNG GIỜ)
    // ===========================================================================
    console.log('\n── [Nhóm T] Sự kiện trùng (nhắc chéo nhóm, lệch định dạng, đè giờ, nuốt nhầm việc khác)');

    const cfgLich = cauHinhLich();

    // T1: Cùng một việc, cùng ngày giờ trong cùng nhóm nhưng câu chữ thêm địa điểm → phải chống trùng sạch
    const dT1 = dayStr(10);
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Họp phụ huynh lớp 12A', ngay: dT1, gio: '08:00' })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Cô Hạnh'), cfgLich
    );
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Họp phụ huynh toàn lớp 12A (Phòng 201)', ngay: dT1, gio: '08:00', dia_diem: 'P.201' })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Ngọc'), cfgLich
    );
    const dsT1 = listTasks().filter(t => t.due === `${dT1}T08:00`);
    evalCase('T', 'T1: Cùng một sự kiện nhắc lại khác câu chữ cùng nhóm + cùng giờ → chỉ giữ 1 việc',
        dsT1.length === 1,
        `Tạo thành ${dsT1.length} việc: ${dsT1.map(t => t.title).join(' | ')}`);

    // T2: Hai sự kiện HOÀN TOÀN KHÁC NHAU diễn ra cùng giờ trong cùng 1 nhóm (chia ca / chia tổ)
    // Cảnh báo bug trong autoplan.js: `(doanChat && t.chat === doanChat && t.due === ev.due)` nuốt nhầm việc #2!
    const dT2 = dayStr(11);
    const kqT2 = autoNoiBo.apDungKetQua({
        su_kien: [
            ev({ tieu_de: 'Tổ 1 thuyết trình Ngữ văn (Phòng 201)', ngay: dT2, gio: '14:00', dia_diem: 'P.201' }),
            ev({ tieu_de: 'Tổ 2 thực hành thí nghiệm Hóa (Phòng TN)', ngay: dT2, gio: '14:00', dia_diem: 'Phòng TN' })
        ]
    }, nguonChat('Lớp 12A - Thông báo chung', 'Cô Hạnh'), cfgLich);
    const dsT2 = listTasks().filter(t => t.due === `${dT2}T14:00`);
    evalCase('T', 'T2: Hai sự kiện KHÁC nhau diễn ra song song cùng giờ trong cùng nhóm → giữ ĐỦ cả 2 việc',
        dsT2.length === 2,
        `Chỉ lưu ${dsT2.length}/2 việc (${dsT2.map(t => t.title).join(', ')}); lý do loại: ${(kqT2.loi || []).join('; ')}`);

    // T3: Cùng 1 sự kiện báo ở 2 nhóm: nhóm A chỉ biết ngày (cả ngày), nhóm B bổ sung giờ cụ thể (17:00)
    const dT3 = dayStr(12);
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Nộp đề cương ôn tập Toán', ngay: dT3, gio: '' })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Cô Hạnh'), cfgLich
    );
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Nộp đề cương ôn tập môn Toán', ngay: dT3, gio: '17:00' })] },
        nguonChat('Ban Cán Sự 12A', 'Minh'), cfgLich
    );
    const dsT3 = listTasks().filter(t => t.due?.startsWith(dT3) && /toán|đề cương/i.test(t.title));
    evalCase('T', 'T3: Cùng việc ở 2 nhóm (1 bên cả ngày, 1 bên bổ sung 17:00) → gộp còn 1 việc thay vì tạo 2',
        dsT3.length === 1,
        `Tạo thành ${dsT3.length} việc song song (${dsT3.map(t => `${t.title}[${t.due}]`).join(' | ')}) vì giongViec so sánh due tuyệt đối`);

    // T4: Cùng 1 sự kiện lệch 15 phút (nhóm báo 07:30 bắt đầu, tin nhắc báo 07:15 tập trung)
    const dT4 = dayStr(13);
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Quay phóng sự sân trường khối 12', ngay: dT4, gio: '07:30' })] },
        nguonChat('CLB Kỹ thuật & Media', 'Tuấn'), cfgLich
    );
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Tập trung quay phóng sự sân trường', ngay: dT4, gio: '07:15' })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Ngọc'), cfgLich
    );
    const dsT4 = listTasks().filter(t => t.due?.startsWith(dT4) && /phóng sự/i.test(t.title));
    evalCase('T', 'T4: Cùng sự kiện bị nhắc lệch 15 phút (07:30 vs 07:15 tập trung) → nhận diện trùng/gộp',
        dsT4.length === 1,
        `Tạo thành ${dsT4.length} việc (${dsT4.map(t => `${t.title}[${t.due}]`).join(' | ')})`);

    // T5: Cùng 1 sự kiện dùng đồng nghĩa & viết tắt chéo nhóm (không lặp chuỗi ngày giống nhau trong tin gốc)
    const dT5 = dayStr(14);
    const tBhyt1 = createTask({ title: 'Đóng tiền bảo hiểm y tế học sinh', due: dT5 }, {
        type: 'zalo', chat: 'Lớp 12A - Thông báo chung', sender: 'Lớp 12A - Thông báo chung',
        content: 'Hạn cuối thứ hai đóng 632k bảo hiểm y tế cho cô chủ nhiệm'
    });
    const tBhyt2 = createTask({ title: 'Nộp lệ phí BHYT năm học mới', due: dT5 }, {
        type: 'zalo', chat: 'Ban Cán Sự 12A', sender: 'Ban Cán Sự 12A',
        content: 'Chiều đầu tuần chuyển khoản BHYT vào quỹ ban cán sự'
    });
    const khopDongNghiaT5 = giongViec(tBhyt1, tBhyt2) || viecCoTheLienQuan(tBhyt2).some(t => t.id === tBhyt1.id);
    evalCase('T', 'T5: Trùng việc chéo nhóm dùng đồng nghĩa & viết tắt ("tiền bảo hiểm y tế" ↔ "lệ phí BHYT")',
        khopDongNghiaT5,
        'giongViec chỉ khớp từ y hệt và viecCoTheLienQuan đòi >=2 token trùng → không nhận ra trùng việc');

    // T6: ĐỤNG LỊCH — hai sự kiện hoàn toàn khác nhau chồng lấn khoảng giờ (08:00–10:30 vs 09:00–11:00 cùng ngày)
    const dT6 = dayStr(15);
    notices.length = 0;
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Thi thử môn Toán khối 12', ngay: dT6, gio: '08:00', gio_ket_thuc: '10:30', dia_diem: 'P.302' })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Cô Hạnh'), cfgLich
    );
    const kqT6 = autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Khám sức khỏe định kỳ lớp 12A', ngay: dT6, gio: '09:00', gio_ket_thuc: '11:00', dia_diem: 'Phòng Y tế' })] },
        nguonChat('Ban Cán Sự 12A', 'Minh'), cfgLich
    );
    const coCanhBaoDungLich = Boolean(
        kqT6?.xungDot?.length || kqT6?.trungGio?.length
        || notices.some(n => /đụng lịch|trùng giờ|chồng|xung đột/i.test(`${n.title} ${n.body}`))
        || listTasks().some(t => t.due === `${dT6}T09:00` && /đụng|trùng|chồng/i.test(t.note || ''))
    );
    evalCase('T', 'T6: Phát hiện đụng lịch khi 2 sự kiện khác nhau chồng khoảng giờ (08:00–10:30 vs 09:00–11:00)',
        coCanhBaoDungLich,
        'gio_ket_thuc chỉ ghi vào văn bản note ("Đến 10:30"), không có trường thời lượng/kết thúc hay cảnh báo chồng lịch');

    // ===========================================================================
    // NHÓM D: SỰ KIỆN DÀI NGÀY (KÉO DÀI 4 NGÀY LIÊN TIẾP: ngày +2 → ngày +5)
    // ===========================================================================
    console.log('\n── [Nhóm D] Sự kiện dài ngày (dải 4 ngày liên tiếp, truy vấn ngày giữa, bản tin & nhắc)');

    // D1: Bộ dò dates.js nhận dạng dải ngày dạng rút gọn phổ biến "14-17/11" hoặc "từ 14-17/11"
    const mDai = timMocThoiGian('Từ 14-17/11 tổ chức Hội trại Kỹ năng toàn khối 12 tại khu sinh thái');
    const batCaHaiMoc = mDai.hits.some(h => /\b14\b/.test(h.text)) && mDai.hits.some(h => /17\/11/.test(h.text));
    evalCase('D', 'D1: dates.js bắt trọn CẢ ngày đầu (14) và ngày cuối (17/11) trong chuỗi "Từ 14-17/11"',
        batCaHaiMoc && nenGuiGLM(mDai, false),
        `hits=${JSON.stringify(mDai.hits)} — "14-17" bị hiểu nhầm ngày 14 tháng 17 rồi ăn luôn ký tự khiến bỏ sót cả 14 lẫn 17/11 (nenGuiGLM=false)!`);

    // D2: lich.chuanHoa hỗ trợ ngày kết thúc cho sự kiện nhiều ngày
    const dStart = dayStr(2);
    const dMid1 = dayStr(3);
    const dMid2 = dayStr(4);
    const dEnd = dayStr(5);
    const chuanDai = chuanHoa({
        tieu_de: 'Hội trại Kỹ năng Khối 12 (4 ngày)',
        ngay: dStart, gio: '07:00',
        ngay_ket_thuc: dEnd, gio_ket_thuc: '17:00',
        dia_diem: 'Khu sinh thái Ba Vì'
    }, new Date(NOW));
    const giuNgayKetThuc = Boolean(
        chuanDai.ev?.ngay_ket_thuc === dEnd || chuanDai.ev?.dueEnd?.startsWith(dEnd) || chuanDai.ev?.endDate === dEnd
    );
    evalCase('D', 'D2: lich.chuanHoa lưu được ngày kết thúc cho sự kiện nhiều ngày (ngay_ket_thuc)',
        giuNgayKetThuc,
        `Kết quả chuanHoa bỏ mất ngày kết thúc: ${JSON.stringify(chuanDai.ev)}`);

    // Tạo nhiệm vụ sự kiện dài ngày thực tế trong kho tasks
    const taskDai = createTask({
        title: `Hội trại Kỹ năng Khối 12 (${vnDay(2)} → ${vnDay(5)})`,
        due: `${dStart}T07:00`,
        note: `Từ ${dStart} 07:00 đến ${dEnd} 17:00 tại Khu sinh thái`
    }, { type: 'lich', chat: 'Lớp 12A - Thông báo chung', sender: 'Cô Hạnh', content: `Hội trại dài 4 ngày từ ${vnDay(2)} đến ${vnDay(5)}` });

    // D3: Trợ lý xem_lich ở Ngày 2–3 (giữa kỳ hội trại 4 ngày) có thấy hội trại đang diễn ra không
    const ctxD3 = { phien: null, nguon: new Map(), hanhDong: [], timThem: [] };
    const kqXemGiuaKy = await chayLenh('xem_lich', { tu_ngay: dMid1, den_ngay: dMid2 }, ctxD3);
    evalCase('D', 'D3: troly.xem_lich khi hỏi ngày giữa sự kiện (Ngày 2–3) vẫn hiện sự kiện dài ngày đang diễn ra',
        kqXemGiuaKy.text.includes('Hội trại Kỹ năng Khối 12'),
        `xem_lich(${dMid1} → ${dMid2}) trả: "${kqXemGiuaKy.text}" (vì task chỉ có 1 mốc due=${dStart}T07:00)`);

    // D4: Bản tin sáng Ngày 2 (dMid1 lúc 07:30) — sự kiện 4 ngày đang diễn ra có bị xếp nhầm vào VIỆC QUÁ HẠN không
    banTinPrompt = '';
    setSecret('openrouterApiKey', 'sk-or-v1-eval-bantin-0123456789');
    try {
        await bantin.taoBanTin({ buoi: 'sang', now: dateOffset(3, 7, 30) });
    } finally {
        setSecret('openrouterApiKey', '');
    }
    const mucQuaHan = (banTinPrompt.match(/== VIỆC QUÁ HẠN([\s\S]*?)(?=== |$)/) || [])[1] || '';
    const mucHomNay = (banTinPrompt.match(/== VIỆC HÔM NAY([\s\S]*?)(?=== |$)/) || [])[1] || '';
    evalCase('D', 'D4: Bản tin sáng Ngày 2 không xếp nhầm sự kiện dài ngày đang diễn ra vào VIỆC QUÁ HẠN',
        mucHomNay.includes('Hội trại Kỹ năng Khối 12') && !mucQuaHan.includes('Hội trại Kỹ năng Khối 12'),
        `Bản tin sáng Ngày 2 xếp Hội trại đang diễn ra vào ${mucQuaHan.includes('Hội trại Kỹ năng Khối 12') ? 'VIỆC QUÁ HẠN' : '(vắng mặt)'} thay vì VIỆC HÔM NAY`);

    // D5: Bộ nhắc lịch (reminders.tinhMocNhac) cho sự kiện dài ngày có nhắc các ngày tiếp theo (Ngày 2–4) không
    const mocDai = tinhMocNhac(taskDai, { beforeMinutes: [1440, 60, 0], allDayEveningBefore: '20:00', allDayAt: '07:00' });
    const ngayNhacSet = new Set(mocDai.map(m => {
        const dt = new Date(m.luc);
        return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
    }));
    evalCase('D', 'D5: reminders.tinhMocNhac sinh được mốc nhắc cho các ngày sau (Ngày 2/3/4) của sự kiện dài ngày',
        ngayNhacSet.has(dMid1) || ngayNhacSet.has(dMid2) || ngayNhacSet.has(dEnd),
        `Chỉ nhắc xoay quanh Ngày 1 (${[...ngayNhacSet].join(', ')}) — 0 mốc nhắc cho Ngày 2 (${dMid1}) → Ngày 4 (${dEnd})`);

    // D6: Việc chen ngang vào Ngày 2 (dMid1 14:00) trong kỳ Hội trại dài 4 ngày → có phát hiện va chạm ngày không
    notices.length = 0;
    const kqChenGiua = autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Học phụ đạo Toán tăng cường buổi chiều', ngay: dMid1, gio: '14:00', dia_diem: 'P.105' })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Cô Hạnh'), cfgLich
    );
    const canhBaoChenGiua = Boolean(
        kqChenGiua?.xungDot?.length
        || notices.some(n => /đụng lịch|chồng|trùng|đang diễn ra/i.test(`${n.title} ${n.body}`))
        || listTasks().some(t => t.due === `${dMid1}T14:00` && /Hội trại|đụng|trùng/i.test(t.note || ''))
    );
    evalCase('D', 'D6: Việc mới chen vào Ngày 2 (14:00) giữa kỳ Hội trại 4 ngày → cảnh báo va chạm lịch',
        canhBaoChenGiua,
        `Tạo im lặng việc lúc ${dMid1}T14:00 mà không hề biết Chủ nhân đang trong kỳ Hội trại ${dStart} → ${dEnd}`);

    // ===========================================================================
    // NHÓM K: SỰ KIỆN CÓ NHIỀU KHÂU BỊ NHẮC ĐI NHẮC LẠI NHIỀU LẦN (6 KHÂU / 3 NHÓM)
    // ===========================================================================
    console.log('\n── [Nhóm K] Sự kiện có 6 khâu bị nhắc đi nhắc lại nhiều lần across 3 nhóm + nhiễu');

    // Gieo 70 tin nhiễu đời thường trước để tạo nền hỗn loạn
    for (let i = 0; i < 40; i++) {
        seedMsg('Lớp 12A - Thông báo chung', i % 2 ? 'Minh' : 'Lan', `Bài tập hóa câu ${i} làm ra đáp án mấy vậy tụi bay, chụp gửi tao với`, (40 + i * 25) * MIN);
    }
    for (let i = 0; i < 30; i++) {
        seedMsg('CLB Kỹ thuật & Media', 'Tú', `Bảo trì máy chiếu phòng A${(i % 3) + 1} ngày ${i}, thay dây VGA`, (35 + i * 20) * MIN);
    }

    // Khâu 1 (Đăng ký & chốt danh sách): BỊ NHẮC LẶP 12 LẦN trong 4 ngày + tin cuối báo ĐÃ XONG KHÂU 1
    const khau1Spam = [
        'Nhắc các bạn đăng ký danh sách hội trại 20/11 vào link lớp trước thứ 4 nha',
        'Ủa hội trại 20/11 nộp danh sách cho lớp trưởng hay bí thư vậy mọi người',
        'Ai đi hội trại 20/11 thì ghi tên vô bảng đăng ký liền đi chiều chốt rồi',
        'Nhắc lại lần nữa: danh sách tham gia hội trại 20/11 còn thiếu tổ 3 nha',
        'Mấy bạn chưa điền form danh sách hội trại 20/11 nhanh tay giùm Ngọc với',
        'Danh sách hội trại 20/11 ai đổi suất thì báo trước 17h để còn sửa danh sách',
        'Check lại tên trong danh sách hội trại 20/11 coi có sai chính tả không nha',
        'Chốt sơ bộ danh sách hội trại 20/11 hiện đang 38 bạn rồi đó',
        'Nhắc khẩn bạn nào chưa nộp danh sách trại 20/11 chiều nay khóa form',
        'Danh sách hội trại 20/11 tổ 4 mới gửi bổ sung thêm 4 bạn nữa nè',
        'Ủa vậy danh sách hội trại 20/11 chốt xong chưa để mình báo thầy',
        'Hỏi lại lần cuối danh sách hội trại 20/11 còn sót ai nữa không'
    ];
    khau1Spam.forEach((txt, idx) => {
        seedMsg(idx % 3 === 0 ? 'Ban Cán Sự 12A' : 'Lớp 12A - Thông báo chung', idx % 2 ? 'Ngọc' : 'Minh', txt, (4 * DAY) - idx * 4 * HOUR);
    });
    const maK1Xong = seedMsg('Lớp 12A - Thông báo chung', 'Cô Hạnh',
        'XÁC NHẬN: Danh sách tham gia hội trại 20/11 lớp 12A đã CHỐT XONG đủ 42 bạn rồi, không nhận thêm hay sửa nữa nhé.',
        25 * MIN);

    // Khâu 2 (Đóng tiền hậu cần trại): BỊ NHẮC LẶP 10 LẦN
    const khau2Spam = [
        'Nhắc cả lớp đóng 150k tiền quỹ hậu cần hội trại 20/11 cho thủ quỹ Ngọc',
        'Ai chưa chuyển khoản 150k tiền hội trại 20/11 thì ck sớm mua đồ trang trí',
        'Cập nhật: mới có 18 bạn nộp tiền hội trại 20/11, các bạn còn lại đóng nhanh',
        'Tiền hậu cần hội trại 20/11 nhớ ghi rõ tên khi chuyển khoản cho Ngọc nha',
        'Lại nhắc tiếp vụ đóng 150k hội trại 20/11 đó mấy ông mấy bà ơi',
        'Ban cán sự nhắc đóng tiền quỹ trại 20/11 dứt điểm trong tuần này',
        'Ngọc ơi tao vừa ck 150k hội trại 20/11 rồi check giùm nha',
        'Thống kê còn 9 bạn chưa đóng tiền hậu cần hội trại 20/11, mai thu tiếp ở lớp',
        'Nhắc nhẹ tiền quỹ trại 20/11 đừng để tới sát ngày mới đưa tiền mặt nha',
        'Hạn chót thu tiền trại 20/11 là hết tối mai để ban hậu cần đi chợ đầu mối'
    ];
    khau2Spam.forEach((txt, idx) => {
        seedMsg(idx % 2 ? 'Ban Cán Sự 12A' : 'Lớp 12A - Thông báo chung', idx % 2 ? 'Ngọc' : 'Vy', txt, (3 * DAY) - idx * 5 * HOUR);
    });

    // Khâu 3, 5, 6 viết tự nhiên (KHÔNG dán nhãn "Khâu 3/5/6:" giả tạo) để đo khả năng chống ngập lặp thực sự!
    const maK3 = seedMsg('CLB Kỹ thuật & Media', 'Tuấn',
        'Tiết mục hội trại 20/11 lớp 12A nhớ gửi file nhạc nền MP3 và slide màn hình LED cho Tuấn trước 20h00 Thứ 5.',
        2 * DAY + 3 * HOUR);

    const maK4Cu = seedMsg('Lớp 12A - Thông báo chung', 'Minh',
        'Lịch tổng duyệt văn nghệ hội trại 20/11 dự kiến lúc 14h00 Thứ 6 tại Sân A nhé cả lớp.',
        2 * DAY);
    const maK4Moi = seedMsg('Ban Cán Sự 12A', 'Cô Hạnh',
        'ĐÍNH CHÍNH LỊCH hội trại 20/11: Dời giờ tổng duyệt văn nghệ từ 14h00 sang 16h30 Thứ 6 tại Hội trường B2 (các việc khác giữ nguyên).',
        4 * HOUR);
    seedMsg('Lớp 12A - Thông báo chung', 'Phong', 'Ủa tổng duyệt văn nghệ hội trại 20/11 vẫn 14h00 Thứ 6 ngoài Sân A đúng không?', 2 * HOUR);
    seedMsg('Lớp 12A - Thông báo chung', 'Tùng', 'Nghe nói 14h00 Thứ 6 tập trung Sân A tổng duyệt văn nghệ hội trại 20/11 hả bay?', 90 * MIN);

    const maK5 = seedMsg('Ban Cán Sự 12A', 'Khánh',
        'Sáng khai mạc hội trại 20/11 tập trung đúng 06h15 cổng trường dựng khung trại, nhớ mang dây rút nhựa và kìm bấm.',
        6 * HOUR);

    const maK6 = seedMsg('Ban Cán Sự 12A', 'Ngọc',
        'Sau bế mạc hội trại 20/11 nhớ thu bạt sạch sẽ và nộp hóa đơn đỏ quyết toán cho thủ quỹ trước 18h00 Chủ nhật.',
        5 * HOUR);

    // K1: Hỏi tự nhiên về tất cả đầu việc của hội trại 20/11 → xem 22 tin nhắc lặp K1/K2 có đẩy mất K3, K4 mới, K5, K6 không
    const ctxK1 = { phien: null, nguon: new Map(), hanhDong: [], timThem: [] };
    const kqK1 = await chayLenh('tim_lien_quan', { cau_hoi: 'chuẩn bị hội trại 20/11 phải làm những gì nộp gì mấy giờ ở đâu' }, ctxK1);
    const thayK3 = kqK1.text.includes(`[T:${maK3}]`);
    const thayK4 = kqK1.text.includes(`[T:${maK4Moi}]`);
    const thayK5 = kqK1.text.includes(`[T:${maK5}]`);
    const thayK6 = kqK1.text.includes(`[T:${maK6}]`);
    evalCase('K', 'K1: troly.tim_lien_quan giữ đủ 4 khâu hiếm (nhạc/LED, 16:30 tổng duyệt, 06:15 dựng trại, hóa đơn) giữa 22 tin nhắc lặp',
        thayK3 && thayK4 && thayK5 && thayK6,
        `Trong 12 tin trả về chỉ thấy: K3=${thayK3}, K4=${thayK4}, K5=${thayK5}, K6=${thayK6} (bị các tin nhắc lặp hội trại 20/11 chiếm hết chỗ)`);

    // K2: Hỏi trạng thái Khâu 1 ("danh sách hội trại 20/11 đã chốt xong chưa") → tin xác nhận mới nhất đứng Top 3
    const kqK2 = kho.timTinLienQuan('danh sách hội trại 20/11 đã chốt xong chưa', { gioiHan: 10 });
    const rankK1Xong = kqK2.findIndex(t => t.ma === maK1Xong);
    evalCase('K', 'K2: Tin mới nhất xác nhận hoàn thành Khâu 1 ("CHỐT XONG 42 bạn") xếp Top 3 trên 12 tin nhắc cũ',
        rankK1Xong >= 0 && rankK1Xong < 3,
        `Đứng hạng ${rankK1Xong >= 0 ? rankK1Xong + 1 : 'ngoài Top 10'}; Top 1 là: "${kqK2[0]?.noiDung?.slice(0, 75)}"`);

    // K3: Đính chính Khâu 4 ("16h30 Hội trường B2") phải xếp TRÊN cả tin cũ ("14h00 Sân A") lẫn 2 tin hỏi nhầm sau đó
    const kqK3 = kho.timTinLienQuan('tổng duyệt văn nghệ hội trại 20/11 mấy giờ ở đâu', { gioiHan: 10 });
    const iMoiK4 = kqK3.findIndex(t => t.ma === maK4Moi);
    const iCuK4 = kqK3.findIndex(t => t.ma === maK4Cu);
    evalCase('K', 'K3: Đính chính Khâu 4 ("16h30 Hội trường B2") đứng đầu/trên tin cũ ("14h00 Sân A") và câu hỏi nhầm',
        iMoiK4 !== -1 && (iCuK4 === -1 || iMoiK4 < iCuK4) && iMoiK4 === 0,
        `Hạng bản đính chính=${iMoiK4 >= 0 ? iMoiK4 + 1 : 'ngoài Top 10'}, bản cũ=${iCuK4 >= 0 ? iCuK4 + 1 : 'ngoài Top 10'}; Top 1 hiện tại: "${kqK3[0]?.noiDung?.slice(0, 80)}"`);

    // K4: 3 lời nhắc lặp Khâu 2 khác ngày/giờ/câu chữ qua apDungKetQua có gộp thành 1 công việc hay sinh 3 việc trùng
    const dK2 = dayStr(20);
    const dK2S2 = dayStr(21);
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Đóng tiền quỹ hậu cần hội trại 20/11', ngay: dK2 })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Ngọc'), cfgLich
    );
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Chuyển khoản 150k tiền trại 20/11 cho thủ quỹ', ngay: dK2, gio: '20:00' })] },
        nguonChat('Ban Cán Sự 12A', 'Vy'), cfgLich
    );
    autoNoiBo.apDungKetQua(
        { su_kien: [ev({ tieu_de: 'Hạn cuối nộp phí hội trại 20/11 trước khi đi chợ', ngay: dK2S2, gio: '19:00' })] },
        nguonChat('Lớp 12A - Thông báo chung', 'Cô Hạnh'), cfgLich
    );
    const viecKhau2 = listTasks().filter(t => /20\/11/.test(t.title) && /tiền|quỹ|150k|phí/i.test(t.title));
    evalCase('K', 'K4: 3 lời nhắc lặp cùng Khâu 2 (khác nhóm, khác câu chữ, thêm giờ/dời hạn) → không tạo trùng 3 việc',
        viecKhau2.length === 1,
        `Đẻ ra ${viecKhau2.length} việc trùng cho cùng Khâu 2: ${viecKhau2.map(t => `${t.title}[${t.due}]`).join(' | ')}`);

    // K5: Nhóm Lớp 12A tích lũy 19 đầu việc/lời nhắc cho hội trại 20/11 (vượt MAX_CUNG_CHAT=12 + MAX_KHAC_CHAT=5)
    // → việc gốc Khâu 1 tạo 5 ngày trước có còn lọt nổi vào soanviec.viecCoTheLienQuan khi có nhắc lại Khâu 1 không?
    const dK1Goc = dayStr(19);
    const tKhau1Goc = createTask({ title: 'Chốt danh sách tham gia hội trại 20/11', due: dK1Goc }, {
        type: 'lich', chat: 'Lớp 12A - Thông báo chung', sender: 'Cô Hạnh',
        content: 'Đăng ký hội trại 20/11 lớp 12A'
    });
    tKhau1Goc.createdAt = new Date(NOW - 5 * DAY).toISOString();
    for (let i = 1; i <= 18; i++) {
        const tPhu = createTask({ title: `Nhắc chuẩn bị hội trại 20/11 lớp 12A khâu hậu cần ${i}`, due: dayStr(22) }, {
            type: 'zalo', chat: 'Lớp 12A - Thông báo chung', sender: 'Ngọc', content: `Hội trại 20/11 lớp 12A nhớ chuẩn bị đồ ${i}`
        });
        tPhu.createdAt = new Date(NOW - (19 - i) * HOUR).toISOString();
    }
    const tNhacLaiK1 = createTask({ title: 'Nhắc lại kiểm tra danh sách trại 20/11', due: dK1Goc }, {
        type: 'lich', chat: 'Lớp 12A - Thông báo chung', sender: 'Minh',
        content: 'Hội trại 20/11 lớp 12A nhắc lại danh sách tham gia'
    });
    const lqK5 = viecCoTheLienQuan(tNhacLaiK1);
    evalCase('K', 'K5: Nhóm có 19 đầu việc/lời nhắc chen ngang → soanviec vẫn giữ lại được việc gốc Khâu 1 (tạo 5 ngày trước)',
        lqK5.some(t => t.id === tKhau1Goc.id),
        `MAX_CUNG_CHAT=12 & MAX_KHAC_CHAT=5 đều bị 18 việc mới hơn cùng nhắc "hội trại 20/11" chiếm sạch → mất dấu việc gốc Khâu 1`);

    // K6: 2 khâu cùng thuộc sự kiện biểu diễn 20/11 ở 2 nhóm nhưng không lặp cùng 2 từ khóa
    const tAudio = createTask({ title: 'Xuất file nhạc nền MP3 và slide màn hình LED', due: dayStr(23) }, {
        type: 'lich', chat: 'CLB Kỹ thuật & Media', sender: 'Tuấn', content: 'Gửi qua ổ cứng phòng kỹ thuật trước tối thứ 5'
    });
    const tCaMua = createTask({ title: 'Chạy thử tiết mục văn nghệ tập thể khối 12', due: dayStr(24) }, {
        type: 'lich', chat: 'Ban Cán Sự 12A', sender: 'Cô Hạnh', content: 'Hát múa đồng diễn tại hội trường chiều thứ 6'
    });
    const lqK6 = viecCoTheLienQuan(tCaMua);
    evalCase('K', 'K6: soanviec nối được 2 khâu cùng tiết mục chéo nhóm dùng từ vựng khác ("nhạc nền MP3/LED" ↔ "văn nghệ hát múa")',
        lqK6.some(t => t.id === tAudio.id),
        'viecCoTheLienQuan chỉ đếm >= 2 token giống hệt nên 0 phát hiện liên quan chéo nhóm khi diễn đạt khác thuật ngữ');

    // K7: Tin nhắn báo ĐÃ HOÀN THÀNH Khâu 1 đi qua pipeline → việc Khâu 1 có được tự đóng/đề xuất hoàn thành không?
    const truocDone = listTasks().filter(t => t.id === tKhau1Goc.id && t.status === 'done').length;
    await handleMessage({
        sender: 'Lớp 12A - Thông báo chung', groupName: 'Lớp 12A - Thông báo chung', isGroup: true,
        nguoiGui: 'Cô Hạnh', kind: 'chat', guiLuc: NOW - 10 * MIN,
        content: 'Khâu 1 hội trại 20/11 chốt danh sách tham gia đã XONG hoàn toàn rồi nhé cả lớp.'
    });
    const sauDone = listTasks().find(t => t.id === tKhau1Goc.id)?.status === 'done';
    evalCase('K', 'K7: Khi tin nhắn xác nhận "Khâu 1 ... đã XONG" tới → việc Khâu 1 được tự đóng (không kẹt todo mãi)',
        truocDone === 0 && sauDone,
        'planner chỉ có action "doi | huy" (không có "xong") và pipeline offline chưa xử lý câu báo hoàn thành → Khâu 1 vẫn nằm todo');

    // ===========================================================================
    // TỔNG HỢP ĐIỂM NĂNG LỰC CHUYÊN SÂU
    // ===========================================================================
    const byGroup = new Map();
    for (const r of results) {
        const g = byGroup.get(r.group) || { pass: 0, fail: 0 };
        if (r.ok) g.pass++;
        else g.fail++;
        byGroup.set(r.group, g);
    }
    const total = results.length;
    const totalPass = results.filter(r => r.ok).length;
    const totalFail = total - totalPass;
    const pct = total ? Math.round((totalPass / total) * 100) : 0;

    const TEN = {
        T: 'T. Sự kiện trùng & chồng lấn',
        D: 'D. Sự kiện dài ngày (4 ngày liên tiếp)',
        K: 'K. Sự kiện nhiều khâu nhắc lặp lại'
    };

    console.log('\n══════════════════════════════════════════════════════════════════════════════');
    console.log('📊 BẢNG ĐIỂM CHẨN ĐOÁN — SỰ KIỆN PHỨC TẠP');
    for (const [k, g] of byGroup) {
        const t = g.pass + g.fail;
        const p = Math.round((g.pass / t) * 100);
        console.log(`  • ${TEN[k].padEnd(42)} ${String(g.pass).padStart(2)}/${String(t).padEnd(2)} PASS (${p}%)`);
    }
    console.log('──────────────────────────────────────────────────────────────────────────────');
    console.log(`  🏁 TỔNG ĐIỂM: ${totalPass}/${total} ĐẠT (${pct}%) · ${totalFail} THIẾU SÓT LỘ RÕ`);

    const fails = results.filter(r => !r.ok);
    if (fails.length) {
        console.log('\n🔍 CÁC THIẾU SÓT LỘ RÕ:');
        fails.forEach((f, i) => {
            console.log(`  ${i + 1}. [${f.group}] ${f.name}`);
            if (f.detail) console.log(`     → ${f.detail}`);
        });
    }
    console.log('══════════════════════════════════════════════════════════════════════════════');

    process.exitCode = STRICT && totalFail > 0 ? 1 : 0;
} finally {
    flushPending();
    kho.dongKho();
    await new Promise(r => mockBT.close(r)).catch(() => {});
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* dọn thư mục tạm */ }
}
