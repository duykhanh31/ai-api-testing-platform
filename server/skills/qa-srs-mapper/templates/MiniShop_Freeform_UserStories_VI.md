# Tài Liệu Yêu Cầu Nghiệp Vụ Tự Do (User Stories & Gherkin Tiếng Việt — Không Mã REQ, Không Ghi Endpoint)

## Quản lý sản phẩm
1. Là khách hàng, tôi muốn xem danh sách sản phẩm đang mở bán và lọc theo mã SKU để tìm nhanh mặt hàng mong muốn.
2. Là khách hàng, tôi muốn xem chi tiết sản phẩm theo mã định danh UUID để kiểm tra đơn giá VND.

## Quản lý khách hàng & Giỏ hàng
3. Là người mua mới, tôi muốn đăng ký tài khoản khách hàng bằng họ tên và email; nếu email bị trùng hệ thống phải từ chối với mã lỗi 409.
4. Là khách hàng, tôi muốn tra cứu hồ sơ khách hàng theo mã định danh của mình.
5. Là khách hàng, tôi muốn khởi tạo giỏ hàng mới để bắt đầu chọn mua hàng hóa.
6. Là khách hàng, tôi muốn xem chi tiết giỏ hàng để biết danh sách mặt hàng và tổng tiền tạm tính.
7. Là khách hàng, tôi muốn cập nhật số lượng mặt hàng trong giỏ hàng trong khoảng từ 1 đến 99 sản phẩm.

## Đặt hàng & Hủy đơn
Kịch bản: Đặt đơn hàng từ giỏ hàng hợp lệ
Cho khách hàng đã có giỏ hàng mở chứa ít nhất 1 mặt hàng
Khi khách hàng gửi yêu cầu tạo đơn hàng mới
Thì hệ thống trả về đơn hàng đã đặt với mã 201 và tổng tiền khớp tổng từng dòng hàng.

9. Là khách hàng, tôi muốn xem chi tiết đơn hàng theo mã đơn để theo dõi trạng thái.
10. Khi đơn hàng đang ở trạng thái đã đặt, khách hàng phải được phép hủy đơn hàng; nếu bấm hủy lần thứ hai phải trả về lỗi 409.

## Khuyến mãi & Yêu cầu phi chức năng
11. Là khách hàng, tôi muốn áp mã giảm giá khuyến mãi vào giỏ hàng trước khi thanh toán đơn.
12. Mọi kết nối cơ sở dữ liệu nội bộ phải được mã hóa chuẩn TLS 1.3 ở hạ tầng máy chủ.
