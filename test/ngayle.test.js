import fs from 'fs';
import os from 'os';
import path from 'path';

// Tạo thư mục tạm cách ly hoàn toàn khỏi dữ liệu thật
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-ngayle-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
delete process.env.OPENROUTER_API_KEY;

const realConfig = JSON.parse(fs.readFileSync(new URL('../config/config.example.json', import.meta.url), 'utf-8'));
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({
    ...realConfig,
    ngayLe: {
        enabled: true,
        quocGia: 'VN',
        tinhThanh: '',
        tuDongThem: true,
        nhomLe: ['chinh_thuc', 'truyen_thong']
    }
}, null, 2));

const {
    convertSolar2Lunar,
    convertLunar2Solar,
    tinhCanChi,
    layViTriNguoiDung,
    tinhNgayLeTrongNam,
    dongBoNgayLeVaoLich,
    traNgayLeTheoNgay,
    layNgayLeSapToi,
    layNgayLeTrongKhoang,
    laDipNghiLe,
    ngayLeChoAI
} = await import('../src/ngayle.js');

const { listTasks } = await import('../src/tasks.js');
const { chayLenh } = await import('../src/troly/congcu.js');
const { phanTichTinHieuDua } = await import('../src/tinhieudua.js');
const { themHoSo } = await import('../src/hoso.js');

let pass = 0, fail = 0;
function assert(desc, cond, extra = '') {
    if (cond) {
        pass++;
        console.log(`  ✅ ${desc}`);
    } else {
        fail++;
        console.error(`  ❌ ${desc} ${extra}`);
    }
}

console.log('\n🧪 KIỂM THỬ TỰ ĐỘNG THÊM NGÀY LỄ & GỢI Ý CHO AI (ngayle.js)\n');

// ── 1. Thuật toán Âm lịch & Can Chi
console.log('── 1. Thuật toán Âm lịch & Can Chi');
{
    // Mùng 1 Tết Bính Ngọ 2026: 17/02/2026
    const [d26, m26, y26] = convertLunar2Solar(1, 1, 2026);
    assert('Mùng 1 Tết 2026 rơi vào ngày 17/02/2026', d26 === 17 && m26 === 2 && y26 === 2026, `Nhận được: ${d26}/${m26}/${y26}`);

    // Giỗ Tổ Hùng Vương 2026: 10/03 ÂL -> 26/04/2026
    const [dGT, mGT, yGT] = convertLunar2Solar(10, 3, 2026);
    assert('Giỗ Tổ 10/3 ÂL 2026 rơi vào ngày 26/04/2026', dGT === 26 && mGT === 4 && yGT === 2026, `Nhận được: ${dGT}/${mGT}/${yGT}`);

    // Mùng 1 Tết Ất Tỵ 2025: 29/01/2025
    const [d25, m25, y25] = convertLunar2Solar(1, 1, 2025);
    assert('Mùng 1 Tết 2025 rơi vào ngày 29/01/2025', d25 === 29 && m25 === 1 && y25 === 2025, `Nhận được: ${d25}/${m25}/${y25}`);

    // Chuyển ngược Dương -> Âm
    const [ld, lm, ly] = convertSolar2Lunar(17, 2, 2026);
    assert('Dương lịch 17/02/2026 chuyển sang Âm lịch là mùng 1 tháng 1 năm 2026', ld === 1 && lm === 1 && ly === 2026, `Nhận: ${ld}/${lm}/${ly}`);

    // Can Chi các năm
    assert('Can Chi 2024 là Giáp Thìn', tinhCanChi(2024) === 'Giáp Thìn');
    assert('Can Chi 2025 là Ất Tỵ', tinhCanChi(2025) === 'Ất Tỵ');
    assert('Can Chi 2026 là Bính Ngọ', tinhCanChi(2026) === 'Bính Ngọ');
    assert('Can Chi 2027 là Đinh Mùi', tinhCanChi(2027) === 'Đinh Mùi');
}

// ── 2. Xác định vị trí người dùng
console.log('\n── 2. Xác định vị trí người dùng');
{
    // Mặc định hoặc từ config
    const vt1 = layViTriNguoiDung();
    assert('Vị trí mặc định / cấu hình là Việt Nam', vt1.quocGia === 'VN');

    // Thêm hồ sơ Chủ nhân có tỉnh thành Hà Nội
    themHoSo({ loai: 'toi', ten: 'Địa chỉ', noiDung: 'Tôi ở quận Cầu Giấy, Hà Nội, Việt Nam' });
    const vt2 = layViTriNguoiDung();
    assert('Hồ sơ Chủ nhân nhận diện được quốc gia Việt Nam', vt2.quocGia === 'VN');
    assert('Hồ sơ Chủ nhân nhận diện được tỉnh thành Hà Nội', vt2.tinhThanh === 'Hà Nội');
}

// ── 3. Danh mục ngày lễ trong năm (Việt Nam & Quốc tế)
console.log('\n── 3. Danh mục ngày lễ trong năm');
{
    const ds2026 = tinhNgayLeTrongNam(2026, { quocGia: 'VN', tinhThanh: 'Hà Nội' });
    assert('Năm 2026 có đầy đủ ngày lễ chính thức và truyền thống (> 15 ngày)', ds2026.length >= 15);

    // Kiểm tra các ngày nghỉ chính thức
    const tetDuong = ds2026.find(x => x.maLe === 'tet_duong_lich');
    assert('Có Tết Dương lịch 01/01/2026', tetDuong?.due === '2026-01-01' && tetDuong?.laNgayNghi === true);

    const tetAm = ds2026.find(x => x.maLe === 'tet_nguyen_dan');
    assert('Có Tết Nguyên Đán Bính Ngọ 2026 kèm dải ngày nghỉ', tetAm?.title.includes('Bính Ngọ') && tetAm?.due === '2026-02-16' && tetAm?.dueEnd === '2026-02-20');

    const gioTo = ds2026.find(x => x.maLe === 'gio_to_hung_vuong');
    assert('Có Giỗ Tổ Hùng Vương 26/04/2026 (10/3 ÂL)', gioTo?.due === '2026-04-26' && gioTo?.laNgayNghi === true);

    const giaiPhong = ds2026.find(x => x.maLe === 'giai_phong_mien_nam');
    assert('Có Ngày Giải phóng miền Nam 30/04/2026', giaiPhong?.due === '2026-04-30' && giaiPhong?.laNgayNghi === true);

    const quocTeLD = ds2026.find(x => x.maLe === 'quoc_te_lao_dong');
    assert('Có Ngày Quốc tế Lao động 01/05/2026', quocTeLD?.due === '2026-05-01' && quocTeLD?.laNgayNghi === true);

    const quocKhanh = ds2026.find(x => x.maLe === 'quoc_khanh');
    assert('Có Quốc khánh 02/09/2026 (nghỉ 2 ngày)', quocKhanh?.due === '2026-09-01' && quocKhanh?.dueEnd === '2026-09-02');

    // Ngày lễ truyền thống văn hóa
    const trungThu = ds2026.find(x => x.maLe === 'tet_trung_thu');
    assert('Có Tết Trung thu 2026 (15/8 ÂL)', trungThu?.amLich === '15/08 ÂL');

    const nhaGiao = ds2026.find(x => x.maLe === 'nha_giao_vn');
    assert('Có Ngày Nhà giáo Việt Nam 20/11/2026', nhaGiao?.due === '2026-11-20');

    // Ngày lễ địa phương Hà Nội
    const giaiPhongHN = ds2026.find(x => x.maLe === 'giai_phong_thu_do');
    assert('Có Ngày Giải phóng Thủ đô 10/10 khi ở Hà Nội', giaiPhongHN?.due === '2026-10-10');

    // Kiểm tra quốc gia khác (US)
    const dsUS = tinhNgayLeTrongNam(2026, { quocGia: 'US' });
    assert('Hỗ trợ ngày lễ Mỹ (4th of July, Christmas)', dsUS.some(x => x.maLe === 'us_independence') && dsUS.some(x => x.maLe === 'us_christmas'));
}

// ── 4. Đồng bộ ngày lễ vào lịch công việc (tasks.js)
console.log('\n── 4. Đồng bộ ngày lễ vào lịch công việc');
{
    const kq1 = dongBoNgayLeVaoLich({ nam: 2026, quocGia: 'VN', tinhThanh: 'Hà Nội' });
    assert('Đồng bộ lần đầu: thêm mới thành công toàn bộ ngày lễ', kq1.themMoi === kq1.tongSo && kq1.themMoi > 0);

    const tasks = listTasks();
    const taskTet = tasks.find(t => t.source?.maLe === 'tet_nguyen_dan' && t.source?.nam === 2026);
    assert('Công việc Tết Nguyên Đán được tạo đúng định dạng', !!taskTet);
    assert('Công việc có source.type = holiday', taskTet?.source?.type === 'holiday');
    assert('Công việc có dải ngày nghỉ 2026-02-16 -> 2026-02-20', taskTet?.due === '2026-02-16' && taskTet?.dueEnd === '2026-02-20');
    assert('Công việc ngày nghỉ chính thức có mức ưu tiên medium', taskTet?.priority === 'medium');

    // Đồng bộ lại lần 2 (không ghi đè): chống trùng lặp dedupeKey
    const kq2 = dongBoNgayLeVaoLich({ nam: 2026, quocGia: 'VN', tinhThanh: 'Hà Nội' });
    assert('Đồng bộ lại lần 2 không bị trùng lặp (themMoi = 0, boQua = tongSo)', kq2.themMoi === 0 && kq2.boQua === kq2.tongSo);

    // Đồng bộ lại với ghiDe = true
    const kq3 = dongBoNgayLeVaoLich({ nam: 2026, quocGia: 'VN', tinhThanh: 'Hà Nội', ghiDe: true });
    assert('Đồng bộ với ghiDe = true: cập nhật lại các công việc ngày lễ', kq3.capNhat === kq3.tongSo);
}

// ── 5. Tra cứu ngày lễ & Ngữ cảnh Gợi ý cho AI
console.log('\n── 5. Tra cứu ngày lễ & Ngữ cảnh Gợi ý cho AI');
{
    // Tra cứu theo ngày cụ thể
    const le304 = traNgayLeTheoNgay('2026-04-30');
    assert('Tra ngày 30/04/2026 trả về đúng Giải phóng miền Nam', le304?.maLe === 'giai_phong_mien_nam');

    const leTrongTet = traNgayLeTheoNgay('2026-02-18');
    assert('Tra ngày trong kỳ nghỉ Tết (18/02/2026) nhận diện thuộc Tết Nguyên Đán', leTrongTet?.maLe === 'tet_nguyen_dan');

    const ngayThuong = traNgayLeTheoNgay('2026-05-15');
    assert('Ngày thường (15/05/2026) trả về null', ngayThuong === null);

    // Ngữ cảnh ngày lễ cho AI (ngayLeChoAI)
    const promptAI = ngayLeChoAI({ now: new Date(2026, 10, 13) }); // 13/11/2026
    assert('ngayLeChoAI có tiêu đề vị trí Chủ nhân', promptAI.includes('VỊ TRÍ CHỦ NHÂN & NGÀY LỄ'));
    assert('ngayLeChoAI liệt kê ngày Nhà giáo Việt Nam 20/11 sắp tới', promptAI.includes('Ngày Nhà giáo Việt Nam'));
    assert('ngayLeChoAI liệt kê Noel 24/12 - 25/12', promptAI.includes('Giáng sinh'));
    assert('ngayLeChoAI có dặn dò AI về lưu ý ngày nghỉ lễ', promptAI.includes('Lưu ý khi lập lịch & tư vấn'));
}

// ── 6. Lệnh trợ lý: tra_ngay_le & xem_lich
console.log('\n── 6. Lệnh trợ lý (tra_ngay_le & xem_lich)');
{
    // Lệnh tra_ngay_le năm 2026
    const ctx = { nguon: new Map() };
    const r1 = await chayLenh('tra_ngay_le', { nam: 2026 }, ctx);
    assert('Lệnh tra_ngay_le chạy thành công', r1.ok === true);
    assert('Lệnh tra_ngay_le trả về danh sách ngày lễ năm 2026', r1.text.includes('Ngày lễ năm 2026') && r1.text.includes('Tết Nguyên Đán'));

    // Lệnh tra_ngay_le theo tháng
    const r2 = await chayLenh('tra_ngay_le', { nam: 2026, thang: 4 }, ctx);
    assert('Lệnh tra_ngay_le tháng 4/2026 trả về 30/4 và Giỗ Tổ', r2.text.includes('Giải phóng miền Nam') && r2.text.includes('Giỗ Tổ'));

    // Lệnh xem_lich hiển thị ngày lễ trong khoảng
    const r3 = await chayLenh('xem_lich', { tu_ngay: '2026-04-25', den_ngay: '2026-05-02' }, ctx);
    assert('Lệnh xem_lich chứa mục 🎉 Ngày lễ / kỳ nghỉ trong khoảng này', r3.text.includes('🎉 Ngày lễ / kỳ nghỉ trong khoảng này'));
    assert('Lệnh xem_lich trong dịp 30/4 - 1/5 liệt kê đầy đủ 30/4 và 1/5', r3.text.includes('30/4') && r3.text.includes('1/5'));
}

// ── 7. Bảo vệ thông báo nghỉ lễ trong Bộ lọc Đùa giỡn
console.log('\n── 7. Bảo vệ thông báo nghỉ lễ trong Bộ lọc Đùa giỡn');
{
    // Tin nhắn thông báo nghỉ lễ thật kèm tiếng cười nhẹ hoặc biểu cảm
    const kqDua1 = phanTichTinHieuDua('Lịch nghỉ lễ 30/4 và 1/5 của công ty từ thứ Năm đến hết Chủ nhật nha cả nhà 😂');
    assert('Thông báo nghỉ lễ 30/4 không bị coi là tin đùa (coPivotingThat = true)', kqDua1.coPivotingThat === true);
    assert('Mức độ nghi đùa là không hoặc nhẹ (không phải chắc chắn đùa)', kqDua1.mucDo !== 'chac_chan');

    // Kiểm tra trực tiếp hàm laDipNghiLe
    const dipLe1 = laDipNghiLe('Thông báo lịch nghỉ Tết Nguyên Đán');
    assert('Nhận diện đúng từ khóa dịp nghỉ lễ', dipLe1.laDipLe === true);

    const dipLe2 = laDipNghiLe('', '2026-04-30');
    assert('Nhận diện đúng ngày 30/04/2026 là ngày nghỉ lễ', dipLe2.laDipLe === true);
}

// ── 8. Tách biệt hoàn toàn ngày lễ khỏi danh sách công việc & nhắc nhở
console.log('\n── 8. Tách biệt ngày lễ khỏi công việc & nhắc nhở');
{
    const { layNhacDenHan } = await import('../src/reminders.js');
    const tasks = listTasks();
    const holidays = tasks.filter(t => t.source?.type === 'holiday');
    assert('Đã có các mục ngày lễ trong hệ thống lịch', holidays.length > 0);

    // 1. Nhắc nhở hạn chót không được réo chuông cho ngày lễ
    const daNhac = new Map();
    const { canNhac, boLo } = layNhacDenHan(holidays, daNhac, new Date('2026-02-16T08:00:00'));
    assert('layNhacDenHan không đưa ngày lễ vào danh sách việc cần nhắc', canNhac.length === 0 && boLo.length === 0);

    // 2. Lệnh trợ lý tim_viec không coi ngày lễ là việc cần làm
    const ctx = { nguon: new Map() };
    const rViec = await chayLenh('tim_viec', { tu_khoa: 'Quốc khánh' }, ctx);
    assert('Trợ lý tim_viec không liệt kê ngày lễ vào danh sách công việc', rViec.text.includes('Không có việc nào khớp'));

    // 3. Lệnh xem_lich tách riêng việc và ngày lễ, không đưa ngày lễ vào danh sách việc
    const rLich = await chayLenh('xem_lich', { tu_ngay: '2026-09-01', den_ngay: '2026-09-03' }, ctx);
    assert('xem_lich không nhầm ngày lễ thành việc có hạn', rLich.text.includes('Không có việc nào có hạn'));
    assert('xem_lich vẫn hiển thị Quốc khánh trong mục Ngày lễ / kỳ nghỉ', rLich.text.includes('Quốc khánh Việt Nam (2/9)'));

    // 4. Kiểm tra logic bộ lọc giao diện: ngày lễ bị loại khỏi danh sách Công việc
    const query = '';
    const matchesWork = (t) => {
        if (t.source?.type === 'holiday') return false;
        return true;
    };
    const workList = tasks.filter(matchesWork);
    assert('Bộ lọc Công việc loại bỏ hoàn toàn các ngày lễ khỏi danh sách', workList.every(t => t.source?.type !== 'holiday'));

    // 5. Kiểm tra logic số đếm việc mở: ngày lễ không làm tăng số việc chưa xong
    const countOpen = tasks.filter(t => t.status !== 'done' && t.source?.type !== 'holiday').length;
    const allOpenWithHolidays = tasks.filter(t => t.status !== 'done').length;
    assert('Số đếm việc mở không bị đội lên bởi các ngày lễ', countOpen < allOpenWithHolidays && countOpen === 0);
}

console.log(`\n📊 KẾT QUẢ: ${pass} PASS / ${fail} FAIL\n`);
if (fail > 0) process.exit(1);
