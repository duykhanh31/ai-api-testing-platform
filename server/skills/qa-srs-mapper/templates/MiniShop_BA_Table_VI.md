# Tài Liệu Đặc Tả Yêu Cầu Nghiệp Vụ (Dạng Bảng BA Tiếng Việt) — Mini Shop V1

Tài liệu này dùng để kiểm thử tính năng **Upload file SRS dạng bảng Markdown (`.md`)** của BA ở Tab 1 (**SRS ↔ Swagger Mapping**). Bộ phân tích Rule-based đọc trực tiếp từng dòng bảng mà không tốn token AI.

| Mã REQ | Phân hệ | Endpoint | Quy tắc nghiệp vụ bắt buộc |
| :--- | :--- | :--- | :--- |
| REQ-BA-001 | Danh mục sản phẩm | GET /api/v1/products | Trả về danh sách sản phẩm đang mở bán, hỗ trợ lọc chính xác theo tham số query `sku` (tối đa 40 ký tự). |
| REQ-BA-002 | Danh mục sản phẩm | GET /api/v1/products/{productId} | Trả về chi tiết sản phẩm theo UUID; trả `404` nếu không tồn tại và `422` nếu sai định dạng UUID. |
| REQ-BA-003 | Khách hàng | POST /api/v1/customers | Đăng ký khách hàng mới với `name` (1..100 ký tự) và `email` duy nhất; trùng email phải chặn bằng `409 Conflict`. |
| REQ-BA-004 | Khách hàng | GET /api/v1/customers/{customerId} | Tra cứu hồ sơ khách hàng theo `customerId`. |
| REQ-BA-005 | Giỏ hàng | POST /api/v1/carts | Khởi tạo giỏ hàng mới ở trạng thái `OPEN` với `totalAmount = 0` cho khách hàng hợp lệ. |
| REQ-BA-006 | Giỏ hàng | GET /api/v1/carts/{cartId} | Xem trạng thái giỏ hàng, danh sách mặt hàng và tổng tiền tạm tính. |
| REQ-BA-007 | Giỏ hàng | PUT /api/v1/carts/{cartId}/items/{productId} | Cập nhật số lượng sản phẩm trong khoảng `[1..99]`, đảm bảo tính lũy đẳng khi gọi lặp lại và chặn `409` nếu giỏ đã tạo đơn. |
| REQ-BA-008 | Đơn hàng | POST /api/v1/orders | Đặt đơn hàng từ giỏ `OPEN` khác rỗng (`201`), đảm bảo `totalAmount = tổng(quantity * unitPrice)` và chặn giỏ rỗng (`409`). |
| REQ-BA-009 | Đơn hàng | GET /api/v1/orders/{orderId} | Xem chi tiết đơn hàng đã đặt cùng đơn giá chốt tại thời điểm mua. |
| REQ-BA-010 | Đơn hàng | POST /api/v1/orders/{orderId}/cancel | Hủy đơn hàng đang ở trạng thái `PLACED`; gọi hủy lần thứ hai phải trả `409 Conflict`. |
| REQ-BA-011 | Khuyến mãi | POST /api/v1/coupons/apply | Cho phép khách hàng áp mã giảm giá hợp lệ vào giỏ hàng `OPEN` trước khi đặt đơn (kiểm thử phát hiện `MISSING_API`). |
| REQ-BA-012 | Thanh toán | POST /api/v1/orders/{orderId}/pay | Thanh toán trực tuyến cho đơn hàng đã tạo qua cổng VNPay/MoMo (kiểm thử phát hiện `MISSING_API` thứ 2). |
