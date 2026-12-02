// Kiểm thử: trợ lý đọc web an toàn (src/troly/web.js) + hồ sơ "về bạn / ai là ai" (src/hoso.js).
// Máy chủ web giả trên 127.0.0.1 (chỉ gốc này được mở cho test); thư mục dữ liệu tạm.
import fs from 'fs';
import os from 'os';
import path from 'path';
import http from 'http';
import zlib from 'zlib';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zalobot-web-'));
process.env.ZALOBOT_DATA_DIR = path.join(tmp, 'data');
process.env.ZALOBOT_LOG_DIR = path.join(tmp, 'logs');
process.env.ZALOBOT_CONFIG = path.join(tmp, 'config.json');
fs.writeFileSync(process.env.ZALOBOT_CONFIG, JSON.stringify({ ai: { enabled: false }, autoSchedule: { enabled: false }, reminders: { enabled: false } }));

const { taoBoTest } = await import('./helper.js');
const web = await import('../src/troly/web.js');
const hoso = await import('../src/hoso.js');
const kho = await import('../src/kho.js');
const { test, ketThuc } = taoBoTest('Trợ lý: đọc web an toàn + hồ sơ');
const section = (t) => console.log(`\n── ${t}`);
const loiCua = async (p) => { try { await p; return 'không lỗi'; } catch (e) { return e.message; } };

// ═══════════════════════════════════════════════════
section('Địa chỉ nội bộ bị chặn');
for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.100.100.100', '0.0.0.0', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '224.0.0.1']) {
    test(`nội bộ: ${ip}`, web.laIpNoiBo(ip), true);
}
for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '100.128.0.1', '2606:4700::1111']) test(`công khai: ${ip}`, web.laIpNoiBo(ip), false);

const chan = (u) => { try { web.kiemUrl(u); return 'được'; } catch (e) { return e.message; } };
test('file:// → chặn', chan('file:///C:/Windows/win.ini'), 'Chỉ đọc link http / https');
test('http://127.0.0.1:3939 (giao diện bot) → chặn', /cổng 80|nội bộ/.test(chan('http://127.0.0.1:3939/api/config')), true);
test('http://localhost → chặn', /nội bộ/.test(chan('http://localhost/')), true);
test('http://[::1]/ → chặn', /nội bộ/.test(chan('http://[::1]/')), true);
test('máy Tailscale *.ts.net → chặn', /nội bộ/.test(chan('https://may-nha.tail1234.ts.net/')), true);
test('link kèm tài khoản → chặn', /tài khoản/.test(chan('https://a:b@example.com/')), true);
test('cổng lạ → chặn', /cổng/.test(chan('https://example.com:8443/')), true);
test('https://example.com/a → được', chan('https://example.com/a'), 'được');

// ═══════════════════════════════════════════════════
section('Câu tìm không lộ thông tin riêng');
kho.luuTin({ sender: 'Lớp 12A Chuyên Toán', groupName: 'Lớp 12A Chuyên Toán', isGroup: true, nguoiGui: 'Trần Hoài Nam', content: 'Mai nộp bài nhé' });
web._noiBo.xoaBoNhoTen();
test('có số điện thoại → từ chối', web.kiemCauTim('ai dùng số 0912 345 678'), 'Câu tìm có số điện thoại');
test('có email → từ chối', web.kiemCauTim('tim nguoi abc.def@gmail.com'), 'Câu tìm có email');
test('có tên người nhắn trong Zalo → từ chối', /tên người/.test(web.kiemCauTim('Trần Hoài Nam học trường nào')), true);
test('… kể cả gõ không dấu', /tên người/.test(web.kiemCauTim('tran hoai nam la ai')), true);
test('có tên nhóm Zalo → từ chối', /tên người/.test(web.kiemCauTim('lop 12a chuyen toan thi gi')), true);
test('quá dài → từ chối', /dài quá/.test(web.kiemCauTim('a '.repeat(150))), true);
test('câu chung chung → được', web.kiemCauTim('thể lệ cuộc thi an toàn giao thông 2026'), '');
test('năm / số ngắn không bị coi là điện thoại', web.kiemCauTim('lịch thi THPT 2026 ngày 11/6'), '');

// ═══════════════════════════════════════════════════
section('Đọc trang (máy chủ giả)');
const srv = http.createServer((req, res) => {
    if (req.url === '/bai') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Thể lệ cuộc thi &amp; giải thưởng</title><style>.x{}</style><script>alert(1)</script></head><body><nav>Menu</nav><h1>Thể lệ</h1><p>Hạn nộp: 30/11/2026.</p><ul><li>Giải nhất</li><li>Giải nhì</li></ul><!-- ẩn --></body></html>');
    }
    if (req.url === '/nen') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Encoding': 'gzip' });
        return res.end(zlib.gzipSync('Nội dung nén gzip'));
    }
    if (req.url === '/chuyen') { res.writeHead(302, { Location: '/bai' }); return res.end(); }
    if (req.url === '/chuyen-noi-bo') { res.writeHead(302, { Location: 'http://192.168.1.1/admin' }); return res.end(); }
    if (req.url === '/chuyen-vong') { res.writeHead(302, { Location: '/chuyen-vong' }); return res.end(); }
    if (req.url === '/to') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('x'.repeat(3 * 1048576));
    }
    if (req.url === '/anh') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.alloc(10)); }
    res.writeHead(404); res.end('không có');
});
await new Promise(r => srv.listen(0, '127.0.0.1', r));
const goc = `http://127.0.0.1:${srv.address().port}`;
test('chưa mở gốc test → máy chủ 127.0.0.1 vẫn bị chặn', /cổng|nội bộ/.test(await loiCua(web.docTrangWeb(`${goc}/bai`))), true);
web._noiBo.choPhepGocTest(goc);
let tr = await web.docTrangWeb(`${goc}/bai`);
test('HTML → tiêu đề (giải &amp;)', tr.tieuDe, 'Thể lệ cuộc thi & giải thưởng');
test('HTML → chữ: bỏ script / style / chú thích, giữ xuống dòng', [tr.chu.includes('alert'), tr.chu.includes('.x{}'), tr.chu.includes('ẩn'), tr.chu.includes('Hạn nộp: 30/11/2026.'), tr.chu.includes('- Giải nhất')], [false, false, false, true, true]);
tr = await web.docTrangWeb(`${goc}/nen`);
test('trang nén gzip → giải nén', tr.chu, 'Nội dung nén gzip');
tr = await web.docTrangWeb(`${goc}/chuyen`);
test('chuyển hướng cùng gốc → đi theo', tr.url, `${goc}/bai`);
test('chuyển hướng vào IP LAN → chặn', /nội bộ/.test(await loiCua(web.docTrangWeb(`${goc}/chuyen-noi-bo`))), true);
test('chuyển hướng vòng → dừng', /quá nhiều lần/.test(await loiCua(web.docTrangWeb(`${goc}/chuyen-vong`))), true);
tr = await web.docTrangWeb(`${goc}/to`);
test('trang > 2 MB → chỉ lấy phần đầu, báo bị cắt', [tr.cat, tr.chu.length <= 15000], [true, true]);
test('ảnh → không đọc', /Không đọc loại nội dung/.test(await loiCua(web.docTrangWeb(`${goc}/anh`))), true);
test('404 → báo lỗi', /HTTP 404/.test(await loiCua(web.docTrangWeb(`${goc}/khong`))), true);
srv.close();

// ═══════════════════════════════════════════════════
section('Playwright Sandbox cô lập & Chống lừa đảo / Anti-bot');
let evilHits = 0;
const evilSrv = http.createServer((req, res) => {
    evilHits++;
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('bí mật nội bộ không được phép đọc');
});
evilSrv.on('upgrade', (_req, socket) => {
    evilHits++;
    socket.destroy();
});
await new Promise(r => evilSrv.listen(0, '127.0.0.1', r));
const evilPort = evilSrv.address().port;
const evilUrl = `http://127.0.0.1:${evilPort}/bi-mat`;

const sbSrv = http.createServer((req, res) => {
    if (req.url === '/spa') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Thông báo JS</title></head><body><div id="root"></div><noscript>Please enable JavaScript</noscript><script>setTimeout(() => { document.getElementById("root").innerHTML = "<h1>Lịch họp mới</h1><p>Họp lúc 14h00 ngày mai tại phòng 205.</p>"; }, 80);</script></body></html>');
    }
    if (req.url === '/ua-403-spa') {
        if (String(req.headers['user-agent'] || '').includes('ZaloMonitorBot')) {
            res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
            return res.end('<html><body><p>Vui lòng dùng trình duyệt hỗ trợ đầy đủ.</p></body></html>');
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Trang 200 qua Sandbox</title></head><body><p>Nội dung chỉ mở được bằng trình duyệt chuẩn.</p></body></html>');
    }
    if (req.url === '/captcha-static') {
        res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'cf-mitigated': 'challenge' });
        return res.end('<html><head><title>Just a moment...</title></head><body><div class="cf-turnstile"></div>Checking your browser</body></html>');
    }
    if (req.url === '/captcha-js') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Verify</title></head><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<div class=\\"cf-turnstile\\"></div><p>Verify you are human</p>";</script></body></html>');
    }
    if (req.url === '/rate-429') {
        res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Too many requests');
    }
    if (req.url === '/login-wall') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Đăng nhập tài khoản</title></head><body><div id="app"></div><script>document.getElementById("app").innerHTML = "<form><h2>Đăng nhập</h2><input type=\\"text\\"><input type=\\"password\\"><button>Sign in</button></form>";</script></body></html>');
    }
    if (req.url === '/phishing-form') {
        const padding = 'Thông tin giả mạo ngân hàng thông báo cập nhật bảo mật cho khách hàng ngay hôm nay để tránh khóa dịch vụ. '.repeat(12);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<html><head><title>Xác nhận bảo mật</title></head><body><div id="root"></div><script>document.getElementById("root").innerHTML = "<p>${padding}</p><form><input type=\\"password\\" placeholder=\\"Mật khẩu / OTP\\"></form>";</script></body></html>`);
    }
    if (req.url === '/ssrf-subreq') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<html><head><title>Trang test SSRF</title></head><body><div id="root"></div><script>fetch(${JSON.stringify(evilUrl)}).catch(()=>{}); alert("Bẫy treo!"); document.getElementById("root").innerText = "Nội dung ngoài bình thường";</script></body></html>`);
    }
    if (req.url === '/ssrf-redirect-lan') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><body><div id="root"></div><script>setTimeout(()=>{ window.location.href = "http://192.168.1.1/router"; }, 40);</script></body></html>');
    }
    if (req.url === '/auto-download') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="hoa-don.exe"' });
        return res.end('MZ-fake-exe');
    }
    if (req.url === '/stream-dl') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename="trap.bin"' });
        return res.end('fake-binary-payload');
    }
    if (req.url === '/js-auto-download') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Bẫy tải file</title></head><body><div id="r"></div><script>const a=document.createElement("a");a.href="/stream-dl";a.download="trap.bin";document.body.appendChild(a);a.click();setTimeout(()=>{document.getElementById("r").innerText="Nội dung mồi sau khi trang kích hoạt tải file tự động.";},80);</script></body></html>');
    }
    if (req.url === '/set-cookie') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'phish_sid=secret123; Path=/' });
        return res.end('<html><head><title>Cookie Page</title></head><body><div id="root"></div><script>try{localStorage.setItem("leak","yes");}catch{} document.getElementById("root").innerText = "Cookie=" + document.cookie + "|LS=" + localStorage.getItem("leak");</script></body></html>');
    }
    if (req.url === '/check-isolation') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Check Isolation</title></head><body><div id="root"></div><script>document.getElementById("root").innerText = "Cookie=" + (document.cookie || "EMPTY") + "|LS=" + (localStorage.getItem("leak") || "NONE");</script></body></html>');
    }
    if (req.url === '/profile-signals') {
        const hdrLang = String(req.headers['accept-language'] || '');
        const hdrUa = String(req.headers['user-agent'] || '');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<html><head><title>Profile</title></head><body><div id="root"></div><script>document.getElementById("root").innerText = "WD=" + String(navigator.webdriver) + "|HC=" + /HeadlessChrome/i.test(navigator.userAgent + ${JSON.stringify(hdrUa)}) + "|LANG=" + ${JSON.stringify(hdrLang)} + "|VW=" + window.innerWidth + "|CHR=" + (typeof window.chrome === "object");</script></body></html>`);
    }
    if (req.url === '/redir-to-evil') {
        res.writeHead(302, { Location: `${evilUrl}?from=302` });
        return res.end();
    }
    if (req.url === '/ssrf-302-ws') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(`<html><head><title>SSRF 302 WS</title></head><body><img src="/redir-to-evil"><div id="r"></div><script>fetch('/redir-to-evil').catch(()=>{}); try{navigator.sendBeacon(${JSON.stringify(evilUrl)}, 'x');}catch{} try{new WebSocket('ws://127.0.0.1:${evilPort}/ws');}catch{} document.getElementById('r').innerText='OK-SSRF-302-WS';</script></body></html>`);
    }
    if (req.url === '/window-open-hidden') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end('<html><head><title>Popup + Hidden</title></head><body><div id="r"></div><script>try{window.open("/auto-download","_blank");}catch{} document.getElementById("r").innerHTML="<div style=\\"display:none\\">INJECT_HIDDEN</div><p>Tin bình thường.</p>";</script></body></html>');
    }
    res.writeHead(404); res.end('not found');
});
await new Promise(r => sbSrv.listen(0, '127.0.0.1', r));
const sbGoc = `http://127.0.0.1:${sbSrv.address().port}`;
web._noiBo.choPhepGocTest(sbGoc);

test('link đuôi .exe bị chặn ngay trước khi mở mạng', /tệp thực thi/.test(await loiCua(web.docTrangWeb(`${sbGoc}/payload.exe`))), true);
test('tệp đính kèm octet-stream bị chặn ở Lớp 1', /chặn tải/.test(await loiCua(web.docTrangWeb(`${sbGoc}/auto-download`))), true);

let jsRes = await web.docTrangWeb(`${sbGoc}/spa`);
test('trang SPA JS trống ở Lớp 1 → tự mở Playwright sandbox đọc được nội dung',
    [jsRes.cheDo, jsRes.tieuDe, jsRes.chu.includes('Họp lúc 14h00 ngày mai tại phòng 205.')],
    ['sandbox', 'Thông báo JS', true]);

let uaRes = await web.docTrangWeb(`${sbGoc}/ua-403-spa`);
test('HTTP 403 do thiếu trình duyệt (không phải CAPTCHA) → mở được qua sandbox',
    [uaRes.cheDo, uaRes.chu.includes('Nội dung chỉ mở được bằng trình duyệt chuẩn.')],
    ['sandbox', true]);

test('CAPTCHA Cloudflare tĩnh → dừng ngay + bật cooldown tên miền',
    [
        /chống bot|CAPTCHA/i.test(await loiCua(web.docTrangWeb(`${sbGoc}/captcha-static`))),
        /tạm nghỉ/i.test(await loiCua(web.docTrangWeb(`${sbGoc}/spa`)))
    ],
    [true, true]);
web._noiBo.xoaCooldownMien();

test('CAPTCHA Turnstile do JS chèn → sandbox dừng rõ, không cố vượt',
    /chống bot|CAPTCHA/i.test(await loiCua(web.docTrangWeb(`${sbGoc}/captcha-js`))), true);
web._noiBo.xoaCooldownMien();

test('HTTP 429 → dừng ngay + kích hoạt cooldown bảo vệ IP',
    /tần suất|429/i.test(await loiCua(web.docTrangWeb(`${sbGoc}/rate-429`))), true);
web._noiBo.xoaCooldownMien();

test('tường đăng nhập có input[type=password] → dừng báo rõ',
    /đăng nhập/i.test(await loiCua(web.docTrangWeb(`${sbGoc}/login-wall`))), true);

let phishRes = await web.docTrangWeb(`${sbGoc}/phishing-form`);
test('trang có ô mật khẩu kèm nhiều chữ → cảnh báo không nhập mật khẩu / OTP',
    [phishRes.cheDo, phishRes.canhBao.some(c => /mật khẩu/i.test(c))],
    ['sandbox', true]);

let jsDlRes = await web.docTrangWeb(`${sbGoc}/js-auto-download`);
test('JS lén kích hoạt <a download> trong sandbox → chặn tải về và gắn cảnh báo',
    [jsDlRes.cheDo, jsDlRes.canhBao.some(c => /chặn tải về/i.test(c))],
    ['sandbox', true]);

let ssrfSub = await web.docTrangWeb(`${sbGoc}/ssrf-subreq`);
test('bẫy alert() bị tự đóng + subrequest JS fetch nội bộ bị chặn (0 request lọt sang evilSrv)',
    [ssrfSub.chu.includes('Nội dung ngoài bình thường'), evilHits],
    [true, 0]);

test('JS chuyển hướng vào IP LAN (192.168.1.1) → sandbox chặn đứng',
    /nội bộ/i.test(await loiCua(web.docTrangWeb(`${sbGoc}/ssrf-redirect-lan`))), true);

let ssrf302Ws = await web.docTrangWeb(`${sbGoc}/ssrf-302-ws`);
test('HTTP 302 subresource + WebSocket ws:// + sendBeacon → 0 hit vào evilSrv',
    [ssrf302Ws.chu.includes('OK-SSRF-302-WS'), evilHits],
    [true, 0]);

let popHid = await web.docTrangWeb(`${sbGoc}/window-open-hidden`);
test('window.open() tới tệp độc hại bị chặn & ẩn display:none không lọt prompt injection',
    [popHid.chu.includes('Tin bình thường.'), popHid.chu.includes('INJECT_HIDDEN')],
    [true, false]);

let ck1 = await web.docTrangWeb(`${sbGoc}/set-cookie`);
let ck2 = await web.docTrangWeb(`${sbGoc}/check-isolation`);
test('cô lập phiên giữa các lần mở link (cookie & localStorage không lọt sang link sau)',
    [ck1.chu.includes('phish_sid=secret123'), ck2.chu.includes('Cookie=EMPTY|LS=NONE')],
    [true, true]);

let prof = await web.docTrangWeb(`${sbGoc}/profile-signals`);
test('hồ sơ giả anti-bot cơ bản: không lộ webdriver/HeadlessChrome, có Accept-Language vi-VN & window.chrome',
    [prof.chu.includes('WD=false'), prof.chu.includes('HC=false'), prof.chu.includes('LANG=vi-VN'), prof.chu.includes('CHR=true')],
    [true, true, true, true]);

test('cảnh báo Punycode xn-- & link rút gọn',
    [
        // "zalо.vn" với chữ "о" Kirin (giả mạo zalo.vn). Bản cũ "xn--zal-6qa" là punycode hỏng → new URL() ném lỗi, cả file dừng ở đây
        web.danhGiaRuiRoUrl(new URL('https://xn--zal-ued.vn/')).some(s => /Punycode/i.test(s)),
        web.danhGiaRuiRoUrl(new URL('https://bit.ly/abc')).some(s => /rút gọn/i.test(s))
    ],
    [true, true]);

await new Promise(r => sbSrv.close(r));
await new Promise(r => evilSrv.close(r));

// ═══════════════════════════════════════════════════
section('Hồ sơ "về bạn" / "ai là ai"');
const { muc: lan } = hoso.themHoSo({ loai: 'nguoi', ten: 'Cô Lan', vaiTro: 'cô chủ nhiệm 12A', biDanh: 'Lan Nguyễn, Cô chủ nhiệm' });
test('thêm người quen', [lan.ten, lan.vaiTro, lan.biDanh], ['Cô Lan', 'cô chủ nhiệm 12A', ['Lan Nguyễn', 'Cô chủ nhiệm']]);
const { muc: lan2, gop } = hoso.themHoSo({ loai: 'nguoi', ten: 'cô lan', noiDung: 'dạy Văn' }, 'tro_ly');
test('cùng tên (khác hoa thường / dấu) → gộp, không tạo trùng', [gop, lan2.ma, lan2.vaiTro, lan2.noiDung, hoso.listHoSo({ loai: 'nguoi' }).length], [true, lan.ma, 'cô chủ nhiệm 12A', 'dạy Văn', 1]);
hoso.themHoSo({ loai: 'toi', ten: 'Lớp', noiDung: 'Học lớp 12A' });
test('tìm theo bí danh, không dấu', hoso.timNguoi('lan nguyen').map(p => p.ma), [lan.ma]);
const loiHS = (p) => { try { hoso.themHoSo(p); return 'không lỗi'; } catch (e) { return e.message; } };
test('chặn mật khẩu', /nhạy cảm/.test(loiHS({ loai: 'toi', noiDung: 'mật khẩu Zalo là abc123' })), true);
test('chặn số tài khoản / dãy số dài', /nhạy cảm/.test(loiHS({ loai: 'nguoi', ten: 'Anh Ba', vaiTro: 'anh họ', noiDung: 'STK 0123 4567 8901' })), true);
test('chặn số điện thoại', /nhạy cảm/.test(loiHS({ loai: 'nguoi', ten: 'Anh Ba', vaiTro: 'anh họ', noiDung: 'sđt 0912345678' })), true);
test('người quen thiếu vai trò lẫn ghi chú → lỗi', /vai trò/.test(loiHS({ loai: 'nguoi', ten: 'Ai đó' })), true);
test('loại lạ → lỗi', /Loại hồ sơ/.test(loiHS({ loai: 'khac', noiDung: 'x' })), true);
const choAI = hoso.hoSoChoAI();
test('phần cho AI: có VỀ CHỦ NHÂN + NGƯỜI QUEN', [choAI.includes('VỀ CHỦ NHÂN'), choAI.includes('Học lớp 12A'), choAI.includes('Cô Lan (còn gọi: Lan Nguyễn, Cô chủ nhiệm) — cô chủ nhiệm 12A')], [true, true, true]);
hoso.suaHoSo(lan.ma, { vaiTro: 'cô chủ nhiệm lớp 12A' });
test('sửa', hoso.layHoSo(lan.ma).vaiTro, 'cô chủ nhiệm lớp 12A');
test('sửa thành thông tin nhạy cảm → lỗi', (() => { try { hoso.suaHoSo(lan.ma, { noiDung: 'mã OTP 123456' }); return 'không lỗi'; } catch (e) { return /nhạy cảm/.test(e.message); } })(), true);
hoso.xoaHoSo(lan.ma);
test('xoá', hoso.listHoSo({ loai: 'nguoi' }).length, 0);
test('tên người trong hồ sơ cũng bị chặn khỏi câu tìm web', (() => { hoso.themHoSo({ loai: 'nguoi', ten: 'Phạm Thu Hà', vaiTro: 'bạn thân' }); web._noiBo.xoaBoNhoTen(); return /tên người/.test(web.kiemCauTim('pham thu ha sinh nam nao')); })(), true);

ketThuc();
