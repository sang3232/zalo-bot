/**
 * Che chuỗi trông như khoá / token bí mật (API key, Tailscale, GitHub, Slack, AWS, Google, JWT, bot Telegram) trước
 * khi gửi chữ cho AI (trợ lý, tóm tắt file). Dữ liệu gốc trong kho không đổi — chỉ phần gửi đi bị che.
 */
const BI_MAT = /\b(?:sk-[A-Za-z0-9][A-Za-z0-9_-]{18,}|tskey-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|\d{8,10}:AA[A-Za-z0-9_-]{30,})/g;

export const cheBiMat = (s) => String(s ?? '').replace(BI_MAT, '[đã che khoá bí mật]');
