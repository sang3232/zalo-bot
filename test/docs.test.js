import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { taoBoTest } from './helper.js';
import { docFile, luuDuocKhong } from '../src/docs.js';
import { ocrImage, ocrImages, cheDoOcr } from '../src/ocr.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { test, ketThuc } = taoBoTest('Đọc file & OCR ONNX cục bộ (docs.js, ocr.js, doc_text.py, ocr_local.py)');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-mau-'));
execFileSync(process.env.PYTHON || 'python', [path.join(__dirname, 'tao_mau.py'), dir], { env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
const f = name => path.join(dir, name);

// ═══════════════════════════════════════════════════
// 1. Trích chữ tài liệu (doc_text.py + docs.js)
// ═══════════════════════════════════════════════════
const docx = await docFile(f('lich_hop.docx'));
test('DOCX đọc được', docx.ok, true);
test('DOCX có đoạn văn', docx.text.includes('ngày 10/10/2026'), true);
test('DOCX có bảng theo hàng', docx.text.includes('Toán | 12/10/2026 | 07:30'), true);

const errOf = async (p) => { try { await p; return ''; } catch (e) { return e.message; } };
test('DOCX hỏng → ném lỗi rõ ràng (BadZipFile), không sập process', /BadZipFile|not a zip/i.test(await errOf(docFile(f('hong.docx')))), true);
test('DOCX zip-bomb (>150 MB giải nén) → chặn trước khi giải nén', /quá lớn/.test(await errOf(docFile(f('bom.docx')))), true);

const xlsx = await docFile(f('lich_thi.xlsx'));
test('XLSX: ô datetime thành dd/mm/yyyy HH:MM', xlsx.text.includes('Toán | 12/10/2026 07:30 | P.302'), true);
test('XLSX: ô date thành dd/mm/yyyy', xlsx.text.includes('Văn | 13/10/2026 | P.301'), true);

const xls = await docFile(f('lich_thi.xls'));
test('XLS (Excel 97-2003): đọc được', xls.ok, true);
test('XLS: ô ngày giờ thành dd/mm/yyyy HH:MM', xls.text.includes('Toán | 12/10/2026 07:30 | P.302 | 40'), true);
test('XLS: ô ngày thành dd/mm/yyyy, số lẻ giữ nguyên', xls.text.includes('Văn | 13/10/2026 | P.301 | 3.5'), true);
test('XLS: có tên trang tính', xls.text.includes('[Trang tính: Lịch thi]'), true);
const doiDuoi = await docFile(f('doi_duoi.xls'));
test('XLS thật ra là xlsx đổi đuôi: vẫn đọc', doiDuoi.text?.includes('Văn | 13/10/2026 | P.301'), true);
const xlsHtml = await docFile(f('bao_cao_html.xls'));
test('XLS thật ra là bảng HTML: đọc theo hàng, không có script', xlsHtml.text, 'Chỉ tiêu | Mã số\nTiền & tương đương tiền | 110');

const pptx = await docFile(f('ke_hoach.pptx'));
test('PPTX: đúng thứ tự trang chiếu', pptx.text.indexOf('Kế hoạch tháng 10') < pptx.text.indexOf('Hạn nộp báo cáo: 20/10/2026'), true);

const pdf = await docFile(f('thong_bao.pdf'));
test('PDF có lớp chữ', pdf.text.includes('14/10/2026'), true);
test('PDF: số trang', pdf.soTrang, 1);

const txt = await docFile(f('ghi_chu.txt'));
test('TXT tiếng Việt', txt.text, 'Nộp báo cáo quý trước 20/10/2026');

test('EXE: không đọc', (await docFile(f('virus.exe'))).ok, false);
test('Quá giới hạn dung lượng: không đọc', (await docFile(f('lich_hop.docx'), { maxMB: 0.0001 })).ok, false);

// ═══════════════════════════════════════════════════
// 2. OCR cục bộ Python ONNX (không phụ thuộc máy chủ ngoài)
// ═══════════════════════════════════════════════════
delete process.env.OCR_ENGINE;
test('Mặc định dùng OCR cục bộ (OCR_ENGINE=local)', cheDoOcr(), 'local');

const anh = await docFile(f('anh_lich.png'));
test('Ảnh PNG qua OCR cục bộ có đủ dấu + ngày', [anh.ok, anh.text.includes('15/10/2026'), /Trạm y tế/i.test(anh.text)], [true, true, true]);

const scan = await docFile(f('scan.pdf'));
test('PDF quét → OCR ảnh nhúng cục bộ có ngày', [scan.ok, scan.text.includes('15/10/2026'), /không có lớp chữ/.test(scan.ghiChu)], [true, true, true]);

const mixed = await docFile(f('mixed_scan.pdf'));
test('PDF hỗn hợp: giữ lớp chữ trang 1 + OCR ảnh trang 2', [
    mixed.ok,
    mixed.soTrang,
    mixed.text.includes('20/11/2026'),
    mixed.text.includes('21/11/2026') && /305/.test(mixed.text),
    /1\/2 trang không có lớp chữ/.test(mixed.ghiChu)
], [true, 2, true, true, true]);

// Chạy hàng loạt --batch trên ảnh khó: mờ, xoay 90°/180°, nghiêng 4°, chữ nhỏ 15px, nền tối, bảng 3 cột, 1x1, trắng, hỏng
const batchInputs = [
    f('anh_mo.png'),
    f('anh_xoay_90.png'),
    f('anh_xoay_180.png'),
    f('anh_nghieng.png'),
    f('anh_chu_nho.png'),
    f('anh_toi.png'),
    f('anh_bang.png'),
    f('anh_1px.png'),
    f('anh_trang.png'),
    f('anh_hong.png')
];
const batch = await ocrImages(batchInputs, 'vi');
const byName = Object.fromEntries(batch.map(r => [path.basename(r.path), r]));
test('Batch: trả về đủ 10 kết quả trong một lượt', batch.length, 10);
test('Batch: ảnh mờ vẫn đọc đúng ngày', [byName['anh_mo.png']?.ok, byName['anh_mo.png']?.text.includes('15/10/2026')], [true, true]);
test('Batch: ảnh xoay 90° tự xoay và đọc được', [byName['anh_xoay_90.png']?.ok, byName['anh_xoay_90.png']?.text.includes('15/10/2026')], [true, true]);
test('Batch: ảnh lộn ngược 180° tự đảo đúng', [byName['anh_xoay_180.png']?.ok, byName['anh_xoay_180.png']?.text.includes('15/10/2026')], [true, true]);
test('Batch: ảnh nghiêng 4° giữ tách đủ 3 dòng', [byName['anh_nghieng.png']?.lines, /Toán/i.test(byName['anh_nghieng.png']?.text), /Vật lý/i.test(byName['anh_nghieng.png']?.text), /Hoá học/i.test(byName['anh_nghieng.png']?.text)], [3, true, true, true]);
test('Batch: chữ nhỏ 15px vẫn đọc đúng ngày', [byName['anh_chu_nho.png']?.ok, byName['anh_chu_nho.png']?.text.includes('18/11/2026')], [true, true]);
test('Batch: ảnh nền tối (dark mode) tự đảo màu và đọc được', [byName['anh_toi.png']?.ok, /14:00/.test(byName['anh_toi.png']?.text) && /Vật lý/i.test(byName['anh_toi.png']?.text)], [true, true]);
test('Batch: ảnh bảng 3 cột giữ ngăn cách " | "', [byName['anh_bang.png']?.ok, byName['anh_bang.png']?.text.includes(' | '), /P\.204|P204/.test(byName['anh_bang.png']?.text)], [true, true, true]);
test('Batch: ảnh 1x1 và ảnh trắng trống → ok=true, text rỗng', [
    byName['anh_1px.png']?.ok, byName['anh_1px.png']?.text, byName['anh_1px.png']?.lines,
    byName['anh_trang.png']?.ok, byName['anh_trang.png']?.text, byName['anh_trang.png']?.lines
], [true, '', 0, true, '', 0]);
test('Batch: ảnh hỏng → ok=false với thông báo lỗi rõ, không sập batch', [byName['anh_hong.png']?.ok, Boolean(byName['anh_hong.png']?.error)], [false, true]);

// Ngôn ngữ CJK / fallback RapidOCR + tắt OCR + chế độ HTTP giả lập
const rapidRes = await ocrImage(f('anh_lich.png'), 'ch');
test('OCR --lang ch chuyển sang RapidOCR (local-rapidocr)', [rapidRes.engine, rapidRes.text.includes('15/10/2026')], ['local-rapidocr', true]);

process.env.OCR_ENGINE = 'off';
let offMsg = '';
try { await ocrImage(f('anh_lich.png')); } catch (e) { offMsg = e.message; }
test('OCR_ENGINE=off → báo tắt ngay, không chạy Python', [cheDoOcr(), /OCR đang tắt/.test(offMsg)], ['off', true]);

// Chế độ HTTP (tương thích ngược) với máy chủ giả trên 127.0.0.1
const ocrMock = http.createServer((req, res) => {
    let bytes = 0;
    req.on('data', c => { bytes += c.length; });
    req.on('end', () => {
        if (req.url === '/err') {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            return res.end(JSON.stringify({ error: 'OCR giả lập lỗi 500' }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ text: `HTTP OK (${bytes} bytes)`, line_count: 1 }));
    });
});
await new Promise(r => ocrMock.listen(0, '127.0.0.1', r));
process.env.OCR_ENGINE = 'http';
process.env.OCR_SERVER_URL = `http://127.0.0.1:${ocrMock.address().port}/ocr`;
const httpRes = await ocrImage(f('anh_lich.png'), 'vi');
test('OCR_ENGINE=http → gửi multipart lên HTTP server', [httpRes.engine, httpRes.text.startsWith('HTTP OK')], ['http', true]);
process.env.OCR_SERVER_URL = `http://127.0.0.1:${ocrMock.address().port}/err`;
let httpErr = '';
try { await ocrImage(f('anh_lich.png')); } catch (e) { httpErr = e.message; }
test('OCR_ENGINE=http lỗi 500 → báo lỗi rõ', /500.*OCR giả lập lỗi 500/.test(httpErr), true);
ocrMock.close();
delete process.env.OCR_ENGINE;
delete process.env.OCR_SERVER_URL;

// Tải về để giữ lâu dài: mọi loại file trừ file chạy được
test('Lưu: .xls / .doc / .zip / .rar / .mp4 cũ không đọc được vẫn tải', ['mau-bao-cao.xls', 'bai.doc', 'de.zip', 'tai lieu.rar', 'video.mp4'].every(luuDuocKhong), true);
test('Không tải file chạy được / lối tắt / cài đặt', ['setup.exe', 'a.BAT', 'x.scr', 'run.ps1', 'game.apk', 'link.lnk', 'hack.js', 'disk.iso', 'khong_duoi'].some(luuDuocKhong), false);

// Kết xuất ảnh ghép trang tài liệu (PDF / DOCX / XLSX / PPTX) cho Vision AI
{
    const { execFileSync } = await import('child_process');
    const { taoAnhTaiLieu } = await import('../src/docs.js');
    const pyBin = process.env.ZALOBOT_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    execFileSync(pyBin, ['-c', `
import os, sys, fitz, docx, openpyxl, pptx
d = sys.argv[1]
pdf = fitz.open()
for i in range(2):
    p = pdf.new_page()
    p.insert_text((72, 72), f'THONG BAO SO {i+1} - LICH THI MON TOAN 31.5 diem')
pdf.save(os.path.join(d, 'mau.pdf')); pdf.close()

doc = docx.Document()
doc.add_heading('Ke hoach hoc tap', level=1)
doc.add_paragraph('Noi dung on tap tuan 4, thi nghiem 31.2 do.')
doc.save(os.path.join(d, 'mau.docx'))

wb = openpyxl.Workbook()
ws = wb.active
ws.title = 'LichThi'
ws.append(['Mon', 'Ngay', 'Phong'])
ws.append(['Toan', '20/11', 'P301'])
wb.save(os.path.join(d, 'mau.xlsx'))

prs = pptx.Presentation()
s = prs.slides.add_slide(prs.slide_layouts[1])
s.shapes.title.text = 'Slide Bao Cao'
s.placeholders[1].text = 'Noi dung chinh cua nhom 2'
prs.save(os.path.join(d, 'mau.pptx'))
`, dir], { timeout: 20000 });

    for (const tenMau of ['mau.pdf', 'mau.docx', 'mau.xlsx', 'mau.pptx']) {
        const kqRender = await taoAnhTaiLieu(f(tenMau), { maxAnh: 4 });
        const b0 = kqRender.anh?.[0]?.b64 ? Buffer.from(kqRender.anh[0].b64, 'base64') : Buffer.alloc(0);
        const laPng = b0.subarray(1, 4).toString() === 'PNG';
        test(`taoAnhTaiLieu(${tenMau}) → trả mảng PNG hợp lệ + don()`,
            [kqRender.ok, kqRender.anh?.length >= 1, kqRender.anh?.length <= 4, kqRender.anh?.[0]?.mime, laPng, typeof kqRender.don],
            [true, true, true, 'image/png', true, 'function']);
        kqRender.don?.();
    }
}

fs.rmSync(dir, { recursive: true, force: true });
ketThuc();
