"""
Soi một file trong khu cách ly (src/cachly.js) — CHỈ ĐỌC: không ghi gì ra đĩa, không chạy gì trong file.

  python tools/soi_tep.py <đường dẫn> [<tên thật của file>]

  - .zip (cả Office có macro .docm / .xlsm… vốn là zip): TỰ đọc danh mục — không tin thư viện zipfile, vì file bom cố tình
    khai gian (vd "độ dài danh mục" sai) để thư viện tính lệch / báo hỏng. Số file có mật khẩu, tên các file bên trong
    (cả trong zip lồng), macro VBA (+ từ khoá tự chạy / gọi lệnh), macro Excel 4.0 (XLM).
  - BOM GIẢI NÉN (zip bomb): giải thử TRONG RAM có trần (mỗi khối ≤ 256 MiB, cả file ≤ 1 GiB, ≤ 25 giây; giải đến đâu bỏ
    đến đó, không ghi ra đĩa) để đo tỉ lệ thật; zip lồng zip soi tiếp tới 8 tầng (khối giống hệt nhau chỉ soi một lần, nên
    bom kiểu 42.zip vẫn ước được 4,5 PB); bắt các mục dùng chung / chồng lấn một khối dữ liệu (bom kiểu "một khối dữ liệu,
    hàng trăm tên file") và danh mục khai gian kích thước; .gz / .bz2 / .xz / .zst đo thẳng.
  - Chương trình (.exe / .dll…) trong file nén hoặc đội tên khác: đọc tĩnh — .NET hay mã máy, chữ ký số, tên gốc (bị đổi
    tên để lừa?), hàm / chuỗi cho thấy hành vi (tải file rồi chạy, tiêm mã, đọc mật khẩu trình duyệt, gửi dữ liệu qua
    Discord / Telegram…), tên mời chạy kiểu "game". KHÔNG chạy chương trình.
  - .rar (RAR4 / RAR5): tự đọc tiêu đề (không cần WinRAR) → tên các file bên trong, cờ mật khẩu, kích thước khai báo
  - .7z: tiêu đề có mã hoá AES (khoá mật khẩu cả danh sách file) không

In ra MỘT dòng JSON (ASCII):
  {"ok": true, "kieu": "zip"|"rar"|"7z"|"gz"|"bz2"|"xz"|"zst"|"pe"|"", "so_tep": n, "ma_hoa": n, "ma_hoa_tieu_de": bool,
   "tep_chay": [...], "so_tep_chay": n, "hai_duoi": [...], "vuot_thu_muc": n, "nen_long": [...], "tong": byte, "nen": byte,
   "macro": bool, "macro_tu_khoa": [...], "xlm": bool, "kich": byte,
   "du_kien": byte (ước tổng dung lượng nếu giải nén hết, kể cả lồng nhau), "chong_lan": n, "lech_khai_bao": n,
   "sau": tầng lồng sâu nhất, "do_ti_le": tỉ lệ đo thật lớn nhất, "do_ra": byte ra của lần đo đó, "cham_tran": bool,
   "bom": [mã lý do] (rỗng = không phải bom), "chuong_trinh": [{...}], "khong_ho_tro": n}
"""
import bz2
import json
import lzma
import math
import os
import re
import struct
import sys
import time
import zipfile
import zlib
from collections import Counter

try:
    from compression import zstd as _zstd   # Python 3.14+
except Exception:  # noqa: BLE001
    _zstd = None

KiB = 1 << 10
MiB = 1 << 20
GiB = 1 << 30
MAX_DOC = 64 * MiB          # file trong khu cách ly ≤ 20 MB (giới hạn tải) — chừa dư
MAX_MUC = 20000             # số mục tối đa đọc trong một file nén
MAX_TEN = 4000              # số tên file (mọi tầng) giữ lại để soi
MAX_VBA = 20 * MiB
TRAN_GIU = 48 * MiB         # giữ trọn trong RAM để soi tiếp (zip lồng, chương trình); tầng càng sâu càng ít
TRAN_DO_KHOI = 256 * MiB    # mỗi khối dữ liệu giải thử tối đa chừng này
TRAN_DO_TONG = 1 * GiB      # cả file
TRAN_GIO = 25.0             # giây — Node chờ 60 giây
GIU_DAU = 1 * MiB           # khối quá lớn để giữ trọn: giữ phần đầu (tiêu đề cục bộ)…
GIU_DUOI = 8 * MiB          # …và phần đuôi (danh mục) của zip lồng
SAU_TOI_DA = 8
MAX_CT = 6                  # số chương trình soi tối đa

NGUY = {
    "exe", "msi", "msix", "msp", "appx", "appxbundle", "bat", "cmd", "com", "scr", "pif", "cpl", "dll", "ocx", "sys", "drv",
    "ps1", "psm1", "psd1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "wsc", "hta", "lnk", "url", "reg", "inf", "scf", "chm",
    "jar", "apk", "xapk", "ipa", "iso", "img", "vhd", "vhdx", "application", "gadget", "msc", "sct", "shb", "ws",
    "py", "pyw", "sh", "xll", "wll", "one", "rdp", "search-ms", "library-ms", "settingcontent-ms", "appref-ms", "jnlp",
}
NEN = {"zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz", "zst", "cab", "arj", "ace", "lzh", "iso", "img", "vhd", "vhdx"}
DUOI_TAI_LIEU = r"pdf|docx?|xlsx?|pptx?|jpe?g|png|gif|bmp|txt|rtf|mp[34]|mov|wav|zip|rar|7z|html?"
DUOI_CHAY = r"exe|scr|com|bat|cmd|pif|lnk|js|jse|vbs|vbe|wsf|hta|msi|ps1|jar|cpl|url|reg"
KHOA_MACRO = re.compile(
    rb"(AutoOpen|Auto_Open|Document_Open|Workbook_Open|AutoExec|AutoClose|Auto_Close|Document_Close|"
    rb"Shell|WScript|CreateObject|URLDownloadToFile|powershell|cmd\.exe|MSXML2|XMLHTTP|ADODB\.Stream|"
    rb"CallByName|ExecuteExcel4Macro)", re.I)
AN = re.compile("[\u0000-\u001f\u007f­​-‏‪-‮⁠-⁤⁦-⁩﻿]")


def ten_cuoi(ten):
    return ten.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1]


def duoi(ten):
    t = AN.sub("", ten_cuoi(ten)).strip().rstrip(". ")
    return t.rsplit(".", 1)[-1].lower() if "." in t else ""


def la_hai_duoi(ten):
    t = AN.sub("", ten_cuoi(ten)).strip()
    return bool(re.search(r"\.(?:%s)[\s._-]*\.(?:%s)$" % (DUOI_TAI_LIEU, DUOI_CHAY), t, re.I)
                or re.search(r"\s{5,}\.[A-Za-z0-9]{2,5}$", t)
                or (AN.search(ten_cuoi(ten)) and duoi(ten) in NGUY))


def la_vuot_thu_muc(ten):
    t = ten.replace("\\", "/")
    return t.startswith("/") or re.match(r"^[A-Za-z]:", t) is not None or ".." in t.split("/")


def loai_ruot(b):
    """Ruột thật của một khối byte (theo vài byte đầu), bất kể tên"""
    b = bytes(b[:600])
    if b[:4] in (b"PK\x03\x04", b"PK\x05\x06", b"PK\x07\x08"):
        return "zip"
    if b[:2] == b"\x1f\x8b":
        return "gz"
    if b[:3] == b"BZh":
        return "bz2"
    if b[:6] == b"\xfd7zXZ\x00":
        return "xz"
    if b[:4] == b"\x28\xb5\x2f\xfd":
        return "zst"
    if b[:6] == b"Rar!\x1a\x07":
        return "rar"
    if b[:6] == b"7z\xbc\xaf\x27\x1c":
        return "7z"
    if b[:2] == b"MZ":
        return "pe"
    if len(b) > 262 and b[257:262] == b"ustar":
        return "tar"
    return ""


# ---------- Ngân sách giải thử (RAM / CPU / thời gian) ----------

class NganSach:
    def __init__(self):
        self.da_giai = 0
        self.t0 = time.monotonic()
        self.het = False

    def con(self):
        if self.da_giai >= TRAN_DO_TONG or time.monotonic() - self.t0 > TRAN_GIO:
            self.het = True
        return not self.het


def moi_ket():
    return {"ten": [], "ma_hoa": 0, "chong_lan": 0, "lech_khai_bao": 0, "sau": 0, "do_ti_le": 0.0, "do_ra": 0,
            "cham_tran": False, "khong_ho_tro": 0, "loi_giai": 0, "hong": False, "chuong_trinh": [], "memo": {}}


def ghi_do(ket, r):
    """Ghi tỉ lệ giải nén đo được (chỉ tính khối ra đủ lớn — file nhỏ nén tốt là chuyện thường)"""
    if r["ra"] >= 16 * MiB:
        tl = r["ra"] / max(1, r["vao"])
        if tl > ket["do_ti_le"]:
            ket["do_ti_le"], ket["do_ra"] = tl, r["ra"]
    if r["cham_tran"]:
        ket["cham_tran"] = True


def tao_bo_giai(cach):
    """Bộ giải cho cách nén trong zip (số) hoặc luồng nén đơn (chữ). None = không hỗ trợ (vd Deflate64)."""
    if cach == 8:
        return zlib.decompressobj(-15)
    if cach == "gz":
        return zlib.decompressobj(47)            # 32 + 15: tự nhận đầu gzip / zlib
    if cach in (12, "bz2"):
        return bz2.BZ2Decompressor()
    if cach in (95, "xz"):
        return lzma.LZMADecompressor(format=lzma.FORMAT_XZ)
    if cach in (93, "zst") and _zstd is not None:
        return _zstd.ZstdDecompressor()
    return None


def bo_giai_lzma_zip(nguon):
    """LZMA trong zip (cách nén 14): 2 byte phiên bản + 2 byte độ dài thuộc tính + thuộc tính LZMA1, rồi tới dữ liệu thô"""
    if len(nguon) < 9:
        return None, 0
    psz = struct.unpack_from("<H", nguon, 2)[0]
    props = bytes(nguon[4:4 + psz])
    if len(props) < 5:
        return None, 0
    d = props[0]
    lc, d = d % 9, d // 9
    lp, pb = d % 5, d // 5
    dict_size = struct.unpack_from("<I", props, 1)[0]
    loc = {"id": lzma.FILTER_LZMA1, "dict_size": max(4096, min(dict_size, 1 << 30)), "lc": lc, "lp": lp, "pb": pb}
    return lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[loc]), 4 + psz


def giai_thu(bo, nguon, ns, giu=0, nhieu_luong=False):
    """Giải `nguon` (memoryview) TRONG RAM, có trần. Trả: ra (byte ra), vao (byte vào đã dùng), xong (hết luồng),
    cham_tran (ra tới trần mà chưa hết), dau / duoi (phần đầu / đuôi của dữ liệu ra), het (trọn dữ liệu ra nếu ≤ giu)"""
    ra = 0
    pos = 0
    n = len(nguon)
    dau = bytearray()
    duoi_ra = bytearray()
    het = bytearray() if giu else None
    xong = False
    la_zlib = hasattr(bo, "unconsumed_tail")
    cho = b""
    while True:
        if not ns.con() or ra >= TRAN_DO_KHOI:
            break
        toi_da = max(1, min(4 * MiB, TRAN_DO_KHOI - ra, TRAN_DO_TONG - ns.da_giai))
        if la_zlib:
            if not cho:
                if pos >= n:
                    break
                cho = nguon[pos:pos + 256 * KiB]
                pos += len(cho)
            ra_khoi = bo.decompress(cho, toi_da)
            cho = bo.unconsumed_tail
            if bo.eof:
                tiep = bytes(bo.unused_data) or bytes(nguon[pos:pos + 2])
                if nhieu_luong and tiep[:2] == b"\x1f\x8b":
                    # gzip nhiều đoạn nối nhau: giải tiếp đoạn sau (rác / số 0 ở cuối file thì thôi)
                    cho = bo.unused_data
                    bo = zlib.decompressobj(47)
                else:
                    xong = True
        else:
            if bo.needs_input:
                if pos >= n:
                    break
                vao = nguon[pos:pos + 256 * KiB]
                pos += len(vao)
            else:
                vao = b""
            ra_khoi = bo.decompress(vao, max_length=toi_da)
            if bo.eof:
                xong = True
        if ra_khoi:
            ra += len(ra_khoi)
            ns.da_giai += len(ra_khoi)
            if len(dau) < GIU_DAU:
                dau += ra_khoi[:GIU_DAU - len(dau)]
            duoi_ra += ra_khoi
            if len(duoi_ra) > GIU_DUOI:
                del duoi_ra[:len(duoi_ra) - GIU_DUOI]
            if het is not None:
                if len(het) + len(ra_khoi) <= giu:
                    het += ra_khoi
                else:
                    het = None
        if xong:
            break
        if not ra_khoi and la_zlib and not cho and pos >= n:
            break
    vao_dung = pos - (len(cho) if la_zlib else 0)
    return {"ra": ra, "vao": max(1, vao_dung), "xong": xong, "cham_tran": (not xong) and ra >= TRAN_DO_KHOI,
            "dau": bytes(dau), "duoi": bytes(duoi_ra), "het": bytes(het) if (het is not None and xong) else None}


# ---------- Zip: tự đọc danh mục + tiêu đề cục bộ ----------

def _zip64(extra, can):
    """Trường mở rộng ZIP64 (0x0001): các giá trị 8 byte theo thứ tự ra, nén, lệch — chỉ có cái đang bị đánh dấu 0xFFFFFFFF"""
    p = 0
    while p + 4 <= len(extra):
        hid, hsz = struct.unpack_from("<HH", extra, p)
        if hid == 1:
            q, kq = p + 4, []
            for c in can:
                if c and q + 8 <= min(len(extra), p + 4 + hsz):
                    kq.append(struct.unpack_from("<Q", extra, q)[0])
                    q += 8
                else:
                    kq.append(None)
            return kq
        p += 4 + hsz
    return [None] * len(can)


def doc_danh_muc(d, goc=0):
    """Danh mục zip trong d (d[0] là vị trí `goc` của cả luồng). Trả (ds mục, số mục khai, hỏng) hoặc None nếu không phải zip.
    Lệch của mỗi mục là vị trí TUYỆT ĐỐI trong cả luồng."""
    i = d.rfind(b"PK\x05\x06", max(0, len(d) - 65557))
    if i < 0 or i + 22 > len(d):
        return None
    _, _, _, n_tong, cd_dai, cd_lech, _ = struct.unpack_from("<HHHHIIH", d, i + 4)
    cuoi_cd = i
    if (n_tong == 0xFFFF or cd_dai == 0xFFFFFFFF or cd_lech == 0xFFFFFFFF) and i >= 20 and d[i - 20:i - 16] == b"PK\x06\x07":
        z = struct.unpack_from("<Q", d, i - 12)[0] - goc
        if 0 <= z and z + 56 <= len(d) and d[z:z + 4] == b"PK\x06\x06":
            n_tong, cd_dai, cd_lech = struct.unpack_from("<QQQ", d, z + 32)
            cuoi_cd = z
        else:
            cuoi_cd = i - 20
    # Đầu danh mục: theo "lệch" khai trong EOCD nếu ở đó đúng là một mục; không thì lùi "độ dài" từ cuối danh mục (file có
    # phần chèn phía trước, vd tự giải nén). Bom 32-256.zip khai sai độ dài để thư viện zipfile tính lệch rồi báo hỏng.
    la_muc = lambda c: 0 <= c and c + 4 <= len(d) and d[c:c + 4] == b"PK\x01\x02"   # noqa: E731
    bat_dau = next((c for c in (cd_lech - goc, cuoi_cd - cd_dai) if la_muc(c)), None)
    if bat_dau is None:
        return [], n_tong, n_tong > 0
    chen = 0 if la_muc(cd_lech - goc) else (bat_dau + goc) - cd_lech
    muc = []
    p = bat_dau
    while len(muc) < MAX_MUC and p + 46 <= len(d) and d[p:p + 4] == b"PK\x01\x02":
        co, cach, _, _, crc, nen, ra, nt, ne, nc, _, _, _, lech = struct.unpack_from("<HHHHIIIHHHHHII", d, p + 8)
        ten_b = d[p + 46:p + 46 + nt]
        if ra == 0xFFFFFFFF or nen == 0xFFFFFFFF or lech == 0xFFFFFFFF:
            r64, n64, l64 = _zip64(d[p + 46 + nt:p + 46 + nt + ne], (ra == 0xFFFFFFFF, nen == 0xFFFFFFFF, lech == 0xFFFFFFFF))
            ra = ra if r64 is None else r64
            nen = nen if n64 is None else n64
            lech = lech if l64 is None else l64
        muc.append({"ten": ten_b.decode("utf-8" if co & 0x800 else "cp437", "replace"), "co": co, "cach": cach,
                    "crc": crc, "nen": nen, "ra": ra, "lech": lech + chen})
        p += 46 + nt + ne + nc
    return muc, n_tong, len(muc) < min(n_tong, MAX_MUC)


def doc_tieu_de(d, lech):
    """Tiêu đề cục bộ tại d[lech] → cờ, cách nén, crc, nén, ra (khai trong tiêu đề, kể cả ZIP64), vị trí dữ liệu"""
    if lech < 0 or lech + 30 > len(d) or d[lech:lech + 4] != b"PK\x03\x04":
        return None
    co, cach, _, _, crc, nen, ra, nt, ne = struct.unpack_from("<HHHHIIIHH", d, lech + 6)
    if ra == 0xFFFFFFFF or nen == 0xFFFFFFFF:
        r64, n64 = _zip64(d[lech + 30 + nt:lech + 30 + nt + ne], (True, True))
        ra = ra if r64 is None else r64
        nen = nen if n64 is None else n64
    return {"co": co, "cach": cach, "crc": crc, "nen": nen, "ra": ra, "du_lieu": lech + 30 + nt + ne}


def dem_chong_lan(d, muc, goc=0):
    """Mục dùng chung một tiêu đề cục bộ, hoặc vùng dữ liệu của mục này đè lên mục kia — zip bình thường không bao giờ có"""
    dem = Counter(m["lech"] for m in muc)
    chong = sum(c - 1 for c in dem.values() if c > 1)
    vung = []
    for lech in sorted(dem):
        td = doc_tieu_de(d, lech - goc)
        if td:
            vung.append((lech, td["du_lieu"] + goc + td["nen"]))
    for (a0, a1), (b0, _b1) in zip(vung, vung[1:]):
        if b0 < a1:
            chong += 1
    return chong


def soi_zip_day_du(d, ns, sau, ket, duong=""):
    """Soi một zip có trọn dữ liệu trong RAM. Trả tổng dung lượng nếu giải nén hết (đệ quy) hoặc None nếu không đọc được."""
    dm = doc_danh_muc(d)
    if dm is None:
        ket["hong"] = True
        return None
    muc, _so_khai, hong = dm
    ket["hong"] = ket["hong"] or hong
    ket["chong_lan"] += dem_chong_lan(d, muc)
    tong = 0
    da_soi = {}
    for m in muc:
        if len(ket["ten"]) < MAX_TEN:
            ket["ten"].append(duong + m["ten"])
        td = doc_tieu_de(d, m["lech"])
        if td and not (m["co"] & 0x8) and (td["ra"] != m["ra"] or td["nen"] != m["nen"]):
            ket["lech_khai_bao"] += 1
        kich = max(m["ra"], td["ra"] if td else 0)
        if m["co"] & 0x1:
            ket["ma_hoa"] += 1
            tong += kich
            continue
        if not td:
            tong += kich
            continue
        k = da_soi.get(m["lech"])
        if k is None:
            k = soi_khoi(d, m, td, ns, sau, ket, duong)
            da_soi[m["lech"]] = k
        tong += max(kich, k["ra"]) + k["con"]
    return tong


def soi_zip_dau_duoi(dau, duoi_ra, dai, ns, sau, ket, duong=""):
    """Zip lồng quá lớn để giữ trọn: chỉ có phần đầu (tiêu đề cục bộ đầu tiên) và phần đuôi (danh mục)."""
    goc = dai - len(duoi_ra)
    dm = doc_danh_muc(duoi_ra, goc)
    if dm is None:
        ket["hong"] = True
        return 0
    muc, _so_khai, hong = dm
    ket["hong"] = ket["hong"] or hong
    dem = Counter(m["lech"] for m in muc)
    ket["chong_lan"] += sum(c - 1 for c in dem.values() if c > 1)
    tong = 0
    da_do = {}
    for m in muc:
        if len(ket["ten"]) < MAX_TEN:
            ket["ten"].append(duong + m["ten"])
        lech = m["lech"]
        td, nguon_td = None, None
        if lech + 30 <= len(dau):
            td, nguon_td = doc_tieu_de(dau, lech), dau
        elif lech >= goc:
            td = doc_tieu_de(duoi_ra, lech - goc)
            nguon_td = duoi_ra
        if td and not (m["co"] & 0x8) and (td["ra"] != m["ra"] or td["nen"] != m["nen"]):
            ket["lech_khai_bao"] += 1
        kich = max(m["ra"], td["ra"] if td else 0)
        if m["co"] & 0x1:
            ket["ma_hoa"] += 1
        elif td and lech not in da_do:
            # Đo tỉ lệ trên phần dữ liệu nén có sẵn trong cửa sổ đầu / đuôi (một đoạn cũng đủ thấy tỉ lệ ~1000 lần của bom)
            da_do[lech] = td["nen"] if m["cach"] == 0 else 0
            bo = tao_bo_giai(m["cach"]) if m["cach"] != 0 else None
            if bo is not None:
                bd = td["du_lieu"]
                try:
                    r = giai_thu(bo, memoryview(nguon_td)[bd:bd + (td["nen"] or len(nguon_td))], ns)
                    ghi_do(ket, r)
                    da_do[lech] = r["ra"]
                except (zlib.error, lzma.LZMAError, OSError, EOFError, ValueError):
                    ket["loi_giai"] += 1
        tong += max(kich, da_do.get(lech, 0))
    return tong


def soi_khoi(d, m, td, ns, sau, ket, duong):
    """Giải thử dữ liệu một mục zip (một lần cho mỗi nội dung giống hệt nhau), soi tiếp nếu là file nén / chương trình.
    Trả {ra: byte giải được (≥), con: dung lượng thêm nếu giải tiếp file nén lồng}"""
    nen = td["nen"] or m["nen"]
    khoa = (td["crc"] or m["crc"], nen, max(td["ra"], m["ra"]), m["cach"])
    if khoa in ket["memo"]:
        return ket["memo"][khoa]
    kq = {"ra": 0, "con": 0}
    ket["memo"][khoa] = kq            # đặt trước: chặn vòng lặp tự tham chiếu
    bd = td["du_lieu"]
    nguon = memoryview(d)[bd:bd + nen] if nen else memoryview(d)[bd:]
    giu = (TRAN_GIU >> sau) if sau < SAU_TOI_DA else 0
    giu = max(giu, 2 * MiB) if giu else 0
    try:
        if m["cach"] == 0:
            r = {"ra": len(nguon), "vao": len(nguon), "xong": True, "cham_tran": False,
                 "dau": bytes(nguon[:GIU_DAU]), "duoi": bytes(nguon[-GIU_DUOI:]), "het": bytes(nguon) if len(nguon) <= max(giu, TRAN_GIU) else None}
        else:
            if m["cach"] == 14:
                bo, bo_qua = bo_giai_lzma_zip(nguon)
                nguon = nguon[bo_qua:]
            else:
                bo = tao_bo_giai(m["cach"])
            if bo is None:
                ket["khong_ho_tro"] += 1
                return kq
            r = giai_thu(bo, nguon, ns, giu=giu)
    except (zlib.error, lzma.LZMAError, OSError, EOFError, ValueError, struct.error):
        ket["loi_giai"] += 1
        return kq
    kq["ra"] = r["ra"]
    ghi_do(ket, r)
    ruot = loai_ruot(r["dau"])
    if ruot in ("zip", "gz", "bz2", "xz", "zst", "rar", "tar"):
        if sau + 1 > SAU_TOI_DA:
            ket["sau"] = max(ket["sau"], sau + 1)
        else:
            kq["con"] = soi_long(ruot, r, ns, sau + 1, ket, duong + m["ten"] + "/")
    elif ruot == "pe" and len(ket["chuong_trinh"]) < MAX_CT:
        ket["chuong_trinh"].append(soi_pe(r["het"], m["ten"]) if r["het"] is not None
                                   else {"ten": ten_cuoi(m["ten"])[:120], "byte": r["ra"], "qua_lon": True})
    return kq


def soi_long(ruot, r, ns, sau, ket, duong):
    """File nén nằm trong file nén (đã giải ra r). Trả dung lượng thêm nếu giải tiếp."""
    ket["sau"] = max(ket["sau"], sau)
    if ruot == "zip":
        if r["het"] is not None:
            t = soi_zip_day_du(r["het"], ns, sau, ket, duong)
            return t or 0
        if r["xong"]:
            return soi_zip_dau_duoi(r["dau"], r["duoi"], r["ra"], ns, sau, ket, duong)
        return 0
    if ruot in ("gz", "bz2", "xz", "zst"):
        return soi_luong(ruot, r["het"] if r["het"] is not None else r["dau"], ns, sau, ket, duong)
    if ruot == "rar":
        b = r["het"] if r["het"] is not None else r["dau"]
        try:
            kr = soi_rar5(b) if b[:8] == b"Rar!\x1a\x07\x01\x00" else soi_rar4(b)
        except (IndexError, ValueError, struct.error):
            return 0
        for t in kr.get("ten", [])[:MAX_MUC]:
            if len(ket["ten"]) < MAX_TEN:
                ket["ten"].append(duong + t)
        ket["ma_hoa"] += kr.get("ma_hoa", 0)
        return kr.get("tong", 0)
    if ruot == "tar":
        ten, tong = doc_tar(r["het"] if r["het"] is not None else r["dau"])
        for t in ten:
            if len(ket["ten"]) < MAX_TEN:
                ket["ten"].append(duong + t)
        return 0
    return 0


def soi_luong(ruot, data, ns, sau, ket, duong=""):
    """Luồng nén đơn (.gz / .bz2 / .xz / .zst): đo thẳng. Trả dung lượng giải ra (≥, nếu chạm trần) + phần lồng bên trong."""
    bo = tao_bo_giai(ruot)
    if bo is None:
        ket["khong_ho_tro"] += 1
        return 0
    giu = (TRAN_GIU >> sau) if sau < SAU_TOI_DA else 0
    try:
        r = giai_thu(bo, memoryview(data), ns, giu=max(giu, 2 * MiB) if giu else 0, nhieu_luong=(ruot == "gz"))
    except (zlib.error, lzma.LZMAError, OSError, EOFError, ValueError):
        ket["loi_giai"] += 1
        return 0
    ghi_do(ket, r)
    tong = r["ra"]
    r2 = loai_ruot(r["dau"])
    if r2 and r2 != "pe" and sau + 1 <= SAU_TOI_DA:
        tong += soi_long(r2, r, ns, sau + 1, ket, duong)
    elif r2 == "pe" and len(ket["chuong_trinh"]) < MAX_CT and r["het"] is not None:
        ket["chuong_trinh"].append(soi_pe(r["het"], duong.rstrip("/") or "chuong_trinh"))
    return tong


def doc_tar(b):
    """Tên + tổng dung lượng các file trong tar (chỉ đọc tiêu đề 512 byte)"""
    ten, tong, p = [], 0, 0
    while p + 512 <= len(b) and len(ten) < MAX_MUC:
        h = b[p:p + 512]
        if h.count(0) == 512:
            break
        try:
            dai = int(h[124:136].split(b"\0", 1)[0].strip() or b"0", 8)
        except ValueError:
            break
        if h[156:157] in (b"0", b"\0", b"7"):
            t = h[0:100].split(b"\0", 1)[0].decode("utf-8", "replace")
            if h[257:262] == b"ustar":
                tien_to = h[345:500].split(b"\0", 1)[0].decode("utf-8", "replace")
                t = f"{tien_to}/{t}" if tien_to else t
            ten.append(t)
            tong += dai
        p += 512 + ((dai + 511) // 512) * 512
    return ten, tong


# ---------- Chương trình Windows (PE): đọc tĩnh, không chạy ----------

def entropy(b):
    if not b:
        return 0.0
    dem = Counter(b)
    n = len(b)
    return -sum(c / n * math.log2(c / n) for c in dem.values())


def chuoi_c(b, tu):
    """Chuỗi kết thúc bằng byte 0 bắt đầu tại `tu` ('' nếu không có byte 0 trong 512 byte)"""
    z = b.find(b"\x00", tu, tu + 512)
    return b[tu:z].decode("latin-1") if z > tu else ""


HANH_VI = [
    ("tai_ve", re.compile(r"URLDownloadToFile|InternetOpenUrl|InternetReadFile|WinHttpOpen|WinHttpSendRequest|HttpSendRequest|"
                          r"\bWebClient\b|DownloadFile|DownloadData|DownloadString|\bHttpClient\b|GetByteArrayAsync|\bWebRequest\b|BitsTransfer", re.I)),
    ("chay_lenh", re.compile(r"WinExec|ShellExecute|CreateProcess[AW]?\b|ProcessStartInfo|cmd\.exe|powershell|mshta|rundll32|"
                             r"regsvr32|wscript|cscript|certutil", re.I)),
    ("tiem_ma", re.compile(r"VirtualAllocEx|WriteProcessMemory|CreateRemoteThread|NtUnmapViewOfSection|ZwUnmapViewOfSection|"
                           r"QueueUserAPC|SetThreadContext|NtWriteVirtualMemory", re.I)),
    ("an_cap", re.compile(r"Login Data|Local State|wallet\.dat|Telegram Desktop|\\tdata\b|\bWeb Data\b|\bleveldb\b|Exodus|MetaMask|"
                          r"Electrum|Mozilla\\Firefox\\Profiles|Google\\Chrome\\User Data|discord(?:app)?\\Local Storage", re.I)),
    ("gui_ra", re.compile(r"discord(?:app)?\.com/api/webhooks|api\.telegram\.org/bot|pastebin\.com/raw|ngrok|\.onion\b", re.I)),
    ("tu_khoi_dong", re.compile(r"CurrentVersion\\Run|schtasks|\\Start Menu\\Programs\\Startup", re.I)),
    ("chong_soi", re.compile(r"IsDebuggerPresent|CheckRemoteDebuggerPresent|SbieDll|VBoxService|vmtoolsd|wine_get_unix_file_name", re.I)),
]
TU_XAU = re.compile(r"malicious|malware|stealer|grabber|keylog|ransom|payload|injector|backdoor|trojan|crypter|botnet|"
                    r"rootkit|hvnc|\brat\b|exploit|cryptominer|xmrig", re.I)
MOI_NHU = re.compile(r"game|crack|keygen|hack|cheat|aimbot|mod.?menu|robux|free|trainer|activator|\bkms\b|loader|"
                     r"giai.?tri|tro.?choi|hack.?game|nap.?the", re.I)


def chuoi(b, toi_thieu=5):
    a = [m.group().decode("latin-1") for m in re.finditer(rb"[\x20-\x7e]{%d,}" % toi_thieu, b)]
    u = [m.group().decode("utf-16le", "replace") for m in re.finditer(rb"(?:[\x20-\x7e]\x00){%d,}" % toi_thieu, b)]
    return a + u


def ten_module_net(b):
    """Tên module .NET (bảng Module là bảng đầu tiên trong luồng #~ → dòng 0 nằm ngay sau mảng số dòng)"""
    k = b.find(b"BSJB")
    if k < 0 or k + 16 > len(b):
        return "", []
    vl = struct.unpack_from("<I", b, k + 12)[0]
    p = k + 16 + vl + 2
    if p + 2 > len(b):
        return "", []
    so_luong = struct.unpack_from("<H", b, p)[0]
    p += 2
    luong = {}
    for _ in range(min(so_luong, 8)):
        if p + 8 > len(b):
            break
        lech, dai = struct.unpack_from("<II", b, p)
        q = b.find(b"\0", p + 8)
        if q < 0:
            break
        ten = b[p + 8:q].decode("latin-1")
        luong[ten] = (k + lech, dai)
        p = k + ((q + 1 - k + 3) & ~3)          # tên luồng đệm tới bội 4 (tính từ gốc siêu dữ liệu)
    chuoi_heap = b""
    if "#Strings" in luong:
        s0, sd = luong["#Strings"]
        chuoi_heap = b[s0:s0 + sd]
    ids = [x.decode("utf-8", "replace") for x in chuoi_heap.split(b"\0") if x]
    t = luong.get("#~") or luong.get("#-")
    if not t or not chuoi_heap:
        return "", ids
    t0 = t[0]
    if t0 + 24 > len(b):
        return "", ids
    heap = b[t0 + 6]
    valid = struct.unpack_from("<Q", b, t0 + 8)[0]
    so_bang = bin(valid).count("1")
    hang = t0 + 24 + 4 * so_bang
    if not valid & 1 or hang + 6 > len(b):
        return "", ids
    idx = struct.unpack_from("<I" if heap & 1 else "<H", b, hang + 2)[0]
    z = chuoi_heap.find(b"\0", idx)
    if idx >= len(chuoi_heap) or z <= idx:
        return "", ids
    return chuoi_heap[idx:z].decode("utf-8", "replace")[:120], ids


def ten_goc_native(b):
    """OriginalFilename / InternalName trong thông tin phiên bản (nếu có thư viện pefile)"""
    try:
        import pefile
        pe = pefile.PE(data=b, fast_load=True)
        pe.parse_data_directories(directories=[pefile.DIRECTORY_ENTRY["IMAGE_DIRECTORY_ENTRY_RESOURCE"]])
        for fi in getattr(pe, "FileInfo", None) or []:
            for muc in fi:
                for st in getattr(muc, "StringTable", []) or []:
                    e = {k.decode("latin-1"): v.decode("utf-8", "replace") for k, v in st.entries.items()}
                    t = e.get("OriginalFilename") or e.get("InternalName") or ""
                    if t:
                        return t[:120]
    except Exception:  # noqa: BLE001 — không có pefile / tài nguyên hỏng
        pass
    return ""


def chuan_ten(s):
    s = re.sub(r"\.(exe|dll|scr|com|bin)$", "", (s or "").strip().lower())
    return re.sub(r"[^a-z0-9]", "", s)


def soi_pe(b, ten):
    kq = {"ten": ten_cuoi(ten)[:120], "byte": len(b), "kieu": "", "ky_so": False, "ten_goc": "", "doi_ten": False,
          "moi_nhu": bool(MOI_NHU.search(ten_cuoi(ten))), "hanh_vi": [], "tu_xau": [], "nen_cao": False}
    try:
        e = struct.unpack_from("<I", b, 0x3c)[0]
        if e + 24 > len(b) or b[e:e + 4] != b"PE\x00\x00":
            return kq
        _may, so_vung, _tg, _, _, co_opt, _dt = struct.unpack_from("<HHIIIHH", b, e + 4)
        opt = e + 24
        pe64 = struct.unpack_from("<H", b, opt)[0] == 0x20b
        kq["kieu"] = "pe64" if pe64 else "pe32"
        so_dd = struct.unpack_from("<I", b, opt + (108 if pe64 else 92))[0]
        dd = opt + (112 if pe64 else 96)
        thu_muc = [struct.unpack_from("<II", b, dd + 8 * k) for k in range(min(so_dd, 16)) if dd + 8 * k + 8 <= len(b)]
        vungs = []
        for k in range(min(so_vung, 96)):
            o = opt + co_opt + 40 * k
            if o + 40 > len(b):
                break
            tv = b[o:o + 8].rstrip(b"\x00").decode("latin-1")
            vs, va, rs, rp = struct.unpack_from("<IIII", b, o + 8)
            vungs.append((tv, va, vs, rp, rs))
            if (rs > 4096 and entropy(b[rp:rp + rs]) > 7.2) or tv.upper().startswith("UPX"):
                kq["nen_cao"] = True

        def rva(r):
            for _tv, va, vs, rp, rs in vungs:
                if va <= r < va + max(vs, rs):
                    return rp + (r - va)
            return None

        ham = []
        if len(thu_muc) > 1 and thu_muc[1][0]:
            o = rva(thu_muc[1][0])
            so_dll = 0
            while o is not None and o + 20 <= len(b) and so_dll < 64:
                ilt, _, _, ten_rva, iat = struct.unpack_from("<IIIII", b, o)
                if not ten_rva:
                    break
                so_dll += 1
                t = rva(ilt or iat)
                buoc = 8 if pe64 else 4
                dem = 0
                while t is not None and t + buoc <= len(b) and dem < 400:
                    v = struct.unpack_from("<Q" if pe64 else "<I", b, t)[0]
                    if not v:
                        break
                    if not v >> (63 if pe64 else 31):
                        h = rva(v & 0x7FFFFFFF)
                        if h is not None and h + 2 < len(b):
                            t_ham = chuoi_c(b, h + 2)
                            if t_ham:
                                ham.append(t_ham)
                    t += buoc
                    dem += 1
                o += 20
        la_net = len(thu_muc) > 14 and thu_muc[14][0] != 0
        kq["ky_so"] = len(thu_muc) > 4 and thu_muc[4][0] != 0 and thu_muc[4][1] > 0
        ids = []
        if la_net:
            kq["kieu"] = "net"
            kq["ten_goc"], ids = ten_module_net(b)
        else:
            kq["ten_goc"] = ten_goc_native(b)
        cs = chuoi(b)
        tron = "\n".join(ham + ids + cs)
        for ma, re_ in HANH_VI:
            if re_.search(tron):
                kq["hanh_vi"].append(ma)
        idset = set(ids)
        if la_net and "Process" in idset and "Start" in idset and "chay_lenh" not in kq["hanh_vi"]:
            kq["hanh_vi"].append("chay_lenh")
        if "tai_ve" in kq["hanh_vi"] and "chay_lenh" in kq["hanh_vi"]:
            kq["hanh_vi"].append("tai_ve_chay")
        if (la_net and "FromBase64String" in idset and ("Load" in idset or "Invoke" in idset)) or re.search(r"\bAssembly\.Load\b", tron):
            kq["hanh_vi"].append("nap_an")
        if re.search(r"SetWindowsHookEx", tron) and re.search(r"GetForegroundWindow|GetWindowText", tron):
            kq["hanh_vi"].append("ghi_phim")
        if re.search(r"CryptEncrypt|BCryptEncrypt|CreateEncryptor|RijndaelManaged|AesManaged|AesCryptoServiceProvider", tron) \
                and re.search(r"FindFirstFile|FindNextFile|GetFiles|EnumerateFiles|GetDirectories", tron):
            kq["hanh_vi"].append("ma_hoa_file")
        if re.search(r"_MEIPASS|PyInstaller|pyi-runtime", tron):
            kq["hanh_vi"].append("pyinstaller")
        xau = []
        for s in ids + [kq["ten_goc"]] + [s for s in cs if len(s) <= 160]:
            m = TU_XAU.search(s or "")
            if m and s not in xau:
                xau.append(s.strip()[:60])
            if len(xau) >= 3:
                break
        kq["tu_xau"] = xau
        g, t = chuan_ten(kq["ten_goc"]), chuan_ten(ten_cuoi(ten))
        kq["doi_ten"] = bool(g and t and g not in t and t not in g)
    except (struct.error, IndexError, ValueError):
        pass
    return kq


# ---------- RAR / 7z (chỉ đọc tiêu đề) ----------

def vint(d, pos):
    v, dich = 0, 0
    for _ in range(10):
        b = d[pos]
        pos += 1
        v |= (b & 0x7F) << dich
        if not b & 0x80:
            return v, pos
        dich += 7
    raise ValueError("vint hỏng")


def soi_rar5(d):
    pos, ten, ma_hoa, n, tong = 8, [], 0, 0, 0
    while pos + 7 <= len(d) and n < MAX_MUC:
        n += 1
        kich, p = vint(d, pos + 4)              # bỏ CRC32
        dau = p
        loai, p = vint(d, p)
        co, p = vint(d, p)
        co_them = du_lieu = 0
        if co & 0x1:
            co_them, p = vint(d, p)
        if co & 0x2:
            du_lieu, p = vint(d, p)
        if loai == 4:                            # tiêu đề mã hoá: cả danh sách file khoá mật khẩu
            return {"kieu": "rar", "ten": ten, "ma_hoa": ma_hoa, "ma_hoa_tieu_de": True, "tong": tong}
        if loai == 2:                            # tiêu đề file
            co_file, p = vint(d, p)
            ra, p = vint(d, p)                   # kích thước giải nén
            tong += ra
            _, p = vint(d, p)                    # thuộc tính
            if co_file & 0x2:
                p += 4
            if co_file & 0x4:
                p += 4
            _, p = vint(d, p)                    # cách nén
            _, p = vint(d, p)                    # hệ điều hành
            dai, p = vint(d, p)
            ten.append(d[p:p + dai].decode("utf-8", "replace"))
            e, het = dau + kich - co_them, dau + kich
            while co_them and e < het:
                kt, e2 = vint(d, e)
                loai_them, _ = vint(d, e2)
                if loai_them == 1:               # bản ghi mã hoá file
                    ma_hoa += 1
                    break
                e = e2 + kt
        if loai == 5:                            # hết file nén
            break
        if kich <= 0:
            break
        pos = dau + kich + du_lieu
    return {"kieu": "rar", "ten": ten, "ma_hoa": ma_hoa, "ma_hoa_tieu_de": False, "tong": tong}


def soi_rar4(d):
    pos, ten, ma_hoa, n, tong = 7, [], 0, 0, 0
    while pos + 7 <= len(d) and n < MAX_MUC:
        n += 1
        _, loai, co, kich = struct.unpack_from("<HBHH", d, pos)
        if kich < 7:
            break
        them = 0
        if loai == 0x73 and co & 0x0080:         # tiêu đề chính: khoá mật khẩu cả danh sách file
            return {"kieu": "rar", "ten": ten, "ma_hoa": ma_hoa, "ma_hoa_tieu_de": True, "tong": tong}
        if loai == 0x74 and pos + 32 <= len(d):  # tiêu đề file
            goi, ra, _, _, _, _, _, dai_ten, _ = struct.unpack_from("<IIBIIBBHI", d, pos + 7)
            o = pos + 32
            if co & 0x0100:                      # file lớn: thêm 4 byte cao của kích thước nén / giải nén
                goi += struct.unpack_from("<I", d, o)[0] << 32
                ra += struct.unpack_from("<I", d, o + 4)[0] << 32
                o += 8
            tong += ra
            tho = d[o:o + dai_ten].split(b"\x00", 1)[0]
            ten.append(tho.decode("utf-8", "replace") if co & 0x0200 else tho.decode("cp437", "replace"))
            if co & 0x0004:
                ma_hoa += 1
            them = goi
        elif co & 0x8000 and pos + 11 <= len(d):
            them = struct.unpack_from("<I", d, pos + 7)[0]
        if loai == 0x7B:
            break
        pos += kich + them
    return {"kieu": "rar", "ten": ten, "ma_hoa": ma_hoa, "ma_hoa_tieu_de": False, "tong": tong}


def soi_7z(d):
    if len(d) < 32:
        return {"kieu": "7z", "ten": []}
    lech, dai = struct.unpack_from("<QQ", d, 12)
    bat_dau = 32 + lech
    tieu_de = d[bat_dau:bat_dau + dai] if 0 <= bat_dau < len(d) else b""
    # Bộ giải mã AES của 7-Zip (06 F1 07 01) nằm ngay trong tiêu đề → tiêu đề / nội dung khoá mật khẩu
    aes = b"\x06\xf1\x07\x01" in tieu_de
    return {"kieu": "7z", "ten": [], "ma_hoa": 1 if aes else 0, "ma_hoa_tieu_de": bool(aes and tieu_de[:1] == b"\x17")}


# ---------- Macro Office (zip bình thường: dùng zipfile, có chặn lỗi) ----------

def soi_macro(p, ten):
    kq = {"macro": False, "macro_tu_khoa": [], "xlm": any(t.lower().startswith("xl/macrosheets/") for t in ten)}
    if not any(t.lower().endswith("vbaproject.bin") for t in ten):
        return kq
    kq["macro"] = True
    try:
        with zipfile.ZipFile(p) as z:
            vba = next((i for i in z.infolist() if i.filename.lower().endswith("vbaproject.bin")), None)
            if vba is not None and not (vba.flag_bits & 0x1) and vba.file_size <= MAX_VBA:
                # Mã VBA nén kiểu MS-OVBA: chữ lần đầu xuất hiện giữ nguyên, chỉ xen byte cờ 0x00 mỗi 8 ký tự → bỏ 0x00 là đọc được
                with z.open(vba) as f:
                    tho = f.read(MAX_VBA).replace(b"\x00", b"")
                kq["macro_tu_khoa"] = sorted({m.decode("latin-1") for m in KHOA_MACRO.findall(tho)}, key=str.lower)[:20]
    except Exception:  # noqa: BLE001 — zip cố tình làm hỏng: vẫn báo có macro
        pass
    return kq


# ---------- Kết luận ----------

def ket_luan_bom(ket, du_kien, kich):
    """Mã lý do coi là BOM giải nén (rỗng = không phải). Ngưỡng chọn để file nén bình thường (văn bản / ảnh / bài tập,
    nén 2–20 lần) không bao giờ chạm, còn bom (nén ~1000 lần, lồng nhau, dùng chung dữ liệu) thì luôn chạm."""
    tl = du_kien / max(1, kich)
    ly = []
    if ket["chong_lan"] and du_kien >= 64 * MiB:
        ly.append("chong_lan")
    if du_kien >= 1 * GiB and tl >= 100:
        ly.append("qua_lon")
    if ket["do_ti_le"] >= 500 and ket["do_ra"] >= 64 * MiB:
        ly.append("ti_le_do")
    if ket["cham_tran"] and ket["do_ti_le"] >= 100:
        ly.append("cham_tran")
    if ket["lech_khai_bao"] and du_kien >= 256 * MiB:
        ly.append("khai_gian")
    if ket["sau"] >= 4 and tl >= 100:
        ly.append("long_sau")
    return ly


def tom_tat(kq, ket, kich):
    ten = ket["ten"]
    tep_chay = [t for t in ten if duoi(t) in NGUY]
    du_kien = kq.pop("du_kien_tho", 0) or 0
    kq.update({
        "so_tep": len(ten),
        "tep_chay": [ten_cuoi(t)[:120] for t in tep_chay[:12]],
        "so_tep_chay": len(tep_chay),
        "hai_duoi": [ten_cuoi(t)[:120] for t in ten if la_hai_duoi(t)][:8],
        "vuot_thu_muc": sum(1 for t in ten if la_vuot_thu_muc(t)),
        "nen_long": [ten_cuoi(t)[:120] for t in ten if duoi(t) in NEN][:8],
        "ma_hoa": ket["ma_hoa"],
        "kich": kich,
        "du_kien": int(min(du_kien, 2 ** 62)),
        "chong_lan": ket["chong_lan"],
        "lech_khai_bao": ket["lech_khai_bao"],
        "sau": ket["sau"],
        "do_ti_le": round(ket["do_ti_le"], 1),
        "do_ra": ket["do_ra"],
        "cham_tran": ket["cham_tran"],
        "khong_ho_tro": ket["khong_ho_tro"],
        "bom": ket_luan_bom(ket, du_kien, kich),
        "chuong_trinh": ket["chuong_trinh"][:MAX_CT],
    })
    if ket["hong"]:
        kq["hong"] = True
    return kq


def main():
    p = sys.argv[1]
    ten_that = sys.argv[2] if len(sys.argv) > 2 else os.path.basename(p)
    kich = os.path.getsize(p)
    with open(p, "rb") as f:
        d = f.read(MAX_DOC)
    ns = NganSach()
    ket = moi_ket()
    ruot = loai_ruot(d)
    kq = None
    if ruot == "zip":
        tong = soi_zip_day_du(d, ns, 0, ket)
        dm = doc_danh_muc(d)
        if tong is not None and dm:
            kq = {"kieu": "zip", "du_kien_tho": tong, **soi_macro(p, [m["ten"] for m in dm[0]]),
                  "tong": sum(m["ra"] for m in dm[0]), "nen": sum(m["nen"] for m in dm[0])}
    elif ruot == "rar":
        try:
            kr = soi_rar5(d) if d.startswith(b"Rar!\x1a\x07\x01\x00") else soi_rar4(d)
        except (IndexError, ValueError, struct.error):
            kr = {"kieu": "rar", "ten": [], "hong": True}
        ket["ten"] = kr.pop("ten", [])[:MAX_TEN]
        ket["ma_hoa"] = kr.pop("ma_hoa", 0)
        if kr.pop("hong", False):
            ket["hong"] = True
        kq = {**kr, "du_kien_tho": kr.get("tong", 0)}
    elif ruot == "7z":
        k7 = soi_7z(d)
        ket["ten"] = k7.pop("ten", [])
        ket["ma_hoa"] = k7.pop("ma_hoa", 0)
        kq = k7
    elif ruot in ("gz", "bz2", "xz", "zst"):
        kq = {"kieu": ruot, "du_kien_tho": soi_luong(ruot, d, ns, 0, ket, ten_cuoi(ten_that) + "/")}
    elif ruot == "pe":
        ket["chuong_trinh"].append(soi_pe(d, ten_that))
        kq = {"kieu": "pe"}
    if kq is None:
        print(json.dumps({"ok": True, "kieu": "", "kich": kich}, ensure_ascii=True))
        return
    print(json.dumps({"ok": True, **tom_tat(kq, ket, kich)}, ensure_ascii=True))


if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # noqa: BLE001 — luôn trả JSON cho Node
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"[:300]}, ensure_ascii=True))
