# Giao việc và duyệt nhãn

## Thiết lập lần đầu

1. Admin mở **Quản lý người dùng**, chọn một người gán nhãn và cấp vai trò **Reviewer** cho người duyệt. Cấp quyền cho cả hai trên các phần ảnh cần làm trong cùng dự án. Sau khi đổi vai trò, đăng nhập lại để cập nhật menu.
2. Vào **Tổng quan** (`/overview`), mở dự án rồi chọn **Giao việc**. Chọn Classification hoặc Segmentation, nhập tên và chọn hai người khác nhau. Có thể chỉ định Admin làm người duyệt.
3. Khi giao từ dự án, hệ thống chốt danh sách ảnh mà cả hai người đều được truy cập tại thời điểm giao. Ảnh tải lên sau đó không tự thêm vào công việc. Để giao một nhóm cụ thể, chọn ảnh cùng dự án ở **Quản lý ảnh** rồi bấm **Giao việc**.

Đường dẫn `/dashboard` vẫn mở trang Upload ảnh của Admin. Mỗi dự án có trang riêng ở `/projects/:projectId`.

## Gán nhãn

- Vào **Công việc của tôi** (`/my-work`), mở công việc và chọn **Mở ảnh**. Khi đi từ đây, trình gán nhãn lọc theo nhóm ảnh của công việc. Nếu sao chép URL sang tab khác, liên kết giữ dự án, ảnh và chế độ. Để giữ bộ lọc công việc, hãy mở lại từ danh sách công việc.
- **Quản lý ảnh** cũng có đường dẫn mở trực tiếp từng ảnh theo từng chế độ. Nháp Segmentation cá nhân chỉ hiển thị trong trình duyệt đã lưu nháp.
- Lưu trên máy chủ trước khi gửi duyệt. Classification cần có nhãn. Segmentation cần có mask hợp lệ hoặc được xác nhận âm tính. Nháp cục bộ và ảnh chưa gán không được tính hoàn thành. Kết quả đã lưu từ trước của người được giao vẫn được tính.
- Quay lại **Công việc của tôi**, mở công việc và chọn **Gửi duyệt** sau khi hoàn thành tất cả ảnh.

## Kiểm tra và trả lại

- Reviewer được chỉ định hoặc Admin mở công việc đã gửi để xem ảnh và nhãn. Người gán không được tự duyệt công việc của mình. Reviewer chỉ có quyền duyệt Segmentation trong các phần ảnh được cấp quyền.
- Chọn **Duyệt công việc** hoặc nhập ghi chú rồi chọn **Yêu cầu sửa**. Người gán sửa, lưu và gửi lại. Nếu dữ liệu đã thay đổi sau khi gửi, hệ thống yêu cầu gửi lại trước khi duyệt.
- Khi ảnh bị xóa hoặc quyền thay đổi khiến công việc bị chặn, Admin kiểm tra lại quyền và danh sách ảnh. Có thể hủy công việc và giao lại.
- **Duyệt công việc** chỉ xác nhận phần việc của người gán. Để xuất bản mask chính thức, vào **Duyệt Segmentation**, kiểm tra, lưu và duyệt Final Mask trước khi xuất.

## Đọc số liệu

Trên **Tổng quan**, Admin thấy số ảnh có ít nhất một người hoàn thành theo từng chế độ. Những người khác thấy tiến độ cá nhân trong phạm vi được cấp quyền. Số ảnh đã gán và số công việc đã duyệt được tính riêng.

## Nhật ký hoạt động

Admin vào **Nhật ký hoạt động** (`/activity`). Bấm vào một dòng để xem chi tiết, gồm mã đối tượng, người thực hiện, nguồn và thay đổi nếu có. Mở **Hoạt động người dùng hôm nay** rồi chọn một người để lọc nhanh. Bộ lọc áp dụng cho bảng sự kiện. Các thẻ tổng quan luôn tính toàn hệ thống theo giờ Việt Nam.

- **Online** nghĩa là có tín hiệu từ tab đang hiển thị trong 2 phút qua và chưa ghi nhận đăng xuất. Tín hiệu gửi mỗi phút. Nhiều tab của một tài khoản trong cùng phút chỉ tính một lần. Đây là ước tính thời gian hiển thị trang. Không dùng số phút này để chấm công.
- **Ảnh đã gán hôm nay** đếm mã ảnh khác nhau có lần lưu phân lớp hoặc bản gán vùng hoàn thành, gồm cả âm tính. Một ảnh được nhiều người sửa trong ngày chỉ được đếm một lần. Xóa nhãn về sau vẫn giữ sự kiện đã xảy ra.
- **Lỗi hôm nay** gồm phản hồi HTTP lỗi trên API nghiệp vụ đã xác thực và các lỗi do trình duyệt báo về. Trình duyệt có thể mất kết nối trước khi gửi báo cáo. Rời trang cũng có thể do tải lại trang.
- MongoDB tự dọn sự kiện sau khoảng 90 ngày và dữ liệu tín hiệu sau khoảng 3 ngày. Nhật ký bắt đầu khi triển khai phiên bản mới. Tệp đăng nhập cũ vẫn được giữ riêng.
- Nhật ký có tên tài khoản, mã ảnh và nhãn Classification trước/sau. Không đưa thông tin định danh bệnh nhân vào tên nhãn. Không lưu nội dung ảnh, nét vẽ, mật khẩu hoặc token trong nhật ký. Nếu ghi nhật ký gặp lỗi, hệ thống giữ kết quả gán nhãn và cảnh báo trong log backend.

Trên máy tính, bấm mũi tên cạnh logo để chuyển giữa menu đầy đủ và dãy biểu tượng. Lựa chọn được nhớ khi chuyển trang hoặc tải lại trong cùng tab. Chế độ **Tập trung** của Segmentation vẫn ẩn menu tạm thời.
