# -*- coding: utf-8 -*-
"""Tạo file mẫu cho test/docs.test.js: python tao_mau.py <thư_mục>"""
import datetime
import io
import os
import struct
import sys
import zipfile

out = sys.argv[1]
os.makedirs(out, exist_ok=True)

# DOCX: đoạn văn + bảng
import docx
d = docx.Document()
d.add_heading("THÔNG BÁO LỊCH HỌP PHỤ HUYNH", 1)
d.add_paragraph("Thời gian: 8h30 sáng Thứ Bảy, ngày 10/10/2026")
t = d.add_table(rows=2, cols=3)
for i, s in enumerate(["Môn", "Ngày thi", "Giờ"]):
    t.rows[0].cells[i].text = s
for i, s in enumerate(["Toán", "12/10/2026", "07:30"]):
    t.rows[1].cells[i].text = s
d.save(os.path.join(out, "lich_hop.docx"))

d2 = docx.Document()
d2.add_paragraph("Biên bản buổi vui chơi tập thể, mọi người rất vui.")
d2.save(os.path.join(out, "khong_lich.docx"))

# DOCX hỏng + DOCX zip-bomb giả (nén một khối rỗng > MAX_UNZIPPED 150 MB)
with open(os.path.join(out, "hong.docx"), "wb") as f:
    f.write(b"NOT-A-ZIP-CORRUPT-DOCX")
with zipfile.ZipFile(os.path.join(out, "bom.docx"), "w", compression=zipfile.ZIP_DEFLATED) as z:
    z.writestr("word/document.xml", b"A" * (155 * 1024 * 1024))

# XLSX: ô ngày giờ kiểu datetime
import openpyxl
wb = openpyxl.Workbook()
ws = wb.active
ws.title = "Lịch thi"
ws.append(["Môn", "Thời gian", "Phòng"])
ws.append(["Toán", datetime.datetime(2026, 10, 12, 7, 30), "P.302"])
ws.append(["Văn", datetime.date(2026, 10, 13), "P.301"])
wb.save(os.path.join(out, "lich_thi.xlsx"))
# File xlsx bị đổi đuôi thành .xls (gặp nhiều trong Zalo)
wb.save(os.path.join(out, "doi_duoi.xls"))


# XLS (Excel 97-2003, BIFF8 trong tệp OLE2) tự ghép — không cần xlwt
def biff(rc, data=b""):
    return struct.pack("<HH", rc, len(data)) + data


def ustr16(s):      # XLUnicodeString, độ dài 2 byte, luôn UTF-16
    return struct.pack("<HB", len(s), 1) + s.encode("utf-16-le")


def ustr8(s):       # ShortXLUnicodeString
    return struct.pack("<BB", len(s), 1) + s.encode("utf-16-le")


def xf(fmt):
    return biff(0x00E0, struct.pack("<HHHBBBBIIH", 0, fmt, 0, 0x20, 0, 0, 0, 0, 0, 0))


def serial(d):
    base = datetime.datetime(1899, 12, 30)
    return (d - base).total_seconds() / 86400


def make_xls(path, sheet, rows):
    fmts = [0, 14, 22]          # chung, ngày, ngày giờ — định dạng có sẵn của Excel
    font = biff(0x0031, struct.pack("<HHHHHBBBB", 200, 0, 0x7FFF, 400, 0, 0, 0, 0, 0) + ustr8("Arial"))
    head = (biff(0x0809, struct.pack("<HHHHII", 0x0600, 0x0005, 0, 1997, 0, 0x0600))
            + biff(0x0042, struct.pack("<H", 1200)) + biff(0x0022, struct.pack("<H", 0))
            + font * 5 + b"".join(xf(0) for _ in range(16)) + b"".join(xf(f) for f in fmts))
    bs_len = len(biff(0x0085, struct.pack("<IBB", 0, 0, 0) + ustr8(sheet)))
    eof = biff(0x000A)
    pos = len(head) + bs_len + len(eof)
    glob = head + biff(0x0085, struct.pack("<IBB", pos, 0, 0) + ustr8(sheet)) + eof
    body = biff(0x0809, struct.pack("<HHHHII", 0x0600, 0x0010, 0, 1997, 0, 0x0600))
    body += biff(0x0200, struct.pack("<IIHHH", 0, len(rows), 0, max(len(r) for r in rows), 0))
    for r, row in enumerate(rows):
        for c, v in enumerate(row):
            if isinstance(v, str):
                body += biff(0x0204, struct.pack("<HHH", r, c, 16) + ustr16(v))
            else:
                num, ix = v if isinstance(v, tuple) else (v, 16)
                body += biff(0x0203, struct.pack("<HHHd", r, c, ix, num))
    stream = glob + body + eof
    stream += b"\0" * max(0, 4096 - len(stream))          # >= 4096 byte: khỏi cần mini stream
    stream += b"\0" * (-len(stream) % 512)
    n = len(stream) // 512
    fat = [0xFFFFFFFD, 0xFFFFFFFE] + [3 + i for i in range(n - 1)] + [0xFFFFFFFE]
    fat += [0xFFFFFFFF] * (128 - len(fat))

    def entry(name, typ, child, start, size):
        nm = (name + "\0").encode("utf-16-le") if name else b""
        return (nm.ljust(64, b"\0") + struct.pack("<HBB", len(nm), typ, 1)
                + struct.pack("<III", 0xFFFFFFFF, 0xFFFFFFFF, child) + b"\0" * 16
                + struct.pack("<I", 0) + b"\0" * 16 + struct.pack("<III", start, size, 0))

    dirs = (entry("Root Entry", 5, 1, 0xFFFFFFFE, 0) + entry("Workbook", 2, 0xFFFFFFFF, 2, len(stream))
            + entry("", 0, 0xFFFFFFFF, 0, 0) * 2)
    hdr = (bytes.fromhex("D0CF11E0A1B11AE1") + b"\0" * 16
           + struct.pack("<HHHHH", 0x3E, 3, 0xFFFE, 9, 6) + b"\0" * 6
           + struct.pack("<IIIIIIIII", 0, 1, 1, 0, 4096, 0xFFFFFFFE, 0, 0xFFFFFFFE, 0)
           + struct.pack("<109I", 0, *([0xFFFFFFFF] * 108)))
    with open(path, "wb") as fh:
        fh.write(hdr + struct.pack("<128I", *fat) + dirs + stream)


make_xls(os.path.join(out, "lich_thi.xls"), "Lịch thi", [
    ["Môn", "Thời gian", "Phòng", "Số câu"],
    ["Toán", (serial(datetime.datetime(2026, 10, 12, 7, 30)), 18), "P.302", 40.0],
    ["Văn", (serial(datetime.datetime(2026, 10, 13)), 17), "P.301", 3.5],
])

# "Excel" thật ra là bảng HTML (phần mềm kế toán hay xuất kiểu này)
with open(os.path.join(out, "bao_cao_html.xls"), "w", encoding="utf-8") as f:
    f.write("\ufeff<html><body><table><tr><td>Chỉ tiêu</td><td>Mã số</td></tr>"
            "<tr><td>Tiền &amp; tương đương tiền</td><td>110</td></tr>"
            "<script>alert(1)</script></table></body></html>")

# PPTX tối thiểu: chỉ cần các slide XML
A = "http://schemas.openxmlformats.org/drawingml/2006/main"


def slide(text):
    return (f'<?xml version="1.0" encoding="UTF-8"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" '
            f'xmlns:a="{A}"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>')


with zipfile.ZipFile(os.path.join(out, "ke_hoach.pptx"), "w") as z:
    z.writestr("ppt/slides/slide2.xml", slide("Hạn nộp báo cáo: 20/10/2026"))
    z.writestr("ppt/slides/slide1.xml", slide("Kế hoạch tháng 10"))


# PDF có lớp chữ (viết tay, font Helvetica, chữ không dấu)
def make_pdf(path, text):
    content = f"BT /F1 18 Tf 50 750 Td ({text}) Tj ET".encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        b"<< /Length %d >>\nstream\n" % len(content) + content + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    buf = bytearray(b"%PDF-1.4\n")
    offsets = []
    for i, o in enumerate(objs, 1):
        offsets.append(len(buf))
        buf += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    xref = len(buf)
    buf += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    for off in offsets:
        buf += b"%010d 00000 n \n" % off
    buf += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    with open(path, "wb") as f:
        f.write(buf)


make_pdf(os.path.join(out, "thong_bao.pdf"), "Hop to dan pho ngay 14/10/2026 luc 19:30")

# Ảnh chữ + PDF quét + PDF hỗn hợp (trang 1 chữ số, trang 2 quét) — cho đường OCR cục bộ
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pypdf import PdfReader, PdfWriter


def pick_font(size):
    for p in (r"C:\Windows\Fonts\arial.ttf", r"C:\Windows\Fonts\segoeui.ttf", r"C:\Windows\Fonts\tahoma.ttf"):
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    return ImageFont.load_default()


font = pick_font(40)
font_small = pick_font(15)
font_mid = pick_font(30)

img = Image.new("RGB", (1200, 260), "white")
dr = ImageDraw.Draw(img)
dr.text((40, 40), "Lịch khám sức khoẻ: 9h00 ngày 15/10/2026", fill="black", font=font)
dr.text((40, 130), "Địa điểm: Trạm y tế phường", fill="black", font=font)
img.save(os.path.join(out, "anh_lich.png"))
img.save(os.path.join(out, "scan.pdf"), "PDF", resolution=150)

# Ảnh mờ Gaussian blur
blur_img = img.filter(ImageFilter.GaussianBlur(radius=1.6))
blur_img.save(os.path.join(out, "anh_mo.png"))

# Ảnh xoay 90 độ và 180 độ
img.rotate(-90, expand=True).save(os.path.join(out, "anh_xoay_90.png"))
img.rotate(180).save(os.path.join(out, "anh_xoay_180.png"))

# Ảnh nghiêng nhẹ 4 độ + nhiều dòng sát nhau
skew = Image.new("RGB", (900, 260), "white")
sd = ImageDraw.Draw(skew)
sd.text((40, 35), "Thứ 2: Toán lúc 07:30 phòng 204", fill="black", font=font_mid)
sd.text((40, 95), "Thứ 3: Vật lý lúc 08:15 phòng 205", fill="black", font=font_mid)
sd.text((40, 155), "Thứ 4: Hoá học lúc 09:00 phòng 206", fill="black", font=font_mid)
skew.rotate(4, expand=True, fillcolor="white").save(os.path.join(out, "anh_nghieng.png"))

# Ảnh chữ nhỏ 15px
small = Image.new("RGB", (760, 140), "white")
ImageDraw.Draw(small).text((30, 50), "Nộp đề cương ôn tập trước ngày 18/11/2026", fill="black", font=font_small)
small.save(os.path.join(out, "anh_chu_nho.png"))

# Ảnh nền tối chữ sáng (dark mode)
dark = Image.new("RGB", (900, 180), "#111827")
ImageDraw.Draw(dark).text((40, 60), "Học bù Vật lý lúc 14:00 thứ Sáu", fill="#f3f4f6", font=font)
dark.save(os.path.join(out, "anh_toi.png"))

# Ảnh bảng 3 cột rõ ràng
tbl = Image.new("RGB", (1100, 260), "white")
td = ImageDraw.Draw(tbl)
for row_i, cols in enumerate([
    ("Môn", "Giờ thi", "Phòng"),
    ("Toán", "07:30", "P.204"),
    ("Văn", "09:15", "P.301"),
]):
    y = 35 + row_i * 75
    td.text((40, y), cols[0], fill="black", font=font_mid)
    td.text((420, y), cols[1], fill="black", font=font_mid)
    td.text((780, y), cols[2], fill="black", font=font_mid)
tbl.save(os.path.join(out, "anh_bang.png"))

# Ảnh 1x1, ảnh trắng trống, ảnh hỏng
Image.new("RGB", (1, 1), "white").save(os.path.join(out, "anh_1px.png"))
Image.new("RGB", (400, 200), "white").save(os.path.join(out, "anh_trang.png"))
with open(os.path.join(out, "anh_hong.png"), "wb") as f:
    f.write(b"\x89PNG\r\n\x1a\nCORRUPT-DATA-NOT-AN-IMAGE")

# PDF hỗn hợp: trang 1 lớp chữ, trang 2 ảnh quét
p1_path = os.path.join(out, "_p1.pdf")
p2_img_path = os.path.join(out, "_p2_img.png")
p2_path = os.path.join(out, "_p2.pdf")
make_pdf(p1_path, "Thong bao lich thi hoc ky 1 ngay 20/11/2026 tai hoi truong A")
p2_img = Image.new("RGB", (1200, 240), "white")
ImageDraw.Draw(p2_img).text((40, 80), "Phòng thi số 305 vào lúc 07:30 ngày 21/11/2026", fill="black", font=font)
p2_img.save(p2_img_path)
p2_img.save(p2_path, "PDF", resolution=150)

writer = PdfWriter()
for src in (p1_path, p2_path):
    for page in PdfReader(src).pages:
        writer.add_page(page)
with open(os.path.join(out, "mixed_scan.pdf"), "wb") as fh:
    writer.write(fh)
for tmp_p in (p1_path, p2_img_path, p2_path):
    try:
        os.remove(tmp_p)
    except OSError:
        pass

with open(os.path.join(out, "ghi_chu.txt"), "w", encoding="utf-8") as f:
    f.write("Nộp báo cáo quý trước 20/10/2026")
with open(os.path.join(out, "virus.exe"), "wb") as f:
    f.write(b"MZ-khong-phai-chuong-trinh-that")
print("ok")
