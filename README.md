# 🚨 Zalo Emergency Monitor

Theo dõi tin nhắn Zalo Web 24/7 bằng **Playwright (Chromium)**. Bot phát hiện tin khẩn cấp (theo từ khóa, người gửi VIP, hoặc AI qua **OpenRouter**), báo động trên máy tính và trên **giao diện quản lý**, và tự ghi lại **công việc / lịch hẹn** từ tin nhắn.

> Đã gỡ bỏ gọi điện (Stringee / Twilio / CallMeBot) và Telegram. Báo động giờ gồm: còi trên máy tính, âm thanh + thông báo trên giao diện, ghi log.

> ⚠️ **Công cụ không chính thức.** Bot mở Zalo Web (chat.zalo.me) bằng trình duyệt tự động và chỉ **đọc** trang. Nó không gửi tin, không lấy cookie ra ngoài. Ngoài My Documents, bot chỉ tự mở đoạn chat trong cửa sổ của nó (đọc đủ tin bị cắt, lấy ảnh / file nếu bạn bật) khi đã chặn được "Đã xem". Tự động hoá tài khoản cá nhân có thể không phù hợp với điều khoản của Zalo — bạn tự chịu rủi ro khi dùng.

---

## 🆕 Có gì mới (cập nhật 11/2026)

**Trợ lý**
- Trả lời hiện dần từng chữ, có nút **Dừng**.
- **Xem ảnh**: dán / thả ảnh vào ô hỏi; trợ lý xem được ảnh trong Kho file và ảnh đi kèm tin Zalo.
- **Hồ sơ "về bạn / ai là ai"** (thẻ Hồ sơ): trợ lý và bản tin dùng để hiểu đúng người, đúng lớp. Nút **Gợi ý từ tin nhắn** tạo thẻ Duyệt / Bỏ cho từng người. Không lưu mật khẩu, OTP, số thẻ / tài khoản, CCCD.
- **Tìm web và đọc trang web** (`tim_web`, `doc_trang_web`):
  - tối đa 30 lần tìm / ngày; câu tìm không được chứa tên, số điện thoại, email;
  - trang cần JavaScript thì mở trong **sandbox** (xem mục Bảo mật).
- **Kiểm tra link** (`kiem_tra_link`): mở thử link trong sandbox rồi kết luận 🔴 Nguy hiểm · 🟠 Đáng ngờ · 🟡 Cần lưu ý · 🟢 Chưa thấy dấu hiệu xấu.
  - Soi tên miền giả ngân hàng / Zalo / cơ quan nhà nước, ô mật khẩu / OTP gửi sang tên miền khác, trang tự tải `.apk` / `.exe`, trò "nhấn Win+R rồi dán lệnh" (ClickFix), cảnh báo virus giả, mã đào tiền ảo, câu ẩn "ra lệnh cho AI".
  - Không bao giờ nói link "an toàn tuyệt đối". Nguồn bị chấm nguy hiểm hiện thành chip đỏ, không bấm được.
- Tin **trả lời (reply)** được nối với tin gốc; trợ lý xem được cả chuỗi trả lời.

**Đọc Zalo**
- **Đọc đủ tin bị cắt**: tin ở đoạn chat đang đóng chỉ có dòng xem trước bị Zalo cắt "…". Khi đã chặn được "Đã xem", bot mở chat lấy bản đủ rồi quay về chỗ cũ; tin khẩn không phải chờ.
- Bắt **tin ghim** và **bình chọn** trong nhóm; ảnh / file trêu chọc, meme vào nhóm **Rác** ở Kho file.
- **Giám sát giao diện Zalo**: cảnh báo sớm khi Zalo đổi giao diện làm bot không đọc được (gợi ý chạy `npm run soi-zalo`).

**Lịch và công việc**
- **Manh mối 2 pha**: lịch còn mơ hồ được giữ làm manh mối, đủ nguồn xác nhận hoặc bạn bấm xác nhận mới thành công việc.
- **Câu hỏi nhanh** (bấm 1 chạm, quét trên máy, không tốn AI): lớp, tổ, nhóm / CLB, trường / khối / hệ, môn học / không học, có tham gia sự kiện không.
  - Lời nhắc tạo từ câu trả lời **có hạn dùng** và **sửa được**: thông tin bản thân dùng hết năm học (31/08) rồi hỏi lại, sự kiện hết ngày hôm sau.
  - Tên trường viết tắt (nếu có) đặt trong `config/config.json` → `vietTatTruong`, ví dụ `{ "abc": "THPT Chuyên ABC" }`.
- Nhận ra tin **đùa / mỉa mai / giả định** (không tốn AI) mà vẫn giữ lịch thật chen trong câu đùa.
- **Ngày lễ và Âm lịch** Việt Nam tự thêm vào lịch; sự kiện đã kết thúc được tự dọn.
- Việc con (chia khâu), gộp việc trùng bằng AI, tự đóng việc khi tin nhắn báo đã xong.
- Tìm theo nghĩa tiếng Việt, không cần mạng ("đóng phí lớp" ↔ "nộp quỹ lớp").

**Góc ôn thi** (trang Ôn thi): bài thi sắp tới lấy từ công việc.
- Tự gắn đề cương cùng nhóm, đổi được.
- Lịch ôn mỗi tối; AI soạn câu hỏi ôn trắc nghiệm, bạn sửa / thêm / xoá được.
- Nhắc ôn tối hôm trước; mọi thứ hết hạn sau ngày thi.

**AI và chi phí**
- **AI cục bộ** (tuỳ chọn, mặc định tắt): chạy Ternary Bonsai 2.5 27B bằng `llama-server` trên GPU của máy.
  - Tự tắt khi thiếu VRAM, khi app khác cần GPU, hoặc khi nhàn rỗi.
  - Lúc AI cục bộ dừng: tin khẩn chuyển sang OpenRouter, tin thường xếp hàng rồi chạy bù.
- **Chi phí AI**: thống kê token / $ / độ trễ từng lượt; giới hạn ngân sách ngày / tháng (mặc định $0,5 / $5).

**An toàn file tải từ Zalo**
- **Khu cách ly** (trang Kho file): file mà mở ra là chạy được mã không vào Kho file ngay. Đó là `.py`, `.sh`, `.html`, `.svg`, file nén, Office có macro, `.xll`, `.one`, `.rdp`, chứng chỉ… Bot giữ chúng ở `data/cach_ly/` dưới tên vô hại (bấm đúp không chạy).
  - Bot quét bằng **Microsoft Defender** (quét cả bên trong file nén) và soi dấu hiệu: file nén có mật khẩu, giấu file chạy được hoặc tên đuôi kép, đường dẫn thoát thư mục; trang đăng nhập giả, trang giấu file (HTML smuggling); lệnh tải rồi chạy, mã bị giấu, macro tự chạy… Bot không mở, không chạy file, không giải nén ra đĩa.
  - **Bom giải nén (zip bomb)**: bot tự đọc danh mục zip (không tin thư viện, vì bom khai gian để thư viện đọc sai) và giải thử trong RAM có trần (mỗi khối ≤ 256 MB, cả file ≤ 1 GB, ≤ 25 giây). Bắt được:
    - nhiều mục dùng chung / chồng lên một khối dữ liệu;
    - danh mục khai gian kích thước;
    - tỉ lệ nén đo thật khoảng 1000 lần;
    - zip lồng nhiều tầng (kiểu 42.zip, khối giống nhau chỉ soi một lần);
    - bom `.gz` / `.bz2` / `.xz` / `.zst`.
    Bom có nhãn riêng "Bom giải nén" kèm dung lượng ước tính. Trước 30/11 bom kiểu `32-256.zip` / `64x4096.zip` bị báo "Không thấy mã độc".
  - **Chương trình (.exe…) trong file nén**: bot đọc mã (không chạy) để báo:
    - .NET hay mã máy, có chữ ký số không;
    - tên gốc (bị đổi tên để lừa?), tên kiểu mã độc;
    - tên mời chạy kiểu "game";
    - phần mã tải file rồi chạy, chèn mã, đọc mật khẩu trình duyệt, gửi dữ liệu qua Discord / Telegram…
  - Defender chỉ nhận ra mẫu mã độc **đã biết**. Mã độc mới / tự viết và bom giải nén thường "sạch" với Defender, nên khi bot thấy dấu hiệu nguy hiểm, giao diện không ghi "không thấy mã độc" như thể đã an toàn. Bot tự soi trước (dưới 1 giây), rồi mới tới Defender (với file bom có thể mất hơn 1 phút).
  - File chỉ ra Kho file khi bạn bấm **Xác nhận**. Ngay trước đó bot quét lại bằng mẫu virus mới nhất và kiểm file không bị đổi. File có mã độc thì chỉ xoá được.
  - Bot xét theo **tên thật lúc tải**, sau khi bỏ dấu cách / dấu chấm / ký tự ẩn ở cuối tên (`bai.exe ` vẫn là .exe). Bot không tải lại file đang giữ, file đã xoá hoặc file có mã độc.
- OCR chỉ mở ảnh PNG / JPEG / WEBP / BMP / GIF; file đuôi ảnh mà ruột là định dạng lạ bị từ chối.

**Bot không còn hỏng mà im lặng**
- **Zalo bị đăng xuất giữa chừng** (phiên hết hạn, hoặc bạn đăng nhập Zalo Web ở trình duyệt khác): trước đây bot vẫn báo "đang giám sát" mà không nhận được tin. Giờ bot:
  - kêu còi, hiện thông báo đỏ trên giao diện, nhờ Yuyuko nhắc;
  - nhắc lại sau 60 phút, tối đa 3 lần;
  - tự kết nối lại khi bạn quét QR ngay trong cửa sổ Edge của bot.
- Lúc khởi động mà phải quét QR thì bot cũng báo, tối đa 1 lần mỗi giờ.
- Giao diện Zalo Web đổi (thiếu thành phần quan trọng) thì bot cũng kêu và báo. Code: `src/canhphien.js`.
- **Bản vá Edge**: Edge chỉ cài bản cập nhật khi mọi cửa sổ Edge đã đóng, mà trình duyệt của bot mở liên tục.
  - Bot tự khởi động lại trình duyệt lúc 3–5 giờ sáng nếu có bản vá đang chờ, hoặc nếu trình duyệt đã chạy liền 7 ngày.
  - Cài đặt → Chạy cùng Windows có nút khởi động lại ngay. Code: `src/khoidonglai.js`.

**🧭 Khám phá web (Bonsai Web Explorer)**
- Giao diện → **Khám phá web** (`/explorer`): bạn dán link, rồi xem trực tiếp **Bonsai** (AI chạy trên máy) điều khiển trình duyệt sandbox. Trang hiện:
  - màn hình sandbox **trực tiếp** (khung mới khoảng 1,3 giây một lần, kể cả lúc Bonsai đang nghĩ). Quá 4 giây chưa có khung mới thì báo "chờ khung hình";
  - **Thông số trực tiếp**:
    - việc đang làm, kèm đồng hồ;
    - bước, trang hiện tại, số chữ, số tag an toàn;
    - Bonsai: thời gian nghĩ, token vào → ra, tốc độ (token/giây), cộng dồn;
    - request / dữ liệu so với hạn mức, có thanh đo;
    - số lần chặn gửi dữ liệu, mạng nội bộ, tải tệp, popup;
    - link robots.txt cấm, khung chống bot (ẩn / hiện);
    - máy: nhiệt độ GPU, VRAM, nguồn điện, máy chủ Bonsai;
  - tag Bonsai được phép bấm, Bonsai đang nghĩ gì, nhật ký từng bước (chữ mới thu được nằm trong mục thu gọn).
- Hạn mức của một phiên khám phá: 900 request, 40 MB (80 MB nếu tích "Tải ảnh"), đổi được bằng biến `ZALOBOT_EXPLORER_MAX_MB`. Hết hạn mức thì dừng và báo rõ "hết hạn mức". Trước 29/11 lỗi này hiện nhầm "Chỉ đọc link http / https".
- Trợ lý có lệnh `kham_pha_web(url, can_tim)`, dùng khi thông tin nằm trong tab, mục gập / mở, nút "Xem thêm" hay trang con. Đang mở trang Khám phá web thì xem được trợ lý bấm gì.
- Bonsai bấm được các tab, `<summary>`, nút "Xem thêm" và link con cùng trang web. Bonsai **không** gõ chữ, không đăng nhập, không gửi form.
- Lúc đang khám phá, **mọi request gửi dữ liệu (POST…) đều bị chặn**. Form gửi đi thì trình duyệt đứng yên ở trang cũ.
- **Tự thoát** khi một lần bấm làm hiện thêm CAPTCHA hoặc ô mật khẩu, tải tệp, hay dẫn sang trang web khác. Ô đăng nhập có sẵn ở thanh bên không làm thoát.
  - Chỉ khung CAPTCHA **nhìn thấy được** mới tính. Khung ẩn (Turnstile chế độ ẩn, huy hiệu reCAPTCHA v3) chỉ chấm điểm nền, không có gì để giải, nên không làm thoát. Lý do thoát ghi rõ đã thấy gì.
  - Sau mỗi cú bấm, sandbox chờ trang tải xong (hết request đang tải, chữ ổn định; tối đa 2,5 giây) rồi mới đọc.
- Link bị `robots.txt` cấm thì không đưa cho Bonsai.
- OpenRouter dự phòng (khi Bonsai tắt / bận) chỉ chạy khi bạn tích ô, và vẫn tính vào ngân sách AI.
- App riêng: `npm run explorer` (http://127.0.0.1:3949). Có cùng lớp bảo vệ như giao diện bot: kiểm Host, cookie phiên, chỉ nhận JSON, CSP.

**Tài nguyên máy**
- **OCR cục bộ** bằng Python (RapidOCR + AsterNet tiếng Việt), không gửi ảnh ra ngoài. Đọc thêm file `.xls`.
- **Đồng hồ dữ liệu mạng** của bot theo loại (ảnh, video, tin nhắn, tải file…). Có giới hạn kích thước file tải về, video lớn thì bỏ qua.
- Tự tải lại Zalo Web khi trang chạy lâu làm bộ nhớ phình, chỉ vào giờ vắng.

**Giao diện**
- Làm lại toàn bộ: màu sáng / tối, biểu tượng SVG, thẻ "Sắp tới", ô số liệu bấm được, mục lục trang Cài đặt.
- Cài đặt → **Sao lưu & xuất dữ liệu**: tệp JSON, không chứa API key hay token phiên.

Kiểm thử: `npm test` · `npm run test:eval:all` (bài chẩn đoán lịch / sự kiện phức tạp, chạy trên thư mục tạm, không gọi AI thật).

---

## 📦 Cài đặt (tải từ GitHub)

1. Cài **Node.js 20+** và **Python 3** (`pip install -r requirements.txt` — gồm trích chữ pdf/docx/xlsx/xls/pptx và OCR cục bộ ONNX + AsterNet).
2. `npm install`
3. Chép `.env.example` thành `.env`, điền những gì cần (xem chú thích trong file). Lần chạy đầu bot tự tạo `config/config.json` từ `config/config.example.json`.
4. Chạy `quet-qr.bat` (hoặc `npm run dev`) để quét mã QR đăng nhập Zalo, sau đó dùng `start-zalobot.bat`.
5. Giao diện → **Cài đặt** → dán API key OpenRouter.

Không đưa lên GitHub: `.env`, `config/config.json`, `data/` (key, công việc), `user_data/` (phiên Zalo), `logs/` (nội dung tin nhắn).

---

## 🚀 Chạy bot

| File | Dùng khi |
|---|---|
| `start-zalobot.bat` | Bấm đúp để chạy bot và mở giao diện. Bot tự khởi động lại nếu bị dừng. |
| `quet-qr.bat` | Cần quét mã QR đăng nhập Zalo (lần đầu, hoặc khi phiên hết hạn). |
| `mo-giao-dien.bat` | Mở lại giao diện nếu lỡ đóng tab. |

Dòng lệnh: `npm start` · `npm run dev` (hiện Chromium) · `npm run ui` (chỉ giao diện, không mở Zalo) · `npm test`

Lần đầu: chạy `quet-qr.bat` → quét mã QR bằng app Zalo trên điện thoại. Phiên đăng nhập được lưu trong `user_data/`, các lần sau không cần quét lại.

Cần **Node.js** trong PATH (`winget install OpenJS.NodeJS.LTS`). Máy chưa tải Chromium của Playwright thì đặt `BROWSER_CHANNEL=msedge` trong `.env` để dùng Edge có sẵn.

---

## 🖥️ Giao diện quản lý — http://127.0.0.1:3939

- **Tổng quan**: trạng thái bot, cảnh báo & tin nhắn mới (cập nhật trực tiếp), ô **Thử bộ lọc** để chạy một tin giả qua bộ lọc + AI mà không cần Zalo.
- **Lịch**: lịch tháng, công việc hiển thị theo hạn chót; bấm một ngày để xem và thêm việc.
- **Công việc**: thêm / sửa / xoá / đánh dấu xong; lọc Chưa xong · Hôm nay · Quá hạn · Đã xong.
  Công việc được tạo tay, **tự tạo khi có cảnh báo**, **AI trích từ tin nhắn** (VD: "Mai 9h họp với khách nhé"), hoặc **lên lịch từ file / ảnh** (xem bên dưới).
  Mọi việc chưa xong có hạn chót đều được **nhắc giờ** trên giao diện và qua Yuyuko.
- **Trợ lý**: hỏi bằng lời về tin nhắn, việc, lịch, tài liệu, file — trợ lý tự tra rồi trả lời kèm **số nguồn** bấm được (xem bên dưới). Thẻ phụ **Tra cứu tin**: lọc kho tin theo đoạn chat, người gửi, từ khoá (không dấu được), khoảng ngày.
- **Kho file**: mọi file bot giữ (tải từ Zalo, ảnh trong tin, file thả vào `data/hop_file`, file tài liệu) kèm nguồn, tóm tắt, nhãn; xem chữ trích, mở thư mục chứa file, thêm làm tài liệu AI, **đề xuất sắp xếp** (duyệt + hoàn tác). Khung **Khu cách ly** ở đầu trang: file dễ chạy mã chờ bạn Quét lại / Xác nhận / Xoá.
- **Tổng quan** có thẻ **Cần bạn phản hồi**: câu hỏi trong chat riêng / tin nhắc tên bạn mà bạn chưa trả lời sau vài giờ.
- **Cài đặt**: API key OpenRouter, model, phạm vi AI · từ khóa, VIP, cooldown · khung giờ cảnh báo · trợ lý & kho tin · bản tin & tin cần phản hồi · **theo dõi chủ đề** · **danh sách cấm đọc** · **tự chạy cùng Windows** · thông báo trình duyệt.
  Lưu vào `config/config.json`, bot áp dụng ngay không cần khởi động lại.

---

## 🤖 AI qua OpenRouter

1. Tạo key tại https://openrouter.ai/keys
2. Giao diện → **Cài đặt** → dán key → **Lưu key** → **Kiểm tra**.

Model mặc định: `z-ai/glm-5.3-flash` (rẻ, ~1–2 giây/tin; bot cho GLM "nghĩ ít" để khỏi tốn token và trả rỗng). Đổi được trong **Cài đặt**.

Cách bot quyết định:
- Người gửi **VIP** → luôn báo động.
- Còn lại: AI quyết định có khẩn cấp không (giảm báo nhầm như "Alo các bạn ơi"); AI cũng tạo công việc khi tin nhắn giao việc / hẹn lịch.
- AI tắt, chưa có key, lỗi, hoặc vượt số lượt/phút → tự dùng **bộ lọc từ khóa**.
- Phạm vi "Chỉ tin trùng từ khóa / VIP" giúp tiết kiệm lượt gọi.
- **Tiết kiệm chi phí** (`config/config.json` → `ai`):
  - `batchWindowMs` (3000), `batchMax` (10): tin đến trong 3 giây được **gom vào một lượt gọi**. Đo thật 20/10 với 8 tin: 1 lượt thay vì 8, tốn 42% chi phí, kết quả như nhau. Báo động chậm thêm tối đa 3 giây.
  - `skipTrivial` (true): tin vụn không trùng từ khóa / VIP ("ok", "haha", "Hình ảnh", "@All", sticker…) không gửi AI.
  - Mỗi lượt gọi ghi `[AI] model — token vào→ra, $chi phí` vào `logs/app.log`.

⚠️ Khi bật AI, **nội dung tin nhắn được gửi tới OpenRouter** và nhà cung cấp model.

---

## 🗓️ Lịch tự động từ file, ảnh & tin nhắn (GLM 5.3 Flash) + nhắc qua Yuyuko

1. **File gửi trong Zalo** (pdf, docx, xlsx, xls, pptx, txt, csv, ảnh): bot chờ 90 giây để gom tin nhắn phía sau file, rồi tự bấm **"Lưu về máy"** nếu đoạn chat đang mở trong trình duyệt của bot.
2. **Đọc file & OCR cục bộ bằng Python**: không mở bằng Word/Excel, không chạy macro, không giải nén. Ảnh và PDF scan đi qua dây chuyền OCR cục bộ Python (`tools/ocr_local.py`, `RapidOCR` + `AsterNet` tiếng Việt trong `data/ocr_models/`, chạy hoàn toàn trên máy, không gửi ảnh ra ngoài).
3. **File có ngày rõ ràng** (dd/mm/yyyy, "15 tháng 10", "hạn nộp", "lịch thi"...) → GLM đọc cả file.
   **Không có** → GLM xem tên file + người gửi + nhóm + tin nhắn trước/sau rồi tự quyết có đáng đọc file không.
4. **Ảnh trong đoạn chat đang mở**: OCR cục bộ. Có ngày giờ thì xử lý như file, không có thì bỏ qua (không tốn lượt GLM).
   **Khi tắt OCR (`OCR_ENGINE=off`) hoặc OCR không chạy được** → gửi ảnh thẳng cho GLM 5.3 Flash (model đọc được ảnh). File ảnh (tải về / thả tay) luôn được gửi. Ảnh trong khung chat chỉ được gửi khi tin nhắn quanh ảnh (30 phút) có dấu hiệu lịch, để không đẩy mọi ảnh trong nhóm lên mạng. Tắt bằng `autoSchedule.visionFallback: false`.
5. **Tin nhắn: ghép theo cả đoạn hội thoại.** Đoạn chat có manh mối (ngày / giờ / hạn, hoặc "ok, chốt" ngay sau manh mối) → bot chờ hội thoại ngớt 60 giây → gửi GLM các tin trong 3 giờ gần nhất (kèm giờ gửi thật, người gửi). GLM ghép manh mối rải rác thành **một** việc, chỉ lấy hẹn **đã chốt**, đổi giờ thì lấy phương án sau cùng, bị huỷ thì bỏ.
   VD: "Thứ 7 rảnh không?" → "Rảnh" → "Highlands 9h nhé" → "Ok" ⇒ *09:00 thứ Bảy — Đi cà phê với Hùng (Highlands)*.
   "Mai", "tối nay"... tính theo **ngày gửi** của tin (tin từ hôm trước được ghi chú sẵn ngày cụ thể).
   Việc trùng với việc AI phân tích tin đã tạo (cùng đoạn chat + cùng giờ, hoặc tên gần giống) bị bỏ.
   **Đổi giờ / đổi chỗ / huỷ hẹn:** GLM được xem các việc bot đã ghi từ đoạn chat đó. Hội thoại chốt đổi giờ, ngày hay địa điểm → bot **sửa** việc cũ (ghi chú "🔁 Đổi lịch: cũ → mới", mốc nhắc tính lại theo giờ mới). Hội thoại huỷ hoặc hoãn chưa có ngày → việc chuyển sang đã xong với tiền tố **"❌ Huỷ:"** và lý do (không xoá, không nhắc nữa). Đề nghị đổi mà chưa ai đồng ý thì giữ nguyên. Việc tạo tay không bao giờ bị sửa. Tin chỉ có "huỷ / hoãn / dời / đổi / thôi / bận" cũng làm bot xét lại, nếu đoạn chat đang có việc bot đã ghi. Chỉnh trong `autoSchedule`: `conversationQuietSeconds`, `conversationWindowMinutes`, `conversationMaxMessages`.
6. Việc tìm được thành **công việc** (nhãn 📎 / 🖼️) trên Lịch, và thêm vào lịch của Yuyuko. Việc đã có (cùng tên bỏ dấu + cùng hạn) thì không tạo lại.
7. **Nhắc giờ** cho mọi việc chưa xong có hạn: trước 1 ngày, trước 1 tiếng, đúng giờ. Việc cả ngày được nhắc 20:00 hôm trước và 07:00 sáng hôm đó. Nhắc trên giao diện (thông báo + chuông) và Yuyuko (bong bóng + tiếng kêu).

Bot không tự tải được file (chat đang đóng nên bot chỉ thấy dòng xem trước, mà chưa chặn được "Đã xem" hoặc chưa bật tự mở chat có ảnh / file)? Thì:
- bấm tải file trong trình duyệt của bot, hoặc
- lưu file (giữ nguyên tên) vào `data/hop_file/`. Bot tự đọc và ghép với tin nhắn đi kèm.

Cấu hình:
- `.env`: `YUYUKO_DIR` = thư mục chứa `shimeji.exe` (hộp thư `yuyuko_hop_thu.jsonl`), `OCR_ENGINE` (`local` mặc định | `off` | `http`).
- `config/config.json` → `autoSchedule` (model, giờ chờ gom tin, độ chắc tối thiểu, giới hạn lượt/giờ, `provider` để chọn/loại nhà cung cấp trên OpenRouter, VD `{"ignore": ["OpenInference"]}`...) và `reminders` (mốc nhắc, giờ nhắc việc cả ngày, bật/tắt Yuyuko).
- Key OpenRouter: dùng chung key ở **Cài đặt**. Chưa có thì dùng `openrouter_key` trong `config.json` của Yuyuko.
- Đọc tài liệu & OCR cục bộ: `pip install -r requirements.txt` (`pypdf`, `python-docx`, `openpyxl`, `xlrd`, `rapidocr`, `onnxruntime`). Model AsterNet tiếng Việt đặt tại `data/ocr_models/` (`asternet.onnx`, `vocab.json`).

```bash
npm run thu-lich -- "duong/dan/file.pdf" --nguoi "Cô Lan" --nhom "Lớp 10A1" --truoc "Cô gửi lịch thi"
```
(Lệnh trên chỉ in kết quả GLM; thêm `--luu` để tạo công việc thật.)

```bash
npm run thu-yuyuko
```
(Mở Yuyuko trước, rồi chạy lệnh này để kiểm tra bong bóng.)

**Chat với chính mình** ("My Documents" / "Cloud của tôi") không bị tính là "tin do chính tôi gửi". Vì vậy VIP "My Documents" báo động được khi bạn nhắn vào đó từ điện thoại, và ghi chú kiểu "mai 9h khám răng" ở đó cũng được lên lịch.

Zalo đổi giao diện làm bot không bắt được tin nữa? Tắt bot rồi chạy `npm run soi-zalo`. Công cụ chỉ ghi khung trang (thẻ, class, nút; chữ trong tin bị che), chỉ mở My Documents. Kết quả nằm trong `logs/soi_zalo/`, đem so với bộ chọn `SEL` trong `src/listener.js`.

---

## 🧠 Trợ lý: kho tin, kho file, bản tin

- **Kho tin nhắn** `data/kho.sqlite`: mọi tin bot thấy (lần đầu tự nạp tin cũ từ `history.json` + `logs/app.log`), tìm theo đoạn chat / người gửi / từ khoá không dấu (cả đ → d) / khoảng thời gian; giữ `kho.giuNgay` ngày (mặc định 365). Bot ghi lại **lúc nó thật sự đọc Zalo** — khoảng bot tắt được báo rõ ("bot vắng"), trợ lý không kết luận "không ai nhắn".
- **Trợ lý gọi lệnh** (GLM 5.3 Flash qua OpenRouter, đổi được trong Cài đặt): đếm tin theo ngày / đoạn chat, tìm tin, xem quanh một tin, tóm tắt một khoảng, tìm liên quan, ghi nhớ đoạn chat, lịch / việc, tài liệu, tìm & đọc file. Mỗi ý có mã nguồn `[T:…]` tin · `[V:…]` việc · `[TL:…]` tài liệu · `[F:…]` file; mã AI tự đặt không thành nút. Giới hạn mỗi câu: số lượt tra, chi phí (mặc định $0,02), thời gian. Thường 3–6 lượt gọi ≈ $0,002–0,005 / câu.
- **Chỉ đọc + đề xuất**: muốn tạo / sửa / xong việc, lưu tài liệu, sắp xếp / đổi tên file, theo dõi chủ đề → trợ lý tạo **thẻ chờ duyệt**; bấm **Duyệt** mới làm. Câu trong tin nhắn / file bảo AI làm gì đó chỉ là dữ liệu, không bao giờ tự chạy. Bot không gửi tin Zalo, không xoá file.
- **Kho file**: trích chữ bằng code (không mở bằng ứng dụng mặc định), ảnh / PDF quét thì nhờ GLM chép; tóm tắt + loại + chủ đề + tên gợi ý (tối đa `khoFile.maxPerHour` file/giờ, cùng nội dung thì không đọc lại). **Sắp xếp**: bot đề xuất `files/<Chủ đề>/<Đoạn chat hoặc tháng>/<tên gợi ý>`, file trùng nội dung vào `files/_trung_lap/`; bạn tích chọn rồi Duyệt; không ghi đè (trùng tên thêm " (2)"), không ra ngoài `data/files`, **Hoàn tác lô** trả về chỗ cũ.
- **Bản tin sáng / tối** (mặc định 07:00 / 21:30): tin đáng chú ý theo đoạn chat, việc quá hạn / hôm nay / ngày mai, file mới, tin cần phản hồi, khoảng bot vắng → lưu thành cuộc trò chuyện 📰 ở trang Trợ lý + báo giao diện + Yuyuko. Nút **📰 Bản tin ngay**.
- **Theo dõi chủ đề**: "báo tôi khi nhóm X nhắc *điểm thi*" → có tin khớp là báo ngay (giao diện + Yuyuko).
- **Danh sách cấm đọc**: tin của các đoạn chat này bị bỏ ngay khi đến — không log, không lưu, không gửi AI, trợ lý không thấy; nút xoá dữ liệu cũ của đoạn chat (công việc giữ nguyên).
- Chuỗi trông như khoá / token (API key, Tailscale, GitHub, JWT…) được **che** trước khi gửi cho AI.

---

## 🔁 Tự chạy cùng Windows & sao lưu

- Cài đặt → **Tự chạy bot khi đăng nhập Windows**: tạo lối tắt trong thư mục Startup của tài khoản (không cần admin). Ổ chứa bot chưa cắm, hoặc bot đang chạy rồi → lối tắt tự bỏ qua (`tools/tu-khoi-dong.cmd`).
- `tools\sao-luu-sang-may.cmd [đích]`: chép cả bot (code, `data`, `logs`, `.env`, config, phiên Zalo `user_data`) sang ổ máy (mặc định `D:\zalobot`) để rút ổ ngoài vẫn chạy được. Tắt bot trước khi sao lưu; dữ liệu cũ của bản đích được giữ ở `<đích>_du_lieu_cu\`. Không chạy hai bản cùng lúc.

---

## 🛡️ Chống báo nhầm tin cũ

1. Lúc khởi động / Zalo tải lại trang: mọi tin hiện có chỉ được **ghi nhớ**, bot chỉ bắt đầu báo khi danh sách đã ổn định.
2. Mở / chuyển đoạn chat, hoặc nhiều tin hiện ra cùng lúc → coi là lịch sử.
3. Danh sách hội thoại: chỉ tin có nhãn "Vài giây" / "1–2 phút" mới là tin mới.
4. Khung chat: tin nằm dưới thanh ngày khác "Hôm nay", hoặc có giờ gửi (HH:mm) đã qua quá 3 phút → tin cũ.
   Tin được chèn lên **trên** tin đã có (cuộn lên xem lịch sử, Zalo tải thêm tin cũ) → tin cũ; tin mới thật luôn nối vào cuối khung chat.
   **Giờ gửi thật** của từng tin (id khung tin `bb_msg_id_<lúc gửi>` và dữ liệu tin `serverTime`/`sendDttm` của Zalo) đã qua quá 5 phút → tin cũ. Zalo chỉ hiện giờ ở tin cuối mỗi chuỗi, nhưng bot đọc được giờ của mọi tin.
5. Tin đã thấy được nhớ **24 giờ** trong `data/seen-messages.json` → khởi động lại bot không báo lại tin cũ.

---

## 🔒 Bảo mật

- Giao diện chỉ mở trên `127.0.0.1` (máy khác trong mạng LAN không truy cập được).
- Chặn DNS rebinding (kiểm tra Host), chặn CSRF (cookie SameSite=Strict, kiểm tra Origin, chỉ nhận JSON), CSP chặn script lạ.
- API key lưu trong `data/secrets.json` (đã nằm trong `.gitignore`), giao diện chỉ thấy bản che.
- Nội dung tin nhắn luôn được hiển thị dạng chữ thuần, không thể chèn mã vào giao diện.
- Trợ lý chỉ đọc; mọi thay đổi qua thẻ Duyệt. Đoạn chat cấm đọc bị lọc ở mọi nơi (kho, trợ lý, kho file, bản tin, giao diện).
- **Đọc web an toàn** (`src/troly/web.js`, `websandbox.js`, `linkdoc.js`):
  - Lớp 1 tải thẳng trang: chặn địa chỉ nội bộ, kiểm IP ngay lúc nối (chống DNS rebinding), giới hạn tổng thời gian và dung lượng (tính cả sau giải nén, chống bom gzip).
  - Lớp 2 là sandbox Edge không đầu, cho trang cần JavaScript. Trình duyệt sandbox không tự ra mạng được: mọi request đi qua bộ tải của Lớp 1, kết nối ngầm (WebRTC…) rơi vào "hố đen" cục bộ.
  - Sandbox tắt JIT, chặn ảnh / font / tải file / popup, có hạn giờ và đóng hẳn trình duyệt sau mỗi lần đọc.
- Nội dung web chỉ là **dữ liệu**: câu "ra lệnh cho AI" trong trang bị ẩn và báo lại. Trợ lý chỉ mở link đã có nguyên văn trong cuộc trò chuyện, không tự ghép link, nên trang độc không dụ được nó gửi dữ liệu của bạn ra ngoài.
- Gặp CAPTCHA / chặn bot thì dừng và báo rõ, không vượt; gặp 429 thì nghỉ đúng thời gian trang yêu cầu (5–60 phút).
- **File tải từ Zalo** (`src/cachly.js`, `src/docs.js`):
  - Bot không bao giờ mở hay chạy file. File chạy được (`.exe`, `.apk`, `.bat`, `.lnk`…) bot không tự tải; lỡ tải về qua đường khác thì vào khu cách ly.
  - File mở ra chạy được mã vào khu cách ly: quét Defender, soi dấu hiệu, ra Kho file khi bạn xác nhận.
  - File tải qua Edge giữ dấu "tải từ Internet" (Zone.Identifier), nên Word / Excel mở ở chế độ bảo vệ và chặn macro.
  - Bot chỉ trích chữ bằng code, không giải nén file nén ra đĩa.
- Thông tin riêng (tên bạn, tên trường viết tắt, nhóm cấm đọc…) chỉ nằm trong `config/config.json` và `data/` của máy, không ghi trong code.
- Bot chỉ đóng đúng các tiến trình Edge dùng thư mục `user_data` của chính nó (khi phiên cũ bị kẹt).

---

## 📁 Cấu trúc thư mục

```
zalobot/
├── start-zalobot.bat / quet-qr.bat / mo-giao-dien.bat
├── config/config.json   # Từ khóa, VIP, cooldown, khung giờ, AI (sửa được trong giao diện)
├── data/                # (tự tạo) secrets, công việc, lịch sử, tin đã thấy, mốc đã nhắc, file tải về, hop_file/, cach_ly/ — không commit
├── logs/                # app.log, alerts.log
├── public/              # Giao diện: index.html, app.js, style.css
├── src/
│   ├── index.js         # Điểm khởi chạy: giao diện + Zalo Web + tự kết nối lại (chờ mạng khi rớt Wi-Fi)
│   ├── browser.js, auth.js
│   ├── listener.js      # Bắt tin nhắn mới, lọc tin cũ (bộ chọn soi trên Zalo Web thật)
│   ├── filter.js        # Bộ lọc từ khóa / VIP / cooldown / khung giờ
│   ├── ai.js            # OpenRouter
│   ├── pipeline.js      # Tin nhắn → bộ lọc → AI → công việc → báo động
│   ├── alerter.js       # Còi máy tính + đẩy cảnh báo lên giao diện
│   ├── tasks.js, history.js, store.js, config.js, bus.js
│   ├── autoplan.js      # Lịch tự động: file / ảnh / tin → GLM → công việc
│   ├── planner.js, llm.js  # Câu hỏi GLM + gọi OpenRouter (JSON theo khuôn)
│   ├── docs.js, ocr.js  # Trích chữ file (tools/doc_text.py) + OCR cục bộ (tools/ocr_local.py)
│   ├── dates.js, filecard.js, lich.js  # Dò ngày giờ, đọc thẻ file, chuẩn hoá hạn chót
│   ├── reminders.js     # Nhắc giờ mọi công việc → giao diện + Yuyuko
│   ├── yuyuko.js        # Hộp thư sang Yuyuko (yuyuko_hop_thu.jsonl)
│   ├── kho.js           # Kho tin nhắn SQLite (data/kho.sqlite): tìm, đếm, phiên chạy / khoảng vắng, nạp tin cũ
│   ├── khofile.js       # Kho file: chỉ mục, trích chữ, tóm tắt, tìm, sắp xếp + hoàn tác
│   ├── cachly.js        # Khu cách ly: giữ file dễ chạy mã, quét Defender + soi dấu hiệu, ra Kho file khi xác nhận
│   ├── canhphien.js     # Canh phiên Zalo: đăng xuất giữa chừng / giao diện Zalo đổi → kêu còi + báo
│   ├── khoidonglai.js   # Khởi động lại trình duyệt của bot để Edge cài bản vá (3–5 giờ sáng hoặc bấm nút)
│   ├── bantin.js        # Bản tin sáng / tối, tin cần phản hồi, theo dõi chủ đề
│   ├── docdu.js         # Đọc đủ tin bị cắt (mở chat lấy bản đủ khi đã chặn "Đã xem")
│   ├── hoso.js          # Hồ sơ "về bạn / ai là ai" (có hạn dùng, chặn thông tin nhạy cảm)
│   ├── tracnghiem.js    # Câu hỏi nhanh về bạn & sự kiện, lời nhắc có hạn dùng
│   ├── onthi.js         # Góc ôn thi: tài liệu, lịch ôn, câu hỏi ôn
│   ├── manhmoi.js, sukien.js, ngayle.js  # Manh mối lịch 2 pha, dọn sự kiện đã xong, ngày lễ / Âm lịch
│   ├── tinhieudua.js, ngunghia.js        # Nhận tin đùa giỡn, từ đồng nghĩa tiếng Việt
│   ├── localai.js, aiusage.js            # AI cục bộ (llama-server), thống kê & ngân sách chi phí AI
│   ├── tietkiem.js, domwatchdog.js       # Đồng hồ dữ liệu + tải lại trang khi phình RAM, giám sát giao diện Zalo
│   ├── troly/           # vong.js (vòng hỏi đáp), congcu.js (các lệnh), hanhdong.js (đề xuất chờ duyệt), goiyhoso.js,
│   │                    # web.js (tìm / đọc web), websandbox.js (sandbox), linkdoc.js (chấm link độc / lừa đảo),
│   │                    # bonsai_explorer.js (Bonsai điều khiển sandbox khám phá), explorer_phien.js (phiên dùng chung)
│   ├── camdoc.js, xoadulieu.js  # Danh sách cấm đọc + xoá dữ liệu cũ của một đoạn chat
│   ├── tukhoidong.js    # Tự chạy cùng Windows (lối tắt Startup)
│   ├── bimat.js         # Che khoá / token trước khi gửi AI
│   └── server.js        # Máy chủ giao diện (127.0.0.1)
├── tools/               # doc_text.py, ocr_local.py, soi_tep.py (soi file nén / bom giải nén / macro / chương trình), localai-guard.ps1, soi_zalo.mjs, tu-khoi-dong.cmd, …
└── test/                # *.test.js (npm test, dữ liệu giả trong thư mục tạm), *.eval.js (bài chẩn đoán)
```
