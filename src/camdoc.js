import { loadConfig } from './config.js';
import { removeVietnameseTones } from './filter.js';

/**
 * Danh sách cấm đọc (Cài đặt → "Đoạn chat cấm đọc", config.camDoc): tin của các đoạn chat này bị bỏ ngay khi
 * listener thấy — không ghi log, không vào lịch sử / kho, không gửi AI, không lên lịch, không tải file, không ghi
 * nhớ, không báo động. Bot chỉ đếm số tin đã bỏ qua (không ghi của đoạn chat nào).
 */

/** Tên đoạn chat chuẩn hoá để so khớp: bỏ dấu (cả đ → d), chữ thường, NBSP → dấu cách, gộp khoảng trắng */
export const chuanTenChat = (s) => removeVietnameseTones(String(s ?? '').replace(/[   ]/g, ' ')).replace(/\s+/g, ' ').trim();

let soBoQua = 0;

/** Đoạn chat `tenChat` (tên nhóm hoặc tên người chat riêng) có trong danh sách cấm đọc không */
export function biCamDoc(tenChat, config = loadConfig()) {
    const ds = config.camDoc;
    if (!Array.isArray(ds) || !ds.length || !tenChat) return false;
    const k = chuanTenChat(tenChat);
    return ds.some(x => chuanTenChat(x) === k);
}

export function demBoQua() {
    soBoQua++;
}

export const soTinDaBoQua = () => soBoQua;
