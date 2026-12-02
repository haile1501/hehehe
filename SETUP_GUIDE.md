# Hướng dẫn Cài đặt & Khởi chạy Backend (`hehehe`) + Full-stack

> Xem thêm tài liệu hướng dẫn sử dụng chi tiết cho BTC & MC tại file `USER_GUIDE.md` trong repo Frontend (`hehe-fe`).

## 1. Yêu cầu môi trường
- **Node.js**: v20.x LTS (`nvm use 20`)
- **Yarn**: v1.22+
- **MongoDB**: Local (`mongodb-community`), Docker (`mongo:7`), hoặc MongoDB Atlas

## 2. Cấu hình biến môi trường (`.env`)
Tạo file `.env` tại thư mục gốc repo `be`:
```env
PORT=3000
# MongoDB Local:
MONGO_URI=mongodb://localhost:27017/dau-truong-nhi-khoa

# Hoặc MongoDB Atlas:
# MONGO_URI=mongodb+srv://<user>:<pass>@<cluster>.mongodb.net/dau-truong-nhi-khoa?retryWrites=true&w=majority
```

## 3. Setup MongoDB Local nhanh
- **macOS**: `brew install mongodb-community && brew services start mongodb-community`
- **Docker**:
  ```bash
  docker run -d --name dtnk-mongo -p 27017:27017 -v dtnk_mongo_data:/data/db mongo:7
  ```

## 4. Cài đặt, Build & Chạy Backend
```bash
yarn install

# Chạy dev (auto-reload):
yarn start:dev

# Build & chạy production (khuyên dùng khi tổ chức sự kiện):
yarn build
yarn start:prod

# Chạy unit test kiểm tra state machine & scoring:
yarn test
```

## 5. Kết nối với Frontend (`hehe-fe`)
Trong repo Frontend, tạo `.env`:
```env
VITE_API_URL=http://localhost:3000
# Nếu chạy mạng LAN cho nhiều máy thí sinh, thay localhost bằng IP LAN máy chủ (VD: http://192.168.1.50:3000)
```
Sau đó chạy Frontend:
```bash
npm install
npm run dev -- --host
```

## 6. Tổng hợp các API & Socket Events chính (v2)
- **REST `/contest/admin`**:
  - `GET /contest/admin`, `POST /contest/admin`, `GET /contest/admin/:id`, `DELETE /contest/admin/:id`
  - `POST /contest/admin/:id/clone` — Nhân bản cuộc thi (tái sử dụng / duyệt thử)
  - `POST /contest/admin/:id/reset` — Reset 3 cấp độ (`all | round | question`)
  - `POST /contest/admin/:id/navigate` — Điều hướng 2 chiều & nhảy tự do (`next | prev | jump`)
  - `POST /contest/admin/:id/timer` — Đồng hồ đồng bộ máy chủ (`start | pause | resume | reset | add`)
  - `POST /contest/admin/:id/round1-score-override` — Chỉnh điểm khiếu nại Vòng 1
  - `POST /contest/admin/:id/round2-star` — Điều khiển Ngôi sao Vòng 2 từ xa
  - `POST /contest/admin/:id/round2-scores` — Chấm điểm riêng Vòng 2
  - `POST /contest/admin/:id/round3-finalists` — Chọn 2 đội vào Chung kết Vòng 3
  - `POST /contest/admin/:id/round3-scores` — Chấm điểm từng câu Vòng 3 (2 đội) & chuyển sang BXH
  - `POST /contest/admin/:id/settings` — Cài đặt `autoStartTimer`, `autoRevealOnTimeout`, `round3ScoreMode`, `stageOverlay`
- **WebSocket (Room-scoped theo `contestId`)**:
  - Push `contest-updated` (`{ contest, serverNow, cue }`), `presence-updated` (`{ admins, stages, teams }`), `play-sound`
  - Nhận `submit`, `next`, `prev`, `jump`, `timer-control`, `round2-star`, `play-sound-admin`, `update-settings`, `reset-contest`
