# Kịch Bản Trình Bày Trọng Tâm (9 Slides) & Bảng Phản Biện Mentor — API TestBench

> **Mục tiêu cải tổ Slide (theo góp ý của Mentor):** Rút gọn từ **21 slides** (trình bày dàn trải theo từng thành viên) xuống đúng **9 slides cốt lõi (~10–12 phút, gồm 5 phút Live Demo)**, tập trung trực diện vào **quy trình SDLC thực tế**, **Rule-based ISTQB + Role-bounded `SKILL.md`** và **ánh xạ toán học tường minh của `Precision / Recall / F1`**.

---

## Tổng Quan Cấu Trúc 9 Slides

| Slide | Tiêu đề Slide | Thời lượng | Trọng tâm giải quyết nhận xét Mentor |
| :---: | :--- | :---: | :--- |
| **1** | Bài Toán SDLC: Khoảng Trống Giữa `SRS` (BA) & `Swagger` (Dev) | 1.0 phút | Đầu vào chuẩn SDLC phải bắt đầu từ **SRS + Swagger**, không chỉ tin vào Swagger đơn lẻ. |
| **2** | Kiến Trúc **Rule-Based Core + 5 Role-Bounded `SKILL.md`** | 1.5 phút | Đưa AI vào khuôn khổ Rule-based; mỗi tác vụ AI đóng đúng 1 vai trò QA con người. |
| **3** | Đối Chiếu `SRS ↔ Swagger` (RTM) & Bắt Sống Lỗi Nghiệp Vụ `+1 VND` | 1.5 phút | Ma trận RTM (`COVERED`, `RULE_GAP`, `MISSING_API`), duyệt `DRAFT → APPROVED` và bù test nghiệp vụ. |
| **4** | Kỹ Thuật Kiểm Thử **ISTQB Rule-Based** & Độ Phủ Định Lượng `X/Y` | 1.0 phút | Khắc phục triệt để tình trạng thiếu/lệch số lượng test case khi dùng model AI miễn phí. |
| **5** | Thực Thi Playwright Thực Tế & Tải `.spec.ts` Bảo Trì Tại Local | 1.0 phút | Giao diện gom theo từng API + tải file `.spec.ts` độc lập / gói API Mini-ZIP chạy trên VS Code. |
| **6** | **Kịch Bản Live Demo 5 Phút** (End-to-End Trên Platform) | 5.0 phút | Demo trực tiếp 4 bước khép kín từ SRS → ISTQB Studio → Playwright Local → V1↔V2 Regression. |
| **7** | Phân Tích Tác Động Hồi Quy `V1 → V2`: Trực Tiếp vs Bắc Cầu (DAG) | 1.0 phút | Giải thích cách hệ thống bắt được ca gãy dây chuyền (`SETUP_ERROR`) dù endpoint đích không đổi. |
| **8** | **Ánh Xạ Toán Học `Precision / Recall / F1`** & `Detected/Missed Changes` | 1.5 phút | Đối chiếu 1-1 từng con số trên Slide & Platform (`5/5 Changes`, `TP=4, FP=1, FN=0, TN=1`). |
| **9** | Giới Hạn Trung Thực & Giá Trị Ứng Dụng Thực Tiễn | 0.5 phút | Tổng kết phạm vi Rule-based vs AI, chi phí 0-token fallback và hướng mở rộng CI/CD. |

---

## Nội Dung Chi Tiết Từng Slide

### Slide 1 — Bài Toán SDLC: Tại Sao Chỉ Dựa Vào Swagger Là Chưa Đủ?
- **Bối cảnh thực tế trong SDLC:**
  - **SRS (Software Requirements Specification):** Nguồn chân lý nghiệp vụ do BA/Product định nghĩa.
  - **Swagger / OpenAPI:** Hợp đồng kỹ thuật là *output của Developer* sau khi hiện thực hóa SRS.
- **3 rủi ro nếu chỉ sinh test từ Swagger:**
  1. **Missing API:** SRS yêu cầu nghiệp vụ nhưng Dev quên hoặc chưa code endpoint (`POST /api/v1/coupons/apply`).
  2. **Business Rule Gap:** Endpoint có trong Swagger nhưng JSON Schema chỉ mô tả kiểu dữ liệu (`totalAmount > 0`), bỏ lọt bất biến tài chính (`totalAmount = Σ quantity × unitPrice`) hoặc luật khóa trạng thái (`409 Checked-out Cart`).
  3. **LLM Tự Do (Unbounded AI):** Giao toàn quyền cho model free tự nghĩ test case dẫn đến số lượng ít (36 cases / 10 API), thiếu biên ISTQB và ảo giác trường dữ liệu.
- **Thông điệp chính:** `API TestBench` kiểm chứng khép kín cả hai chiều: **`SRS ↔ Swagger` (Nghiệp vụ)** và **`Swagger ↔ Running Server` (Thực thi)**.

---

### Slide 2 — Kiến Trúc Tổng Thể: Rule-Based Core + 5 Role-Bounded `SKILL.md`

```mermaid
flowchart LR
  SRS["SRS Chuẩn (IEEE-830)"] --> RTM["1. SRS <-> Swagger RTM (DRAFT -> APPROVED)"]
  OAS["Swagger / OpenAPI"] --> RTM
  RTM --> ISTQB["2a. ISTQB Rule Engine (EP / BVA / DT / ST / EG)"]
  RTM --> Skills["2b. 5 Role SKILL.md (Bounded AI)"]
  ISTQB --> Gate["Ajv + ResponseRules + DAG Gate"]
  Skills --> Gate
  Gate --> PW["3. Playwright CLI + Local .spec.ts / API ZIP"]
  PW --> Reg["4. V1->V2 Regression (Missed Changes + TP/FP/FN/TN)"]
```

- **Nguyên tắc thiết kế cốt lõi:** **Rule-based nắm quyền quyết định**; AI chỉ hoạt động bên trong khuôn khổ của 5 file `SKILL.md` đóng vai trò chuyên viên QA:
  1. `qa-srs-mapper/SKILL.md` *(QA Business Analyst)*: Trích xuất `REQ-ID` từ văn bản thô sang danh mục yêu cầu chuẩn.
  2. `qa-test-data-engineer/SKILL.md` *(QA Data Engineer)*: Tinh chỉnh dữ liệu mẫu thực tế cho Dynamic Recipe (không được phá kiểu dữ liệu schema).
  3. `qa-testcase-generator/SKILL.md` *(QA Test Engineer)*: Bổ sung ca kiểm thử ngữ nghĩa *sau khi* bộ Rule ISTQB đã sinh đủ khung chuẩn.
  4. `qa-senior-reviewer/SKILL.md` *(QA Senior Reviewer)*: Rà soát trùng lặp, lỗ hổng biên ISTQB, độ phủ SRS và chấm điểm chất lượng bộ test.
  5. `qa-expert-impact/SKILL.md` *(QA Expert Regression Analyst)*: Đưa khuyến nghị phát hành và ca cần kiểm tra bổ sung từ báo cáo diff V1↔V2 (tuyệt đối không được ghi đè số liệu `TP/FP/FN/TN`).
- **Cơ chế khóa kỷ luật AI:** Mỗi `SKILL.md` bắt buộc đủ 5 mục (`Role`, `Input Contract`, `Mandatory Rules`, `Hard Prohibitions`, `Strict Output Schema`), băm `SHA-256` vào cache key và kiểm duyệt đầu ra qua `Ajv`.

---

### Slide 3 — Đối Chiếu `SRS ↔ Swagger` (RTM) & Minh Chứng Bắt Lỗi `+1 VND`
- **Đầu vào chuẩn hóa:** Tài liệu `MiniShop_SRS_v1.md` gồm **13 yêu cầu nghiệp vụ (`REQ-MS-001` → `REQ-MS-013`)** đối chiếu với `Mini Shop OpenAPI V1` (**10 APIs**).
- **Kết quả phân tích RTM tự động trên Platform:**

| Phân loại RTM | Số lượng | Ví dụ thực tế trên Mini Shop V1 | Hành động trên Platform |
| :--- | :---: | :--- | :--- |
| **`COVERED`** | **10 / 13** | `listProducts`, `createCustomer`, `createCart`, `cancelOrder`... | Đã có API và bộ test ISTQB cơ sở. |
| **`RULE_GAP`** | **2 / 13** | **`REQ-MS-008B`**: `lineTotal = qty × price` & `totalAmount = Σ lineTotal`<br>**`REQ-MS-007B`**: Sửa giỏ hàng đã `createOrder` phải trả `409 Conflict` | Duyệt `Approve RTM` → Bấm **1-click Generate Gap Tests**. |
| **`MISSING_API`** | **1 / 13** | **`REQ-MS-011`**: Áp mã giảm giá `POST /api/v1/coupons/apply` | Cảnh báo đỏ trả về cho Developer bổ sung API. |

- **Bằng chứng thực nghiệm đắt giá:**
  - Khi server Mini Shop cố tình cộng sai **`+1 VND`** (`2 × 120.000 = 240.001` thay vì `240.000`), bộ **72/72 test từ Swagger thuần đều PASS (bỏ lọt)** vì Swagger chỉ khai báo `totalAmount > 0`.
  - Ngay sau khi nạp SRS và sinh bài test bù `REQ-MS-008B` (`PRODUCT_EQUALS` + `SUM_EQUALS`), Playwright **bắt sống lỗi `FAIL` 100%**.
  - Độ phủ quy tắc nghiệp vụ tăng từ **`10/13 (76.9%)` → `12/13 (92.3%)`** (1 mục còn lại chính là API Coupon Dev chưa viết).

---

### Slide 4 — Kỹ Thuật Kiểm Thử ISTQB Rule-Based & Độ Phủ Định Lượng `X/Y`
- **Giải quyết triệt để bài toán "10 API chỉ có 36 test cases":** Không để LLM tự quyết số lượng; bộ máy tất định quét AST của OpenAPI và áp dụng **5 kỹ thuật ISTQB chuẩn**:

| Kỹ thuật ISTQB | Quy tắc sinh tự động (Rule-Based Obligations) | Mã nhãn trên UI |
| :--- | :--- | :---: |
| **Equivalence Partitioning** | Phân vùng hợp lệ chuẩn, tham số query tùy chọn, sai định dạng `email`/`uuid`, giá trị ngoài tập `enum`. | `[EP]` |
| **Boundary Value Analysis** | Biên số `min`, `min - 1`, `max`, `max + 1`; biên độ dài chuỗi `minLength - 1`, `maxLength + 1`, biên `minLength`/`maxLength` hợp lệ; biên tham số query. | `[BVA]` |
| **Decision Table** | Bảng tổ hợp bỏ trống từng trường `required`, chèn trường lạ khi `additionalProperties: false`, thiếu header xác thực (`401/403`), bất biến tài chính từ SRS. | `[DECISION_TABLE]` |
| **State Transition** | Chuyển trạng thái hợp lệ & bất hợp lệ (`cancelOrder` 2 lần → `409`, sửa giỏ đã `createOrder` → `409`, tính lũy đẳng `PUT` idempotency). | `[STATE_TRANSITION]` |
| **Error Guessing** | Thăm dò UUID không tồn tại (`404`), chuỗi SQL Injection trên path/body, ký tự Null-byte `\u0000`. | `[ERROR_GUESSING]` |

- **Đo lường định lượng minh bạch:** Mỗi nhóm API trên giao diện hiển thị huy hiệu **`ISTQB: X/Y (100%)`** (tỷ lệ nghĩa vụ kiểm thử đã sinh trên tổng nghĩa vụ khả dụng của endpoint đó). Ngay cả ở chế độ **0-Token (không cần API key AI)**, Mini Shop V1 vẫn đạt đủ **55+ ca chuẩn hóa phủ 10/10 APIs**.

---

### Slide 5 — Tổ Chức Theo Từng API & Tải Playwright Script Bảo Trì Tại Local
- **Bố cục UI mới (Tab 2 `Test Studio` & Tab 3 `Execution`):**
  - Gom nhóm dạng **Accordion theo từng API** (`METHOD + path + operationId`).
  - **Bộ lọc riêng bên trong từng API:** Lọc độc lập theo loại test (`ALL | POSITIVE | NEGATIVE | BOUNDARY | STATEFUL | SECURITY`) ở Studio và theo kết quả (`ALL | PASS | FAIL | SETUP_ERROR`) ở Dashboard.
- **2 chế độ tải Playwright phục vụ bảo trì Local trên VS Code:**
  1. **Standalone Readable `.spec.ts` *(Tải 1 Test Case hoặc 1 API)*:**
     - Mã TypeScript thuần `@playwright/test` (`test.step('Phase 1: Dynamic Prerequisite Setup')`, `request.post(...)`, `expect(...)`), **0 phụ thuộc helper nội bộ**, mở lên đọc hiểu và sửa được ngay.
  2. **API Mini-ZIP / Full Suite ZIP *(Chuẩn CI/CD)*:**
     - Đóng gói trọn bộ `playwright.config.ts`, `package.json`, `helpers/apiRuntime.ts` cho đúng 1 API hoặc toàn bộ spec — giải nén chạy `npm install && npx playwright test` cho kết quả **trùng khớp 100% với Platform**.

---

### Slide 6 — Kịch Bản Live Demo 5 Phút (Đi Thẳng Vào Trọng Tâm)
1. **Phút 0:00 – 1:15 | Tab 1 (`API Explorer & SRS Mapping`):**
   - Chọn `Mini Shop API V1` → Bấm **`Load Sample SRS`** (`MiniShop_SRS_v1.md`) → Chỉ rõ 3 con số: `10 Covered`, `2 Rule Gaps` (`+1 VND` & `409 Cart Lock`), `1 Missing API` (`Coupon`).
   - Bấm **`Approve RTM`** (`DRAFT → APPROVED`) → Bấm **`Generate Tests for 2 Rule Gaps`**.
2. **Phút 1:15 – 2:30 | Tab 2 (`Test Studio`):**
   - Mở nhóm `POST /api/v1/orders`: xem huy hiệu `ISTQB 100%`, lọc nhanh chip `POSITIVE` / `NEGATIVE`, chỉ vào bài test gắn nhãn `[DECISION_TABLE]` + `[REQ-MS-008B]`.
   - Bấm **`QA Senior Review (SKILL.md)`** hiển thị điểm chất lượng & khuyến nghị; chuyển qua tab **Playwright** bấm **`Download .spec.ts`** mở trực tiếp file code sạch.
3. **Phút 2:30 – 3:30 | Tab 3 (`Execution`):**
   - Chạy trực tiếp nhóm `POST /api/v1/orders` (hoặc mở lượt chạy gom theo API), lọc `FAIL` để thấy assertion `SUM_EQUALS` bắt chính xác lỗi lệch tiền, hoặc `PASS` 100% trên server chuẩn.
4. **Phút 3:30 – 5:00 | Tab 4 (`V1 ↔ V2 Regression`):**
   - Mở kết quả đối chiếu `Commerce Contract 2.2.0 → 2.3.0`: chỉ vào thẻ **`Contract Changes Covered: 5/5 • Missed: 0`**, bảng **Confusion Matrix 2×2** (`TP=4, FP=1, FN=0, TN=1, Unverified=1`), bấm vào ô `FP` để giải thích ca `box-within`, và bấm **`QA Expert Impact (SKILL.md)`**.

---

### Slide 7 — Hồi Quy `V1 → V2`: Phân Biệt Tác Động Trực Tiếp & Tác Động Bắc Cầu (DAG)
- Khi Developer nâng cấp `Commerce API` từ **V2.2.0 (V1)** lên **V2.3.0 (V2)** có **5 thay đổi hợp đồng**:
  1. `POST /shipments`: Thêm trường bắt buộc `address.postalCode`.
  2. `POST /boxes`: Siết cận trên `items[].quantity.maximum` từ `10` xuống `5`.
  3. `POST /accounts`: Thêm trường bắt buộc `phone`.
  4. `GET /profile`: Đổi mã phản hồi `200 → 202` và đổi tên trường `name → label`.
  5. `GET /ping`: Thêm mới hoàn toàn endpoint (hệ thống tự động sinh test mới).
- **Điểm mạnh vượt trội — Bắt lỗi bắc cầu qua đồ thị phụ thuộc (`Producer-Consumer DAG`):**
  - Endpoint `GET /accounts/{accountId}` **không hề thay đổi một dòng nào trong Swagger V2**.
  - Tuy nhiên để test `GET /accounts/{accountId}`, Phase 1 phải gọi bước tạo dữ liệu `POST /accounts`. Do `POST /accounts` thêm trường bắt buộc `phone`, bước setup bị vỡ (`SETUP_ERROR 422`).
  - Nhờ lưu vết **3-Phase Footprint**, thuật toán dự báo gắn nhãn **`TRANSITIVE_IMPACTED`** chính xác trước cả khi chạy V2!

---

### Slide 8 — Ánh Xạ Toán Học `Precision / Recall / F1` Với Con Số Thực Trên Platform

> **Nguồn dữ liệu đối chiếu:** Bộ benchmark chuẩn `Commerce Contract V2.2.0 → V2.3.0` (`7` bài test baseline V1 đã PASS xanh + `5` thay đổi hợp đồng trên V2).

#### Tầng 1 — Độ Phủ Thay Đổi Hợp Đồng (`Change-Level Detection`)
- **Contract Changes Covered:** **`5 / 5 (100.0%)`** • **Missed Contract Changes:** **`0`** (Mọi endpoint sửa/thêm trong OpenAPI Diff đều có bài test kiểm chứng hoặc bài test sinh mới).

#### Tầng 2 — Ma Trận Nhầm Lẫn Dự Báo Tác Động (`Test-Level Confusion Matrix`)

| Mã Test V1 | Endpoint Đích | Hệ Thống Dự Báo (`Impacted?`) | Thực Tế Chạy Trên V2 | Phân Loại Ô | Giải Thích Kỹ Thuật Ngắn Gọn |
| :--- | :--- | :---: | :---: | :---: | :--- |
| `ship-city` | `POST /shipments` | **Có** *(Direct)* | **FAIL (`422`)** | **`TP`** | Thiếu trường bắt buộc mới `address.postalCode`. |
| `box-edge` | `POST /boxes` (`qty=10`) | **Có** *(Direct)* | **FAIL (`422`)** | **`TP`** | Giá trị biên cũ `10` vượt cận trên mới `maximum = 5`. |
| `account-read` | `GET /accounts/{id}` | **Có** *(Transitive)* | **SETUP_ERROR (`422`)** | **`TP`** | Endpoint đích không đổi nhưng bước tạo `POST /accounts` thiếu `phone`. |
| `profile-read` | `GET /profile` | **Có** *(Direct)* | **FAIL (`202`/schema)** | **`TP`** | V2 trả `202` và trường `label` thay vì `200` và `name`. |
| `box-within` | `POST /boxes` (`qty=3`) | **Có** *(Direct)* | **PASS (`201`)** | **`FP`** | Cận `maximum` siết `10 → 5`; hệ thống cảnh báo an toàn cả phép gọi `/boxes`, nhưng `qty=3 <= 5` nên vẫn chạy qua. |
| `health-ok` | `GET /health` | **Không** *(Safe)* | **PASS (`200`)** | **`TN`** | Không đổi hợp đồng, không phụ thuộc chéo, V2 vẫn PASS. |
| `unstable-ok` | `GET /unstable` | **Không** *(Safe)* | **FAIL (`HTTP 500`)** | **`Unverified`** | Lỗi crash server nội bộ (`5xx`), **không phải lỗi đổi hợp đồng** → tách riêng sang `TRUE_REGRESSION`, không tính gian vào `TN` hay `FN`. |

#### Thế Số Trực Tiếp Vào Công Thức (`TP = 4, FP = 1, FN = 0, TN = 1`)

$$\text{Precision} = \frac{TP}{TP + FP} = \frac{4}{4 + 1} = \mathbf{80.0\%}$$

$$\text{Recall} = \frac{TP}{TP + FN} = \frac{4}{4 + 0} = \mathbf{100.0\%}$$

$$F_1 = \frac{2 \cdot TP}{2 \cdot TP + FP + FN} = \frac{2 \times 4}{2 \times 4 + 1 + 0} = \frac{8}{9} \approx \mathbf{88.9\%}$$

- **Ý nghĩa thực tiễn khi báo cáo Mentor:**
  - **`Recall = 100.0%` (`FN = 0`):** Cam kết an toàn quan trọng nhất của Regression Testing — **không bỏ sót bất kỳ bài test nào thực sự bị gãy do đổi API**.
  - **`Precision = 80.0%` (`FP = 1`):** Đánh đổi an toàn có chủ đích — khi schema siết biên `10 → 5`, khoanh vùng chạy lại cả `box-within` (`qty=3`) tốn thêm 1 lượt chạy mili-giây nhưng đảm bảo không lọt lỗi.

---

### Slide 9 — Giới Hạn Trung Thực & Giá Trị Đóng Góp
- **Những gì hệ thống làm chắc chắn 100% (Rule-Based Guarantees):**
  - Đối chiếu cấu trúc `SRS ↔ OpenAPI`, kiểm tra phủ nghĩa vụ ISTQB `X/Y`, kiểm định JSON Schema `Ajv`, bất biến số học (`PRODUCT_EQUALS`, `SUM_EQUALS`), thực thi thật qua `@playwright/test` và dự báo hồi quy đồ thị 3-Phase Footprint.
- **Giới hạn trung thực:**
  - Với SRS viết tự do hoàn toàn không theo mẫu `REQ-ID`, bước `qa-srs-mapper` gợi ý nháp (`DRAFT`) và vẫn cần con người bấm **`Approve RTM`** trước khi khóa baseline.
  - Các logic nghiệp vụ ngầm không mô tả trong cả SRS lẫn Swagger (ví dụ: phí vận chuyển tính theo khoảng cách địa lý bên thứ ba) cần QA bổ sung assertion tùy chỉnh trong Studio hoặc trong file `.spec.ts` tải về.
- **Sẵn sàng vận hành:** Hoạt động bền bỉ ngay cả khi **0 AI Token** (fallback 100% về Rule Engine) và xuất trực tiếp gói Playwright chạy độc lập trên mọi pipeline CI/CD.

---

## Phụ Lục: Bảng Hỏi – Đáp Phản Biện Nhanh Cùng Mentor (Q&A Cheat Sheet)

### Q1. "Tại sao Precision là 80% mà không phải 100%? Ca `FP = 1` đến từ đâu và có phải bug của hệ thống không?"
- **Trả lời:** Dạ không phải bug mà là **thiết kế an toàn có chủ đích (Conservative Soundness)** của phân tích tĩnh. Ở `POST /boxes`, V2 siết `quantity.maximum` từ `10` xuống `5`. Ở thời điểm *trước khi chạy V2*, bộ phân tích hợp đồng thấy đường dẫn `$.items[].quantity` mà cả hai bài test `box-edge` (`qty=10`) và `box-within` (`qty=3`) cùng gửi lên vừa bị thu hẹp miền hợp lệ nên gắn cờ cả hai vào danh sách cần chạy kiểm tra lại. Khi chạy thật, `box-edge` gãy (`TP`), còn `box-within` có `3 <= 5` nên vẫn qua (`FP`). Trong kiểm thử hồi quy, thà chạy dư 1 ca (`FP = 1`, tốn vài chục ms) để giữ **`Recall = 100%` (`FN = 0`, không lọt bug ra production)** luôn tốt hơn chiều ngược lại.

### Q2. "Nếu chạy trên bộ server khác mà Precision giảm thấp hơn (ví dụ nhiều FP hơn) thì giải thích sao?"
- **Trả lời:** Khi V2 có các thay đổi dạng *mở rộng tương thích ngược* (ví dụ thêm trường optional hoặc nới rộng cận nhưng vẫn chạm vào vùng schema của operation), bộ dự báo theo footprint vẫn đánh dấu các ca chạm vùng đó để chạy xác nhận lại. Nếu V2 không làm gãy ca cũ nào (`TP` nhỏ, `FP` tăng), `Precision` sẽ giảm nhưng **`Recall` vẫn đạt `100%` (`FN = 0`)** và chỉ số Tầng 1 **`Contract Changes Covered`** vẫn cho biết chính xác bao nhiêu thay đổi của Dev đã được test chạm tới (`Missed Changes = 0`). Đó là lý do nhóm bổ sung **2 tầng chỉ số** trên Tab 4 để nhìn trọn vẹn cả góc độ *Thay đổi của Dev* lẫn *Tập test hồi quy*.

### Q3. "Tại sao ca `GET /unstable` trả về `HTTP 500` lại xếp vào `Unverified` mà không đưa vào `FN`?"
- **Trả lời:** `Precision / Recall / F1` ở Tab 4 đo độ chính xác của **bộ dự báo tác động thay đổi hợp đồng (Contract Change Impact Predictor)**. `GET /unstable` không hề thay đổi hợp đồng giữa V1 và V2, nhưng server V2 gặp lỗi crash nội bộ `500 Internal Server Error`. Nếu đưa vào `TN` thì sai thực tế chạy, mà đưa vào `FN` thì đổ lỗi oan cho bộ phân tích hợp đồng (vì không ai có thể nhìn file Swagger mà đoán được code backend bị crash `500`). Do đó hệ thống tách minh bạch ra ô thứ 5 **`Unverified` (`TRUE_REGRESSION`)** để cảnh báo đỏ lỗi server cho Dev mà không làm méo mẫu số toán học.

### Q4. "Làm sao nhóm kiểm soát AI không 'tung hoành ngang dọc' khi dùng các model miễn phí?"
- **Trả lời:** Nhóm khóa AI bằng **3 lớp rào chắn**:
  1. **Rule-based đi trước:** Toàn bộ khung test ISTQB (`EP`, `BVA`, `DECISION_TABLE`, `STATE_TRANSITION`, `ERROR_GUESSING`) được sinh bằng code tất định trước tiên — đảm bảo dù tắt hẳn AI thì mỗi API vẫn đủ 100% nghĩa vụ kiểm thử cơ sở.
  2. **Role-bounded `SKILL.md`:** Mỗi lần gọi AI chỉ giao đúng 1 vai trò hẹp (5 file `SKILL.md` riêng biệt), bên trong định nghĩa rõ `Hard Prohibitions` (cấm bịa endpoint, cấm đổi `stableId`, cấm ghi đè điểm Confusion Matrix) và `Strict Output Schema`.
  3. **Hậu kiểm `Ajv` & Deduplication:** Mọi test do AI đề xuất phải vượt qua bộ kiểm tra schema của chính OpenAPI đó; ca nào vi phạm luật hoặc trùng với ca ISTQB sẵn có sẽ bị loại bỏ hoặc tự động sửa về giá trị hợp lệ trước khi lưu.

### Q5. "Làm sao biết Swagger của Dev đã cover đủ nghiệp vụ trong SRS hay chưa?"
- **Trả lời:** Ở Tab 1, nhóm bổ sung bộ đối chiếu **`SRS ↔ Swagger` RTM**. Mỗi yêu cầu `REQ-ID` trong SRS được phân thành 3 trạng thái rõ ràng:
  - `COVERED`: Có API tương ứng và đã có test phủ.
  - `RULE_GAP`: Có API trong Swagger nhưng thiếu ràng buộc nghiệp vụ sâu (như công thức `totalAmount = Σ lineTotal` bắt lỗi `+1 VND` hoặc khóa giỏ hàng `409`).
  - `MISSING_API`: Nghiệp vụ có trong SRS nhưng Dev chưa tạo API trong Swagger (như API áp mã Coupon `REQ-MS-011`).
  Ngoài ra còn có chiều ngược lại `UNMAPPED_API` để phát hiện API "chui" có trong Swagger nhưng chưa từng được phê duyệt trong SRS.

### Q6. "User tải Playwright script về local sửa trên VS Code có bị dính thư viện riêng của nhóm không?"
- **Trả lời:** Nhóm hỗ trợ cả 2 nhu cầu:
  - Nếu user muốn đọc và tự maintain code đơn giản ngay trên VS Code: bấm **`Download .spec.ts`** (ở từng Test Case hoặc từng nhóm API) — hệ thống xuất file `.spec.ts` thuần `@playwright/test` (`request`, `expect`, `test.step`), **không import bất kỳ helper riêng nào**.
  - Nếu user muốn chạy nguyên bộ suite trên CI/CD giống hệt kết quả trên web: bấm **`Download API .zip`** hoặc **`Export Suite .zip`** có kèm sẵn `package.json` và `playwright.config.ts`.
