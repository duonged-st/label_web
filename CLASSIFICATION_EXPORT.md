# CSV Classification theo ảnh và nhãn

Tải tại **Thống kê → Classification → Xuất dữ liệu CSV**. Mỗi dòng là một cặp ảnh–nhãn, với số liệu tự tính từ bản gán đã lưu lúc tải file.

| Cột | Ý nghĩa |
|---|---|
| `image` | Tên ảnh gốc, không thêm UUID lưu trữ |
| `label` | Nhãn đã được chọn cho ảnh |
| `image_id` | ID ảnh, phân biệt hai ảnh trùng tên |
| `image_annotator_count` | Tổng số tài khoản đã gán ít nhất một nhãn cho ảnh |
| `label_annotator_count` | Số tài khoản chọn nhãn ở dòng đó trên ảnh |
| `label_vote_percent` | `label_annotator_count / image_annotator_count × 100`, làm tròn một chữ số thập phân |
| Các cột tên người dùng | `x` nếu tài khoản đã chọn nhãn đó, để trống nếu chưa chọn |

Ví dụ ảnh có ba người gán: An chọn U + Viêm, Bình chọn U, Chi chọn Viêm. File có hai dòng cho ảnh này, mỗi dòng có tổng 3 người, 2 người chọn nhãn và tỷ lệ 66,7%.

- Đếm theo ID tài khoản; một người chỉ tính một lần cho mỗi nhãn trên mỗi ảnh. Nhiều nhãn có thể cùng được chọn nên tổng tỷ lệ các nhãn có thể vượt 100%.
- Tổng người gán ảnh lặp lại ở từng dòng nhãn; không cộng cột này qua các nhãn để tính số người của ảnh.
- Mỗi người chỉ dùng bản gán hiện tại; file không phải lịch sử các lần lưu. Tài khoản đã xóa vẫn được tính bằng ID của bản gán, với tên thay thế trong cột người dùng.
- Chỉ xuất ảnh có nhãn và còn thuộc dataset. Ảnh đang xóa và bản gán mồ côi không nằm trong file.
- File UTF-8 có BOM để Excel đọc tiếng Việt; dấu phẩy, dấu nháy và xuống dòng được escape theo CSV. Nội dung có thể bị Excel hiểu là công thức được thêm dấu nháy đơn để giữ dạng văn bản.

CSV theo từng người dùng và xuất dữ liệu Segmentation giữ định dạng riêng hiện có.
