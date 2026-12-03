# GrandSoniq — Xác nhận email bằng mã 6 số

Backend gồm hai Vercel Functions TypeScript ở `api/`. Vercel xử lý yêu cầu, Firestore giữ trạng thái xác nhận giữa các lần gọi và Gmail SMTP gửi mã. Các thành viên kiểm thử có thể dùng chung một URL HTTPS.

## 1. Cài đặt

Vercel đã ngừng hỗ trợ Node.js 20 cho lần triển khai mới. Backend dùng **Node.js 22** để chạy được khi tạo project Vercel. [Thông báo của Vercel](https://vercel.com/changelog/node-js-20-is-being-deprecated)

Chạy trong PowerShell từ thư mục gốc GrandSoniq.

```powershell
Set-Location backend/email-verification
npm.cmd ci
Copy-Item .env.example .env.local
```

Điền các giá trị thật vào `.env.local`. Tệp này đã được đưa vào `.gitignore`.

## 2. Lấy thông tin Firebase và Gmail

1. Mở **Firebase Console → GrandSoniq → Project settings → Service accounts → Firebase Admin SDK → Generate new private key**. Từ JSON tải về, lấy `project_id`, `client_email` và `private_key`. Giữ JSON bên ngoài repo. Nếu tổ chức chặn tạo khóa hoặc bạn không thấy mục này, nhờ quản trị viên Firebase/Google Cloud cấp thông tin cho backend. Tài khoản dịch vụ cần quyền đọc và ghi Firestore, có thể dùng vai trò **Cloud Datastore User** (`roles/datastore.user`) cho một tài khoản dịch vụ chuyên dụng. [Firebase Admin SDK](https://firebase.google.com/docs/admin/setup) · [Firestore IAM](https://cloud.google.com/firestore/docs/security/iam)
2. Dùng Gmail dành cho việc gửi email của nhóm. Bật **Xác minh 2 bước** trong Tài khoản Google, mở **Mật khẩu ứng dụng**, tạo mật khẩu cho GrandSoniq rồi lưu mật khẩu 16 ký tự, bỏ khoảng trắng khi nhập biến. Một số tài khoản do tổ chức quản lý hoặc dùng chế độ bảo vệ nâng cao có thể không có lựa chọn này. [Mật khẩu ứng dụng của Google](https://support.google.com/accounts/answer/185833)
3. Tạo khóa HMAC riêng và dùng chung giá trị đó giữa các instance của cùng một môi trường. Chạy lệnh dưới đây một lần rồi lưu kết quả trực tiếp vào biến môi trường. Thay khóa sẽ làm mã đang chờ xác nhận mất hiệu lực.

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

| Biến | Giá trị |
| --- | --- |
| `FIREBASE_PROJECT_ID` | `project_id` của dự án Firebase mà app đăng nhập vào, ví dụ `grandsoniq` |
| `FIREBASE_CLIENT_EMAIL` | `client_email` của tài khoản dịch vụ Firebase |
| `FIREBASE_PRIVATE_KEY` | Giá trị `private_key`. Backend chấp nhận xuống dòng thật hoặc chuỗi `\n` |
| `GMAIL_USER` | Gmail dùng để gửi mã |
| `GMAIL_APP_PASSWORD` | Mật khẩu ứng dụng của Gmail gửi |
| `CODE_HASH_SECRET` | Khóa HMAC tạo ở bước 3, tối thiểu 32 byte |
| `MAIL_FROM_NAME` | Tùy chọn, mặc định `GrandSoniq` |

## 3. Chạy ở máy và triển khai Vercel

1. Khi chạy ở máy, đứng trong thư mục `backend/email-verification` và chạy `npx.cmd vercel dev`. Đăng nhập Vercel nếu CLI yêu cầu và liên kết thư mục với project backend. Nếu chưa có project, tạo bằng quy trình import bên dưới. Mặc định URL chạy ở máy là `http://localhost:3000`. [Vercel Dev](https://vercel.com/docs/cli/dev) · [Biến môi trường Vercel](https://vercel.com/docs/environment-variables)
2. Đưa thư mục backend lên nhánh GitHub của nhóm. Trong Vercel chọn **Add New → Project**, import repo GrandSoniq và chọn **Root Directory** là `backend/email-verification`. Chọn **Framework Preset** là **Other** và **Node.js Version** là **22.x**. Giữ lệnh cài đặt mặc định, để trống **Build Command** và **Output Directory**.
3. Trước khi bấm **Deploy**, nhập các biến trong bảng ở **Environment Variables**. Chọn môi trường **Production** cho URL chính, **Preview** nếu cần test nhánh, và **Development** nếu muốn `vercel dev` lấy cấu hình từ Vercel. Khi sửa biến Vercel, triển khai lại để phiên bản mới nhận giá trị.
4. Dùng URL HTTPS của deployment để chạy thử hai API. Backend kết nối `smtp.gmail.com` qua TLS cổng 465 và chờ SMTP chấp nhận thư trước khi phản hồi thành công. [SMTP trên Vercel Functions](https://vercel.com/kb/guide/serverless-functions-and-smtp)

## 4. Ghép Firestore Security Rules

`firestore.rules` là mẫu để rà soát trước khi ghép vào rules của dự án. Tệp chỉ chứa quyền liên quan đến xác nhận email. Triển khai nguyên tệp này lên dự án dùng chung sẽ làm các collection khác bị từ chối.

- Giữ hai collection `emailVerifications` và `emailVerificationLimits` dành riêng cho Admin SDK.
- Chỉ tài khoản sở hữu `users/{uid}` được đọc hồ sơ của mình. Khi tạo hồ sơ, từ chối client nếu dữ liệu có `emailVerified` hoặc `emailVerifiedAt`. Khi cập nhật, từ chối nếu client thay đổi hoặc xóa một trong hai trường. Rules mẫu cũng giữ nguyên email sau xác nhận và chặn xóa cả document từ client.
- Ghép các điều kiện vào mọi rule `allow` có thể khớp cùng đường dẫn. Firestore cấp quyền nếu bất kỳ rule khớp nào cho phép, kể cả khi một rule khác ghi `if false`. Rà lại rule dùng wildcard và các luồng hiện có như cập nhật hồ sơ. [Điều kiện cho các trường Firestore](https://firebase.google.com/docs/firestore/security/rules-fields) · [Cách rules chồng lấp hoạt động](https://firebase.google.com/docs/rules/rules-behavior)

<details>
<summary>Rà soát tĩnh rules mẫu</summary>

```json
{
  "score": 4,
  "summary": "Chấm trong phạm vi OTP. Bản mẫu chặn client truy cập tài liệu OTP và tự thay đổi trạng thái xác nhận.",
  "findings": [
    {
      "check": "Giới hạn dữ liệu hồ sơ",
      "severity": "minor",
      "issue": "Bản mẫu chỉ kiểm tra UID và email, nên các mảng và trường hồ sơ hiện có cần quy tắc riêng.",
      "recommendation": "Giữ xác thực kiểu và kích thước của các trường hồ sơ khi ghép vào rules dự án."
    }
  ]
}
```

</details>

## Test nhanh

Chạy `npm.cmd run typecheck` và `npm.cmd test`. Test tự động dùng dữ liệu trong bộ nhớ để kiểm tra hành vi transaction và phản hồi HTTP, không gửi email thật.

Để kiểm thử đầu cuối, dùng một tài khoản Firebase Auth thuộc dự án GrandSoniq, có địa chỉ Gmail bạn đọc được và chưa được xác nhận trong `users/{uid}`. Với tài khoản đăng nhập Google, lấy **Firebase ID token** từ kết quả `getIdToken(true)` trên `FirebaseUser` đã đăng nhập bằng debugger. Giữ token trong phiên thử nghiệm, không thêm log cho token.

Nếu Email/Password đã được bật và tài khoản thử nghiệm có mật khẩu, có thể lấy token trực tiếp bằng PowerShell. Lấy Web API Key từ **Firebase Console → Project settings → General**. [Firebase Auth REST API](https://firebase.google.com/docs/reference/rest/auth/#section-sign-in-email-password)

```powershell
$apiKey = Read-Host 'Firebase Web API Key'
$testEmail = Read-Host 'Email tai khoan test'
$testPassword = Read-Host 'Mat khau tai khoan test' -AsSecureString
$idToken = (Invoke-RestMethod -Method Post `
    -Uri "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=$apiKey" `
    -ContentType 'application/json' `
    -Body (@{
        email = $testEmail
        password = [System.Net.NetworkCredential]::new('', $testPassword).Password
        returnSecureToken = $true
    } | ConvertTo-Json -Compress)).idToken
Remove-Variable testPassword
```

Nếu đã lấy token bằng debugger, đặt giá trị vào `$idToken` bằng lệnh `$idToken = Read-Host 'Firebase ID token'`. Chạy hai lệnh sau, nhập mã thật nhận được trong Gmail ở lệnh thứ hai. Khi test Vercel, thay `$baseUrl` bằng URL HTTPS của deployment.

```powershell
$baseUrl = 'http://localhost:3000'
curl.exe -i -X POST "$baseUrl/api/send-code" -H "Authorization: Bearer $idToken"

$otp = Read-Host 'Ma 6 so trong email'
@{ code = $otp } | ConvertTo-Json -Compress | curl.exe -i -X POST "$baseUrl/api/verify-code" `
    -H "Authorization: Bearer $idToken" -H "Content-Type: application/json" --data-binary "@-"
Remove-Variable idToken, otp
```

API gửi mã trả `200 {"ok":true,"expiresInSeconds":600,"resendAfterSeconds":60}`. API xác nhận trả `200 {"ok":true}`. Trong Firestore, kiểm tra `users/{uid}.emailVerified`, `emailVerifiedAt` và `email`, cùng với việc tài liệu `emailVerifications/{uid}` đã bị xóa. Gọi xác nhận lần nữa sẽ nhận `CODE_NOT_FOUND`.

## Cách gọi từ Android

1. Sau khi đăng nhập, lấy token qua `FirebaseUser.getIdToken(true)` và gửi `Authorization: Bearer <Firebase ID token>` trong cả hai yêu cầu.
2. Gọi `POST /api/send-code` với body trống. Sau khi thành công, mở ô nhập mã và dùng `resendAfterSeconds` để hiển thị thời gian chờ.
3. Gọi `POST /api/verify-code` với `Content-Type: application/json` và `{ "code": "012345" }`. Giữ mã ở dạng chuỗi để bảo toàn số 0 đầu. Khi `ok: true`, app có thể đọc lại `users/{uid}` hoặc tiếp tục sang bước kế tiếp.

Lỗi API có dạng `{ "ok": false, "error": "<MA_LOI>", "message": "<mô tả tiếng Việt>" }`.

| HTTP | Mã lỗi | Xử lý trên app |
| --- | --- | --- |
| 400 | `INVALID_FORMAT` | Yêu cầu người dùng nhập đủ 6 chữ số. |
| 400 | `CODE_NOT_FOUND` | Chưa có mã dùng được. Cho yêu cầu gửi mã. |
| 400 | `CODE_EXPIRED` | Mã đã hết hạn. Cho yêu cầu mã mới. |
| 400 | `INVALID_CODE` | Hiển thị `attemptsLeft`. Khi bằng 0, hướng dẫn gửi mã mới. |
| 400 | `ALREADY_VERIFIED` | Email đã được xác nhận, cho đi tiếp. |
| 401 | `UNAUTHENTICATED` | Làm mới Firebase ID token hoặc yêu cầu đăng nhập lại bằng tài khoản có email. |
| 405 | `METHOD_NOT_ALLOWED` | Sửa yêu cầu để dùng `POST`. |
| 429 | `RATE_LIMITED` | Đếm ngược theo `retryAfterSeconds` trước khi cho gửi lại. |
| 429 | `TOO_MANY_ATTEMPTS` | Mở lựa chọn xin mã mới theo thời gian chờ gửi. |
| 500 | `EMAIL_SEND_FAILED` | Báo gửi thư thất bại và cho thử lại. |
| 500 | `INTERNAL_ERROR` | Báo lỗi hệ thống và cho thử lại sau. |

## Hành vi lưu dữ liệu

- `users/{uid}.emailVerified` là trạng thái xác nhận trong GrandSoniq. Claim `email_verified` có sẵn trong Firebase Auth sau khi đăng nhập Google là trạng thái riêng của nhà cung cấp. Backend lấy địa chỉ nhận từ Firebase ID token và dùng cơ sở dữ liệu `(default)`.
- Mã dạng HMAC được lưu tại `emailVerifications/{uid}`. Mã có hiệu lực 10 phút kể từ khi SMTP chấp nhận. Việc xác nhận thành công hoặc phát hiện mã đã hết hạn sẽ xóa tài liệu này. Lịch sử tối đa 5 lần gửi trong 60 phút trượt nằm tại `emailVerificationLimits/{uid}`, nên xóa mã không làm mới hạn mức.
- Lần gửi mới thay thế mã cũ. Nếu SMTP báo lỗi, backend xóa mã mới và nhả lượt gửi đang giữ. Nếu instance dừng hoặc Firestore chưa xác nhận được kết quả SMTP, backend giữ lượt tạm tối đa 120 giây và tính thận trọng lần gửi chưa rõ kết quả vào hạn mức. Mã đang chờ trạng thái gửi chưa dùng để xác nhận được.
# SendMail
