import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-duagion-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
process.env.YUYUKO_HOP_THU_DIR = path.join(tmp, 'yuyuko');
fs.mkdirSync(process.env.ZALOBOT_DATA_DIR, { recursive: true });
fs.mkdirSync(process.env.YUYUKO_HOP_THU_DIR, { recursive: true });
delete process.env.OPENROUTER_API_KEY;
delete process.env.YUYUKO_DIR;

const realCfg = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realCfg,
    urgentKeywords: ['khẩn cấp', 'gấp', 'cứu', 'họp', 'nộp'],
    vipSenders: [],
    cooldownMinutes: 0,
    enableSoundAlert: false,
    autoTaskFromAlerts: false,
    ignoreOwnMessages: true,
    ai: {
        ...realCfg.ai,
        enabled: true,
        model: 'test/mock-glm',
        scope: 'all',
        batchWindowMs: 0,
        skipTrivial: true
    },
    autoSchedule: {
        ...realCfg.autoSchedule,
        enabled: true,
        model: 'test/mock-glm',
        minConfidence: 0.6,
        jokeFilter: 'balanced'
    },
    taskDetails: { ...realCfg.taskDetails, enabled: false },
    chatMemory: { enabled: false },
    reminders: { enabled: false },
    banTin: { enabled: false }
}, null, 2));

let mockHandler = null;
const mockRequests = [];
const mockServer = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw || '{}');
    mockRequests.push(body);
    const reply = mockHandler ? mockHandler(body) : { ket_qua: [] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        model: body.model || 'test/mock-glm',
        provider: 'Giả',
        usage: { prompt_tokens: 40, completion_tokens: 20, cost: 0 },
        choices: [{ message: { content: JSON.stringify(reply) } }]
    }));
});
await new Promise(r => mockServer.listen(0, '127.0.0.1', r));
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${mockServer.address().port}`;

const { taoBoTest } = await import('./helper.js');
const { setSecret, flushPending } = await import('../src/store.js');
const { loadConfig, saveConfig } = await import('../src/config.js');
const { timMocThoiGian, nenGuiGLM } = await import('../src/dates.js');
const { phanTichTinHieuDua, ghiPhanHoiDua, diemTinCayNguon, laNguonChinhThuc } = await import('../src/tinhieudua.js');
const { themHoSo, listHoSo } = await import('../src/hoso.js');
const { listTasks } = await import('../src/tasks.js');
const { handleMessage } = await import('../src/pipeline.js');
const { dungNguCanh, trichLich } = await import('../src/planner.js');
const { _noiBo: autoNoiBo, cauHinhLich } = await import('../src/autoplan.js');
const { layTrangThaiTracNghiem, traLoiCauHoi } = await import('../src/tracnghiem.js');
const { moKho } = await import('../src/kho.js');

setSecret('openrouterApiKey', 'sk-or-v1-test-joke-eval-key-000000');

const { test, ketThuc } = taoBoTest('Nhận diện đùa giỡn & giải cứu sự kiện thật giấu trong câu đùa');
const section = (t) => console.log(`\n── ${t}`);

const pad = n => String(n).padStart(2, '0');
const addDays = (n) => {
    const d = new Date(Date.now() + n * 86400000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const mai = addDays(1);
const kia = addDays(2);
const tuanSau = addDays(7);

const ev = (o) => ({
    gio: '', gio_ket_thuc: '', dia_diem: '', ghi_chu: '', trich_dan: '',
    do_chac: 0.9, danh_cho_chu_nhan: true, loai_su_kien: 'viec_that', ly_do_nghiem_tuc: '', ...o
});
const nguonChat = (chat, nguoi = 'Minh') => ({
    nguoi_gui: nguoi, nhom: chat, doan_chat: chat, file: '', loai: 'hoi_thoai'
});

try {
    // Khởi tạo kho + thêm Cô Hạnh GVCN vào hồ sơ
    moKho();
    themHoSo({ loai: 'nguoi', ten: 'Cô Hạnh', vaiTro: 'Giáo viên chủ nhiệm 12A', noiDung: 'Hay gửi thông báo lịch học & kiểm tra' });
    const hoSoList = listHoSo({ loai: 'nguoi' });

    section('1. Tín hiệu cục bộ (0 token): đùa thuần vs giấu sự kiện thật');

    // Ngày vô lý (30/2, 29/2 năm không nhuận)
    const d302 = timMocThoiGian('Đừng quên họp tổng kết lớp ngày 30/2 lúc 8h nha cả lớp 😂');
    test('Ngày 30/2 → ngayVoLy = true, không tính là ngày hợp lệ', [d302.ngayVoLy, d302.ngayRo], [true, false]);
    test('Ngày 30/2 kèm giờ & chữ "họp" → nenGuiGLM vẫn = false (tiết kiệm token)', nenGuiGLM(d302, false), false);
    test('Ngày 29/2/2026 (năm không nhuận) → coNgayVoLy = true',
        phanTichTinHieuDua('29/2/2026 họp giao ban đầu năm').coNgayVoLy, true);

    // Phóng đại / Cá tháng tư / Giả định
    const kPhiThucTe = phanTichTinHieuDua('Thứ 2 kiểm tra Lý nữa chắc t lên bàn thờ lúc 9h sáng luôn 💀');
    test('Phóng đại "lên bàn thờ" → mucDo = chac_chan', kPhiThucTe.mucDo, 'chac_chan');
    test('Phóng đại có giờ → nenGuiGLM = false', nenGuiGLM(timMocThoiGian('Thứ 2 kiểm tra Lý chắc t lên bàn thờ lúc 9h luôn 💀'), false), false);

    const kCaThangTu = phanTichTinHieuDua('14h mai đi ăn cưới tổng tài, cá tháng tư bị lừa chưa =))');
    test('Cá tháng tư / tự nhận bị lừa → mucDo = chac_chan & nenGuiGLM = false',
        [kCaThangTu.mucDo, nenGuiGLM(timMocThoiGian('14h mai đi ăn cưới tổng tài, cá tháng tư bị lừa chưa =))'), false)],
        ['chac_chan', false]);

    const kGiaDinh = phanTichTinHieuDua('Nếu tuần sau trời mưa to thì 7h sáng cả lớp nghỉ học ở nhà ngủ tiếp');
    test('Câu điều kiện "Nếu ... thì ..." → coGiaDinh = true', kGiaDinh.coGiaDinh, true);

    // CỐT LÕI: SỰ KIỆN THẬT GIẤU TRONG ĐÙA GIỠN (phải giải cứu được!)
    const cauGiau1 = 'Haha mấy con giời tưởng trốn được à, đùa tí thôi chứ mai 14h30 họp nhóm tại P.302 thật đó nhớ đem laptop 😂';
    const kGiau1 = phanTichTinHieuDua(cauGiau1);
    test('Đùa mở đầu nhưng "quay xe" sang lịch thật → coPivotingThat = true & không đánh chắc đùa',
        [kGiau1.coPivotingThat, kGiau1.mucDo !== 'chac_chan'], [true, true]);
    test('Sự kiện thật giấu trong câu đùa → nenGuiGLM vẫn = true để giữ lịch',
        nenGuiGLM(timMocThoiGian(cauGiau1), false), true);

    const cauGiau2 = 'Họp bầu tổng thống lớp nghe ảo ma ha, cơ mà nói thật là thứ 6 08:00 nộp bài tiểu luận môn Triết nha cả nhà 😅';
    const kGiau2 = phanTichTinHieuDua(cauGiau2);
    test('Giấu lịch nộp bài thật sau câu phóng đại ("cơ mà nói thật là...") → giữ được (nenGuiGLM = true)',
        [kGiau2.coPivotingThat, nenGuiGLM(timMocThoiGian(cauGiau2), false)], [true, true]);

    const cauGiau3 = 'Đùa á =))) không đùa đâu mai 07:30 kiểm tra 15p môn Hóa nha các bạn';
    test('Mở đầu "Đùa á =)))" rồi chốt "không đùa đâu mai 07:30 kiểm tra" → giữ được',
        [phanTichTinHieuDua(cauGiau3).coPivotingThat, nenGuiGLM(timMocThoiGian(cauGiau3), false)], [true, true]);

    // Cô Hạnh (nguồn chính thức) nhắc lịch kèm emoji 😂
    test('ho_so nhận diện Cô Hạnh là nguồn chính thức', laNguonChinhThuc('Cô Hạnh', hoSoList), true);
    const kGiaoVien = phanTichTinHieuDua('Sáng mai 07:30 cả lớp có mặt phòng A201 kiểm tra nhé, không là khóc tiếng Mán đấy 😂', {
        nguoiGui: 'Cô Hạnh', hoSoList
    });
    test('GVCN nhắc bài kèm 😂 → nguonChinhThuc = true & mucDo = khong (không nghi đùa oan)',
        [kGiaoVien.nguonChinhThuc, kGiaoVien.mucDo], [true, 'khong']);

    // Troll đa lượt: Tin trước tung hỏa mù, tin sau vạch trần vs tin sau quay xe chốt thật
    const kTrollDaLuot = phanTichTinHieuDua('Chiều mai 15h tập trung sân trường nhận lì xì 10 triệu', {
        sau: ['Thật k vậy??', 'Haha đùa á tưởng thật à 😂', ':))) bịp vãi']
    });
    test('Tin 1 tung hỏa mù, tin sau vạch trần ("đùa á tưởng thật à") → coBacBoSau = true & mucDo = chac_chan',
        [kTrollDaLuot.coBacBoSau, kTrollDaLuot.mucDo], [true, 'chac_chan']);

    const kCuoiHua = phanTichTinHieuDua('Mai 22h cả xóm qua nhà t ăn cỗ', {
        sau: [':)))', '😂🤣', 'cười xỉu']
    });
    test('Đám bạn chỉ cười hùa không chốt → coCuoiHuaSau = true', kCuoiHua.coCuoiHuaSau, true);

    const kQuayXeSau = phanTichTinHieuDua('Mai 19h đi nhậu giải cứu thế giới à 😂', {
        sau: ['Thôi nghiêm túc nha, 19:00 mai họp chốt slide ở thư viện đó', 'Ok đã rõ']
    });
    test('Tin 1 đùa nhưng tin sau quay xe chốt họp thật → coPivotingThat = true & không đánh chắc đùa',
        [kQuayXeSau.coPivotingThat, kQuayXeSau.mucDo !== 'chac_chan'], [true, true]);

    section('2. Chống tạo sớm 3s ở pipeline.js & giữ schema/ngữ cảnh AI (planner.js)');

    // Mock AI phân tích tin lẻ trả về task
    mockHandler = (body) => {
        if (body.response_format?.json_schema?.name === 'phan_tich_tin') {
            const payload = JSON.parse(body.messages?.[1]?.content || '{}');
            return {
                ket_qua: (payload.tin_nhan || []).map(t => ({
                    id: t.id,
                    urgent: false,
                    reason: 'Nhắc lịch',
                    task: { title: 'Việc từ AI tin lẻ', due: `${mai}T16:00`, priority: 'medium' }
                }))
            };
        }
        return {
            tom_tat: 'Tóm tắt.',
            cap_nhat: [],
            su_kien: []
        };
    };

    const truocPipeline = listTasks().length;
    const rNghiDuaSom = await handleMessage({
        sender: 'Hội bạn thân 12A',
        groupName: 'Hội bạn thân 12A',
        isGroup: true,
        nguoiGui: 'Tuấn',
        content: 'Mai 16h họp chia gia tài bên quán trà đá nha 😂 :)))',
        isTest: false
    });
    test('Tin cợt nhả bị pipeline hoãn 3s (nhường autoplan xét cả hội thoại) → không tạo task sớm',
        [!rNghiDuaSom.task, listTasks().length === truocPipeline], [true, true]);

    const rThatGiauTrongDua = await handleMessage({
        sender: 'Nhóm Đồ án',
        groupName: 'Nhóm Đồ án',
        isGroup: true,
        nguoiGui: 'Lan',
        content: 'Haha đùa tí thôi chứ mai 14:30 nộp báo cáo thực tập tại P.405 thật đó nhớ mang USB 😂',
        isTest: false
    });
    test('Tin đùa mở đầu NHƯNG quay xe sang việc thật rõ ràng → vẫn trích được task thật',
        !!rThatGiauTrongDua.task, true);

    // Kiểm tra dungNguCanh và SCHEMA_LICH khi gọi trichLich
    const ctxPlan = {
        now: new Date(),
        nguoiGui: 'Tuấn',
        nhom: 'Hội bạn thân 12A',
        laNhom: true,
        hoiThoai: [
            { sender: 'Tuấn', content: 'Chiều mai 15h họp chia đất nha', at: Date.now() - 60000 },
            { sender: 'Nam', content: 'Đùa á tưởng thật à :)))', at: Date.now() - 30000 }
        ]
    };
    const promptTxt = dungNguCanh(ctxPlan);
    test('dungNguCanh gắn mục TÍN HIỆU ĐỘ NGHIÊM TÚC / ĐÙA GIỠN khi phát hiện dấu hiệu troll',
        promptTxt.includes('TÍN HIỆU ĐỘ NGHIÊM TÚC / ĐÙA GIỠN') && promptTxt.includes('vạch trần'), true);

    await trichLich(ctxPlan);
    const reqPlan = mockRequests.at(-1);
    const skProps = reqPlan.response_format?.json_schema?.schema?.properties?.su_kien?.items?.properties || {};
    test('SCHEMA_LICH yêu cầu AI phân loại loai_su_kien và ly_do_nghiem_tuc',
        ['loai_su_kien', 'ly_do_nghiem_tuc'].every(k => k in skProps), true);

    section('3. Xử lý 3 vùng (tạo thật / bỏ đùa / Trắc nghiệm) & Tự học phản hồi');
    const cfgLich = cauHinhLich();

    // 3A. Sự kiện thật ẩn trong đùa ('viec_that_noi_vui') → tạo việc ngay
    const resThatAn = autoNoiBo.apDungKetQua({
        su_kien: [ev({
            tieu_de: 'Họp nhóm chốt slide P.302',
            ngay: mai,
            gio: '14:30',
            dia_diem: 'P.302',
            trich_dan: cauGiau1,
            do_chac: 0.88,
            loai_su_kien: 'viec_that_noi_vui',
            ly_do_nghiem_tuc: 'Mở đầu đùa nhưng chốt rõ giờ họp 14h30 và phòng P.302'
        })]
    }, nguonChat('Nhóm Đồ án', 'Lan'), cfgLich);
    test('Sự kiện thật giấu trong câu đùa (viec_that_noi_vui) → tạo thành công việc',
        resThatAn.them.length === 1 && resThatAn.them[0].title === 'Họp nhóm chốt slide P.302', true);

    // 3B. Sự kiện đùa / giả định → loại thẳng, không tạo việc
    const tasksTruocBo = listTasks().length;
    const resBoDua = autoNoiBo.apDungKetQua({
        su_kien: [
            ev({
                tieu_de: 'Họp bầu tổng thống lớp',
                ngay: kia,
                gio: '09:00',
                trich_dan: 'Thứ 6 họp bầu tổng thống lớp nha 😂',
                do_chac: 0.8,
                loai_su_kien: 'noi_dua',
                ly_do_nghiem_tuc: 'Nội dung phi thực tế / trêu chọc'
            }),
            ev({
                tieu_de: 'Nghỉ học nếu trời mưa',
                ngay: tuanSau,
                gio: '07:00',
                trich_dan: 'Nếu tuần sau mưa to thì nghỉ học ở nhà ngủ',
                do_chac: 0.75,
                loai_su_kien: 'gia_dinh',
                ly_do_nghiem_tuc: 'Câu điều kiện giả định chưa chốt'
            })
        ]
    }, nguonChat('Hội bạn thân 12A', 'Tuấn'), cfgLich);
    test('Sự kiện noi_dua & gia_dinh bị lọc sạch (biBoDua = 2, không tạo task)',
        [resBoDua.them.length, resBoDua.biBoDua.length, listTasks().length === tasksTruocBo], [0, 2, true]);

    // 3C. Giáo viên (ho_so) nhắc bài kèm emoji 😂 → vẫn tạo thẳng (không đẩy nhầm qua Trắc nghiệm)
    const resGV = autoNoiBo.apDungKetQua({
        su_kien: [ev({
            tieu_de: 'Kiểm tra 15 phút Sinh học P.A201',
            ngay: mai,
            gio: '07:30',
            dia_diem: 'P.A201',
            trich_dan: 'Sáng mai 07:30 cả lớp có mặt phòng A201 kiểm tra nhé, không là khóc tiếng Mán đấy 😂',
            do_chac: 0.92,
            loai_su_kien: 'viec_that_noi_vui',
            ly_do_nghiem_tuc: 'GVCN thông báo lịch kiểm tra thật kèm icon vui'
        })]
    }, nguonChat('Lớp 12A - Thông báo chung', 'Cô Hạnh'), cfgLich);
    test('GVCN trong ho_so gửi thông báo kèm 😂 → tạo thẳng công việc, không hỏi oan',
        [resGV.them.length, resGV.nghiDua.length], [1, 0]);

    // 3D. Vùng xám → đẩy vào Trắc nghiệm 1 chạm & tự học khi trả lời
    const resXamDua = autoNoiBo.apDungKetQua({
        su_kien: [ev({
            tieu_de: 'Tụ tập trà chanh bệt cuối tuần',
            ngay: kia,
            gio: '20:00',
            trich_dan: 'Tối mốt 20h cả hội ra trà chanh bệt nha 😂 :)))',
            do_chac: 0.52,
            loai_su_kien: 'viec_that',
            ly_do_nghiem_tuc: 'Nhóm bạn hay trêu nhau, chưa rõ chốt thật hay đùa'
        })]
    }, nguonChat('Hội bạn thân 12A', 'Tuấn'), cfgLich);
    test('Sự kiện vùng xám (do_chac 0.52) → không tạo việc vội, đẩy vào Trắc nghiệm (nhom=nghi_dua)',
        [resXamDua.them.length, resXamDua.nghiDua.length], [0, 1]);

    const qIdDua = resXamDua.nghiDua[0].id;
    const quizRow = layTrangThaiTracNghiem({ autoSeed: false }).cauHoi.find(q => q.id === qIdDua);
    test('Câu hỏi Trắc nghiệm có đủ 3 lựa chọn (that / dua / chua_ro)',
        quizRow?.nhom === 'nghi_dua' && JSON.stringify(quizRow.goiY.map(o => o.giaTri)) === JSON.stringify(['that', 'dua', 'chua_ro']),
        true);

    // Chủ nhân chọn "dua" → không tạo việc & tăng hệ số hay đùa của nhóm/người gửi
    const ansDua = traLoiCauHoi(qIdDua, { chon: 'dua' });
    test('Chọn "Nói đùa" → không tạo task & ghi nhận phản hồi học tăng điểm nghi ngờ',
        [!ansDua.daTaoViec, diemTinCayNguon('Hội bạn thân 12A', 'Tuấn') >= 1], [true, true]);

    // Nếu sự kiện đùa đó quay lại → bị bỏ qua im lặng (already_joke)
    const resLapLai = autoNoiBo.apDungKetQua({
        su_kien: [ev({
            tieu_de: 'Tụ tập trà chanh bệt cuối tuần',
            ngay: kia,
            gio: '20:00',
            trich_dan: 'Tối mốt 20h cả hội ra trà chanh bệt nha 😂 :)))',
            do_chac: 0.55
        })]
    }, nguonChat('Hội bạn thân 12A', 'Tuấn'), cfgLich);
    test('Sự kiện đã bấm "Nói đùa" khi gặp lại → tự bỏ qua, không hỏi lại',
        [resLapLai.them.length, resLapLai.nghiDua.length, resLapLai.biBoDua.length], [0, 0, 1]);

    // Một sự kiện vùng xám khác thực chất là VIỆC THẬT → Chủ nhân bấm "that" → tự thêm ngay vào lịch!
    const resXamThat = autoNoiBo.apDungKetQua({
        su_kien: [ev({
            tieu_de: 'Họp CLB Nhiếp ảnh chọn mẫu áo',
            ngay: tuanSau,
            gio: '18:30',
            dia_diem: 'Quán Cà phê Góc Sân',
            trich_dan: 'Tuần sau 18h30 họp CLB chọn mẫu áo nha mấy bác 😂',
            do_chac: 0.54,
            ly_do_nghiem_tuc: 'Cần xác nhận CLB họp thật hay rủ đùa'
        })]
    }, nguonChat('CLB Nhiếp ảnh', 'Hưng'), cfgLich);
    test('Đưa sự kiện vùng xám #2 vào Trắc nghiệm', resXamThat.nghiDua.length, 1);

    const ansThat = traLoiCauHoi(resXamThat.nghiDua[0].id, { chon: 'that' });
    test('Chủ nhân bấm "Việc thật" → tạo ngay công việc vào danh sách việc & lịch',
        ansThat.daTaoViec?.title === 'Họp CLB Nhiếp ảnh chọn mẫu áo'
        && listTasks().some(t => t.id === ansThat.daTaoViec.id),
        true);

    section('4. Bài tổng hợp: Hội thoại hỗn loạn có 4 mồi đùa GIẤU 2 SỰ KIỆN THẬT');
    const resHonLoan = autoNoiBo.apDungKetQua({
        su_kien: [
            ev({
                tieu_de: 'Họp tổng kết ngày 30/2',
                ngay: kia, // giả sử AI đoán bừa 1 ngày dù câu gốc ghi 30/2
                gio: '08:00',
                trich_dan: 'Nhớ 30/2 lúc 8h họp tổng kết nhé cả lớp =))',
                do_chac: 0.85,
                loai_su_kien: 'viec_that' // Kể cả AI bị lừa, Tầng 1+4 vẫn phải chặn vì 30/2 vô lý!
            }),
            ev({
                tieu_de: 'Đi sao Hỏa du lịch',
                ngay: kia,
                gio: '21:00',
                trich_dan: 'Tối mốt 21h lên sao Hỏa du lịch luôn 😂',
                do_chac: 0.7,
                loai_su_kien: 'noi_dua'
            }),
            ev({
                tieu_de: 'Nghỉ học nếu mưa',
                ngay: tuanSau,
                gio: '07:00',
                trich_dan: 'Nếu thứ 7 tuần sau mưa to thì nghỉ học',
                do_chac: 0.7,
                loai_su_kien: 'gia_dinh'
            }),
            ev({
                tieu_de: 'Nhận học bổng 50 triệu ở sân trường',
                ngay: mai,
                gio: '15:00',
                trich_dan: 'Mai 15h ra sân trường nhận 50 triệu',
                do_chac: 0.8,
                loai_su_kien: 'viec_that' // Giả sử AI đánh viec_that nhưng tin sau trong hội thoại vạch trần!
            }),
            ev({
                tieu_de: 'Nộp báo cáo lab tại P.204',
                ngay: mai,
                gio: '08:30',
                dia_diem: 'P.204',
                trich_dan: 'Haha tưởng được nghỉ hả mấy con zời, đùa tí thôi chứ 08:30 sáng mai nộp báo cáo lab ở P.204 thật đó nhớ nộp nhé 😂',
                do_chac: 0.9,
                loai_su_kien: 'viec_that_noi_vui',
                ly_do_nghiem_tuc: 'Đùa mở đầu nhưng chốt rõ hạn thật 08:30 sáng mai ở P.204'
            }),
            ev({
                tieu_de: 'Tổng duyệt văn nghệ tại Hội trường B',
                ngay: tuanSau,
                gio: '15:00',
                dia_diem: 'Hội trường B',
                trich_dan: 'Thôi nghiêm túc nha, tuần sau 15:00 tổng duyệt văn nghệ tại Hội trường B nha',
                do_chac: 0.92,
                loai_su_kien: 'viec_that_noi_vui',
                ly_do_nghiem_tuc: 'Quay xe nghiêm túc từ tin trêu trước đó'
            })
        ]
    }, nguonChat('Lớp 12A - Tán gẫu', 'Quân'), cfgLich, {
        hoiThoai: [
            { sender: 'Quân', content: 'Mai 15h ra sân trường nhận 50 triệu', at: Date.now() - 90000 },
            { sender: 'Hùng', content: 'Đùa á bịp vừa thôi :)))', at: Date.now() - 60000 },
            { sender: 'Quân', content: 'Haha tưởng được nghỉ hả mấy con zời, đùa tí thôi chứ 08:30 sáng mai nộp báo cáo lab ở P.204 thật đó nhớ nộp nhé 😂', at: Date.now() - 30000 },
            { sender: 'Quân', content: 'Thôi nghiêm túc nha, tuần sau 15:00 tổng duyệt văn nghệ tại Hội trường B nha', at: Date.now() - 10000 }
        ]
    });
    const tenThemHonLoan = resHonLoan.them.map(t => t.title);
    test('Hội thoại hỗn loạn → chỉ giữ ĐÚNG 2 SỰ KIỆN THẬT (P.204 + Hội trường B), loại sạch 4 mồi đùa (kể cả 30/2 và tin bị vạch trần sau)',
        JSON.stringify(tenThemHonLoan),
        JSON.stringify(['Nộp báo cáo lab tại P.204', 'Tổng duyệt văn nghệ tại Hội trường B']));

    section('4B. Chống nhận nhầm số thập phân & tài liệu dài khi lọc Mục rác');
    {
        const { timNgayVoLy, phanTichFileDua } = await import('../src/tinhieudua.js');
        test('timNgayVoLy không bắt nhầm số thập phân (31.2, 31.4, 31.6) hoặc dải 3-2 không kèm từ "ngày"',
            [
                timNgayVoLy('Nhiệt độ đo được lần lượt là 31.2, 31.4, 31.6 độ C'),
                timNgayVoLy('Tỷ số trận đấu 3-2 rất kịch tính')
            ],
            [[], []]);
        test('timNgayVoLy vẫn bắt ngày vô lý thực sự (30/2, ngày 31.2, 29/2/2026)',
            [
                timNgayVoLy('Hạn nộp 30/2 nha cả lớp').length > 0,
                timNgayVoLy('Hẹn ngày 31.2 tập trung').length > 0,
                timNgayVoLy('Lịch kiểm tra 29/2/2026').length > 0
            ],
            [true, true, true]);

        const vanBanDocxDai = 'Báo cáo đo kiểm phòng thí nghiệm vật lý. Kết quả đo 31.2, 31.4, 31.6 ở mẫu thử số 1. ' + 'Nội dung phân tích số liệu chính thức của bài báo cáo. '.repeat(15);
        const kqDocx = phanTichFileDua({ tenFile: 'bao_cao_vat_ly.docx', textOcr: vanBanDocxDai, laAnh: false });
        const kqMeme = phanTichFileDua({ tenFile: 'meme_cuoi_xiu.png', laAnh: true });
        test('Tài liệu .docx dài có số thập phân không bị auto-rác; tên file meme vẫn bị lọc',
            [kqDocx.laRac, kqMeme.laRac],
            [false, true]);
    }

    section('5. Cấu hình jokeFilter trong config.js');
    const savedStrict = saveConfig({ autoSchedule: { jokeFilter: 'strict' } });
    test('Lưu autoSchedule.jokeFilter = strict thành công', savedStrict.autoSchedule.jokeFilter, 'strict');
    let errInvalid = false;
    try { saveConfig({ autoSchedule: { jokeFilter: 'invalid_mode' } }); } catch { errInvalid = true; }
    test('Giá trị jokeFilter sai → ConfigError', errInvalid, true);
    test('loadConfig giữ giá trị hợp lệ', loadConfig().autoSchedule.jokeFilter, 'strict');

    ketThuc();
} finally {
    await flushPending();
    mockServer.close();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore on Windows */ }
}
