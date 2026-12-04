import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './store.js';
import { removeVietnameseTones, laTinThuHoi } from './filter.js';
import { chuanTenChat } from './camdoc.js';
import { logger, LOG_FILES } from './logger.js';
import { moRongTruyVan, diemNguNghia, chuanHoaVanBan, chuanHoaVietTat, trigramDice } from './ngunghia.js';
import { khacMonHoc, coNhanConKhacNhau } from './lich.js';

/**
 * Kho tin nhắn lâu dài (data/kho.sqlite, node:sqlite có sẵn trong Node 24): mọi tin bot thấy, tìm được theo đoạn
 * chat / người gửi / từ khoá (không dấu, cả đ → d) / khoảng thời gian — cho trợ lý (src/troly) và trang tra cứu.
 * Bảng phien_chay ghi lúc bot thật sự đọc Zalo: khoảng không có phiên = bot không chạy, KHÔNG có nghĩa không ai nhắn.
 * history.json vẫn giữ 800 tin gần nhất cho giao diện / ngữ cảnh AI như cũ.
 * Bot chỉ có những tin nó thấy lúc đang chạy; tin ở thanh bên là dòng xem trước, có thể bị Zalo cắt ("…" → bi_cat).
 */

const NHIP_MS = 5 * 60000;
const VANG_TOI_THIEU_MS = 30 * 60000;   // vắng ngắn hơn (khởi động lại, rớt mạng một lúc) không tính
const MAX_NOI_DUNG = 4000;

// Mỗi phần tử là một lần nâng cấp lược đồ (PRAGMA user_version = số phần tử đã chạy)
const LUOC_DO = [
    `CREATE TABLE tin (
        id INTEGER PRIMARY KEY,
        ma_zalo TEXT,
        doan_chat TEXT NOT NULL,
        khoa_chat TEXT NOT NULL,
        la_nhom INTEGER NOT NULL DEFAULT 0,
        nguoi_gui TEXT NOT NULL DEFAULT '',
        khoa_nguoi TEXT NOT NULL DEFAULT '',
        cua_toi INTEGER NOT NULL DEFAULT 0,
        noi_dung TEXT NOT NULL,
        khong_dau TEXT NOT NULL,
        luc INTEGER NOT NULL,
        gui_luc INTEGER,
        nhan_luc INTEGER NOT NULL,
        loai TEXT,
        bi_cat INTEGER NOT NULL DEFAULT 0,
        file_ten TEXT,
        so_anh INTEGER NOT NULL DEFAULT 0,
        khan INTEGER,
        da_bao_dong INTEGER NOT NULL DEFAULT 0,
        ly_do TEXT,
        nguon TEXT NOT NULL DEFAULT 'zalo',
        khoa_trung TEXT UNIQUE
    );
    CREATE INDEX tin_chat_luc ON tin(khoa_chat, luc);
    CREATE INDEX tin_luc ON tin(luc);
    CREATE VIRTUAL TABLE tin_fts USING fts5(khong_dau, content='tin', content_rowid='id', tokenize='unicode61');
    CREATE TRIGGER tin_them AFTER INSERT ON tin BEGIN
        INSERT INTO tin_fts(rowid, khong_dau) VALUES (new.id, new.khong_dau);
    END;
    CREATE TRIGGER tin_xoa AFTER DELETE ON tin BEGIN
        INSERT INTO tin_fts(tin_fts, rowid, khong_dau) VALUES ('delete', old.id, old.khong_dau);
    END;
    CREATE TABLE phien_chay (id INTEGER PRIMARY KEY, bat_dau INTEGER NOT NULL, nhip INTEGER NOT NULL, ket_thuc INTEGER, ly_do TEXT);
    CREATE TABLE meta (khoa TEXT PRIMARY KEY, gia_tri TEXT);`,
    // v2: hành động trợ lý đề xuất, chờ Chủ nhân duyệt (src/troly/hanhdong.js)
    `CREATE TABLE hanh_dong (
        id INTEGER PRIMARY KEY,
        phien TEXT,
        loai TEXT NOT NULL,
        tham_so TEXT NOT NULL,
        mo_ta TEXT NOT NULL,
        trang_thai TEXT NOT NULL DEFAULT 'cho',
        tao_luc INTEGER NOT NULL,
        xu_ly_luc INTEGER,
        ket_qua TEXT
    );
    CREATE INDEX hanh_dong_phien ON hanh_dong(phien, id);`,
    // v3: kho file (src/khofile.js) — chỉ mục file trong data/files, data/tai_lieu + nhật ký di chuyển (hoàn tác được)
    `CREATE TABLE file (
        id INTEGER PRIMARY KEY,
        duong TEXT NOT NULL UNIQUE,
        ten TEXT NOT NULL,
        duoi TEXT NOT NULL DEFAULT '',
        kich_thuoc INTEGER NOT NULL DEFAULT 0,
        sua_luc INTEGER,
        sha1 TEXT,
        nguon TEXT NOT NULL DEFAULT 'quet',
        doan_chat TEXT NOT NULL DEFAULT '',
        khoa_chat TEXT NOT NULL DEFAULT '',
        nguoi_gui TEXT NOT NULL DEFAULT '',
        nhan_luc INTEGER NOT NULL,
        tai_lieu_id TEXT,
        chu TEXT NOT NULL DEFAULT '',
        khong_dau TEXT NOT NULL DEFAULT '',
        tom_tat TEXT NOT NULL DEFAULT '',
        loai TEXT NOT NULL DEFAULT '',
        chu_de TEXT NOT NULL DEFAULT '',
        nhan TEXT NOT NULL DEFAULT '[]',
        ten_goi_y TEXT NOT NULL DEFAULT '',
        trang_thai TEXT NOT NULL DEFAULT 'cho',
        ly_do TEXT NOT NULL DEFAULT '',
        doc_luc INTEGER
    );
    CREATE INDEX file_sha1 ON file(sha1);
    CREATE INDEX file_nhan_luc ON file(nhan_luc);
    CREATE INDEX file_trang_thai ON file(trang_thai);
    CREATE VIRTUAL TABLE file_fts USING fts5(khong_dau, content='file', content_rowid='id', tokenize='unicode61');
    CREATE TRIGGER file_them AFTER INSERT ON file BEGIN
        INSERT INTO file_fts(rowid, khong_dau) VALUES (new.id, new.khong_dau);
    END;
    CREATE TRIGGER file_xoa AFTER DELETE ON file BEGIN
        INSERT INTO file_fts(file_fts, rowid, khong_dau) VALUES ('delete', old.id, old.khong_dau);
    END;
    CREATE TRIGGER file_sua AFTER UPDATE OF khong_dau ON file BEGIN
        INSERT INTO file_fts(file_fts, rowid, khong_dau) VALUES ('delete', old.id, old.khong_dau);
        INSERT INTO file_fts(rowid, khong_dau) VALUES (new.id, new.khong_dau);
    END;
    CREATE TABLE nhat_ky_file (
        id INTEGER PRIMARY KEY,
        lo TEXT NOT NULL,
        file_id INTEGER,
        tu TEXT NOT NULL,
        den TEXT NOT NULL,
        ten_cu TEXT,
        luc INTEGER NOT NULL,
        hoan_tac_luc INTEGER,
        ket_qua TEXT
    );
    CREATE INDEX nhat_ky_file_lo ON nhat_ky_file(lo);`,
    // v4: tin bị người gửi thu hồi (giữ bản chữ bot đã lưu lúc tin tới), tin nghi lừa đảo (src/luadao.js),
    //     các lần đọc bù khoảng bot vắng (src/docbu.js)
    `ALTER TABLE tin ADD COLUMN thu_hoi_luc INTEGER;
    ALTER TABLE tin ADD COLUMN lua_dao TEXT;
    CREATE INDEX tin_ma_zalo ON tin(ma_zalo);
    CREATE TABLE doc_bu (
        id INTEGER PRIMARY KEY,
        tu INTEGER NOT NULL,
        den INTEGER NOT NULL,
        luc INTEGER NOT NULL,
        so_chat INTEGER NOT NULL DEFAULT 0,
        so_tin INTEGER NOT NULL DEFAULT 0,
        ghi_chu TEXT NOT NULL DEFAULT ''
    );`,
    // v5: thay tin bị cắt bằng bản đủ (src/docdu.js) cần cập nhật chỉ mục tìm; hồ sơ "về bạn" / "ai là ai" (src/hoso.js)
    `CREATE TRIGGER tin_sua AFTER UPDATE OF khong_dau ON tin BEGIN
        INSERT INTO tin_fts(tin_fts, rowid, khong_dau) VALUES ('delete', old.id, old.khong_dau);
        INSERT INTO tin_fts(rowid, khong_dau) VALUES (new.id, new.khong_dau);
    END;
    CREATE TABLE ho_so (
        id INTEGER PRIMARY KEY,
        loai TEXT NOT NULL,
        ten TEXT NOT NULL DEFAULT '',
        khoa TEXT NOT NULL DEFAULT '',
        bi_danh TEXT NOT NULL DEFAULT '[]',
        vai_tro TEXT NOT NULL DEFAULT '',
        noi_dung TEXT NOT NULL DEFAULT '',
        nguon TEXT NOT NULL DEFAULT 'tay',
        tao_luc INTEGER NOT NULL,
        cap_nhat_luc INTEGER NOT NULL
    );
    CREATE INDEX ho_so_khoa ON ho_so(loai, khoa);`,
    // v6: thống kê sử dụng & chi phí AI (src/aiusage.js)
    `CREATE TABLE ai_usage (
        id INTEGER PRIMARY KEY,
        luc INTEGER NOT NULL,
        ngay TEXT NOT NULL,
        thang TEXT NOT NULL,
        tag TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        provider TEXT NOT NULL DEFAULT '',
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        cost REAL NOT NULL DEFAULT 0,
        latency_ms INTEGER NOT NULL DEFAULT 0,
        ok INTEGER NOT NULL DEFAULT 1,
        error TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX ai_usage_ngay ON ai_usage(ngay);
    CREATE INDEX ai_usage_thang ON ai_usage(thang);
    CREATE INDEX ai_usage_luc ON ai_usage(luc);
    CREATE INDEX ai_usage_tag ON ai_usage(tag);`,
    // v7: câu hỏi trắc nghiệm hoàn thiện hồ sơ & tham gia sự kiện (src/tracnghiem.js)
    `CREATE TABLE cau_hoi (
        id TEXT PRIMARY KEY,
        nhom TEXT NOT NULL,
        tieu_de TEXT NOT NULL,
        mo_ta TEXT NOT NULL DEFAULT '',
        ngay TEXT NOT NULL DEFAULT '',
        goi_y_json TEXT NOT NULL DEFAULT '[]',
        nguon_json TEXT NOT NULL DEFAULT '[]',
        tra_loi TEXT NOT NULL DEFAULT '',
        trang_thai TEXT NOT NULL DEFAULT 'cho',
        tao_luc INTEGER NOT NULL,
        cap_nhat_luc INTEGER NOT NULL
    );
    CREATE INDEX cau_hoi_tt ON cau_hoi(trang_thai, cap_nhat_luc);`,
    // v8: ngữ cảnh trích dẫn, phân loại sự kiện/việc và liên kết nguồn cho câu hỏi trắc nghiệm
    `ALTER TABLE cau_hoi ADD COLUMN ngu_canh_json TEXT NOT NULL DEFAULT '{}';`,
    // v9: tin trả lời (trích dẫn) một tin khác — tra_loi = JSON { nguoi, chu, maZalo, luc } của tin được trích,
    //     tra_loi_ma = mã tin gốc trong kho (null khi kho chưa có tin gốc)
    `ALTER TABLE tin ADD COLUMN tra_loi TEXT;
    ALTER TABLE tin ADD COLUMN tra_loi_ma INTEGER;
    CREATE INDEX tin_tra_loi_ma ON tin(tra_loi_ma);`,
    // v10: lời nhắc trong hồ sơ có hạn dùng (het_han, ms; NULL = không hết hạn) + đánh dấu Chủ nhân đã sửa tay;
    //      Góc ôn thi (src/onthi.js): mỗi bài thi gắn với một công việc — môn, phạm vi, tài liệu ôn, lịch ôn,
    //      lời nhắc ôn nhanh, câu hỏi ôn (sửa được) — tất cả tự xoá sau het_han (mặc định: hết ngày sau hôm thi)
    `ALTER TABLE ho_so ADD COLUMN het_han INTEGER;
    ALTER TABLE ho_so ADD COLUMN da_sua_tay INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE on_thi (
        viec_id TEXT PRIMARY KEY,
        mon TEXT NOT NULL DEFAULT '',
        pham_vi TEXT NOT NULL DEFAULT '',
        tai_lieu_json TEXT NOT NULL DEFAULT '[]',
        tai_lieu_tay INTEGER NOT NULL DEFAULT 0,
        la_bai_thi INTEGER,
        ke_hoach_json TEXT NOT NULL DEFAULT '[]',
        gio_on TEXT NOT NULL DEFAULT '20:00',
        nhac_luc INTEGER,
        nhac_tay INTEGER NOT NULL DEFAULT 0,
        da_nhac INTEGER NOT NULL DEFAULT 0,
        het_han INTEGER,
        han_tay INTEGER NOT NULL DEFAULT 0,
        tao_luc INTEGER NOT NULL,
        cap_nhat_luc INTEGER NOT NULL
    );
    CREATE TABLE on_thi_cau (
        id INTEGER PRIMARY KEY,
        viec_id TEXT NOT NULL,
        cau_hoi TEXT NOT NULL,
        lua_chon TEXT NOT NULL DEFAULT '[]',
        dap_an INTEGER NOT NULL DEFAULT 0,
        giai_thich TEXT NOT NULL DEFAULT '',
        nguon TEXT NOT NULL DEFAULT 'ai',
        da_sua INTEGER NOT NULL DEFAULT 0,
        lan_dung INTEGER NOT NULL DEFAULT 0,
        lan_sai INTEGER NOT NULL DEFAULT 0,
        tao_luc INTEGER NOT NULL,
        cap_nhat_luc INTEGER NOT NULL
    );
    CREATE INDEX on_thi_cau_viec ON on_thi_cau(viec_id);`,
    // v11: hệ manh mối 2 pha (src/manhmoi.js) — lưu manh mối trước, kiểm chứng qua tra cứu cơ cấu / TKB / câu hỏi rồi mới tạo việc
    `CREATE TABLE manh_moi (
        id TEXT PRIMARY KEY,
        khoa_trung TEXT NOT NULL,
        tieu_de TEXT NOT NULL,
        noi_dung_goc TEXT NOT NULL DEFAULT '',
        ngay TEXT NOT NULL DEFAULT '',
        ngay_ket_thuc TEXT NOT NULL DEFAULT '',
        gio TEXT NOT NULL DEFAULT '',
        gio_ket_thuc TEXT NOT NULL DEFAULT '',
        dia_diem TEXT NOT NULL DEFAULT '',
        mon_hoc TEXT NOT NULL DEFAULT '',
        khoi TEXT NOT NULL DEFAULT '',
        lop TEXT NOT NULL DEFAULT '',
        he TEXT NOT NULL DEFAULT '',
        do_chac REAL NOT NULL DEFAULT 0.5,
        doan_chat TEXT NOT NULL DEFAULT '',
        nguoi_gui TEXT NOT NULL DEFAULT '',
        file_ten TEXT NOT NULL DEFAULT '',
        loai_nguon TEXT NOT NULL DEFAULT '',
        bang_chung_json TEXT NOT NULL DEFAULT '[]',
        tra_cuu_json TEXT NOT NULL DEFAULT '{}',
        trang_thai TEXT NOT NULL DEFAULT 'cho_co_so',
        ly_do TEXT NOT NULL DEFAULT '',
        cau_hoi_id TEXT NOT NULL DEFAULT '',
        viec_id TEXT NOT NULL DEFAULT '',
        tao_luc INTEGER NOT NULL,
        cap_nhat_luc INTEGER NOT NULL
    );
    CREATE INDEX manh_moi_tt ON manh_moi(trang_thai, cap_nhat_luc);
    CREATE INDEX manh_moi_khoa ON manh_moi(khoa_trung);`,
    // v12: gắn danh sách id ảnh trong bảng file (anh_ids JSON array) vào tin nhắn
    `ALTER TABLE tin ADD COLUMN anh_ids TEXT;`,
    // v13: cột ưu tiên xử lý cho file trong Kho file (2 = ghim tay, 0 = theo quy tắc, -1 = đọc sau)
    `ALTER TABLE file ADD COLUMN uu_tien INTEGER NOT NULL DEFAULT 0;
    CREATE INDEX file_uu_tien ON file(trang_thai, uu_tien DESC, nhan_luc DESC);`
];

let db = null;
let phienHienTai = null;
let nhipTimer = null;

/** Mở kho (lần đầu thì tạo / nâng cấp lược đồ). Thư mục data đổi theo ZALOBOT_DATA_DIR khi chạy test. */
export function moKho() {
    if (db) return db;
    fs.mkdirSync(DATA_DIR, { recursive: true });
    db = new DatabaseSync(path.join(DATA_DIR, 'kho.sqlite'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 3000;');
    const v = db.prepare('PRAGMA user_version').get().user_version;
    for (let i = v; i < LUOC_DO.length; i++) {
        db.exec('BEGIN');
        try {
            db.exec(LUOC_DO[i]);
            db.exec(`PRAGMA user_version = ${i + 1}`);
            db.exec('COMMIT');
        } catch (e) {
            db.exec('ROLLBACK');
            throw e;
        }
    }
    return db;
}

/** Cho test: đóng kho để mở lại từ đầu */
export function dongKho() {
    clearInterval(nhipTimer);
    nhipTimer = null;
    phienHienTai = null;
    try { db?.close(); } catch { /* đã đóng */ }
    db = null;
}

const khongDau = (s) => removeVietnameseTones(s);
const meta = {
    get: (k) => moKho().prepare('SELECT gia_tri FROM meta WHERE khoa = ?').get(k)?.gia_tri ?? null,
    set: (k, v) => moKho().prepare('INSERT INTO meta (khoa, gia_tri) VALUES (?, ?) ON CONFLICT(khoa) DO UPDATE SET gia_tri = excluded.gia_tri').run(k, String(v))
};

// Khoá chống trùng khi nạp tin cũ: đoạn chat + nội dung + phút. Không gồm người gửi vì bản ghi history.json trước
// 22/10 không có tên thành viên nhóm còn log thì có → cùng một tin sẽ thành hai.
function khoaTrungNoiDung(khoaChat, noiDung, luc) {
    return `nd:${khoaChat}|${khongDau(noiDung).replace(/\s+/g, ' ').slice(0, 200)}|${Math.floor(luc / 60000)}`;
}

/**
 * Lưu một tin (từ listener qua pipeline). Tin thử trên giao diện không lưu.
 * @returns {number|null} mã tin trong kho; null nếu không lưu (tin thử, trùng)
 */
export function luuTin(msg, { nhanLuc = Date.now(), nguon = 'zalo', khoaTrung } = {}) {
    if (!msg || msg.isTest) return null;
    const doanChat = String(msg.groupName || msg.sender || '').trim().slice(0, 200);
    const noiDung = String(msg.content ?? '').slice(0, MAX_NOI_DUNG);
    if (!doanChat || !noiDung.trim() || (!msg.file?.ten && !Number(msg.soAnh) && laTinThuHoi(noiDung))) return null;
    const khoaChat = chuanTenChat(doanChat);
    const nguoiGui = (msg.isSelf ? 'Tôi' : String(msg.nguoiGui || (msg.isGroup ? '' : doanChat))).trim().slice(0, 200);
    const guiLuc = Number(msg.guiLuc) > 0 ? Number(msg.guiLuc) : null;
    const fileTen = msg.file?.ten ? String(msg.file.ten).slice(0, 260) : null;
    const msgId = typeof msg.msgId === 'string' && msg.msgId ? msg.msgId.slice(0, 100) : null;
    // Tin trực tiếp có mã Zalo → chống trùng theo mã; không có mã thì để trống (listener đã chống lặp)
    const khoa = khoaTrung !== undefined ? khoaTrung : (msgId ? `id:${khoaChat}:${msgId}` : null);
    const traLoi = chuanTraLoi(msg.traLoi);
    const traLoiMa = traLoi ? timTinGoc(khoaChat, traLoi, guiLuc || nhanLuc) : null;
    const r = moKho().prepare(`INSERT OR IGNORE INTO tin
        (ma_zalo, doan_chat, khoa_chat, la_nhom, nguoi_gui, khoa_nguoi, cua_toi, noi_dung, khong_dau, luc, gui_luc, nhan_luc, loai, bi_cat, file_ten, so_anh, nguon, khoa_trung, tra_loi, tra_loi_ma)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        msgId, doanChat, khoaChat, msg.isGroup ? 1 : 0, nguoiGui, chuanTenChat(nguoiGui), msg.isSelf ? 1 : 0,
        noiDung, khongDau(`${noiDung} ${fileTen || ''}`), guiLuc || nhanLuc, guiLuc, nhanLuc,
        msg.kind || null, msg.kind === 'conv' && /(?:…|\.\.\.)\s*$/.test(noiDung) ? 1 : 0, fileTen, Number(msg.soAnh) || 0, nguon, khoa,
        traLoi ? JSON.stringify(traLoi) : null, traLoiMa);
    if (!r.changes) return null;
    const id = Number(r.lastInsertRowid);
    noiTraLoiCho(id, khoaChat, msgId);
    return id;
}

// ---------- Tin trả lời (trích dẫn) ↔ tin gốc ----------

/** Làm sạch phần trích dẫn listener gửi lên: { nguoi, chu, maZalo (cliMsgId tin gốc), luc } */
export function chuanTraLoi(t) {
    if (!t || typeof t !== 'object') return null;
    const nguoi = String(t.nguoi || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const chu = String(t.chu || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    if (!nguoi && !chu) return null;
    const maZalo = String(t.maZalo || '').replace(/\D/g, '').slice(0, 20);
    const luc = Number(t.luc) > 1e12 && Number(t.luc) < 1e13 ? Number(t.luc) : 0;
    return { nguoi, chu, ...(maZalo ? { maZalo } : {}), ...(luc ? { luc } : {}) };
}

/**
 * Tìm tin gốc của một tin trả lời trong cùng đoạn chat:
 *  1. theo mã: khung tin gốc có id "bb_msg_id_<cliMsgId>";
 *  2. theo lúc gửi tin gốc (±2 phút) + người gửi;
 *  3. theo chữ trích dẫn + người gửi trong 14 ngày trước tin trả lời (tin gốc bị cắt "…" thì khớp phần đầu).
 * @returns {number|null}
 */
export function timTinGoc(khoaChat, traLoi, lucTraLoi = Date.now(), boId = 0) {
    const t = chuanTraLoi(traLoi);
    if (!t || !khoaChat) return null;
    const d = moKho();
    if (t.maZalo) {
        const r = d.prepare(`SELECT id FROM tin WHERE khoa_chat = ? AND (ma_zalo = ? OR ma_zalo LIKE ? ESCAPE '!') AND id <> ? ORDER BY id LIMIT 1`)
            .get(khoaChat, `bb_msg_id_${t.maZalo}`, `bb_msg_id_${t.maZalo}!_%`, Number(boId) || 0);
        if (r) return Number(r.id);
    }
    const c = chuSoSanh(t.chu);
    const khopChu = (nd) => {
        const x = chuSoSanh(nd);
        if (!x || !c) return false;
        if (x === c) return true;
        const ngan = Math.min(x.length, c.length);
        return ngan >= 6 && (x.startsWith(c) || c.startsWith(x));
    };
    const nguoiKhop = (r) => !t.nguoi || khopNguoiGui(r.khoa_nguoi, t.nguoi) || (r.cua_toi && /^(ban|toi|you)$/i.test(chuanTenChat(t.nguoi)));
    if (t.luc) {
        const gan = d.prepare(`SELECT id, khoa_nguoi, cua_toi, noi_dung FROM tin WHERE khoa_chat = ? AND luc BETWEEN ? AND ? AND id <> ? ORDER BY ABS(luc - ?) LIMIT 20`)
            .all(khoaChat, t.luc - 120000, t.luc + 120000, Number(boId) || 0, t.luc).filter(nguoiKhop);
        const r = gan.find(x => khopChu(x.noi_dung)) || (gan.length === 1 && !c ? gan[0] : null);
        if (r) return Number(r.id);
    }
    if (!c) return null;
    const truoc = Number(lucTraLoi) || Date.now();
    const r = d.prepare(`SELECT id, khoa_nguoi, cua_toi, noi_dung FROM tin WHERE khoa_chat = ? AND luc <= ? AND luc >= ? AND id <> ?
        ORDER BY luc DESC, id DESC LIMIT 300`).all(khoaChat, truoc + 60000, truoc - 14 * 86400000, Number(boId) || 0)
        .find(x => nguoiKhop(x) && khopChu(x.noi_dung));
    return r ? Number(r.id) : null;
}

/** Tin gốc tới sau tin trả lời (đọc bù chép tin cũ): nối các tin trả lời đang chờ mã cliMsgId của nó */
function noiTraLoiCho(id, khoaChat, msgId) {
    const ma = (String(msgId || '').match(/^bb_msg_id_(\d{13})/) || [])[1];
    if (!ma) return;
    moKho().prepare(`UPDATE tin SET tra_loi_ma = ? WHERE khoa_chat = ? AND tra_loi_ma IS NULL AND tra_loi IS NOT NULL
        AND json_extract(tra_loi, '$.maZalo') = ? AND id <> ?`).run(id, khoaChat, ma, id);
}

/** Gắn phần trả lời cho tin đã có trong kho (bản lưu từ thanh bên không biết là tin trả lời; khung chat thì biết) */
export function ganTraLoi(id, traLoi) {
    const t = chuanTraLoi(traLoi);
    const r = t && moKho().prepare('SELECT id, khoa_chat, luc, tra_loi FROM tin WHERE id = ?').get(Number(id));
    if (!r || r.tra_loi) return false;
    moKho().prepare('UPDATE tin SET tra_loi = ?, tra_loi_ma = ? WHERE id = ?').run(JSON.stringify(t), timTinGoc(r.khoa_chat, t, r.luc, r.id), r.id);
    return true;
}

/** Các tin trả lời tin `id`, cũ trước */
export function cacTinTraLoi(id, gioiHan = 20) {
    const rows = moKho().prepare('SELECT * FROM tin WHERE tra_loi_ma = ? ORDER BY luc, id LIMIT ?').all(Number(id), Math.min(Number(gioiHan) || 20, 100));
    return ghepAnhChoTin(rows);
}

/** Ghi kết quả xét khẩn của pipeline vào tin */
export function danhDauDanhGia(id, decision) {
    if (!id || !decision) return;
    moKho().prepare('UPDATE tin SET khan = ?, da_bao_dong = ?, ly_do = ? WHERE id = ?')
        .run(decision.urgent ? 1 : 0, decision.alerted ? 1 : 0, String(decision.reason || '').slice(0, 300), id);
}

/**
 * Câu tìm FTS từ chữ người dùng / AI gõ: bỏ dấu, tách từ, đặt trong ngoặc kép (không ai gõ nhầm được toán tử FTS).
 * @param {boolean} hoac - true: khớp MỘT trong các từ (tìm liên quan); false: khớp ĐỦ các từ
 */
export function cauTimFts(chu, { hoac = false } = {}) {
    const tu = [...new Set(khongDau(chu).split(/[^\p{L}\p{N}]+/u).filter(Boolean))].slice(0, 16);
    if (!tu.length) return null;
    return tu.map(w => `"${w}"`).join(hoac ? ' OR ' : ' ');
}

const doiTin = (r) => ({
    ma: r.id, luc: r.luc, guiLuc: r.gui_luc, nhanLuc: r.nhan_luc, doanChat: r.doan_chat, laNhom: !!r.la_nhom,
    nguoiGui: r.nguoi_gui, cuaToi: !!r.cua_toi, noiDung: r.noi_dung, biCat: !!r.bi_cat, fileTen: r.file_ten,
    soAnh: r.so_anh, khan: r.khan === null ? null : !!r.khan, daBaoDong: !!r.da_bao_dong, lyDo: r.ly_do, nguon: r.nguon,
    thuHoiLuc: r.thu_hoi_luc ?? null, luaDao: r.lua_dao ?? null,
    ...(r.tra_loi ? { traLoi: { ...docJson(r.tra_loi), ma: r.tra_loi_ma ?? null } } : {})
});
const docJson = (s) => { try { const o = JSON.parse(s); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };

const DUOI_ANH_TIN = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp']);
const RE_ANH_NOI_DUNG = /^\[?(?:hinh anh|image)\]?$/i;
const docMangId = (s) => {
    if (!s) return [];
    try {
        const a = JSON.parse(s);
        return Array.isArray(a) ? [...new Set(a.map(Number).filter(n => Number.isInteger(n) && n > 0))] : [];
    } catch { return []; }
};
const safeMaZalo = (ma) => String(ma || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 60);
const doiAnhMeta = (f) => ({
    ma: Number(f.id),
    ten: f.ten,
    duoi: String(f.duoi || '').toLowerCase(),
    kichThuoc: Number(f.kich_thuoc) || 0,
    url: `/api/files/${f.id}/anh`,
    tomTat: f.tom_tat || ''
});

function ghepAnhChoTin(rows) {
    if (!Array.isArray(rows) || !rows.length) return [];
    const parsedIds = rows.map(r => docMangId(r.anh_ids));
    const explicitIdSet = new Set();
    const fallbackChats = new Set();
    const laTinCoAnh = (r) => Number(r.so_anh) > 0 || RE_ANH_NOI_DUNG.test(khongDau(String(r.noi_dung || '')).trim());

    rows.forEach((r, i) => {
        for (const id of parsedIds[i]) explicitIdSet.add(id);
        if (!parsedIds[i].length && r.khoa_chat && laTinCoAnh(r)) fallbackChats.add(r.khoa_chat);
    });
    if (!explicitIdSet.size && !fallbackChats.size) return rows.map(doiTin);

    const d = moKho();
    const byId = new Map();
    if (explicitIdSet.size) {
        const ids = [...explicitIdSet];
        const ph = ids.map(() => '?').join(', ');
        for (const f of d.prepare(`SELECT id, ten, duoi, kich_thuoc, tom_tat, khoa_chat, duong, nguoi_gui, nhan_luc FROM file WHERE id IN (${ph})`).all(...ids)) {
            if (DUOI_ANH_TIN.has(String(f.duoi || '').toLowerCase())) byId.set(Number(f.id), f);
        }
    }

    const claimedIds = new Set(explicitIdSet);
    const candByChat = new Map();
    if (fallbackChats.size) {
        const chats = [...fallbackChats];
        const ph = chats.map(() => '?').join(', ');
        for (const row of d.prepare(`SELECT anh_ids FROM tin WHERE khoa_chat IN (${ph}) AND anh_ids IS NOT NULL AND anh_ids != '[]'`).all(...chats)) {
            for (const id of docMangId(row.anh_ids)) claimedIds.add(id);
        }
        for (const f of d.prepare(`SELECT id, ten, duoi, kich_thuoc, tom_tat, khoa_chat, duong, nguoi_gui, nhan_luc FROM file
            WHERE khoa_chat IN (${ph}) AND nguon = 'anh_zalo' AND LOWER(duoi) IN ('png','jpg','jpeg','webp','gif','bmp')
            ORDER BY nhan_luc ASC, id ASC`).all(...chats)) {
            if (!candByChat.has(f.khoa_chat)) candByChat.set(f.khoa_chat, []);
            candByChat.get(f.khoa_chat).push(f);
        }
    }

    return rows.map((r, i) => {
        const tin = doiTin(r);
        let anhFiles = [];
        if (parsedIds[i].length) {
            anhFiles = parsedIds[i].map(id => byId.get(id)).filter(Boolean);
        } else if (r.khoa_chat && laTinCoAnh(r)) {
            const cands = candByChat.get(r.khoa_chat) || [];
            if (r.ma_zalo) {
                const marker = `_anh_${safeMaZalo(r.ma_zalo)}_`;
                const exact = cands.filter(f => typeof f.duong === 'string' && f.duong.includes(marker));
                for (const f of exact) claimedIds.add(Number(f.id));
                anhFiles = exact;
            }
            if (!anhFiles.length && !r.ma_zalo) {
                const moc = Number(r.gui_luc) || Number(r.luc) || 0;
                const ung = cands.filter(f => !claimedIds.has(Number(f.id))
                    && Math.abs((Number(f.nhan_luc) || 0) - moc) <= 180000
                    && (!r.nguoi_gui || !f.nguoi_gui || khopNguoiGui(r.khoa_nguoi || r.nguoi_gui, f.nguoi_gui)));
                if (ung.length) {
                    ung.sort((a, b) => Math.abs((Number(a.nhan_luc) || 0) - moc) - Math.abs((Number(b.nhan_luc) || 0) - moc));
                    const dau = ung[0];
                    const toiDa = Math.max(1, Math.min(4, Number(r.so_anh) || 4));
                    const nhom = ung
                        .filter(f => Math.abs((Number(f.nhan_luc) || 0) - (Number(dau.nhan_luc) || 0)) <= 4000)
                        .sort((a, b) => Number(a.id) - Number(b.id))
                        .slice(0, toiDa);
                    for (const f of nhom) claimedIds.add(Number(f.id));
                    anhFiles = nhom;
                }
            }
        }
        return anhFiles.length ? { ...tin, anh: anhFiles.map(doiAnhMeta) } : tin;
    });
}

/** Gắn danh sách mã file ảnh (`anh_ids`) vào tin `maKho` và cập nhật `so_anh`. */
export function ganAnhChoTin(maKho, fileIds = []) {
    const id = Number(maKho);
    if (!Number.isInteger(id) || id <= 0) return null;
    const ds = [...new Set((Array.isArray(fileIds) ? fileIds : [fileIds]).map(Number).filter(n => Number.isInteger(n) && n > 0))];
    if (!ds.length) return layTin(id);
    const d = moKho();
    const r = d.prepare('SELECT id, anh_ids, so_anh FROM tin WHERE id = ?').get(id);
    if (!r) return null;
    const hop = [...new Set([...docMangId(r.anh_ids), ...ds])];
    d.prepare('UPDATE tin SET anh_ids = ?, so_anh = MAX(so_anh, ?) WHERE id = ?').run(JSON.stringify(hop), hop.length, id);
    return layTin(id);
}

/** Tìm tin chưa gắn `anh_ids` cùng đoạn chat trong ±`lechMs` (hoặc khớp chính xác `ma_zalo`), dùng khi mở chat đọc bù ảnh. */
export function timTinAnhChuaGan({ doanChat, nguoiGui = '', luc = Date.now(), msgId = '', lechMs = 180000 } = {}) {
    const khoaChat = chuanTenChat(doanChat);
    if (!khoaChat) return null;
    const d = moKho();
    if (msgId) {
        const theoMa = d.prepare('SELECT id FROM tin WHERE khoa_chat = ? AND ma_zalo = ?').get(khoaChat, msgId);
        if (theoMa) return Number(theoMa.id);
    }
    if (!Number.isFinite(Number(luc))) return null;
    const moc = Number(luc);
    const rows = d.prepare(`SELECT id, khoa_nguoi FROM tin
        WHERE khoa_chat = ? AND luc BETWEEN ? AND ?
          AND (anh_ids IS NULL OR anh_ids = '[]')
          AND (so_anh > 0 OR LOWER(TRIM(khong_dau)) IN ('hinh anh', '[hinh anh]'))
        ORDER BY ABS(luc - ?) ASC, id DESC LIMIT 20`).all(khoaChat, moc - lechMs, moc + lechMs, moc);
    const khop = rows.find(r => !nguoiGui || khopNguoiGui(r.khoa_nguoi, nguoiGui));
    return khop ? Number(khop.id) : null;
}

/** Bổ sung trường `anh` (và `maKho`/`thuHoi` nếu khớp) cho danh sách tin lịch sử gửi lên /api/state. */
export function boSungAnhLichSu(messages = []) {
    if (!Array.isArray(messages) || !messages.length) return messages;
    const d = moKho();
    const canBoSung = (m) => m && (!Array.isArray(m.anh) || !m.anh.length)
        && (Number(m.soAnh) > 0 || RE_ANH_NOI_DUNG.test(khongDau(String(m.content || '')).trim()));
    if (!messages.some(canBoSung)) return messages;

    const tinById = new Map();
    const idsCanDoc = [...new Set(messages.filter(canBoSung).map(m => Number(m.maKho)).filter(n => Number.isInteger(n) && n > 0))];
    if (idsCanDoc.length) {
        const ph = idsCanDoc.map(() => '?').join(', ');
        for (const t of ghepAnhChoTin(d.prepare(`SELECT * FROM tin WHERE id IN (${ph})`).all(...idsCanDoc))) {
            tinById.set(t.ma, t);
        }
    }

    return messages.map((m) => {
        if (!canBoSung(m)) return m;
        let t = m.maKho ? tinById.get(Number(m.maKho)) : null;
        if (!t) {
            const chat = m.groupName || m.sender || '';
            const tid = timTinTuongTu({ doanChat: chat, noiDung: m.content, luc: m.guiLuc || m.at, msgId: m.msgId || '' });
            if (tid) t = layTin(tid);
        }
        if (!t) return m;
        const chinhXac = !!(m.maKho && t.ma === Number(m.maKho)) || !!m.msgId;
        const anh = Array.isArray(t.anh) && t.anh.length ? t.anh : null;
        const capMaKho = !m.maKho && t.ma ? t.ma : null;
        const capThuHoi = chinhXac && t.thuHoiLuc && !m.thuHoi ? t.thuHoiLuc : null;
        if (!anh && !capMaKho && !capThuHoi) return m;
        return {
            ...m,
            ...(capMaKho ? { maKho: capMaKho } : {}),
            ...(anh ? { anh } : {}),
            ...(capThuHoi ? { thuHoi: capThuHoi } : {})
        };
    });
}

// ---------- Tin bị thu hồi / nghi lừa đảo ----------

const chuSoSanh = (s) => khongDau(String(s || ''))
    .replace(/(?:…|\.\.\.)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\[?(?:hinh anh|image)\]?(?=\s|$)/, 'hinh anh');

/** Khớp tên người gửi chịu trường hợp thanh bên chỉ hiện tên ngắn ("Hùng") còn khung chat lưu tên đầy đủ ("Nguyễn Văn Hùng"), tránh khớp nhầm "An" với "Anh". */
export function khopNguoiGui(a, b) {
    const x = chuanTenChat(a);
    const y = chuanTenChat(b);
    if (!x || !y || x === y) return true;
    const [ngan, dai] = x.length <= y.length ? [x, y] : [y, x];
    return ngan.length >= 2 && (` ${dai} `).includes(` ${ngan} `);
}

/**
 * Người gửi thu hồi một tin → đánh dấu bản bot đã lưu (chữ vẫn giữ trong kho). Tìm tin theo:
 *  - msgId (khung chat đang mở: khung tin giữ nguyên id "bb_msg_id_<lúc gửi>"); kho không có id đó (tin lưu từ thanh
 *    bên) thì lấy tin cùng đoạn chat gửi gần lúc đó nhất (±2 phút);
 *  - không có msgId (thanh bên): `xemTruoc` = dòng xem trước NGAY TRƯỚC khi đổi thành "đã thu hồi" → khớp chữ
 *    (có thể bị cắt "…") với tin gần nhất của người gửi đó trong 3 ngày. Không khớp → không đánh dấu (tránh nhầm).
 * @returns {object[]} các tin vừa được đánh dấu
 */
export function danhDauThuHoi({ doanChat = '', msgId = '', cliMsgId = '', nguoiGui = '', xemTruoc = '', luc = Date.now() } = {}) {
    const d = moKho();
    const khoaChat = chuanTenChat(doanChat);
    const maRaw = String(msgId || '').trim();
    const cliDigits = String(cliMsgId || '').replace(/\D/g, '').slice(0, 20);
    if (!khoaChat && !maRaw && !cliDigits) return [];

    let rows = [];
    if (maRaw) {
        rows = khoaChat
            ? d.prepare('SELECT * FROM tin WHERE khoa_chat = ? AND ma_zalo = ? AND thu_hoi_luc IS NULL').all(khoaChat, maRaw)
            : d.prepare('SELECT * FROM tin WHERE ma_zalo = ? AND thu_hoi_luc IS NULL').all(maRaw);
        const ts = Number((maRaw.match(/^bb_msg_id_(\d{13})/) || [])[1]);
        if (!rows.length && khoaChat && ts && !d.prepare('SELECT 1 FROM tin WHERE khoa_chat = ? AND ma_zalo = ?').get(khoaChat, maRaw)) {
            const gan = d.prepare(`SELECT * FROM tin WHERE khoa_chat = ? AND thu_hoi_luc IS NULL AND cua_toi = 0 AND ma_zalo IS NULL
                AND luc BETWEEN ? AND ? ORDER BY ABS(luc - ?) LIMIT 1`).get(khoaChat, ts - 120000, ts + 120000, ts);
            if (gan) rows = [gan];
        }
    }
    if (!rows.length && cliDigits) {
        const prefix = `bb_msg_id_${cliDigits}%`;
        rows = khoaChat
            ? d.prepare('SELECT * FROM tin WHERE khoa_chat = ? AND (ma_zalo LIKE ? OR gui_luc = ?) AND thu_hoi_luc IS NULL').all(khoaChat, prefix, Number(cliDigits))
            : d.prepare('SELECT * FROM tin WHERE (ma_zalo LIKE ? OR gui_luc = ?) AND thu_hoi_luc IS NULL AND cua_toi = 0').all(prefix, Number(cliDigits));
    }
    if (!rows.length && khoaChat && xemTruoc) {
        const kXt = chuSoSanh(xemTruoc);
        if (kXt) {
            const xtBiCat = /(?:…|\.\.\.)\s*$/.test(String(xemTruoc || ''));
            const ung = d.prepare(`SELECT * FROM tin WHERE khoa_chat = ? AND cua_toi = 0 AND thu_hoi_luc IS NULL AND luc >= ?
                ORDER BY luc DESC, id DESC LIMIT 40`).all(khoaChat, luc - 3 * 86400000);
            const khop = ung.find(r => khopNguoiGui(r.khoa_nguoi, nguoiGui) && (() => {
                const c = chuSoSanh(r.noi_dung);
                if (!c) return false;
                if (c === kXt) return true;
                const coCat = !!r.bi_cat || xtBiCat || /(?:…|\.\.\.)\s*$/.test(r.noi_dung || '');
                return coCat && (c.startsWith(kXt) || kXt.startsWith(c));
            })());
            if (khop) rows = [khop];
        }
    }
    const sua = d.prepare('UPDATE tin SET thu_hoi_luc = ? WHERE id = ? AND thu_hoi_luc IS NULL');
    const daDanhDau = rows.filter(r => sua.run(luc, r.id).changes).map(r => ({ ...r, thu_hoi_luc: luc }));
    return ghepAnhChoTin(daDanhDau);
}

/**
 * Lấy tin nhắn trước & sau một mốc thời gian trong cùng đoạn chat (cho Kho file ghép ngữ cảnh quanh file/ảnh).
 * @returns {{ truoc: { nguoiGui: string, noiDung: string, luc: number }[], sau: { nguoiGui: string, noiDung: string, luc: number }[], vanBan: string }}
 */
export function nguCanhQuanhMoc({ doanChat, luc = 0, truocPhut = 20, sauPhut = 15, gioiHanTruoc = 5, gioiHanSau = 5 } = {}) {
    const khoaChat = chuanTenChat(doanChat);
    const moc = Number(luc);
    if (!khoaChat || !Number.isFinite(moc) || moc <= 0) return { truoc: [], sau: [], vanBan: '' };
    const tu = moc - Math.max(1, truocPhut) * 60000;
    const den = moc + Math.max(1, sauPhut) * 60000;
    const rows = moKho().prepare(`
        SELECT nguoi_gui, cua_toi, noi_dung, COALESCE(NULLIF(gui_luc, 0), luc) AS ts
        FROM tin
        WHERE khoa_chat = ?
          AND thu_hoi_luc IS NULL
          AND COALESCE(NULLIF(gui_luc, 0), luc) BETWEEN ? AND ?
        ORDER BY COALESCE(NULLIF(gui_luc, 0), luc) ASC, id ASC
        LIMIT 80
    `).all(khoaChat, tu, den);

    const laPlaceholderAnh = (s) => /^\[?(?:\d+\s+)?(?:hinh anh|anh|image|photo)\]?$/i.test(khongDau(s || '').trim());
    const pad2 = n => String(n).padStart(2, '0');
    const fmt = (t) => {
        const dt = new Date(t.luc);
        return `[${pad2(dt.getHours())}:${pad2(dt.getMinutes())} ${pad2(dt.getDate())}/${pad2(dt.getMonth() + 1)}] ${t.nguoiGui}: ${t.noiDung}`;
    };

    const truoc = [];
    const sau = [];
    for (const r of rows) {
        const nd = String(r.noi_dung || '').replace(/\s+/g, ' ').trim();
        if (!nd || laPlaceholderAnh(nd)) continue;
        const item = { nguoiGui: r.cua_toi ? 'Tôi' : (r.nguoi_gui || '?'), noiDung: nd.slice(0, 300), luc: Number(r.ts) || moc };
        if (item.luc <= moc) truoc.push(item);
        else sau.push(item);
    }
    const gTruoc = truoc.slice(-Math.max(1, gioiHanTruoc));
    const gSau = sau.slice(0, Math.max(1, gioiHanSau));
    const vanBan = [
        gTruoc.length ? `Tin nhắn trước đó:\n${gTruoc.map(fmt).join('\n')}` : '',
        gSau.length ? `Tin nhắn ngay sau đó:\n${gSau.map(fmt).join('\n')}` : ''
    ].filter(Boolean).join('\n\n');
    return { truoc: gTruoc, sau: gSau, vanBan };
}

// ---------- Tin bị cắt "…" → bản đủ (src/docdu.js, đọc bù) ----------

/** Tin còn bị cắt: dòng xem trước thanh bên (bi_cat) hoặc tin cũ nạp từ log / lịch sử kết thúc "…" */
const BI_CAT_SQL = `(bi_cat = 1 OR noi_dung LIKE '%…' OR noi_dung LIKE '%...')`;

/**
 * Tin trong kho bị cắt mà bản đủ `noiDung` bắt đầu bằng phần chữ còn lại (cùng đoạn chat, gửi lệch ≤ `lechMs`).
 * Không chạm tin đã bị thu hồi trước đó.
 * @returns {number|null} mã tin trong kho
 */
export function timTinBiCat({ doanChat, noiDung, luc, lechMs = 180000 } = {}) {
    const c = chuSoSanh(noiDung);
    if (!c || !Number.isFinite(Number(luc))) return null;
    const rows = moKho().prepare(`SELECT id, noi_dung FROM tin WHERE khoa_chat = ? AND luc BETWEEN ? AND ? AND thu_hoi_luc IS NULL AND ${BI_CAT_SQL}
        ORDER BY ABS(luc - ?)`).all(chuanTenChat(doanChat), Number(luc) - lechMs, Number(luc) + lechMs, Number(luc));
    const khop = rows.find(r => { const x = chuSoSanh(r.noi_dung); return x.length >= 2 && c.length > x.length && c.startsWith(x); });
    return khop ? Number(khop.id) : null;
}

/**
 * Tin còn bị cắt (chưa thu hồi) từ mốc `tu`: theo một đoạn chat, hoặc mọi đoạn chat. Mới trước.
 * @returns {object[]} dạng doiTin
 */
export function tinConBiCat({ doanChat = '', tu = 0, gioiHan = 200 } = {}) {
    const theoChat = doanChat ? 'AND khoa_chat = ?' : '';
    const thamSo = doanChat ? [Number(tu) || 0, chuanTenChat(doanChat)] : [Number(tu) || 0];
    return moKho().prepare(`SELECT * FROM tin WHERE luc >= ? ${theoChat} AND thu_hoi_luc IS NULL AND cua_toi = 0 AND ${BI_CAT_SQL}
        ORDER BY luc DESC LIMIT ?`).all(...thamSo, Math.min(Number(gioiHan) || 200, 1000)).map(doiTin);
}

/** Thay chữ của tin bị cắt bằng bản đủ (giữ người gửi, giờ, kết quả xét khẩn). Trả tin sau khi sửa, null nếu không có */
export function thayBanDu(id, { noiDung, msgId = null, guiLuc = null } = {}) {
    const d = moKho();
    const r = d.prepare('SELECT * FROM tin WHERE id = ?').get(Number(id));
    const nd = String(noiDung ?? '').slice(0, MAX_NOI_DUNG);
    if (!r || !nd.trim()) return null;
    const ma = typeof msgId === 'string' && msgId ? msgId.slice(0, 100) : r.ma_zalo;
    d.prepare('UPDATE tin SET noi_dung = ?, khong_dau = ?, bi_cat = 0, ma_zalo = ?, gui_luc = COALESCE(gui_luc, ?) WHERE id = ?')
        .run(nd, khongDau(`${nd} ${r.file_ten || ''}`), ma, Number(guiLuc) > 0 ? Number(guiLuc) : null, r.id);
    return layTin(r.id);
}

/** Bổ sung `ma_zalo`, `so_anh`, `gui_luc` còn thiếu cho tin đã lưu từ thanh bên (khi đọc bù mở được khung chat). */
export function boSungThongTinTin(id, { msgId = null, soAnh = 0, guiLuc = null } = {}) {
    const d = moKho();
    const r = d.prepare('SELECT id, ma_zalo, so_anh, gui_luc FROM tin WHERE id = ?').get(Number(id));
    if (!r) return false;
    const ma = (!r.ma_zalo && typeof msgId === 'string' && msgId) ? msgId.slice(0, 100) : r.ma_zalo;
    const sa = Math.max(Number(r.so_anh) || 0, Number(soAnh) || 0);
    const gl = r.gui_luc || (Number(guiLuc) > 0 ? Number(guiLuc) : null);
    if (ma === r.ma_zalo && sa === Number(r.so_anh) && gl === r.gui_luc) return false;
    d.prepare('UPDATE tin SET ma_zalo = ?, so_anh = ?, gui_luc = ? WHERE id = ?').run(ma, sa, gl, r.id);
    return true;
}

/** Ghi lý do nghi lừa đảo vào tin (src/luadao.js) */
export function danhDauLuaDao(id, lyDo) {
    if (!id) return;
    moKho().prepare('UPDATE tin SET lua_dao = ? WHERE id = ?').run(String(lyDo || '').slice(0, 300), Number(id));
}

/**
 * Các đoạn chat có trong kho khớp `ten`: trùng tên (sau chuẩn hoá) → chỉ đoạn đó; không có thì chứa chuỗi; không có
 * nữa thì chứa đủ các từ. Tối đa 10, đoạn có tin gần nhất trước.
 */
export function timDoanChat(ten) {
    const k = chuanTenChat(ten);
    if (!k) return [];
    const ds = moKho().prepare(`SELECT khoa_chat AS khoa, MAX(doan_chat) AS ten, MAX(la_nhom) AS laNhom, COUNT(*) AS soTin, MAX(luc) AS tinCuoi
        FROM tin GROUP BY khoa_chat ORDER BY tinCuoi DESC`).all();
    const tu = k.split(' ');
    const dung = ds.filter(c => c.khoa === k);
    const chua = dung.length ? dung : ds.filter(c => c.khoa.includes(k));
    const kq = chua.length ? chua : ds.filter(c => tu.every(w => c.khoa.includes(w)));
    return kq.slice(0, 10).map(c => ({ ...c, laNhom: !!c.laNhom }));
}

export const thoatLike = (s) => s.replace(/[\\%_]/g, '\\$&');

/**
 * Tìm tin. tu / den: mốc thời gian (ms). Thứ tự: 'cu_truoc' (mặc định) hoặc 'moi_truoc'. Hỗ trợ phân trang qua offset.
 * @returns {{ tong: number, tin: object[], doanChatKhop: object[]|null, offset: number, limit: number }}
 */
export function timTin({ doanChat, nguoiGui, tuKhoa, tu, den, chiKhan = false, chiThuHoi = false, chiAnh = false, offset = 0, gioiHan = 50, thuTu = 'cu_truoc', boQuaChat = [] } = {}) {
    const d = moKho();
    const dk = [];
    const ts = [];
    let doanChatKhop = null;
    const gioi = Math.max(1, Math.min(Number(gioiHan) || 50, 500));
    const bo = Math.max(0, Math.floor(Number(offset) || 0));
    if (doanChat) {
        doanChatKhop = timDoanChat(doanChat);
        if (!doanChatKhop.length) return { tong: 0, tin: [], doanChatKhop, offset: bo, limit: gioi };
        dk.push(`t.khoa_chat IN (${doanChatKhop.map(() => '?').join(', ')})`);
        ts.push(...doanChatKhop.map(c => c.khoa));
    }
    if (nguoiGui) {
        dk.push("t.khoa_nguoi LIKE ? ESCAPE '\\'");
        ts.push(`%${thoatLike(chuanTenChat(nguoiGui))}%`);
    }
    if (Number.isFinite(tu)) { dk.push('t.luc >= ?'); ts.push(tu); }
    if (Number.isFinite(den)) { dk.push('t.luc <= ?'); ts.push(den); }
    if (chiKhan) dk.push('t.khan = 1');
    if (chiThuHoi) dk.push('t.thu_hoi_luc IS NOT NULL');
    if (chiAnh) dk.push("(t.so_anh > 0 OR (t.anh_ids IS NOT NULL AND t.anh_ids != '[]') OR LOWER(TRIM(t.khong_dau)) IN ('hinh anh', '[hinh anh]'))");
    if (boQuaChat.length) {
        dk.push(`t.khoa_chat NOT IN (${boQuaChat.map(() => '?').join(', ')})`);
        ts.push(...boQuaChat.map(chuanTenChat));
    }
    const fts = tuKhoa ? cauTimFts(tuKhoa) : null;
    const nguon = fts ? 'tin t JOIN tin_fts ON tin_fts.rowid = t.id' : 'tin t';
    if (fts) { dk.push('tin_fts MATCH ?'); ts.push(fts); }
    const where = dk.length ? `WHERE ${dk.join(' AND ')}` : '';
    const tong = d.prepare(`SELECT COUNT(*) AS n FROM ${nguon} ${where}`).get(...ts).n;
    const huong = thuTu === 'moi_truoc' ? 'DESC' : 'ASC';
    const rows = d.prepare(`SELECT t.* FROM ${nguon} ${where} ORDER BY t.luc ${huong}, t.id ${huong} LIMIT ? OFFSET ?`).all(...ts, gioi, bo);
    return { tong, tin: ghepAnhChoTin(rows), doanChatKhop, offset: bo, limit: gioi };
}

/**
 * Đếm tin theo NGÀY (giờ máy) và theo ĐOẠN CHAT trong [tu, den] — trợ lý xem ngày nào / đoạn nào có tin trước khi tra chi tiết.
 * @returns {{ tong: number, theoNgay: { ngay: string, soTin: number }[], theoChat: { ten, laNhom, soTin, tinCuoi }[], doanChatKhop: object[]|null }}
 */
export function demTin({ tu, den, doanChat, boQuaChat = [] } = {}) {
    const dk = [];
    const ts = [];
    let doanChatKhop = null;
    if (doanChat) {
        doanChatKhop = timDoanChat(doanChat);
        if (!doanChatKhop.length) return { tong: 0, theoNgay: [], theoChat: [], doanChatKhop };
        dk.push(`khoa_chat IN (${doanChatKhop.map(() => '?').join(', ')})`);
        ts.push(...doanChatKhop.map(c => c.khoa));
    }
    if (Number.isFinite(tu)) { dk.push('luc >= ?'); ts.push(tu); }
    if (Number.isFinite(den)) { dk.push('luc <= ?'); ts.push(den); }
    if (boQuaChat.length) {
        dk.push(`khoa_chat NOT IN (${boQuaChat.map(() => '?').join(', ')})`);
        ts.push(...boQuaChat.map(chuanTenChat));
    }
    const where = dk.length ? `WHERE ${dk.join(' AND ')}` : '';
    const d = moKho();
    const theoNgay = d.prepare(`SELECT strftime('%Y-%m-%d', luc / 1000, 'unixepoch', 'localtime') AS ngay, COUNT(*) AS soTin
        FROM tin ${where} GROUP BY ngay ORDER BY ngay`).all(...ts);
    const theoChat = d.prepare(`SELECT MAX(doan_chat) AS ten, MAX(la_nhom) AS laNhom, COUNT(*) AS soTin, MAX(luc) AS tinCuoi
        FROM tin ${where} GROUP BY khoa_chat ORDER BY soTin DESC, tinCuoi DESC`).all(...ts).map(c => ({ ...c, laNhom: !!c.laNhom }));
    return { tong: theoNgay.reduce((n, x) => n + x.soTin, 0), theoNgay, theoChat, doanChatKhop };
}

/** Tìm "liên quan": mở rộng từ đồng nghĩa + viết tắt tiếng Việt, trọng số vai trò/hồ sơ, đính chính mới, chống ngập tin hỏi/nháp/trùng lặp */
export function timTinLienQuan(chu, { gioiHan = 20, boQuaChat = [] } = {}) {
    const expanded = moRongTruyVan(chu);
    const fts = expanded.ftsQuery || cauTimFts(chu, { hoac: true });
    if (!fts) return [];
    const boQua = boQuaChat.map(chuanTenChat);
    const loai = boQua.length ? `AND t.khoa_chat NOT IN (${boQua.map(() => '?').join(', ')})` : '';
    const d = moKho();
    const rows = d.prepare(`SELECT t.*, bm25(tin_fts) AS diem FROM tin t JOIN tin_fts ON tin_fts.rowid = t.id
        WHERE tin_fts MATCH ? ${loai} ORDER BY diem LIMIT 500`).all(fts, ...boQua);
    const now = Date.now();
    const recency = (luc) => 1 + Math.max(0, 1 - Math.max(0, now - luc) / (14 * 86400000)) * 0.45;

    // Trọng số người gửi theo Hồ sơ ("ai là ai") — đọc an toàn, không lỗi nếu bảng trống
    const nguoiQuen = [];
    try {
        const hsRows = d.prepare("SELECT khoa, vai_tro FROM ho_so WHERE loai = 'nguoi'").all();
        for (const h of hsRows) {
            if (!h.khoa) continue;
            const vt = chuanHoaVanBan(h.vai_tro || '');
            const keyRole = /\b(?:gvcn|chu nhiem|giao vien|hieu truong|truong ban|lop truong|bi thu|thu quy|ban giam hieu|sep|quan ly)\b/.test(vt);
            nguoiQuen.push({ k: h.khoa, boost: keyRole ? 1.6 : 0.6 });
        }
    } catch { /* bỏ qua nếu bảng chưa sẵn sàng */ }

    const roleBoost = (khoaNguoi) => {
        if (!khoaNguoi || !nguoiQuen.length) return 0;
        let best = 0;
        for (const p of nguoiQuen) {
            if (khoaNguoi === p.k || (` ${khoaNguoi} `).includes(` ${p.k} `)) best = Math.max(best, p.boost);
        }
        return best;
    };

    const RE_CONFIRM_STRONG = /\b(?:dinh chinh|xac nhan|da chot|chot xong|hoan thanh|chinh thuc|bo lich|huy lich|doi gio|chuyen sang|ap dung)\b/;
    const RE_CONFIRM_SOFT = /\b(?:thong bao|chot|quyet dinh|bat buoc|han chot)\b/;
    const RE_OVERRIDE_STRONG = /\b(?:dinh chinh|bo lich|huy lich|doi gio|doi lich|doi ngay|doi phong|thay vi)\b|\b(?:tu\s+\S+(?:\s+\S+){0,3}\s+(?:sang|chuyen sang|thanh))\b/;
    const RE_TENTATIVE_OLD = /\b(?:du kien|nhu cu|co dinh|chua chot)\b/;
    const RE_DELEGATE = /\bxem chi tiet\b/;
    const RE_QUESTION = /^(?:ua|hoi lai)\b|\b(?:chot xong chua|da xong chua|xong chua|chot chua|dung khong|phai khong|ha bay|may gio|o dau|chua vay|con sot ai|vay moi nguoi)\b/;
    const RE_RUMOR_DRAFT = /\b(?:nghe noi|chua chot|ban nhap|cap nhat nhap|nhap lan|nhap mon|khong phai ban chinh thuc)\b|(?<!\bso voi )\bdu kien\b/;
    const RE_TIME = /\b\d{1,2}\s*(?:h|gio|:)\s*\d{0,2}\b/;
    const RE_ROOM = /\b(?:[a-z]\d\.\d{2}|p\.?\s*\d{2,4}|phong\s+[a-z]?\d[\w.]*|hoi truong [a-z0-9]+|toa nha [a-z0-9]+|cong bao ve|khu [a-z])\b/;
    const STOP_ANCHOR = new Set([
        'va', 'la', 'co', 'cua', 'cho', 'cac', 'nhung', 'mot', 'nay', 'do', 'voi', 'de', 'khi', 'nhe', 'nha', 'oi',
        'em', 'anh', 'chi', 'ban', 'toi', 'minh', 'duoc', 'khong', 'roi', 'se', 'da', 'dang', 'cung', 'nhu', 'ma',
        'tu', 'den', 'ra', 'vao', 've', 'gi', 'nao', 'sao', 'ai', 'dau', 'the', 'vay', 'hay', 'hoac', 'tai', 'vi',
        'nen', 'thi', 'o', 'tren', 'duoi', 'trong', 'ngoai', 'can', 'phai', 'chua', 'ay', 'di', 'ca', 'lop', 'luc',
        'ngay', 'gio', 'phong', 'lich', 'cu', 'moi', 'het', 'xong', 'khan', 'to', 'nhom', 'tuan', 'thang', 'nam',
        'chieu', 'sang', 'trua', 'toi', 'thu', 'mon', 'tap', 'bao', 'thong', 'chuyen', 'nho', 'cac', 'ban'
    ]);
    const topicTokens = (cBase) => new Set(
        cBase.split(' ').filter(w => w.length >= 3 && !/^\d+$/.test(w) && !STOP_ANCHOR.has(w))
    );
    const specAnchors = (cNorm) => {
        const s = new Set();
        for (const m of cNorm.matchAll(/\b(\d{1,2})\s*(?:h|gio|:)\s*(\d{2})?\b/g)) s.add(`t:${Number(m[1])}:${m[2] ? Number(m[2]) : 0}`);
        for (const m of cNorm.matchAll(/\bphong\s+([a-z]?\d[\w]*)\b/g)) s.add(`r:${m[1]}`);
        return s;
    };

    if (rows.length > 0) {
        const scored = rows.map(r => {
            const cBase = chuanHoaVanBan(r.khong_dau);
            const cNorm = chuanHoaVietTat(cBase);
            const rawTrim = String(r.noi_dung || '').trim();
            const isQuestion = /\?\s*$/.test(rawTrim) || RE_QUESTION.test(cNorm);
            const hasStrongConfirm = !isQuestion && RE_CONFIRM_STRONG.test(cNorm);
            const isNoise = isQuestion || (!hasStrongConfirm && RE_RUMOR_DRAFT.test(cNorm));

            const nn = diemNguNghia(r.khong_dau, expanded);
            const bm = Math.max(0.1, -Number(r.diem || 0));
            const rb = roleBoost(r.khoa_nguoi);
            const contentBoost = (hasStrongConfirm ? 4.2 : (!isQuestion && RE_CONFIRM_SOFT.test(cNorm) ? 1.8 : 0))
                + (RE_TIME.test(cNorm) ? 1.3 : 0)
                + (RE_ROOM.test(cNorm) ? 1.2 : 0);

            let score = (nn * 1.15 + bm * 0.55 + rb + contentBoost) * recency(r.luc);
            if (khacMonHoc(chu, r.khong_dau)) score *= 0.25;
            if (isNoise) score *= 0.2;
            const skel = cBase.replace(/\b\d+\b/g, '#').trim();
            return {
                r, score, skel, isNoise, hasStrongConfirm,
                cBase, cNorm,
                isOverride: hasStrongConfirm && RE_OVERRIDE_STRONG.test(cNorm),
                topics: topicTokens(cBase),
                specs: specAnchors(cNorm)
            };
        });

        // Đính chính theo cặp (Temporal Override): tin mới có đính chính / bỏ lịch cũ + chung chủ đề hoặc nhắc lại mốc giờ/phòng cũ
        // kế thừa điểm liên quan của tin cũ và hạ điểm tin đã bị thay thế (trừ khi tin cũ chỉ trỏ "xem chi tiết bên...").
        const overrides = scored.filter(x => x.isOverride);
        if (overrides.length) {
            const baseScores = new Map(scored.map(x => [x, x.score]));
            for (const b of overrides) {
                const origBScore = baseScores.get(b);
                for (const a of scored) {
                    if (a === b || a.isOverride || a.r.luc >= b.r.luc) continue;
                    if (RE_DELEGATE.test(a.cNorm)) continue;
                    if (khacMonHoc(a.cBase, b.cBase) || coNhanConKhacNhau(a.cBase, b.cBase)) continue;
                    let sharedTopic = 0;
                    for (const t of b.topics) if (a.topics.has(t)) sharedTopic++;
                    if (sharedTopic === 0) continue;
                    let sharedSpec = 0;
                    for (const s of b.specs) if (a.specs.has(s)) sharedSpec++;
                    const strongMatch = sharedSpec >= 1
                        || (RE_TENTATIVE_OLD.test(a.cBase) && sharedTopic >= 3 && (2 * sharedTopic) / (a.topics.size + b.topics.size || 1) >= 0.35);
                    if (strongMatch) {
                        const origAScore = baseScores.get(a);
                        b.score = Math.max(b.score, origAScore * 1.2 + 3.0, origBScore);
                        a.score = Math.min(a.score, origAScore * 0.35);
                    }
                }
            }
        }

        scored.sort((a, b) => b.score - a.score);

        // Giảm điểm theo cụm tin lặp / spam gần giống nhau để tin thật không bị đẩy xuống cuối
        const skelCounts = new Map();
        const clusterReps = [];
        for (const item of scored) {
            let rankInCluster = skelCounts.get(item.skel) || 0;
            if (rankInCluster === 0 && item.skel.length >= 24) {
                for (const rep of clusterReps) {
                    if (rep.isNoise === item.isNoise && rep.hasStrongConfirm === item.hasStrongConfirm
                        && trigramDice(item.skel.slice(0, 180), rep.skel.slice(0, 180)) >= 0.72) {
                        rankInCluster = rep.count;
                        rep.count++;
                        break;
                    }
                }
                if (rankInCluster === 0) clusterReps.push({ skel: item.skel, isNoise: item.isNoise, hasStrongConfirm: item.hasStrongConfirm, count: 1 });
            }
            skelCounts.set(item.skel, (skelCounts.get(item.skel) || 0) + 1);
            if (rankInCluster > 0) item.score /= (1 + rankInCluster * 4.0);
        }

        return ghepAnhChoTin(
            scored
                .sort((a, b) => b.score - a.score)
                .slice(0, gioiHan)
                .map(x => x.r)
        );
    }

    // FTS không khớp từ chính xác → fallback tìm gần đúng theo 3-gram ký tự trên 400 tin gần nhất (kèm chuẩn hoá viết tắt)
    const qNorm = chuanHoaVietTat(chuanHoaVanBan(chu));
    if (!qNorm || qNorm.length < 3) return [];
    const loaiGan = boQua.length ? `WHERE khoa_chat NOT IN (${boQua.map(() => '?').join(', ')})` : '';
    const gan = d.prepare(`SELECT * FROM tin ${loaiGan} ORDER BY luc DESC LIMIT 400`).all(...boQua);
    return ghepAnhChoTin(
        gan
            .map(r => {
                const cNorm = chuanHoaVietTat(chuanHoaVanBan(r.khong_dau));
                const tri = trigramDice(qNorm, cNorm);
                return { r, tri, score: tri * recency(r.luc) };
            })
            .filter(x => x.tri >= 0.35)
            .sort((a, b) => b.score - a.score)
            .slice(0, gioiHan)
            .map(x => x.r)
    );
}

export function layTin(id) {
    const r = moKho().prepare('SELECT * FROM tin WHERE id = ?').get(Number(id));
    return r ? ghepAnhChoTin([r])[0] : null;
}

/** Tin `id` và các tin quanh nó trong cùng đoạn chat */
export function quanhTin(id, truoc = 10, sau = 10) {
    const goc = moKho().prepare('SELECT * FROM tin WHERE id = ?').get(Number(id));
    if (!goc) return null;
    const d = moKho();
    const a = d.prepare('SELECT * FROM tin WHERE khoa_chat = ? AND (luc < ? OR (luc = ? AND id < ?)) ORDER BY luc DESC, id DESC LIMIT ?')
        .all(goc.khoa_chat, goc.luc, goc.luc, goc.id, Math.min(truoc, 50)).reverse();
    const b = d.prepare('SELECT * FROM tin WHERE khoa_chat = ? AND (luc > ? OR (luc = ? AND id > ?)) ORDER BY luc ASC, id ASC LIMIT ?')
        .all(goc.khoa_chat, goc.luc, goc.luc, goc.id, Math.min(sau, 50));
    const ghep = ghepAnhChoTin([goc, ...a, ...b]);
    return {
        goc: ghep[0],
        truoc: ghep.slice(1, 1 + a.length),
        sau: ghep.slice(1 + a.length)
    };
}

/** Các đoạn chat trong kho (từ mốc `tu`), đoạn có tin gần nhất trước */
export function cacDoanChat({ tu = 0, gioiHan = 50, boQuaChat = [] } = {}) {
    const loai = boQuaChat.length ? `AND khoa_chat NOT IN (${boQuaChat.map(() => '?').join(', ')})` : '';
    return moKho().prepare(`SELECT MAX(doan_chat) AS ten, MAX(la_nhom) AS laNhom, COUNT(*) AS soTin, MAX(luc) AS tinCuoi,
        SUM(khan = 1) AS soKhan FROM tin WHERE luc >= ? ${loai} GROUP BY khoa_chat ORDER BY tinCuoi DESC LIMIT ?`)
        .all(tu, ...boQuaChat.map(chuanTenChat), gioiHan)
        .map(c => ({ ...c, laNhom: !!c.laNhom }));
}

export function thongKe() {
    const t = moKho().prepare('SELECT COUNT(*) AS soTin, COUNT(DISTINCT khoa_chat) AS soDoanChat, MIN(luc) AS tuLuc, MAX(luc) AS denLuc FROM tin').get();
    const v = meta.get('vang_gan_nhat');
    return { ...t, vangGanNhat: v ? JSON.parse(v) : null };
}

// ---------- Phiên chạy: lúc bot thật sự đọc Zalo ----------

/**
 * Gọi khi kết nối Zalo xong. Trả { tu, den } nếu từ phiên trước tới giờ bot vắng ≥ 30 phút.
 */
export function batDauPhien() {
    const d = moKho();
    const now = Date.now();
    if (phienHienTai) ketThucPhien('mở phiên mới');
    const truoc = d.prepare('SELECT * FROM phien_chay ORDER BY id DESC LIMIT 1').get();
    phienHienTai = Number(d.prepare('INSERT INTO phien_chay (bat_dau, nhip) VALUES (?, ?)').run(now, now).lastInsertRowid);
    if (!nhipTimer) nhipTimer = setInterval(nhipPhien, NHIP_MS).unref();
    const het = truoc ? (truoc.ket_thuc ?? truoc.nhip) : null;
    if (het && now - het > VANG_TOI_THIEU_MS) {
        const vang = { tu: het, den: now };
        meta.set('vang_gan_nhat', JSON.stringify(vang));
        return vang;
    }
    return null;
}

export function nhipPhien() {
    if (!phienHienTai || !db) return;
    try { db.prepare('UPDATE phien_chay SET nhip = ? WHERE id = ?').run(Date.now(), phienHienTai); } catch { /* kho đã đóng */ }
}

/** Gọi khi mất kết nối Zalo / tắt bot */
export function ketThucPhien(lyDo = '') {
    if (!phienHienTai || !db) return;
    try {
        db.prepare('UPDATE phien_chay SET ket_thuc = ?, nhip = ?, ly_do = ? WHERE id = ?').run(Date.now(), Date.now(), String(lyDo).slice(0, 200), phienHienTai);
    } catch { /* kho đã đóng */ }
    phienHienTai = null;
}

/**
 * Các khoảng bot KHÔNG đọc Zalo trong [tu, den] (≥ 30 phút). Trước phiên đầu tiên được ghi thì không biết → batDauTheoDoi.
 * @returns {{ batDauTheoDoi: number|null, vang: { tu: number, den: number }[] }}
 */
export function khoangVang(tu, den = Date.now()) {
    const d = moKho();
    const dau = d.prepare('SELECT MIN(bat_dau) AS m FROM phien_chay').get().m;
    if (dau == null) return { batDauTheoDoi: null, vang: [] };
    const now = Date.now();
    const ds = d.prepare('SELECT id, bat_dau, COALESCE(ket_thuc, nhip) AS het, ket_thuc FROM phien_chay WHERE bat_dau <= ? ORDER BY bat_dau').all(den);
    const vang = [];
    let con = Math.max(tu, dau);
    for (const p of ds) {
        // Phiên đang chạy phủ tới bây giờ; phiên bị ngắt đột ngột (không có ket_thuc) phủ tới nhịp cuối + 1 nhịp
        const het = p.id === phienHienTai ? now : p.ket_thuc ? p.het : p.het + NHIP_MS;
        if (het < con) continue;
        if (p.bat_dau - con >= VANG_TOI_THIEU_MS && p.bat_dau <= den) vang.push({ tu: con, den: Math.min(p.bat_dau, den) });
        con = Math.max(con, het);
    }
    if (Math.min(den, now) - con >= VANG_TOI_THIEU_MS) vang.push({ tu: con, den: Math.min(den, now) });
    // Khoảng đã được đọc bù (src/docbu.js): kho có tin của khoảng đó, đọc lại từ lịch sử Zalo
    for (const v of vang) {
        const b = docBuTrong(v.tu, v.den)[0];
        if (b) v.docBu = b;
    }
    return { batDauTheoDoi: dau, vang };
}

/** Ghi một lần đọc bù khoảng vắng [tu, den] (src/docbu.js) */
export function ghiDocBu({ tu, den, soChat = 0, soTin = 0, ghiChu = '' }) {
    moKho().prepare('INSERT INTO doc_bu (tu, den, luc, so_chat, so_tin, ghi_chu) VALUES (?, ?, ?, ?, ?, ?)')
        .run(Number(tu), Number(den), Date.now(), Number(soChat) || 0, Number(soTin) || 0, String(ghiChu).slice(0, 2000));
}

/**
 * Kho đã có tin này chưa: cùng mã tin Zalo, hoặc cùng đoạn chat + chữ giống (dòng xem trước có thể bị cắt "…")
 * trong ±3 phút. Đọc bù một khoảng bot vẫn chạy → không chép lại tin bot đã lưu từ thanh bên.
 */
export function coTinTuongTu(tin = {}) {
    return timTinTuongTu(tin) !== null;
}

/** Như coTinTuongTu nhưng trả mã tin trong kho (null nếu chưa có) */
export function timTinTuongTu({ doanChat, noiDung, luc, msgId = '' } = {}) {
    const khoaChat = chuanTenChat(doanChat);
    const d = moKho();
    const theoMa = msgId ? d.prepare('SELECT id FROM tin WHERE khoa_chat = ? AND ma_zalo = ?').get(khoaChat, msgId) : null;
    if (theoMa) return Number(theoMa.id);
    const c = chuSoSanh(noiDung);
    if (!c || !Number.isFinite(Number(luc))) return null;
    const r = d.prepare('SELECT id, noi_dung FROM tin WHERE khoa_chat = ? AND luc BETWEEN ? AND ? ORDER BY ABS(luc - ?)')
        .all(khoaChat, Number(luc) - 180000, Number(luc) + 180000, Number(luc))
        .find(x => { const y = chuSoSanh(x.noi_dung); return !!y && (y === c || c.startsWith(y) || y.startsWith(c)); });
    return r ? Number(r.id) : null;
}

/** Các lần đọc bù chồng lên [tu, den], mới nhất trước */
export function docBuTrong(tu, den) {
    return moKho().prepare('SELECT tu, den, luc, so_chat AS soChat, so_tin AS soTin FROM doc_bu WHERE tu < ? AND den > ? ORDER BY luc DESC')
        .all(Number(den), Number(tu));
}

// ---------- Dọn, xoá ----------

export function donTinCu(giuNgay) {
    if (!(giuNgay > 0)) return 0;
    return Number(moKho().prepare('DELETE FROM tin WHERE luc < ?').run(Date.now() - giuNgay * 86400000).changes);
}

/** Xoá mọi tin của một đoạn chat (đoạn chat bị cấm đọc → Chủ nhân bấm "Xoá dữ liệu cũ") */
export function xoaTinDoanChat(tenChat) {
    return Number(moKho().prepare('DELETE FROM tin WHERE khoa_chat = ?').run(chuanTenChat(tenChat)).changes);
}

// ---------- Nạp tin cũ (history.json + logs/app.log) ----------

const DONG_LOG = /^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\] \[([^\]]+)\] ?(.*)$/u;

/**
 * Tách các tin từ log: "[giờ] [TIN NHẮN] 💬 <đoạn chat>( (<người gửi>))?( [Nhóm: <nhóm>])?: <nội dung>".
 * Dòng không bắt đầu bằng [giờ] là phần tiếp của tin trước (tin nhiều dòng). Bỏ tin thử "[THỬ]".
 */
// Listener ghi tin của chính mình với người gửi "Tôi (ở <đoạn chat>)"
const TIN_CUA_TOI = /^Tôi \(ở (.*)\)$/u;

export function tachTinTuLog(chu) {
    const ra = [];
    let cuoi = null;
    for (const dong of String(chu).split(/\r?\n/)) {
        const m = dong.match(DONG_LOG);
        if (!m) {
            if (cuoi && dong) cuoi.content += `\n${dong}`;
            continue;
        }
        cuoi = null;
        if (m[7] !== 'TIN NHẮN') continue;
        let than = m[8].replace(/^💬\s*/u, '');
        if (than.startsWith('[THỬ] ')) continue;
        const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
        let tin;
        const nhom = than.match(/^(.*?) \[Nhóm: (.*?)\]: ([\s\S]*)$/u);
        if (nhom) {
            const [, dau, tenNhom, noiDung] = nhom;
            const laToi = TIN_CUA_TOI.test(dau);
            const nguoi = !laToi && dau.startsWith(tenNhom) ? dau.slice(tenNhom.length).trim().replace(/^\((.*)\)$/u, '$1') : '';
            tin = { sender: tenNhom, groupName: tenNhom, isGroup: true, isSelf: laToi, nguoiGui: nguoi, content: noiDung, at };
        } else {
            const i = than.indexOf(': ');
            if (i <= 0) continue;
            let ten = than.slice(0, i);
            let laToi = false;
            const toi = /^(.*) \(Tôi\)$/u.exec(ten);
            const oChat = TIN_CUA_TOI.exec(ten);
            if (toi) {
                ten = toi[1];
                laToi = true;
            } else if (oChat) {
                // Bản cũ ghi tin mình gửi ở đoạn chat không rõ tên là "Tôi (ở Đoạn chat hiện tại)"
                ten = oChat[1] === 'Đoạn chat hiện tại' ? 'Không rõ đoạn chat' : oChat[1];
                laToi = true;
            }
            tin = { sender: ten, groupName: ten, isGroup: false, isSelf: laToi, content: than.slice(i + 2), at };
        }
        ra.push(tin);
        cuoi = tin;
    }
    return ra;
}

/**
 * Nạp tin cũ hơn tin trực tiếp đầu tiên trong kho (chạy lại nhiều lần không sinh trùng).
 * @returns {{ history: number, log: number }} số tin đã thêm
 */
export function napTinCu({ historyFile = path.join(DATA_DIR, 'history.json'), logFile = LOG_FILES.app } = {}) {
    const d = moKho();
    const mocLive = d.prepare("SELECT MIN(nhan_luc) AS m FROM tin WHERE nguon = 'zalo'").get().m ?? Infinity;
    const them = (msg, at, nguon) => {
        if (!(at < mocLive)) return 0;
        const k = khoaTrungNoiDung(chuanTenChat(msg.groupName || msg.sender || ''), String(msg.content || ''), at);
        const id = luuTin(msg, { nhanLuc: at, nguon, khoaTrung: k });
        if (id && msg.urgent !== undefined) danhDauDanhGia(id, msg);
        return id ? 1 : 0;
    };
    const kq = { history: 0, log: 0 };
    d.exec('BEGIN');
    try {
        try {
            const h = JSON.parse(fs.readFileSync(historyFile, 'utf-8'));
            for (const m of Array.isArray(h?.messages) ? h.messages : []) {
                if (m.isTest) continue;
                kq.history += them({ ...m, guiLuc: m.guiLuc || null }, m.at, 'history');
            }
        } catch (e) {
            if (e.code !== 'ENOENT') logger.warn(`[Kho] Không đọc được ${path.basename(historyFile)}: ${e.message}`);
        }
        try {
            for (const m of tachTinTuLog(fs.readFileSync(logFile, 'utf-8'))) kq.log += them(m, m.at, 'log');
        } catch (e) {
            if (e.code !== 'ENOENT') logger.warn(`[Kho] Không đọc được log: ${e.message}`);
        }
        d.exec('COMMIT');
    } catch (e) {
        d.exec('ROLLBACK');
        throw e;
    }
    return kq;
}

/**
 * Mở kho lúc bot khởi động: lần đầu thì nạp tin cũ, sau đó dọn tin quá `giuNgay` mỗi ngày.
 */
export function khoiDongKho({ giuNgay = 365 } = {}) {
    moKho();
    if (!meta.get('da_nap_tin_cu')) {
        const kq = napTinCu();
        meta.set('da_nap_tin_cu', new Date().toISOString());
        logger.info(`[Kho] Đã nạp tin cũ vào kho: ${kq.history} tin từ lịch sử, ${kq.log} tin từ log`);
    }
    const don = () => {
        try {
            const n = donTinCu(giuNgay);
            if (n) logger.info(`[Kho] Đã dọn ${n} tin cũ hơn ${giuNgay} ngày`);
        } catch (e) {
            logger.warn(`[Kho] Lỗi dọn tin cũ: ${e.message}`);
        }
    };
    don();
    setInterval(don, 86400000).unref();
    const t = thongKe();
    logger.info(`🗄️ Kho tin nhắn: ${t.soTin} tin, ${t.soDoanChat} đoạn chat`);
}
