import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { DATA_DIR } from './store.js';
import { removeVietnameseTones } from './filter.js';
import { chuanTenChat } from './camdoc.js';
import { logger, LOG_FILES } from './logger.js';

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
    );`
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
    if (!doanChat || !noiDung.trim()) return null;
    const khoaChat = chuanTenChat(doanChat);
    const nguoiGui = (msg.isSelf ? 'Tôi' : String(msg.nguoiGui || (msg.isGroup ? '' : doanChat))).trim().slice(0, 200);
    const guiLuc = Number(msg.guiLuc) > 0 ? Number(msg.guiLuc) : null;
    const fileTen = msg.file?.ten ? String(msg.file.ten).slice(0, 260) : null;
    const msgId = typeof msg.msgId === 'string' && msg.msgId ? msg.msgId.slice(0, 100) : null;
    // Tin trực tiếp có mã Zalo → chống trùng theo mã; không có mã thì để trống (listener đã chống lặp)
    const khoa = khoaTrung !== undefined ? khoaTrung : (msgId ? `id:${khoaChat}:${msgId}` : null);
    const r = moKho().prepare(`INSERT OR IGNORE INTO tin
        (ma_zalo, doan_chat, khoa_chat, la_nhom, nguoi_gui, khoa_nguoi, cua_toi, noi_dung, khong_dau, luc, gui_luc, nhan_luc, loai, bi_cat, file_ten, so_anh, nguon, khoa_trung)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        msgId, doanChat, khoaChat, msg.isGroup ? 1 : 0, nguoiGui, chuanTenChat(nguoiGui), msg.isSelf ? 1 : 0,
        noiDung, khongDau(`${noiDung} ${fileTen || ''}`), guiLuc || nhanLuc, guiLuc, nhanLuc,
        msg.kind || null, msg.kind === 'conv' && /(?:…|\.\.\.)\s*$/.test(noiDung) ? 1 : 0, fileTen, Number(msg.soAnh) || 0, nguon, khoa);
    return r.changes ? Number(r.lastInsertRowid) : null;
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
    thuHoiLuc: r.thu_hoi_luc ?? null, luaDao: r.lua_dao ?? null
});

// ---------- Tin bị thu hồi / nghi lừa đảo ----------

const chuSoSanh = (s) => khongDau(String(s || '')).replace(/(?:…|\.\.\.)\s*$/, '').replace(/\s+/g, ' ').trim();

/**
 * Người gửi thu hồi một tin → đánh dấu bản bot đã lưu (chữ vẫn giữ trong kho). Tìm tin theo:
 *  - msgId (khung chat đang mở: khung tin giữ nguyên id "bb_msg_id_<lúc gửi>"); kho không có id đó (tin lưu từ thanh
 *    bên) thì lấy tin cùng đoạn chat gửi gần lúc đó nhất (±2 phút);
 *  - không có msgId (thanh bên): `xemTruoc` = dòng xem trước NGAY TRƯỚC khi đổi thành "đã thu hồi" → khớp chữ
 *    (có thể bị cắt "…") với tin gần nhất của người gửi đó trong 3 ngày. Không khớp → không đánh dấu (tránh nhầm).
 * @returns {object[]} các tin vừa được đánh dấu
 */
export function danhDauThuHoi({ doanChat, msgId = '', nguoiGui = '', xemTruoc = '', luc = Date.now() } = {}) {
    const d = moKho();
    const khoaChat = chuanTenChat(doanChat);
    if (!khoaChat) return [];
    let rows = [];
    if (msgId) {
        rows = d.prepare('SELECT * FROM tin WHERE khoa_chat = ? AND ma_zalo = ? AND thu_hoi_luc IS NULL').all(khoaChat, msgId);
        const ts = Number((String(msgId).match(/^bb_msg_id_(\d{13})/) || [])[1]);
        if (!rows.length && ts && !d.prepare('SELECT 1 FROM tin WHERE khoa_chat = ? AND ma_zalo = ?').get(khoaChat, msgId)) {
            const gan = d.prepare(`SELECT * FROM tin WHERE khoa_chat = ? AND thu_hoi_luc IS NULL AND cua_toi = 0 AND ma_zalo IS NULL
                AND luc BETWEEN ? AND ? ORDER BY ABS(luc - ?) LIMIT 1`).get(khoaChat, ts - 120000, ts + 120000, ts);
            if (gan) rows = [gan];
        }
    } else {
        const kXt = chuSoSanh(xemTruoc);
        if (!kXt) return [];
        const kNguoi = chuanTenChat(nguoiGui);
        const ung = d.prepare(`SELECT * FROM tin WHERE khoa_chat = ? AND cua_toi = 0 AND thu_hoi_luc IS NULL AND luc >= ?
            ORDER BY luc DESC, id DESC LIMIT 40`).all(khoaChat, luc - 3 * 86400000);
        const khop = ung.find(r => (!kNguoi || r.khoa_nguoi === kNguoi) && (() => {
            const c = chuSoSanh(r.noi_dung);
            return !!c && (c.startsWith(kXt) || kXt.startsWith(c));
        })());
        if (khop) rows = [khop];
    }
    const sua = d.prepare('UPDATE tin SET thu_hoi_luc = ? WHERE id = ? AND thu_hoi_luc IS NULL');
    return rows.filter(r => sua.run(luc, r.id).changes).map(r => doiTin({ ...r, thu_hoi_luc: luc }));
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
 * Tìm tin. tu / den: mốc thời gian (ms). Thứ tự: 'cu_truoc' (mặc định) hoặc 'moi_truoc'.
 * @returns {{ tong: number, tin: object[], doanChatKhop: object[]|null }}
 */
export function timTin({ doanChat, nguoiGui, tuKhoa, tu, den, chiKhan = false, gioiHan = 50, thuTu = 'cu_truoc', boQuaChat = [] } = {}) {
    const d = moKho();
    const dk = [];
    const ts = [];
    let doanChatKhop = null;
    if (doanChat) {
        doanChatKhop = timDoanChat(doanChat);
        if (!doanChatKhop.length) return { tong: 0, tin: [], doanChatKhop };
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
    const gioi = Math.max(1, Math.min(Number(gioiHan) || 50, 500));
    const rows = d.prepare(`SELECT t.* FROM ${nguon} ${where} ORDER BY t.luc ${huong}, t.id ${huong} LIMIT ?`).all(...ts, gioi);
    return { tong, tin: rows.map(doiTin), doanChatKhop };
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

/** Tìm "liên quan": khớp MỘT trong các từ, xếp theo BM25 + cộng điểm tin mới */
export function timTinLienQuan(chu, { gioiHan = 20, boQuaChat = [] } = {}) {
    const fts = cauTimFts(chu, { hoac: true });
    if (!fts) return [];
    const loai = boQuaChat.length ? `AND t.khoa_chat NOT IN (${boQuaChat.map(() => '?').join(', ')})` : '';
    const rows = moKho().prepare(`SELECT t.*, bm25(tin_fts) AS diem FROM tin t JOIN tin_fts ON tin_fts.rowid = t.id
        WHERE tin_fts MATCH ? ${loai} ORDER BY diem LIMIT 200`).all(fts, ...boQuaChat.map(chuanTenChat));
    const now = Date.now();
    // bm25 càng âm càng khớp; tin trong 7 ngày được ưu tiên dần
    return rows
        .map(r => ({ r, d: -r.diem * (1 + Math.max(0, 1 - (now - r.luc) / (7 * 86400000))) }))
        .sort((a, b) => b.d - a.d)
        .slice(0, gioiHan)
        .map(x => doiTin(x.r));
}

export function layTin(id) {
    const r = moKho().prepare('SELECT * FROM tin WHERE id = ?').get(Number(id));
    return r ? doiTin(r) : null;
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
    return { goc: doiTin(goc), truoc: a.map(doiTin), sau: b.map(doiTin) };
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
export function coTinTuongTu({ doanChat, noiDung, luc, msgId = '' } = {}) {
    const khoaChat = chuanTenChat(doanChat);
    const d = moKho();
    if (msgId && d.prepare('SELECT 1 FROM tin WHERE khoa_chat = ? AND ma_zalo = ?').get(khoaChat, msgId)) return true;
    const c = chuSoSanh(noiDung);
    if (!c || !Number.isFinite(Number(luc))) return false;
    return d.prepare('SELECT noi_dung FROM tin WHERE khoa_chat = ? AND luc BETWEEN ? AND ?').all(khoaChat, Number(luc) - 180000, Number(luc) + 180000)
        .some(r => { const x = chuSoSanh(r.noi_dung); return !!x && (x === c || c.startsWith(x) || x.startsWith(c)); });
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
