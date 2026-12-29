# Mini Shop V1 — Software Requirements Specification (IEEE-830 Standard)

## 1. Scope & Purpose
This Software Requirements Specification (SRS) defines the authoritative business requirements, REST API expectations, and financial/state invariants for **Mini Shop V1**.

---

## 2. Functional & Business Requirements

### REQ-MS-001: List Product Catalog & Filter by SKU
- **Module:** Product Catalog
- **Priority:** HIGH
- **Endpoint:** GET /api/v1/products
- **Statuses:** 200, 422
- **Rule:** Return available products sorted by SKU; support optional exact `sku` query filter (`maxLength = 40`).

### REQ-MS-002: Retrieve Product Details by UUID
- **Module:** Product Catalog
- **Priority:** HIGH
- **Endpoint:** GET /api/v1/products/{productId}
- **Statuses:** 200, 404, 422
- **Rule:** Return `productId`, `sku`, `name`, `unitPrice`, and `currency` (`VND`); return `404` when UUID does not exist and `422` when path UUID is malformed.

### REQ-MS-003: Register Customer with Unique Email
- **Module:** Customer Management
- **Priority:** HIGH
- **Endpoint:** POST /api/v1/customers
- **Statuses:** 201, 409, 422
- **Rule:** Register a customer (`name` 1..100 chars without null bytes, valid `email`). Reject duplicate email registration with `HTTP 409 Conflict`.

### REQ-MS-004: Retrieve Customer Profile by UUID
- **Module:** Customer Management
- **Priority:** MEDIUM
- **Endpoint:** GET /api/v1/customers/{customerId}
- **Statuses:** 200, 404, 422
- **Rule:** Return customer profile by `customerId`; return `404` for unknown UUID.

### REQ-MS-005: Initialize Open Shopping Cart
- **Module:** Shopping Cart
- **Priority:** HIGH
- **Endpoint:** POST /api/v1/carts
- **Statuses:** 201, 404, 422
- **Rule:** Create a new cart in `OPEN` status with empty items and `totalAmount = 0` for an existing `customerId` (`404` if customer does not exist).

### REQ-MS-006: Retrieve Shopping Cart State
- **Module:** Shopping Cart
- **Priority:** MEDIUM
- **Endpoint:** GET /api/v1/carts/{cartId}
- **Statuses:** 200, 404, 422
- **Rule:** Read an `OPEN` or `CHECKED_OUT` cart by `cartId` including line items and `totalAmount`.

### REQ-MS-007: Set Cart Item Quantity & Idempotency
- **Module:** Shopping Cart
- **Priority:** HIGH
- **Endpoint:** PUT /api/v1/carts/{cartId}/items/{productId}
- **Statuses:** 200, 404, 409, 422
- **Rule:** Set absolute item `quantity` within `[1..99]`; resending the identical `PUT` payload must remain idempotent without duplicating lines.

### REQ-MS-007B: Checked-Out Cart Immutability Lock
- **Module:** Shopping Cart
- **Priority:** HIGH
- **Endpoint:** PUT /api/v1/carts/{cartId}/items/{productId}
- **Statuses:** 409
- **Rule:** Once a cart transitions to `CHECKED_OUT` via `createOrder`, any subsequent `setCartItem` call on that `cartId` MUST be rejected with `HTTP 409 Conflict`.
- **CheckJSON:** {"id":"CART-LOCK-409","description":"Reject modifying a cart after createOrder checkout with HTTP 409","category":"STATEFUL","istqbTechnique":"STATE_TRANSITION","expectedStatus":409,"postSetupOperationId":"createOrder"}

### REQ-MS-008: Checkout Non-Empty Open Cart into Placed Order
- **Module:** Order Processing
- **Priority:** HIGH
- **Endpoint:** POST /api/v1/orders
- **Statuses:** 201, 404, 409, 422
- **Rule:** Place an order from a non-empty `OPEN` cart (`status = PLACED`); reject empty cart checkout with `HTTP 409 Conflict`.

### REQ-MS-008B: Order Financial Arithmetic Invariant
- **Module:** Order Processing
- **Priority:** HIGH
- **Endpoint:** POST /api/v1/orders
- **Statuses:** 201
- **Rule:** Every line item snapshot MUST satisfy `lineTotal = quantity * unitPrice`, and order `totalAmount` MUST equal the exact sum of all `items[*].lineTotal` (zero rounding or off-by-one VND discrepancy).
- **CheckJSON:** {"id":"ORDER-ARITHMETIC","description":"Verify lineTotal = quantity * unitPrice and totalAmount = sum(items[*].lineTotal)","category":"POSITIVE","istqbTechnique":"DECISION_TABLE","expectedStatus":201,"assertions":[{"type":"PRODUCT_EQUALS","target":"$.items[0].lineTotal","expected":["$.items[0].quantity","$.items[0].unitPrice"],"description":"Line total equals quantity * unitPrice"},{"type":"SUM_EQUALS","target":"$.totalAmount","expected":["$.items","$.lineTotal"],"description":"Order totalAmount equals sum of item lineTotals"}]}

### REQ-MS-009: Retrieve Order Snapshot by UUID
- **Module:** Order Processing
- **Priority:** MEDIUM
- **Endpoint:** GET /api/v1/orders/{orderId}
- **Statuses:** 200, 404, 422
- **Rule:** Return order snapshot preserving captured checkout item prices and cancellation timestamp.

### REQ-MS-010: Cancel Placed Order & Reject Double Cancellation
- **Module:** Order Processing
- **Priority:** HIGH
- **Endpoint:** POST /api/v1/orders/{orderId}/cancel
- **Statuses:** 200, 404, 409, 422
- **Rule:** Transition a `PLACED` order to `CANCELLED`; repeating cancellation on an already `CANCELLED` order MUST return `HTTP 409 Conflict`.

### REQ-MS-011: Apply Promotional Discount Coupon to Cart
- **Module:** Promotions & Pricing
- **Priority:** MEDIUM
- **Endpoint:** POST /api/v1/coupons/apply
- **Statuses:** 200, 404, 409, 422
- **Rule:** Allow customers to apply an active promotional coupon code to an `OPEN` cart prior to order checkout.
