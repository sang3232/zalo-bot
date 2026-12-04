# -*- coding: utf-8 -*-
"""Local Python OCR engine for ZaloBot (src/ocr.js & src/docs.js).

Hybrid ONNX pipeline (CPU, offline):
  - Detection & angle classification: RapidOCR bundled DBNet + cls ONNX
  - Recognition:
      * vi / en / latin (mặc định): AsterNet Vietnamese ONNX (data/ocr_models/asternet.onnx)
      * ch / zh / ja / ko / fallback: RapidOCR bundled PP-OCRv6_rec_small.onnx

Dùng:
  python tools/ocr_local.py [--lang vi] [--json] [--batch] <ảnh1> [<ảnh2> ...]
In ra MỘT dòng JSON (ASCII):
  1 ảnh  → {"ok": true, "engine": "local-asternet", "text": "...", "line_count": 3, "lines": [...]}
  Nhiều ảnh / --batch → {"ok": true, "results": [{ "path": ..., "ok": ..., ... }, ...]}
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import re
import sys
from pathlib import Path
from typing import Any

# Tắt log thừa của rapidocr / onnxruntime trước khi nạp model
os.environ.setdefault("FLAGS_minloglevel", "3")
logging.disable(logging.WARNING)

import cv2
import numpy as np
import onnxruntime as ort
from PIL import Image, ImageOps, UnidentifiedImageError

ort.set_default_logger_severity(4)
Image.MAX_IMAGE_PIXELS = 50_000_000

ROOT_DIR = Path(__file__).resolve().parent.parent
DEFAULT_MODELS_DIR = ROOT_DIR / "data" / "ocr_models"
CJK_LANGS = {"ch", "zh", "zh-cn", "zh-tw", "chinese", "chinese_cht", "ja", "japan", "jp", "ko", "korean", "cjk"}
CJK_CHAR_RE = re.compile(r"[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]")
MAX_AST_WIDTH = 1024  # Giới hạn chiều rộng tối đa cho AsterNet (tránh tràn 256 vị trí trong pos_encoder)


def get_models_dir() -> Path:
    env_dir = os.environ.get("ZALOBOT_OCR_MODELS_DIR", "").strip()
    if env_dir:
        p = Path(env_dir)
        # Khi người dùng chưa kịp chạy migrate-data sang ZALOBOT_HOME, tạm fallback về repo/data/ocr_models nếu còn ở đó
        if (p / "asternet.onnx").exists() or not (DEFAULT_MODELS_DIR / "asternet.onnx").exists():
            return p
        return DEFAULT_MODELS_DIR
    return DEFAULT_MODELS_DIR


class LocalOcrContext:
    def __init__(self) -> None:
        from rapidocr import RapidOCR
        from rapidocr.main import RapidOCRError

        self.RapidOCRError = RapidOCRError
        self.eng = RapidOCR(params={"Global.use_cls": True, "Global.log_level": "error"})
        self.eng._load_det_model()
        self.eng._load_cls_model()

        models_dir = get_models_dir()
        onnx_path = models_dir / "asternet.onnx"
        vocab_path = models_dir / "vocab.json"

        self.ast_sess = None
        self.ast_input_name = "images"
        self.ast_chars: list[str] = []
        if onnx_path.is_file() and vocab_path.is_file():
            opts = ort.SessionOptions()
            opts.log_severity_level = 4
            self.ast_sess = ort.InferenceSession(
                str(onnx_path), sess_options=opts, providers=["CPUExecutionProvider"]
            )
            self.ast_input_name = self.ast_sess.get_inputs()[0].name
            with open(vocab_path, "r", encoding="utf-8") as fh:
                self.ast_chars = list(json.load(fh).get("chars") or [])

        self._rec_loaded = False

    def ensure_rapid_rec(self) -> None:
        if not self._rec_loaded:
            self.eng._load_rec_model()
            self._rec_loaded = True


# Ảnh từ Zalo có thể do người lạ gửi: chỉ cho các bộ giải mã ảnh phổ biến (được kiểm kỹ nhất). Không giới hạn thì Pillow tự
# đoán theo ruột file và có thể đưa một file đuôi .jpg vào bộ giải mã định dạng hiếm (PSD, ICNS, FLI…) — chỗ hay có lỗi.
DINH_DANG_ANH = ["JPEG", "PNG", "WEBP", "BMP", "GIF"]   # ảnh MPO (máy ảnh) đi qua bộ mở JPEG


def _load_image_bgr(img_path: str) -> np.ndarray:
    with Image.open(img_path, formats=DINH_DANG_ANH) as im:
        im = ImageOps.exif_transpose(im)
        rgb = np.array(im.convert("RGB"))
    return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)


def _ctc_decode(log_probs: np.ndarray, chars: list[str]) -> tuple[str, float]:
    seq = np.argmax(log_probs, axis=-1)
    probs = np.exp(np.max(log_probs, axis=-1))
    out: list[str] = []
    confs: list[float] = []
    prev = 0
    n_chars = len(chars)
    for idx, p in zip(seq, probs):
        idx_i = int(idx)
        if idx_i != 0 and idx_i != prev and idx_i < n_chars:
            out.append(chars[idx_i])
            confs.append(float(p))
        prev = idx_i
    return "".join(out).strip(), (float(np.mean(confs)) if confs else 0.0)


def _prep_asternet(crop_bgr: np.ndarray) -> np.ndarray:
    padded = cv2.copyMakeBorder(crop_bgr, 0, 0, 6, 6, cv2.BORDER_REPLICATE)
    h, w = padded.shape[:2]
    nh = 32
    nw = max(8, int(round(w * (nh / max(1, h)))))
    nw = min(MAX_AST_WIDTH, nw)
    resized = cv2.resize(padded, (nw, nh), interpolation=cv2.INTER_CUBIC if h < nh else cv2.INTER_AREA)
    rgb = cv2.cvtColor(resized, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    return rgb.transpose(2, 0, 1)


def _ast_recognize_single(ctx: LocalOcrContext, crop_bgr: np.ndarray) -> tuple[str, float]:
    if ctx.ast_sess is None:
        return _rapid_recognize_one(ctx, crop_bgr)
    try:
        inp = _prep_asternet(crop_bgr)[None, ...]
        out = ctx.ast_sess.run(None, {ctx.ast_input_name: inp})[0]
        return _ctc_decode(out[:, 0, :], ctx.ast_chars)
    except Exception:
        return _rapid_recognize_one(ctx, crop_bgr)


def _rapid_recognize_one(ctx: LocalOcrContext, crop_bgr: np.ndarray) -> tuple[str, float]:
    ctx.ensure_rapid_rec()
    try:
        rec_res = ctx.eng.recognize_txt([crop_bgr])
    except ctx.RapidOCRError:
        return "", 0.0
    if rec_res and rec_res.txts:
        txt = str(rec_res.txts[0] or "").strip()
        sc = float(rec_res.scores[0]) if rec_res.scores else 0.0
        return txt, sc
    return "", 0.0


def _maybe_invert_crop(crop_bgr: np.ndarray) -> np.ndarray:
    h, w = crop_bgr.shape[:2]
    if h < 6 or w < 6:
        return crop_bgr
    gray = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
    border = np.concatenate([gray[:2, :].ravel(), gray[-2:, :].ravel(), gray[:, :2].ravel(), gray[:, -2:].ravel()])
    inner = gray[2:-2, 2:-2] if h > 5 and w > 5 else gray
    b_mean = float(np.mean(border))
    i_mean = float(np.mean(inner))
    if b_mean < 105 and i_mean > b_mean + 20:
        return 255 - crop_bgr
    return crop_bgr


def _detect(ctx: LocalOcrContext, bgr: np.ndarray):
    img_p, op_record = ctx.eng.preprocess_img(bgr)
    try:
        cropped, det_res = ctx.eng.detect_and_crop(img_p, op_record)
        return img_p.shape[:2], det_res.boxes, cropped
    except ctx.RapidOCRError:
        return img_p.shape[:2], None, []


def _group_and_format_lines(items: list[dict[str, Any]], img_h: int, img_w: int, flip_180: bool) -> tuple[str, list[dict[str, Any]]]:
    if not items:
        return "", []
    norm_items = []
    for it in items:
        if not it["text"]:
            continue
        x0, y0, x1, y1 = it["x0"], it["y0"], it["x1"], it["y1"]
        if flip_180:
            x0, x1 = img_w - x1, img_w - x0
            y0, y1 = img_h - y1, img_h - y0
        norm_items.append({
            "x0": x0, "y0": y0, "x1": x1, "y1": y1,
            "cy": 0.5 * (y0 + y1), "h": it.get("h_tight") or max(1.0, y1 - y0),
            "text": it["text"], "conf": it["conf"]
        })
    if not norm_items:
        return "", []

    norm_items.sort(key=lambda r: (r["cy"], r["x0"]))
    rows: list[list[dict[str, Any]]] = []
    for box in norm_items:
        placed = False
        for row in rows:
            rcy = float(np.mean([b["cy"] for b in row]))
            rh = max(1.0, float(np.mean([b["h"] for b in row])))
            # Không gộp 2 dòng lệch nhau quá 65% chiều cao chữ (dù box nghiêng vài độ làm AABB cao hơn)
            if abs(box["cy"] - rcy) <= 0.65 * min(box["h"], rh):
                # Chắc chắn 2 box không chồng ngang (tránh gộp 2 dòng xếp dọc gần nhau)
                same_x = any(min(box["x1"], b["x1"]) - max(box["x0"], b["x0"]) > 0.3 * min(box["x1"] - box["x0"], b["x1"] - b["x0"]) for b in row)
                if not same_x:
                    row.append(box)
                    placed = True
                    break
        if not placed:
            rows.append([box])

    out_lines: list[dict[str, Any]] = []
    out_texts: list[str] = []
    for row in rows:
        row.sort(key=lambda b: b["x0"])
        parts: list[str] = []
        prev: dict[str, Any] | None = None
        for b in row:
            if prev is not None:
                gap = b["x0"] - prev["x1"]
                sep = " | " if gap > max(24.0, 1.3 * min(prev["h"], b["h"])) else " "
                parts.append(sep)
            parts.append(b["text"])
            prev = b
        line_str = "".join(parts).strip()
        if not line_str:
            continue
        out_texts.append(line_str)
        out_lines.append({
            "text": line_str,
            "confidence": round(float(np.mean([b["conf"] for b in row])), 4)
        })
    return "\n".join(out_texts), out_lines


def ocr_one(ctx: LocalOcrContext, img_path: str, lang: str = "vi") -> dict[str, Any]:
    try:
        bgr = _load_image_bgr(img_path)
    except (FileNotFoundError, UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError) as e:
        return {"ok": False, "error": f"Không đọc được ảnh ({type(e).__name__}: {e})", "text": "", "line_count": 0, "lines": []}

    h, w = bgr.shape[:2]
    lang_norm = str(lang or "vi").strip().lower()
    use_cjk = lang_norm in CJK_LANGS or ctx.ast_sess is None
    engine_name = "local-rapidocr" if use_cjk else "local-asternet"

    if max(h, w) < 16 or min(h, w) < 4 or (int(bgr.max()) - int(bgr.min()) < 8):
        return {"ok": True, "engine": engine_name, "text": "", "line_count": 0, "lines": []}

    work = bgr
    if max(h, w) > 2200:
        scale = 2200.0 / max(h, w)
        work = cv2.resize(work, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)

    gray = cv2.cvtColor(work, cv2.COLOR_BGR2GRAY)
    if float(np.percentile(gray, 75)) < 115:
        work = 255 - work

    shape, boxes, cropped = _detect(ctx, work)

    # Fallback: thử đảo màu hoặc phóng nhẹ nếu ảnh không trơn mà chưa bắt được khung chữ
    if (boxes is None or not len(cropped)) and max(work.shape[:2]) < 1200:
        upscaled = cv2.resize(work, None, fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
        shape, boxes, cropped = _detect(ctx, upscaled)
        if boxes is not None and len(cropped):
            work = upscaled

    if boxes is None or not len(cropped):
        return {"ok": True, "engine": engine_name, "text": "", "line_count": 0, "lines": []}

    # Kiểm tra ảnh bị xoay dọc 90° / 270°
    if len(cropped) >= 1:
        vert = sum(1 for b in boxes if (float(np.max(b[:, 1]) - np.min(b[:, 1])) > 1.45 * max(1.0, float(np.max(b[:, 0]) - np.min(b[:, 0])))))
        if vert > len(boxes) * 0.5:
            best_rot = None
            best_score = -1.0
            for rot_code in (cv2.ROTATE_90_CLOCKWISE, cv2.ROTATE_90_COUNTERCLOCKWISE):
                cand = cv2.rotate(work, rot_code)
                c_shape, c_boxes, c_cropped = _detect(ctx, cand)
                if not c_cropped:
                    continue
                longest = max(c_cropped, key=lambda im: im.shape[1])
                sample = _maybe_invert_crop(longest)
                if not use_cjk:
                    t0, sc = _ast_recognize_single(ctx, sample)
                    if not t0:
                        sc = 0.0
                else:
                    _t, sc = _rapid_recognize_one(ctx, sample)
                if sc > best_score:
                    best_score = sc
                    best_rot = (cand, c_shape, c_boxes, c_cropped)
            if best_rot is not None:
                work, shape, boxes, cropped = best_rot

    cls_labels: list[str] = ["0"] * len(cropped)
    try:
        crops_cls, cls_res = ctx.eng.cls_and_rotate(cropped)
        if cls_res and cls_res.cls_res:
            cls_labels = [str(x[0]) for x in cls_res.cls_res]
    except ctx.RapidOCRError:
        crops_cls = cropped

    items: list[dict[str, Any]] = []
    rotated_180_count = 0

    for box, raw_crop, cls_lbl in zip(boxes, crops_cls, cls_labels):
        if raw_crop is None or raw_crop.size == 0 or raw_crop.shape[0] < 2 or raw_crop.shape[1] < 2:
            continue
        c = _maybe_invert_crop(raw_crop)
        was_180 = (cls_lbl == "180")

        if use_cjk:
            txt, conf = _rapid_recognize_one(ctx, c)
        else:
            txt, conf = _ast_recognize_single(ctx, c)
            # Kiểm tra xoay 180° nếu cls không chắc hoặc độ tin cậy chưa cao
            if (conf < 0.96 or not txt) and ctx.ast_sess is not None:
                try:
                    t180, c180 = _ctc_decode(
                        ctx.ast_sess.run(None, {ctx.ast_input_name: _prep_asternet(cv2.rotate(c, cv2.ROTATE_180))[None, ...]})[0][:, 0, :],
                        ctx.ast_chars,
                    )
                    if t180 and c180 > conf + 0.03:
                        txt, conf = t180, c180
                        was_180 = not was_180
                except Exception:
                    pass
            # Nếu văn bản thật ra là chữ Trung/Nhật/Hàn, fallback sang RapidOCR rec
            if conf < 0.58:
                rt, rs = _rapid_recognize_one(ctx, c)
                if rt and CJK_CHAR_RE.search(rt) and rs > conf + 0.15:
                    txt, conf = rt, rs

        if was_180:
            rotated_180_count += 1
        if not txt:
            continue
        lh = float(0.5 * (np.linalg.norm(box[3] - box[0]) + np.linalg.norm(box[2] - box[1])))
        items.append({
            "x0": float(np.min(box[:, 0])),
            "y0": float(np.min(box[:, 1])),
            "x1": float(np.max(box[:, 0])),
            "y1": float(np.max(box[:, 1])),
            "h_tight": max(1.0, lh),
            "text": txt,
            "conf": conf,
        })

    flip_180 = bool(len(cropped) > 0 and rotated_180_count > len(cropped) * 0.5)
    text, lines = _group_and_format_lines(items, shape[0], shape[1], flip_180)
    return {
        "ok": True,
        "engine": engine_name,
        "text": text,
        "line_count": len(lines),
        "lines": lines,
    }


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Local ONNX OCR cho ZaloBot")
    parser.add_argument("images", nargs="*", help="Đường dẫn ảnh cần đọc chữ")
    parser.add_argument("--lang", default="vi", help="Ngôn ngữ: vi/en (AsterNet) hoặc ch/japan/... (RapidOCR)")
    parser.add_argument("--json", action="store_true", help="Xuất JSON một dòng (mặc định luôn xuất JSON)")
    parser.add_argument("--batch", action="store_true", help="Trả về { ok, results: [...] }")
    args = parser.parse_args(argv)

    paths = list(args.images)
    if args.batch and not paths:
        paths = [line.strip() for line in sys.stdin.read().splitlines() if line.strip()]

    if not paths:
        print(json.dumps({"ok": False, "error": "thiếu đường dẫn ảnh"}, ensure_ascii=True))
        return

    try:
        ctx = LocalOcrContext()
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"Không khởi tạo được OCR cục bộ ({type(e).__name__}: {e})"}, ensure_ascii=True))
        return

    if not args.batch and len(paths) == 1:
        res = ocr_one(ctx, paths[0], args.lang)
        print(json.dumps(res, ensure_ascii=True))
        return

    results = []
    for p in paths:
        r = ocr_one(ctx, p, args.lang)
        results.append({"path": p, **r})
    print(json.dumps({"ok": True, "results": results}, ensure_ascii=True))


if __name__ == "__main__":
    main()
