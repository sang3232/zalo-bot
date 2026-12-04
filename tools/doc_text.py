# -*- coding: utf-8 -*-
"""Trích chữ từ file tài liệu cho bot Zalo (src/docs.js gọi).

CHỈ ĐỌC dữ liệu bên trong file — không mở bằng Word/Excel, không chạy macro.
Dùng:  python doc_text.py <file> [thư_mục_ảnh]
In ra MỘT dòng JSON (ASCII): {"ok": true, "text": "...", "pages": 3, "images": [...], "note": ""}
PDF quét (trang không có lớp chữ) thì lưu ảnh nhúng vào thư_mục_ảnh để bot gửi OCR.
"""
import datetime
import html
import json
import os
import re
import sys
import zipfile
from xml.etree import ElementTree as ET

MAX_CHARS = 200_000
MAX_UNZIPPED = 150 * 1024 * 1024    # chặn file nén "bom" (docx/xlsx/pptx đều là zip)
MAX_PDF_PAGES = 200
MAX_IMAGES = 10
MIN_CHARS_PER_PAGE = 30             # ít chữ hơn thế coi là trang quét
MIN_IMAGE_PIXELS = 200_000          # bỏ logo, biểu tượng nhỏ (dải chữ 1200x260 vẫn giữ)


def check_zip(path):
    with zipfile.ZipFile(path) as z:
        if sum(i.file_size for i in z.infolist()) > MAX_UNZIPPED:
            raise ValueError("nội dung giải nén quá lớn")


def fmt_cell(v):
    # Ngày trong Excel là số/datetime — đổi ra dd/mm/yyyy để bot dò được mốc
    if isinstance(v, datetime.datetime):
        return v.strftime("%d/%m/%Y %H:%M") if (v.hour or v.minute) else v.strftime("%d/%m/%Y")
    if isinstance(v, datetime.date):
        return v.strftime("%d/%m/%Y")
    if isinstance(v, datetime.time):
        return v.strftime("%H:%M")
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return str(v).strip()


def read_pdf(path, img_dir):
    from pypdf import PdfReader
    reader = PdfReader(path)
    if reader.is_encrypted:
        try:
            reader.decrypt("")
        except Exception:
            raise ValueError("PDF có mật khẩu")
    total = len(reader.pages)
    parts, images, scanned = [], [], 0
    for i in range(min(total, MAX_PDF_PAGES)):
        page = reader.pages[i]
        text = (page.extract_text() or "").strip()
        parts.append(f"[Trang {i + 1}]\n{text}")
        if len(text) >= MIN_CHARS_PER_PAGE or not img_dir:
            continue
        scanned += 1
        try:
            for img in page.images:
                if len(images) >= MAX_IMAGES:
                    break
                pil = img.image
                if pil.size[0] * pil.size[1] < MIN_IMAGE_PIXELS:
                    continue
                out = os.path.join(img_dir, f"trang{i + 1}_{len(images)}.png")
                pil.convert("RGB").save(out, "PNG")
                images.append(out)
        except Exception:
            pass
    note = f"{scanned}/{min(total, MAX_PDF_PAGES)} trang không có lớp chữ" if scanned else ""
    return "\n\n".join(parts), total, images, note


def read_docx(path):
    check_zip(path)
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    d = docx.Document(path)
    out = []
    # Đi theo đúng thứ tự trong văn bản: đoạn văn và bảng xen nhau
    for child in d.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            t = Paragraph(child, d).text.strip()
            if t:
                out.append(t)
        elif tag == "tbl":
            for row in Table(child, d).rows:
                cells = []
                for c in row.cells:
                    s = c.text.strip()
                    if s and (not cells or cells[-1] != s):   # ô gộp bị lặp lại
                        cells.append(s)
                if cells:
                    out.append(" | ".join(cells))
    return "\n".join(out)


def read_xlsx(path):
    check_zip(path)
    import openpyxl
    # Mở bằng đối tượng file: openpyxl đòi đuôi .xlsx, mà có file .xls thật ra là xlsx bị đổi đuôi
    with open(path, "rb") as fh:
        return _read_openpyxl(openpyxl.load_workbook(fh, read_only=True, data_only=True))


def _read_openpyxl(wb):
    out, size = [], 0
    try:
        for ws in wb.worksheets:
            out.append(f"[Trang tính: {ws.title}]")
            for row in ws.iter_rows(values_only=True):
                cells = [fmt_cell(v) for v in row if v is not None and str(v).strip() != ""]
                if cells:
                    line = " | ".join(cells)
                    out.append(line)
                    size += len(line)
                if size > MAX_CHARS:
                    break
    finally:
        wb.close()
    return "\n".join(out)


def xls_cell(c, datemode):
    import xlrd
    t, v = c.ctype, c.value
    if t in (xlrd.XL_CELL_EMPTY, xlrd.XL_CELL_BLANK, xlrd.XL_CELL_ERROR):
        return ""
    if t == xlrd.XL_CELL_DATE:
        try:
            d = xlrd.xldate_as_datetime(v, datemode)
        except Exception:
            return fmt_cell(v)
        return fmt_cell(d.time()) if v < 1 else fmt_cell(d)
    if t == xlrd.XL_CELL_BOOLEAN:
        return "TRUE" if v else "FALSE"
    return fmt_cell(v)


def read_html_table(raw):
    # "Excel" xuất từ phần mềm kế toán / web thường là HTML hoặc XML đổi đuôi .xls
    t = raw.decode("utf-8-sig", errors="replace")
    t = re.sub(r"(?is)<(script|style)\b.*?</\1\s*>", " ", t)
    t = re.sub(r"(?i)</t[dh]>|</(ss:)?(cell|data)>", " | ", t)
    t = re.sub(r"(?i)</tr>|</(ss:)?row>|<br\s*/?>|</p>", "\n", t)
    t = html.unescape(re.sub(r"<[^>]+>", " ", t))
    lines = []
    for line in t.split("\n"):
        cells = [c.strip() for c in line.split(" | ") if c.strip()]
        if cells:
            lines.append(" | ".join(re.sub(r"\s+", " ", c) for c in cells))
    return "\n".join(lines)


def read_xls(path):
    """Excel 97-2003 (.xls) — đọc bằng xlrd, chỉ lấy giá trị ô (không chạy macro)."""
    with open(path, "rb") as fh:
        head = fh.read(512)
    if head.startswith(b"PK"):
        return read_xlsx(path)          # thật ra là xlsx bị đổi đuôi
    if head.lstrip(b"\xef\xbb\xbf \t\r\n").startswith(b"<"):
        with open(path, "rb") as fh:
            return read_html_table(fh.read())
    import xlrd
    wb = xlrd.open_workbook(path, on_demand=True)
    out, size = [], 0
    try:
        for i in range(wb.nsheets):
            ws = wb.sheet_by_index(i)
            out.append(f"[Trang tính: {ws.name}]")
            for r in range(ws.nrows):
                cells = [v for v in (xls_cell(c, wb.datemode) for c in ws.row(r)) if v]
                if cells:
                    line = " | ".join(cells)
                    out.append(line)
                    size += len(line)
                if size > MAX_CHARS:
                    break
            wb.unload_sheet(i)
            if size > MAX_CHARS:
                break
    finally:
        wb.release_resources()
    return "\n".join(out)


def read_pptx(path):
    check_zip(path)
    ns = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    with zipfile.ZipFile(path) as z:
        slides = [n for n in z.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)]
        slides.sort(key=lambda n: int(re.search(r"slide(\d+)\.xml$", n).group(1)))
        out = []
        for i, name in enumerate(slides, 1):
            root = ET.fromstring(z.read(name))
            texts = [t.text for t in root.iter(ns + "t") if t.text]
            out.append(f"[Trang chiếu {i}]\n" + " ".join(texts))
    return "\n\n".join(out)


def _load_fonts():
    from PIL import ImageFont
    candidates = [
        r"C:\Windows\Fonts\segoeui.ttf",
        r"C:\Windows\Fonts\tahoma.ttf",
        r"C:\Windows\Fonts\arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    ]
    bold_candidates = [
        r"C:\Windows\Fonts\segoeuib.ttf",
        r"C:\Windows\Fonts\tahomabd.ttf",
        r"C:\Windows\Fonts\arialbd.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    reg_path = next((p for p in candidates if os.path.exists(p)), None)
    bold_path = next((p for p in bold_candidates if os.path.exists(p)), reg_path)
    if reg_path:
        return (
            ImageFont.truetype(bold_path, 22),
            ImageFont.truetype(bold_path, 17),
            ImageFont.truetype(reg_path, 16),
            ImageFont.truetype(reg_path, 14),
        )
    dft = ImageFont.load_default()
    return (dft, dft, dft, dft)


def _wrap_text(draw, text, font, max_w):
    words = str(text or "").split()
    if not words:
        return [""]
    lines, cur = [], ""
    for w in words:
        cand = f"{cur} {w}".strip() if cur else w
        if draw.textlength(cand, font=font) <= max_w:
            cur = cand
        else:
            if cur:
                lines.append(cur)
                cur = w
            else:
                # Chia từ quá dài không có khoảng trắng
                chunk = ""
                for ch in w:
                    if draw.textlength(chunk + ch, font=font) <= max_w:
                        chunk += ch
                    else:
                        if chunk:
                            lines.append(chunk)
                        chunk = ch
                cur = chunk
    if cur:
        lines.append(cur)
    return lines or [""]


def _stitch_grid(pil_pages, img_dir, max_out=4, prefix="docpage"):
    from PIL import Image, ImageDraw
    if not pil_pages:
        return []
    os.makedirs(img_dir, exist_ok=True)
    max_out = max(1, min(int(max_out or 4), 8))
    n = len(pil_pages)
    if n <= max_out:
        out_paths = []
        for idx, im in enumerate(pil_pages, 1):
            rgb = im.convert("RGB")
            if rgb.width > 1500:
                nh = max(1, int(rgb.height * 1500 / rgb.width))
                rgb = rgb.resize((1500, nh), Image.Resampling.LANCZOS)
            out = os.path.join(img_dir, f"{prefix}_{idx}.png")
            rgb.save(out, "PNG", optimize=True)
            out_paths.append(out)
        return out_paths

    # Ghép nhiều trang/slide thành lưới 2 cột (tối đa max_out ảnh)
    per_sheet = (n + max_out - 1) // max_out
    per_sheet = max(2, per_sheet)
    cols = 2
    cell_w = 780
    gap = 14
    out_paths = []
    for g_idx, start in enumerate(range(0, n, per_sheet), 1):
        batch = pil_pages[start:start + per_sheet]
        thumbs = []
        for pg in batch:
            rgb = pg.convert("RGB")
            sc = cell_w / max(1, rgb.width)
            thumbs.append(rgb.resize((cell_w, max(1, int(rgb.height * sc))), Image.Resampling.LANCZOS))
        rows = (len(thumbs) + cols - 1) // cols
        row_heights = [max(t.height for t in thumbs[r * cols:(r + 1) * cols]) for r in range(rows)]
        tot_w = cols * cell_w + (cols + 1) * gap
        tot_h = sum(row_heights) + (rows + 1) * gap
        sheet = Image.new("RGB", (tot_w, tot_h), (235, 240, 246))
        draw = ImageDraw.Draw(sheet)
        y = gap
        for r in range(rows):
            x = gap
            for c in range(cols):
                idx = r * cols + c
                if idx < len(thumbs):
                    im = thumbs[idx]
                    sheet.paste(im, (x, y))
                    draw.rectangle([x, y, x + im.width - 1, y + im.height - 1], outline=(180, 192, 208), width=2)
                x += cell_w + gap
            y += row_heights[r] + gap
        if sheet.width > 1600:
            nh = max(1, int(sheet.height * 1600 / sheet.width))
            sheet = sheet.resize((1600, nh), Image.Resampling.LANCZOS)
        out = os.path.join(img_dir, f"{prefix}_grid_{g_idx}.png")
        sheet.save(out, "PNG", optimize=True)
        out_paths.append(out)
    return out_paths


def render_pdf_pages(path, img_dir, max_images=4, max_pages=12):
    try:
        import pymupdf as fitz
    except ImportError:
        import fitz
    from PIL import Image
    doc = fitz.open(path)
    try:
        if doc.is_encrypted and not doc.authenticate(""):
            raise ValueError("PDF có mật khẩu")
        total = len(doc)
        pages_pil = []
        text_parts = []
        zoom = 135.0 / 72.0
        mat = fitz.Matrix(zoom, zoom)
        for i in range(min(total, max_pages)):
            pg = doc[i]
            txt = (pg.get_text("text") or "").strip()
            text_parts.append(f"[Trang {i + 1}]\n{txt}")
            pix = pg.get_pixmap(matrix=mat, alpha=False)
            im = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)
            pages_pil.append(im)
        for i in range(min(total, max_pages), min(total, MAX_PDF_PAGES)):
            txt = (doc[i].get_text("text") or "").strip()
            text_parts.append(f"[Trang {i + 1}]\n{txt}")
        out_imgs = _stitch_grid(pages_pil, img_dir, max_out=max_images, prefix="pdf")
        note = f"kết xuất {len(pages_pil)}/{total} trang PDF thành {len(out_imgs)} ảnh"
        return "\n\n".join(text_parts), total, out_imgs, note
    finally:
        doc.close()


def _render_blocks_to_pages(blocks, max_pages=10, width=1160):
    """Kết xuất các khối văn bản / bảng / ảnh nhúng thành danh sách ảnh PIL phân trang sạch sẽ."""
    from PIL import Image, ImageDraw
    f_h1, f_bold, f_reg, f_small = _load_fonts()
    page_h = 1520
    pad = 42
    pages = []

    def new_page():
        im = Image.new("RGB", (width, page_h), (255, 255, 255))
        return im, ImageDraw.Draw(im), pad

    cur_im, draw, y = new_page()

    def flush_page():
        nonlocal cur_im, draw, y
        pages.append(cur_im)
        if len(pages) >= max_pages:
            return False
        cur_im, draw, y = new_page()
        return True

    for b in blocks:
        kind = b.get("kind")
        if kind == "header":
            lines = _wrap_text(draw, b["text"], f_h1, width - pad * 2)
            need = len(lines) * 32 + 16
            if y + need > page_h - pad and not flush_page():
                break
            draw.rectangle([pad - 6, y - 4, width - pad + 6, y + len(lines) * 32 + 4], fill=(238, 243, 250))
            for ln in lines:
                draw.text((pad + 4, y), ln, font=f_h1, fill=(24, 54, 96))
                y += 32
            y += 10
        elif kind == "text":
            font = f_bold if b.get("bold") else f_reg
            lh = 25
            for ln in _wrap_text(draw, b["text"], font, width - pad * 2):
                if y + lh > page_h - pad and not flush_page():
                    break
                draw.text((pad, y), ln, font=font, fill=(25, 28, 35))
                y += lh
            y += 6
        elif kind == "row":
            cells = b.get("cells") or []
            if not cells:
                continue
            cols = max(1, min(len(cells), 8))
            col_w = (width - pad * 2) // cols
            wrapped = [_wrap_text(draw, str(c), f_small, col_w - 14)[:5] for c in cells[:cols]]
            max_lines = max(len(w) for w in wrapped)
            rh = max(28, max_lines * 20 + 10)
            if y + rh > page_h - pad and not flush_page():
                break
            bg = (232, 239, 248) if b.get("is_head") else ((248, 250, 252) if b.get("alt") else (255, 255, 255))
            draw.rectangle([pad, y, pad + cols * col_w, y + rh], fill=bg, outline=(198, 208, 222), width=1)
            for ci in range(cols):
                x = pad + ci * col_w
                if ci > 0:
                    draw.line([(x, y), (x, y + rh)], fill=(198, 208, 222), width=1)
                cy = y + 5
                for wline in wrapped[ci]:
                    draw.text((x + 7, cy), wline, font=f_bold if b.get("is_head") else f_small, fill=(22, 26, 34))
                    cy += 20
            y += rh
        elif kind == "image":
            im = b.get("pil")
            if im is None:
                continue
            max_img_w = width - pad * 2
            max_img_h = 460
            sc = min(max_img_w / max(1, im.width), max_img_h / max(1, im.height), 1.0)
            tw, th = max(1, int(im.width * sc)), max(1, int(im.height * sc))
            if y + th + 12 > page_h - pad and not flush_page():
                break
            cur_im.paste(im.convert("RGB").resize((tw, th), Image.Resampling.LANCZOS), (pad, y))
            y += th + 12
        if len(pages) >= max_pages:
            break

    if len(pages) < max_pages and (y > pad or not pages):
        crop_h = max(320, min(page_h, y + pad))
        pages.append(cur_im.crop((0, 0, width, crop_h)))
    return pages


def _docx_media(path):
    from PIL import Image
    import io
    imgs = []
    try:
        with zipfile.ZipFile(path) as z:
            for name in sorted(z.namelist()):
                if name.startswith("word/media/") and re.search(r"\.(png|jpe?g|webp|bmp)$", name, re.I):
                    try:
                        im = Image.open(io.BytesIO(z.read(name)))
                        if im.width * im.height >= 2500:
                            imgs.append(im.copy())
                    except Exception:
                        pass
                if len(imgs) >= 6:
                    break
    except Exception:
        pass
    return imgs


def render_docx_pages(path, img_dir, max_images=4):
    check_zip(path)
    import docx
    from docx.table import Table
    from docx.text.paragraph import Paragraph
    d = docx.Document(path)
    blocks = []
    out_text = []
    row_alt = 0
    for child in d.element.body.iterchildren():
        tag = child.tag.rsplit("}", 1)[-1]
        if tag == "p":
            t = Paragraph(child, d).text.strip()
            if t:
                out_text.append(t)
                blocks.append({"kind": "text", "text": t})
        elif tag == "tbl":
            for ri, row in enumerate(Table(child, d).rows):
                cells = []
                for c in row.cells:
                    s = c.text.strip().replace("\n", " ")
                    if s and (not cells or cells[-1] != s):
                        cells.append(s)
                if cells:
                    out_text.append(" | ".join(cells))
                    blocks.append({"kind": "row", "cells": cells, "is_head": ri == 0, "alt": (row_alt % 2 == 1)})
                    row_alt += 1
                    if row_alt >= 160:
                        break
    for im in _docx_media(path):
        blocks.append({"kind": "image", "pil": im})
    pil_pages = _render_blocks_to_pages(blocks, max_pages=10)
    out_imgs = _stitch_grid(pil_pages, img_dir, max_out=max_images, prefix="docx")
    return "\n".join(out_text), len(pil_pages), out_imgs, f"kết xuất Word thành {len(out_imgs)} ảnh"


def render_table_pages(text_lines, title, img_dir, max_images=4, prefix="sheet"):
    blocks = []
    if title:
        blocks.append({"kind": "header", "text": title})
    row_idx = 0
    for ln in text_lines[:180]:
        s = ln.strip()
        if not s:
            continue
        if s.startswith("[Trang tính:") and s.endswith("]"):
            blocks.append({"kind": "header", "text": s[1:-1]})
            row_idx = 0
            continue
        cells = [c.strip() for c in s.split(" | ")]
        blocks.append({"kind": "row", "cells": cells, "is_head": row_idx == 0, "alt": (row_idx % 2 == 1)})
        row_idx += 1
    pil_pages = _render_blocks_to_pages(blocks, max_pages=10, width=1280)
    out_imgs = _stitch_grid(pil_pages, img_dir, max_out=max_images, prefix=prefix)
    return out_imgs


def render_pptx_pages(path, img_dir, max_images=4):
    check_zip(path)
    from PIL import Image, ImageDraw
    import io
    ns_a = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
    ns_r = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
    f_h1, _, f_reg, f_small = _load_fonts()
    slide_imgs = []
    out_text = []
    with zipfile.ZipFile(path) as z:
        slides = [n for n in z.namelist() if re.match(r"ppt/slides/slide\d+\.xml$", n)]
        slides.sort(key=lambda n: int(re.search(r"slide(\d+)\.xml$", n).group(1)))
        for idx, name in enumerate(slides[:16], 1):
            root = ET.fromstring(z.read(name))
            texts = [t.text.strip() for t in root.iter(ns_a + "t") if t.text and t.text.strip()]
            slide_txt = "\n".join(texts)
            out_text.append(f"[Trang chiếu {idx}]\n" + " ".join(texts))

            # Ảnh nhúng riêng trên slide
            embedded = []
            rels_name = f"ppt/slides/_rels/{os.path.basename(name)}.rels"
            if rels_name in z.namelist():
                rels_root = ET.fromstring(z.read(rels_name))
                for rel in rels_root:
                    tgt = rel.attrib.get("Target", "")
                    if "media/" in tgt:
                        media_path = "ppt/" + tgt.lstrip("./") if not tgt.startswith("ppt/") else tgt
                        media_path = media_path.replace("../", "")
                        if not media_path.startswith("ppt/"):
                            media_path = "ppt/" + media_path
                        if media_path in z.namelist():
                            try:
                                embedded.append(Image.open(io.BytesIO(z.read(media_path))).copy())
                            except Exception:
                                pass

            card = Image.new("RGB", (960, 540), (255, 255, 255))
            draw = ImageDraw.Draw(card)
            draw.rectangle([0, 0, 960, 52], fill=(28, 63, 110))
            draw.text((20, 14), f"Slide {idx}", font=f_h1, fill=(255, 255, 255))

            text_w = 560 if embedded else 900
            y = 70
            for raw_ln in slide_txt.splitlines():
                for wln in _wrap_text(draw, raw_ln, f_reg, text_w):
                    if y > 505:
                        break
                    draw.text((24, y), wln, font=f_reg, fill=(25, 28, 35))
                    y += 26
            if embedded:
                im = embedded[0].convert("RGB")
                sc = min(330 / max(1, im.width), 430 / max(1, im.height), 1.0)
                tw, th = max(1, int(im.width * sc)), max(1, int(im.height * sc))
                card.paste(im.resize((tw, th), Image.Resampling.LANCZOS), (605, 72))
            slide_imgs.append(card)
    out_imgs = _stitch_grid(slide_imgs, img_dir, max_out=max_images, prefix="pptx")
    return "\n\n".join(out_text), len(slides), out_imgs, f"kết xuất {len(slide_imgs)}/{len(slides)} slide thành {len(out_imgs)} ảnh"


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "thiếu đường dẫn file"}))
        return
    path = sys.argv[1]
    img_dir = sys.argv[2] if len(sys.argv) > 2 and not sys.argv[2].startswith("--") else ""
    render_pages = "--render-pages" in sys.argv
    max_render = 4
    if render_pages:
        idx = sys.argv.index("--render-pages")
        if idx + 1 < len(sys.argv) and sys.argv[idx + 1].isdigit():
            max_render = max(1, min(8, int(sys.argv[idx + 1])))
    ext = os.path.splitext(path)[1].lower()
    try:
        images, page_images, pages, note = [], [], None, ""
        if render_pages and img_dir:
            if ext == ".pdf":
                text, pages, page_images, note = render_pdf_pages(path, img_dir, max_images=max_render)
            elif ext == ".docx":
                text, pages, page_images, note = render_docx_pages(path, img_dir, max_images=max_render)
            elif ext == ".xlsx":
                text = read_xlsx(path)
                page_images = render_table_pages(text.splitlines(), os.path.basename(path), img_dir, max_images=max_render, prefix="xlsx")
                pages = len(page_images)
                note = f"kết xuất Excel thành {len(page_images)} ảnh"
            elif ext == ".xls":
                text = read_xls(path)
                page_images = render_table_pages(text.splitlines(), os.path.basename(path), img_dir, max_images=max_render, prefix="xls")
                pages = len(page_images)
                note = f"kết xuất Excel thành {len(page_images)} ảnh"
            elif ext == ".pptx":
                text, pages, page_images, note = render_pptx_pages(path, img_dir, max_images=max_render)
            elif ext in (".txt", ".csv", ".tsv", ".md", ".json", ".log"):
                with open(path, "r", encoding="utf-8", errors="replace") as fh:
                    text = fh.read(MAX_CHARS).lstrip("\ufeff")
                if ext in (".csv", ".tsv"):
                    sep_lines = [l.replace("\t" if ext == ".tsv" else ",", " | ") for l in text.splitlines()]
                    page_images = render_table_pages(sep_lines, os.path.basename(path), img_dir, max_images=max_render, prefix="csv")
                else:
                    blocks = [{"kind": "header", "text": os.path.basename(path)}] + [{"kind": "text", "text": ln} for ln in text.splitlines()[:180]]
                    pils = _render_blocks_to_pages(blocks, max_pages=8)
                    page_images = _stitch_grid(pils, img_dir, max_out=max_render, prefix="txt")
                pages = len(page_images)
                note = f"kết xuất văn bản thành {len(page_images)} ảnh"
            else:
                raise ValueError(f"không hỗ trợ đuôi {ext}")
        elif ext == ".pdf":
            text, pages, images, note = read_pdf(path, img_dir)
        elif ext == ".docx":
            text = read_docx(path)
        elif ext == ".xlsx":
            text = read_xlsx(path)
        elif ext == ".xls":
            text = read_xls(path)
        elif ext == ".pptx":
            text = read_pptx(path)
        else:
            raise ValueError(f"không hỗ trợ đuôi {ext}")
        print(json.dumps({"ok": True, "text": text[:MAX_CHARS], "pages": pages,
                          "images": images, "page_images": page_images, "note": note}, ensure_ascii=True))
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"}, ensure_ascii=True))


if __name__ == "__main__":
    main()
