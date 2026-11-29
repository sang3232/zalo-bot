import path from 'path';

/**
 * Che chuỗi bí mật & thông tin nhạy cảm (API key, PEM private key, DB URI, Bearer/Basic header,
 * dòng cấu hình .env, mật khẩu / OTP / PIN / STK / số thẻ / CVV / CCCD được gắn nhãn rõ) trước
 * khi gửi chữ cho AI (xét tin, trợ lý, tóm tắt, ghi nhớ, lên lịch).
 * Dữ liệu gốc trong kho không đổi — chỉ phần gửi đi bị che. Không che số điện thoại trơn hay "mã đề 132".
 */

const CHE_KHOA = '[đã che khoá bí mật]';
const CHE_BI_MAT = '[đã che bí mật]';

const PEM_KEY = /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)/g;

const TOKEN_BI_MAT = /\b(?:sk-[A-Za-z0-9][A-Za-z0-9_-]{14,}|tskey-[A-Za-z0-9-]{10,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|hf_[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{20,}|sb_(?:publishable|secret)_[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|\d{8,10}:AA[A-Za-z0-9_-]{30,})/g;

const AUTH_HEADER = /\b(Bearer|Basic)\s+(?!\[đã che)[A-Za-z0-9._~+/=-]{12,}/gi;

const URI_CO_MAT_KHAU = /((?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqps?|https?):\/\/[^:\s/@"'?#]*:)[^\s@/"'?#]+(@[^\s"'<>]+)/gi;

// Khoá dạng .env / config JSON-YAML (chỉ che khi gắn giá trị thật, không đụng placeholder hay "completion_tokens")
const ENV_ASSIGN = /(^|[\r\n,;{\s])(["']?[A-Z0-9_]*(?:API_?KEY|CLIENT_?SECRET|SECRET_?KEY|PRIVATE_?KEY|ACCESS_?KEY|ACCESS_?TOKEN|REFRESH_?TOKEN|BOT_?TOKEN|AUTH_?TOKEN|WEBHOOK_?SECRET|SIGNING_?KEY|PASSWORD|PASSWD|SECRET|TOKEN)\b["']?\s*[:=]\s*)(?!\[đã che|""|''|null\b|true\b|false\b)(?:"[^"\r\n]{2,}"|'[^'\r\n]{2,}'|[^\s,;}\r\n]{3,})/gi;
const ENV_SUFFIX_EQ = /(^|[\r\n])([A-Z][A-Z0-9_]*_(?:PASS|PWD|KEY|CREDENTIAL)\s*=\s*)(?!\[đã che)(?:"[^"\r\n]{2,}"|'[^'\r\n]{2,}'|[^\s\r\n]{3,})/gm;

// Cụm gắn nhãn tiếng Việt / Anh
const NHAN_MAT_KHAU = /((?:m[aậ]t\s*kh[aẩ]u(?:\s+(?:wifi|m[aá]y|t[aà]i\s*kho[aả]n|ng[aâ]n\s*h[aà]ng|zalo|app|email|gmail|fb|facebook|[a-z0-9_-]{1,20}))?|password|passwd|\bpass(?:\s+wifi)?\b|\bmk\b|\bpincode\b|\bm[aã]\s*pin\b|\bpin\b)(?:\s*(?:l[aà]|:|=|-)\s*|\s+(?=\d{4,12}\b|[A-Za-z0-9!@#$%^&*._-]{6,})))(?!\[đã che)(?:"[^"\r\n]{2,64}"|'[^'\r\n]{2,64}'|[^\s,;)\r\n]{3,64})/gi;
const NHAN_OTP = /((?:m[aã]\s*(?:x[aá]c\s*(?:nh[aậ]n|th[uự]c)|otp|2fa)|\botp\b)(?:\s*(?:l[aà]|:|=|-)\s*|\s+))(?!\[đã che)(\d{4,8}\b|[A-Z0-9-]{4,12}\b)/gi;
const OTP_TRUOC = /\b(\d{4,8})(\s+(?:l[aà]|is)\s+(?:m[aã]\s*(?:x[aá]c\s*(?:nh[aậ]n|th[uự]c)|otp)|otp)\b)/gi;
const NHAN_SO_TAI_KHOAN = /(\b(?:s[oố]\s*t[aà]i\s*kho[aả]n|stk|t[aà]i\s*kho[aả]n(?:\s+(?:ng[aâ]n\s*h[aà]ng|vietcombank|vcb|techcombank|tcb|bidv|mb|acb|tpbank|agribank|vpbank|sacombank))?|s[oố]\s*th[eẻ]|th[eẻ]\s*t[ií]n\s*d[uụ]ng|cccd|cmnd|c[aă]n\s*c[uư][oớ]c(?:\s*c[oô]ng\s*d[aâ]n)?)\b\s*(?:l[aà]|:|=|-)?\s*)(?!\[đã che)((?:\d[\s.-]?){5,22}\d\b|[A-Z0-9]{8,20}\b)/gi;
const NHAN_CVV = /(\b(?:cvv|cvc)\b\s*(?:l[aà]|:|=|-)?\s*)(?!\[đã che)\d{3,4}\b/gi;

export function cheBiMat(s) {
    const goc = String(s ?? '');
    if (!goc) return '';
    return goc
        .replace(PEM_KEY, CHE_KHOA)
        .replace(URI_CO_MAT_KHAU, `$1${CHE_BI_MAT}$2`)
        .replace(TOKEN_BI_MAT, CHE_KHOA)
        .replace(AUTH_HEADER, `$1 ${CHE_KHOA}`)
        .replace(ENV_ASSIGN, `$1$2${CHE_BI_MAT}`)
        .replace(ENV_SUFFIX_EQ, `$1$2${CHE_BI_MAT}`)
        .replace(NHAN_OTP, `$1${CHE_BI_MAT}`)
        .replace(OTP_TRUOC, `${CHE_BI_MAT}$2`)
        .replace(NHAN_CVV, `$1${CHE_BI_MAT}`)
        .replace(NHAN_SO_TAI_KHOAN, `$1${CHE_BI_MAT}`)
        .replace(NHAN_MAT_KHAU, `$1${CHE_BI_MAT}`);
}

export function chuaThongTinNhayCam(s) {
    const goc = String(s ?? '');
    return !!goc && cheBiMat(goc) !== goc;
}

const FILE_ENV_MAU = /^\.env\.(?:example|sample|template)(?:\.(?:txt|md))?$/i;
const DUOI_NHAY_CAM = /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|ovpn|ppk|asc|gpg)$/i;
const TEN_KHOA_SSH = /^(?:id_(?:rsa|ed25519|ecdsa|dsa)|authorized_keys|known_hosts|\.(?:npmrc|pypirc|netrc|htpasswd|git-credentials))(?:\..*)?$/i;
const TEN_BI_MAT_CHUNG = /^(?:secrets?|credentials?|service[_-]?account|cookies?|tokens?|passwords?|mat_?khau)\.(?:json|txt|csv|tsv|yaml|yml|ini|cfg|conf|xml|log|env)$/i;
const TEN_CHUA_NHAY_CAM = /credential|secret[_-]?key|private[_-]?key|service[-_]account|firebase[-_]?adminsdk/i;

const ENV_SECRET_LINE = /^[A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASS|PASSWORD|PWD|PRIVATE|CREDENTIAL)[A-Z0-9_]*\s*=\s*(?!$|["']?$|your[_-]|xxx|<|\[đã che)\S{3,}/im;
const CSV_SECRET_HEADER = /(?:^|,|;|\t|\|)\s*(?:username|user|email|account|tk|tai_?khoan)\s*(?:,|;|\t|\|).*?(?:pass(?:word)?|mk|mat_?khau|pin|otp|secret|token|private_?key)\b/i;

/**
 * Kiểm tra file có tên hoặc nội dung nhạy cảm (file .env, private key, file chứa mật khẩu / bí mật).
 * Không gửi các file này sang OpenRouter hay AI Vision; cho phép .env.example / .env.sample / .env.template.
 */
export function laFileNhayCam(fileName, content = '') {
    const base = path.basename(String(fileName || '').trim()).replace(/^\d{10,}_/, '');
    if (base) {
        if (!FILE_ENV_MAU.test(base)) {
            if (/^\.env(?:\.|$)/i.test(base)) return true;
            if (DUOI_NHAY_CAM.test(base) || TEN_KHOA_SSH.test(base) || TEN_BI_MAT_CHUNG.test(base) || TEN_CHUA_NHAY_CAM.test(base)) {
                return true;
            }
        }
    }

    const txt = String(content || '');
    if (!txt) return false;
    if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i.test(txt)) return true;
    if (/(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|amqps?):\/\/[^:\s/@"'?#]+:[^\s@/"'?#]+@/i.test(txt)) return true;
    if (/"(?:openrouterApiKey|private_key|client_secret|service_account)"\s*:\s*"[^"]{8,}"/i.test(txt)) return true;

    const lines = txt.split(/\r?\n/);
    if (CSV_SECRET_HEADER.test(lines[0] || '') && lines.slice(1).some(l => l.trim())) return true;

    let soDongEnvBiMat = 0;
    for (const line of lines) {
        if (ENV_SECRET_LINE.test(line)) soDongEnvBiMat++;
        if (soDongEnvBiMat >= 2) return true;
    }
    const tokenMatches = txt.match(TOKEN_BI_MAT);
    if (tokenMatches && tokenMatches.length >= 2) return true;
    if (soDongEnvBiMat >= 1 && tokenMatches && tokenMatches.length >= 1) return true;

    return false;
}
