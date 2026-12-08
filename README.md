# UniCycle

UniCycle là ứng dụng web mua bán và cho tặng đồ đã qua sử dụng dành cho sinh viên tại TP.HCM. Người dùng có thể tìm đồ theo trường hoặc ký túc xá, đăng tin, liên hệ người bán và theo dõi các lần chuyển giao của món đồ qua Digital Product Passport.

Đây là mã nguồn của dự án, không phải dịch vụ thanh toán: người mua và người bán tự thỏa thuận thanh toán, địa điểm và việc trao tay. Tích hợp blockchain hiện dùng Avalanche Fuji Testnet.

## Chức năng

- Tìm kiếm và lọc tin theo từ khóa, danh mục, trường, tình trạng và giá.
- Đăng bán hoặc cho tặng; quản lý tin và liên hệ qua Zalo.
- Gửi yêu cầu hẹn gặp, xác nhận bàn giao, gửi báo cáo và đánh giá sau giao dịch.
- Xác minh sinh viên và quản lý quyền riêng tư tài khoản.
- Xem lịch sử sở hữu qua Digital Product Passport; chủ mới có thể đăng bán lại món đồ.
- Trang quản trị để duyệt xác minh, xử lý báo cáo và tranh chấp.

Passport được lưu trong cơ sở dữ liệu của ứng dụng. Khi cấu hình ví và hợp đồng, một số sự kiện có thể được gửi lên Avalanche Fuji; đây là mạng thử nghiệm, không phải bằng chứng giám định chất lượng hay bảo hành món đồ.

## Công nghệ

- Next.js 16, React 19, TypeScript
- Tailwind CSS 4
- PostgreSQL, Prisma 6
- Supabase Auth
- Solidity và viem cho tích hợp Avalanche Fuji

## Chạy ở máy local

### Yêu cầu

- Node.js 20 trở lên và npm
- PostgreSQL, hoặc một project Supabase có PostgreSQL

### Cài đặt

```bash
git clone https://github.com/Tran-Thi-Bich-Hanh/UniCycle.git
cd UniCycle
npm install
```

Tạo `.env` từ `.env.example`:

```bash
cp .env.example .env
```

Trên PowerShell, dùng `Copy-Item .env.example .env`.

Điền thông tin kết nối database và Supabase trong `.env`:

- `DATABASE_URL` và `DIRECT_URL`: chuỗi kết nối PostgreSQL.
- `NEXT_PUBLIC_SUPABASE_URL` và `NEXT_PUBLIC_SUPABASE_ANON_KEY`: thông tin project Supabase.
- `SUPABASE_SERVICE_ROLE_KEY`: khóa server-side; không chia sẻ hoặc đưa lên Git.
- `NEXT_PUBLIC_APP_URL`: URL ứng dụng, thường là `http://localhost:3000` khi chạy local.

Đăng nhập Google cần cấu hình OAuth provider và URL callback trong Supabase. Để dùng Passport trên Fuji, cấu hình thêm `NEXT_PUBLIC_AVALANCHE_FUJI_RPC`, `NEXT_PUBLIC_PASSPORT_CONTRACT_ADDRESS` và `MASTER_WALLET_PRIVATE_KEY`. Chỉ dùng private key của ví testnet. Lưu ý `.env.example` hiện đặt tên biến địa chỉ hợp đồng là `NEXT_PUBLIC_UNIP_CONTRACT_ADDRESS`; mã ứng dụng đọc `NEXT_PUBLIC_PASSPORT_CONTRACT_ADDRESS`.

Tạo schema và dữ liệu mẫu:

```bash
npx prisma generate
npx prisma db push
npx prisma db seed
```

`prisma db seed` xóa dữ liệu hiện có trong các bảng do seed quản lý trước khi tạo dữ liệu mẫu. Chỉ chạy trên database local hoặc database thử nghiệm.

Khởi động ứng dụng:

```bash
npm run dev
```

Mở <http://localhost:3000>. Trang đăng nhập có các nút đăng nhập nhanh cho tài khoản mẫu.

## Lệnh thường dùng

```bash
npm run lint
npm run build
npm start
```

`npm run build` tạo Prisma Client trước khi build ứng dụng. Repo hiện không khai báo script kiểm thử tự động.

## Cấu trúc chính

```text
app/          Trang và API routes
components/   Thành phần giao diện theo chức năng
contracts/    Smart contract và hướng dẫn deploy
docs/         Tài liệu yêu cầu, nghiệp vụ và kiến trúc
lib/          Xác thực, dữ liệu, tiện ích và tích hợp blockchain
prisma/       Schema và dữ liệu mẫu
public/       Hình ảnh và tài nguyên tĩnh
```

## Tài liệu

- [Tổng quan dự án](./docs/project-overview.md)
- [Yêu cầu](./docs/requirements.md)
- [Quy tắc nghiệp vụ](./docs/business-rules.md)
- [Luồng người dùng](./docs/user-flow.md)
- [Kiến trúc hệ thống](./docs/architecture.md)
- [Thiết kế hệ thống](./docs/system-design.md)
- [Kiến trúc kỹ thuật](./docs/technical-architecture.md)
- [Digital Product Passport và blockchain](./docs/blockchain-passport.md)
- [Thiết kế UI/UX](./docs/ui-ux.md)
- [Hướng dẫn deploy contract](./contracts/DEPLOY_GUIDE.md)

## Giấy phép

Xem [LICENSE](./LICENSE).
