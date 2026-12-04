import { bus } from './bus.js';
import { logger } from './logger.js';

/**
 * DOM Watchdog: Tự động giám sát cấu trúc DOM của Zalo Web trong lúc bot chạy.
 * Khi Zalo Web âm thầm đổi class / cấu trúc HTML:
 * 1. Phát hiện sớm các bộ chọn quan trọng bị mất / không khớp.
 * 2. Cảnh báo trên terminal và phát sự kiện lên giao diện web.
 * 3. Hướng dẫn chạy `npm run soi-zalo` để cập nhật bộ chọn trước khi bot bị "mù".
 */

export const BO_CHON_THEO_DOI = [
    // CRITICAL: Mất các bộ chọn này là bot không đọc được tên chat, danh sách hội thoại hoặc khung tin
    {
        ten: 'tieuDe',
        moTa: 'Tiêu đề đoạn chat đang mở',
        sel: '#header .header-title, .threadChat__title .header-title, #tieuDe',
        mucDo: 'critical'
    },
    {
        ten: 'danhSachHoiThoai',
        moTa: 'Khung cuộn danh sách hội thoại bên trái',
        sel: '#conversationList, [data-id="div_TabMsg_ThrdList"], .ReactVirtualized__List, #conversationListId',
        mucDo: 'critical'
    },
    {
        ten: 'hoiThoai',
        moTa: 'Một dòng hội thoại ở thanh bên',
        sel: '.msg-item, [data-id*="div_TabMsg_ThrdCh"]',
        mucDo: 'critical'
    },
    {
        ten: 'khungTinNhan',
        moTa: 'Khung cuộn chứa tin nhắn chat',
        sel: '#messageViewContainer, .message-view, #chatView, #messageViewScroll',
        mucDo: 'critical'
    },
    {
        ten: 'tinNhan',
        moTa: 'Một hàng tin nhắn trong khung chat',
        sel: '.chat-item, .chat-message',
        mucDo: 'critical'
    },

    // IMPORTANT: Các phần tử định danh thông tin cơ bản luôn có trong khung chat
    {
        ten: 'thanhNgay',
        moTa: 'Thanh ngăn cách ngày gửi (Hôm nay / ngày cũ)',
        sel: '.chat-date, .block-date',
        mucDo: 'important'
    },
    {
        ten: 'gioGui',
        moTa: 'Thời gian gửi dưới bubble tin nhắn',
        sel: '.card-send-time__sendTime, .card-send-time, [class*="sendTime"]',
        mucDo: 'important'
    },

    // AUXILIARY: Các tính năng phụ trợ (chỉ xuất hiện theo ngữ cảnh tin: file, ảnh, ghim, bình chọn, ô nhập tin)
    {
        ten: 'theFile',
        moTa: 'Thẻ đính kèm tệp tin',
        sel: '.file-message__container, .file-message-v2, [class*="file-message"]',
        mucDo: 'auxiliary'
    },
    {
        ten: 'anh',
        moTa: 'Hình ảnh trong tin nhắn',
        sel: 'img.zimg-el, .chatImageMessage--audit, .photo-message-v2, [class*="photo-message"]',
        mucDo: 'auxiliary'
    },
    {
        ten: 'thanhGhim',
        moTa: 'Thanh thông báo ghim trên đầu nhóm',
        sel: '.pin-bar, .pin-bar-v2, [data-id="div_PinBar"], .pin-board, .chat-pinned-message, [class*="pin-bar" i], [class*="pin-board" i]',
        mucDo: 'auxiliary'
    },
    {
        ten: 'theBinhChon',
        moTa: 'Thẻ khảo sát / bình chọn (Poll)',
        sel: '.poll-message, [data-id*="poll" i], [class*="poll-container" i], [class*="poll-card" i], [class*="vote-msg" i]',
        mucDo: 'auxiliary'
    },
    {
        ten: 'oNhapTin',
        moTa: 'Ô soạn thảo văn bản',
        sel: '#chatInput, [contenteditable="true"], [data-id="div_ChatInput"], .chat-input',
        mucDo: 'auxiliary'
    }
];

let baoCaoGanNhat = {
    ok: true,
    trangThai: 'ok',
    diem: 100,
    thieuTrongYeu: [],
    thieuQuanTrong: [],
    thieuPhuTro: [],
    tongBoChon: BO_CHON_THEO_DOI.length,
    soBoChonKhop: BO_CHON_THEO_DOI.length,
    chiTiet: [],
    canhBao: '',
    lucKiemTra: 0
};

/**
 * Kiểm tra sức khỏe DOM của trang Zalo Web hiện tại.
 * @param {import('playwright').Page} page
 * @returns {Promise<object>}
 */
export async function kiemTraSucKhoeDOM(page) {
    if (!page) {
        return {
            ...baoCaoGanNhat,
            ok: false,
            trangThai: 'chua_ket_noi',
            canhBao: 'Chưa có trang Zalo Web nào được kết nối'
        };
    }

    try {
        const ketQuaTrang = await page.evaluate((danhSach) => {
            const chiTiet = [];
            let diem = 0;
            let tongTrongSo = 0;
            const trongSo = { critical: 3, important: 2, auxiliary: 1 };

            for (const item of danhSach) {
                const w = trongSo[item.mucDo] || 1;
                tongTrongSo += w;
                let khop = false;
                try {
                    khop = !!document.querySelector(item.sel);
                } catch {
                    khop = false;
                }
                if (khop) diem += w;
                chiTiet.push({ ...item, khop });
            }

            // Phát hiện tin chưa đọc ở thanh bên
            let coChuaDoc = false;
            try {
                const unreadEl = document.querySelector('.conv-unread, .unread-badge, [class*="unread" i], .nav-unread');
                coChuaDoc = !!unreadEl && (parseInt(unreadEl.textContent || '0', 10) > 0 || unreadEl.clientHeight > 0);
            } catch {
                coChuaDoc = false;
            }

            const url = window.location.href;
            const laZalo = url.includes('zalo.me') || url.includes('zalo_mau.html') || url.includes('127.0.0.1');
            const coQR = !!document.querySelector('#qrcode, .qrcode, .login-qr, [data-translate-inner*="QR" i]');
            const dangOTrangDangNhap = /^https?:\/\/id\.zalo\.me(?:[/?#:]|$)/i.test(url)
                || (coQR && !document.querySelector('#conversationList, [data-id="div_TabMsg_ThrdList"], .msg-item'));

            return {
                chiTiet,
                diemSo: Math.round((diem / Math.max(1, tongTrongSo)) * 100),
                coChuaDoc,
                laZalo,
                dangOTrangDangNhap
            };
        }, BO_CHON_THEO_DOI);

        const thieuTrongYeu = ketQuaTrang.chiTiet.filter(x => !x.khop && x.mucDo === 'critical').map(x => x.ten);
        const thieuQuanTrong = ketQuaTrang.chiTiet.filter(x => !x.khop && x.mucDo === 'important').map(x => x.ten);
        const thieuPhuTro = ketQuaTrang.chiTiet.filter(x => !x.khop && x.mucDo === 'auxiliary').map(x => x.ten);
        const soBoChonKhop = ketQuaTrang.chiTiet.filter(x => x.khop).length;

        const KHUNG_CHAT_SEL = ['tieuDe', 'khungTinNhan', 'tinNhan'];
        const DANH_SACH_SEL = ['danhSachHoiThoai', 'hoiThoai'];
        const danhSachConDu = !DANH_SACH_SEL.some(t => thieuTrongYeu.includes(t));
        const thieuCaKhungChat = KHUNG_CHAT_SEL.every(t => thieuTrongYeu.includes(t));

        let trangThai = 'ok';
        let canhBao = '';

        if (ketQuaTrang.dangOTrangDangNhap) {
            trangThai = 'chua_dang_nhap';
        } else if (danhSachConDu && thieuCaKhungChat) {
            // Màn hình chào / vừa tải lại khi chưa mở đoạn chat nào: danh sách hội thoại vẫn đọc bình thường
            trangThai = 'chua_mo_chat';
        } else if (thieuTrongYeu.length > 0 || ketQuaTrang.diemSo < 50) {
            trangThai = 'dom_changed';
            canhBao = `⚠️ Nghi Zalo Web đổi giao diện: thiếu bộ chọn trọng yếu (${thieuTrongYeu.join(', ')}). Cần chạy 'npm run soi-zalo' để cập nhật.`;
        } else if (thieuQuanTrong.length > 0 || ketQuaTrang.diemSo < 80) {
            trangThai = 'degraded';
            canhBao = `⚠️ Một số bộ chọn không khớp (${thieuQuanTrong.join(', ')}). Bot vẫn hoạt động nhưng có thể bỏ lỡ một số chi tiết.`;
        }

        baoCaoGanNhat = {
            ok: trangThai === 'ok' || trangThai === 'chua_mo_chat',
            trangThai,
            diem: ketQuaTrang.diemSo,
            thieuTrongYeu,
            thieuQuanTrong,
            thieuPhuTro,
            tongBoChon: BO_CHON_THEO_DOI.length,
            soBoChonKhop,
            chiTiet: ketQuaTrang.chiTiet,
            canhBao,
            coChuaDoc: ketQuaTrang.coChuaDoc,
            lucKiemTra: Date.now()
        };

        if (trangThai === 'dom_changed' || trangThai === 'degraded') {
            logger.warn(`[DOM Watchdog] ${canhBao}`);
        }

        bus.emit('dom-watchdog', baoCaoGanNhat);
        return baoCaoGanNhat;
    } catch (e) {
        const errReport = {
            ...baoCaoGanNhat,
            ok: false,
            trangThai: 'loi',
            canhBao: `Lỗi khi kiểm tra DOM: ${e.message}`,
            lucKiemTra: Date.now()
        };
        bus.emit('dom-watchdog', errReport);
        return errReport;
    }
}

/**
 * Khởi động bộ giám sát DOM Watchdog chạy nền theo chu kỳ
 */
let watchdogTimer = null;

export function khoiDongDOMWatchdog(page, { chuKyMs = 60000, onReport = null } = {}) {
    dungDOMWatchdog();
    if (!page) return;

    // Kiểm tra lần đầu sau khi trang ổn định (5 giây)
    const initTimer = setTimeout(() => {
        kiemTraSucKhoeDOM(page).then(report => {
            if (onReport) onReport(report);
        }).catch(() => {});
    }, 5000);

    watchdogTimer = setInterval(() => {
        kiemTraSucKhoeDOM(page).then(report => {
            if (onReport) onReport(report);
        }).catch(() => {});
    }, chuKyMs);

    return () => {
        clearTimeout(initTimer);
        dungDOMWatchdog();
    };
}

export function dungDOMWatchdog() {
    if (watchdogTimer) {
        clearInterval(watchdogTimer);
        watchdogTimer = null;
    }
}

export function layBaoCaoDOMWatchdog() {
    return { ...baoCaoGanNhat };
}
